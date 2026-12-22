#!/bin/sh
# Копия всего, что нужно для восстановления: база, фото, настройки с ключами, состояние агента.
#   bin/backup.sh [manual|update|auto]
# manual — руками, не удаляется никогда; update — перед обновлением; auto — по расписанию (срок хранения — bin/backup-prune.sh).
. "$(dirname "$0")/lib.sh"
. "$DEPLOY_DIR/bin/backup-lib.sh"

kind=${1:-manual}
case "$kind" in manual | update | auto) ;; *) echo "Использование: bin/backup.sh [manual|update|auto]" >&2; exit 2 ;; esac

part=
work=$(mktemp -d)
incoming="$BACKUP_DIR/photos.part"
finish() {
  code=$?
  [ -z "$part" ] || rm -rf "${part:?}"
  rm -rf "${work:?}"
  [ -z "${LOCK_MINE:-}" ] || rm -rf "${incoming:?}"
  [ "$code" = 0 ] || [ ! -d "$BACKUP_DIR" ] || echo "$(local_time '+%Y-%m-%d %H:%M') копия $kind не сделана" > "$BACKUP_DIR/last-error"
  drop_lock
}
trap finish EXIT
trap 'exit 130' INT TERM
take_lock

name="$(local_time +%Y%m%d-%H%M%S)-$kind"
[ ! -e "$COPIES/$name" ] || fail "копия $name уже есть"
db_kb=$(psql_db urbelyx -c "select pg_database_size('urbelyx') / 1024")
last=$(copy_names | head -1)
if [ -n "$last" ]; then need=$(($(du -sk "$COPIES/$last" | cut -f1) * 2)); else need=$db_kb; fi
need_space "$BACKUP_DIR" "$need" "копия базы"
part="$COPIES/.part-$name"
mkdir "$part"

# Состояние агента — ДО базы: его метки не должны обогнать базу, иначе после восстановления часть звонков не дочитается.
if has_volume agent-state; then
  box -v "$(volume agent-state):/s:ro" "$DB_IMAGE" sh -c 'cd /s && { [ ! -f cursors.json ] || echo ./cursors.json
    find . -type f ! -path ./cursors.json ! -path "./before-*" ! -name "*.tmp"; } > /tmp/list && { tar -cf - -T /tmp/list || true; }' > "$part/agent-state.tar" ||
    fail "состояние агента не скопировано"
fi

# База, суммы по таблицам и список фото — один и тот же снимок базы, даже если ядро в это время пишет.
dc exec -T db psql -v ON_ERROR_STOP=1 -U postgres -d urbelyx -Atq > "$part/db.dump" <<SQL
begin isolation level repeatable read read only;
select pg_export_snapshot() as snap \gset
\setenv COPY_SNAPSHOT :snap
\! pg_dump -U postgres -d urbelyx -Fc --snapshot="\$COPY_SNAPSHOT" </dev/null
\if :SHELL_ERROR
  \warn pg_dump: ошибка
  select 1 / 0;
\endif
\o /tmp/copy-counts
$COUNTS_SQL
\o /tmp/copy-photos
select format('%s  %s/%s/%s.%s', sha256, org_id, task_id, id, case content_type when 'image/png' then 'png' else 'jpg' end)
from core.task_photos where deleted_at is null order by 1;
\o
commit;
SQL
dc exec -T db cat /tmp/copy-counts > "$part/counts.txt"
dc exec -T db cat /tmp/copy-photos > "$part/photos.sha256"
dc exec -T db rm -f /tmp/copy-counts /tmp/copy-photos
[ -s "$part/counts.txt" ] || fail "нет сумм по таблицам"
# Прочитать копию до конца: оборванный файл здесь и обнаружится.
dc exec -T db pg_restore -f /dev/null < "$part/db.dump" || fail "копия базы не читается"

