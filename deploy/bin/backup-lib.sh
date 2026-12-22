# Общие части копий и восстановления. Подключается после lib.sh.
# Папка копий (BACKUP_DIR, по умолчанию deploy/backups):
#   copies/<время>-<вид>/   одна копия: db.dump, counts.txt, photos.sha256, settings.tar, agent-state.tar, info, SHA256SUMS
#   photos/                 общий склад фото: файл фото не меняется, поэтому хранится один раз на все копии
export LC_ALL=C
umask 077

setting() { v=$(env_get "$1"); echo "${v:-$2}"; }
BACKUP_DIR=$(setting BACKUP_DIR "$DEPLOY_DIR/backups")
case "$BACKUP_DIR" in /*) ;; *) BACKUP_DIR="$DEPLOY_DIR/$BACKUP_DIR" ;; esac
COPIES="$BACKUP_DIR/copies"
PHOTO_STORE="$BACKUP_DIR/photos"
BACKUP_TZ=$(setting BACKUP_TZ Asia/Yekaterinburg)
MIN_FREE_GB=$(setting BACKUP_MIN_FREE_GB 5)
PROJECT=${COMPOSE_PROJECT_NAME:-$(sed -n 's/^name: *//p' compose.yaml)}
DB_IMAGE=$(sed -n 's/^ *image: *\(postgres:.*\)$/\1/p' compose.yaml | head -1)

fail() { echo "ОШИБКА: $*" >&2; exit 1; }
local_time() { TZ="$BACKUP_TZ" date "$@"; }
volume() { echo "${PROJECT}_$1"; }
has_volume() { docker volume inspect "$(volume "$1")" >/dev/null 2>&1; }
sha256() { if command -v sha256sum >/dev/null; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }
# Разовый контейнер без сети: работа с томами Docker, куда у учётки сервера нет доступа.
box() { docker run --rm -i --network none "$@"; }
psql_db() { db=$1; shift; dc exec -T db psql -v ON_ERROR_STOP=1 -U postgres -d "$db" -Atq "$@"; }

copy_names() { { ls "$COPIES" 2>/dev/null || true; } | grep -E '^[0-9]{8}-[0-9]{6}-(auto|update|manual)$' | sort -r || true; }
info_get() { sed -n "s/^$2=//p" "$COPIES/$1/info" 2>/dev/null | tail -1; }
free_kb() { df -Pk "$1" | awk 'NR == 2 { print $4 }'; }
human_kb() { awk -v k="$1" 'BEGIN { if (k > 1048576) printf "%.1f ГБ", k / 1048576; else printf "%.1f МБ", k / 1024 }'; }

# Файлы фото в томе ядра и на складе: пути от корня, по порядку.
live_photos() { box -v "$(volume photos):/p:ro" "$DB_IMAGE" sh -c 'cd /p && find . -type f ! -name "*.part"' > "$1.raw" && sed 's|^\./||' "$1.raw" | sort > "$1"; }
stored_photos() { (cd "$PHOTO_STORE" && find . -type f) | sed 's|^\./||' | sort; }

# Хватит ли места: need_space <папка> <сколько нужно, КБ> <для чего>. Остаться должно не меньше BACKUP_MIN_FREE_GB.
need_space() {
  free=$(free_kb "$1"); left=$((free - $2))
  [ "$left" -ge $((MIN_FREE_GB * 1048576)) ] ||
    fail "мало места на диске ($3): свободно $(human_kb "$free"), нужно $(human_kb "$2") и ещё $MIN_FREE_GB ГБ запаса"
}

# Одновременно идёт только одна работа с копиями. Ждать чужую — до BACKUP_LOCK_WAIT секунд (по умолчанию 15 минут).
take_lock() {
  [ -z "${BACKUP_LOCK_HELD:-}" ] || return 0
  mkdir -p "$COPIES" "$PHOTO_STORE"
  chmod 700 "$BACKUP_DIR"
  waited=0
  until mkdir "$BACKUP_DIR/.lock" 2>/dev/null; do
    pid=$(cat "$BACKUP_DIR/.lock/pid" 2>/dev/null || true)
    if [ -n "$pid" ] && ! ps -o args= -p "$pid" 2>/dev/null | grep -Eq 'backup|restore'; then
      rm -rf "${BACKUP_DIR:?}/.lock"; continue   # прошлый запуск оборвался, замок остался
    fi
    [ "$waited" -lt "${BACKUP_LOCK_WAIT:-900}" ] || fail "другая работа с копиями ещё идёт (процесс ${pid:-?})"
    sleep 5; waited=$((waited + 5))
  done
  echo $$ > "$BACKUP_DIR/.lock/pid"
  export BACKUP_LOCK_HELD=1
  LOCK_MINE=1
}
drop_lock() { [ -z "${LOCK_MINE:-}" ] || rm -rf "${BACKUP_DIR:?}/.lock"; }

# По каждой таблице: имя|строк|сумма содержимого. Сравнение до и после восстановления ловит и потерю, и порчу строк.
COUNTS_SQL="set timezone = 'UTC'; set datestyle = 'ISO, MDY';
select format('%s.%s|%s|%s', t.table_schema, t.table_name, (xpath('/row/n/text()', x))[1], (xpath('/row/h/text()', x))[1])
from information_schema.tables t, lateral query_to_xml(format(
  'select count(*) as n, coalesce(sum(hashtextextended(r::text, 0)::numeric), 0) as h from %I.%I r', t.table_schema, t.table_name),
  false, true, '') x
where t.table_type = 'BASE TABLE' and t.table_schema not in ('pg_catalog', 'information_schema')
order by format('%s.%s', t.table_schema, t.table_name) collate \"C\";"

# Права на саму базу в копию не входят (их задаёт db-init/10-roles.sh) — повторить для новой базы.
db_rights_sql() {
  echo "alter database $1 owner to urbelyx_owner; revoke all on database $1 from public; grant connect on database $1 to urbelyx_app;"
}

# Файлы копии целы?
verify_copy() { (cd "$1" && sha256 -c SHA256SUMS >/dev/null 2>&1) || fail "копия $(basename "$1") повреждена: не сходятся контрольные суммы"; }

# Фото из списка копии против склада: печатает плохие строки «нет|путь» и «испорчено|путь».
bad_photos() {
  while read -r sum path; do
    if [ ! -f "$PHOTO_STORE/$path" ]; then echo "нет|$path"
    elif [ "$(sha256 "$PHOTO_STORE/$path" | cut -d' ' -f1)" != "$sum" ]; then echo "испорчено|$path"; fi
  done < "$1/photos.sha256"
}

rows_total() { awk -F'|' '{ n += $2 } END { print NR " таблиц, " n + 0 " строк" }' "$1"; }