# Новые фото — на склад. Файл фото появляется раньше записи в базе, поэтому снимки из списка уже на месте.
photos_missing=0
if has_volume photos; then
  photos="$(volume photos):/p:ro"
  live_photos "$work/live" || fail "не прочитан список фото"
  stored_photos > "$work/stored"
  comm -23 "$work/live" "$work/stored" > "$work/new"
  if [ -s "$work/new" ]; then
    new_kb=$(box -v "$photos" "$DB_IMAGE" sh -c 'cd /p && tr "\n" "\0" | xargs -0 stat -c %s 2>/dev/null' < "$work/new" | awk '{ s += $1 } END { print int(s / 1024) + 1 }')
    need_space "$BACKUP_DIR" "$new_kb" "новые фото"
    rm -rf "${incoming:?}"; mkdir "$incoming"
    # Снимок могли убрать за это время — tar о нём скажет, это не ошибка копии. Обрыв потока поймает второй tar.
    box -v "$photos" "$DB_IMAGE" sh -c 'cd /p && cat > /tmp/list && { tar -cf - -T /tmp/list 2>/dev/null || true; }' < "$work/new" |
      tar -C "$incoming" -xf - || fail "фото не скопированы"
    awk 'NR == FNR { sum[$2] = $1; next } ($0 in sum) { print sum[$0] "  " $0 }' "$part/photos.sha256" "$work/new" > "$work/check"
    while read -r sum path; do
      [ -f "$incoming/$path" ] || continue
      [ "$(sha256 "$incoming/$path" | cut -d' ' -f1)" != "$sum" ] || continue
      echo "ВНИМАНИЕ: фото на сервере испорчено, на склад не взято: $path" >&2
      rm -f "${incoming:?}/${path:?}"
    done < "$work/check"
    (cd "$incoming" && find . -type f) | while read -r f; do
      mkdir -p "$PHOTO_STORE/$(dirname "$f")"
      mv "$incoming/$f" "$PHOTO_STORE/$f"
    done
  fi
  photos_missing=$(while read -r _ path; do [ -f "$PHOTO_STORE/$path" ] || echo "$path"; done < "$part/photos.sha256" | wc -l | tr -d ' ')
elif [ -s "$part/photos.sha256" ]; then
  fail "в базе есть фото, а тома с фото нет"
fi

# Настройки и ключи: .env (без TWO_FACTOR_KEY второй шаг входа не восстановить), настройки агента, ключ Firebase, сертификаты.
set -- -v "$DEPLOY_DIR/.env:/s/env:ro"
for pair in AGENT_ETC:agent-etc PUSH_FCM_KEY:fcm.json; do
  path=$(env_get "${pair%%:*}")
  case "$path" in '' | /dev/null) continue ;; /*) ;; *) path="$DEPLOY_DIR/$path" ;; esac
  [ ! -e "$path" ] || set -- "$@" -v "$path:/s/${pair##*:}:ro"
done
for v in lan-data gateway-data; do
  if has_volume "$v"; then set -- "$@" -v "$(volume "$v"):/s/$v:ro"; fi
done
box "$@" "$DB_IMAGE" tar -C /s -cf - . > "$part/settings.tar" || fail "настройки не скопированы"

{
  echo "kind=$kind"
  echo "epoch=$(date +%s)"
  echo "day=$(local_time +%Y%m%d)"
  echo "week=$(local_time +%G-%V)"
  echo "month=$(local_time +%Y-%m)"
  echo "server_image=$(env_get SERVER_IMAGE)"
  echo "db_kb=$db_kb"
  echo "photos=$(wc -l < "$part/photos.sha256" | tr -d ' ')"
  echo "photos_missing=$photos_missing"
} > "$part/info"
(cd "$part" && sha256 -- * > "$work/sums") && mv "$work/sums" "$part/SHA256SUMS"
mv "$part" "$COPIES/$name"
part=
rm -f "${BACKUP_DIR:?}/last-error"

echo "Копия: $COPIES/$name ($(human_kb "$(du -sk "$COPIES/$name" | cut -f1)"); $(rows_total "$COPIES/$name/counts.txt"); фото $(info_get "$name" photos))"
[ "$photos_missing" = 0 ] || echo "ВНИМАНИЕ: $photos_missing фото есть в базе, но файлов нет или они испорчены" >&2

# База-архив старой системы не меняется — одной копии достаточно.
legacy="$BACKUP_DIR/irkc_legacy.dump"
if [ ! -f "$legacy" ] && [ "$(psql_db postgres -c "select count(*) from pg_database where datname = 'irkc_legacy'")" = 1 ]; then
  need_space "$BACKUP_DIR" "$(psql_db postgres -c "select pg_database_size('irkc_legacy') / 1024")" "архив старой системы"
  dc exec -T db pg_dump -U postgres -d irkc_legacy -Fc > "$legacy.part" || fail "архив старой системы не скопирован"
  dc exec -T db pg_restore -f /dev/null < "$legacy.part" || fail "архив старой системы не читается"
  mv "$legacy.part" "$legacy"
  echo "Архив старой системы: $legacy"
fi

if [ "$kind" != manual ]; then "$DEPLOY_DIR/bin/backup-prune.sh"; fi
