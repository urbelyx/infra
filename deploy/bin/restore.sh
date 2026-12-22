#!/bin/sh
# Настоящее восстановление. Заменяет данные рабочей базы — только по решению владельца.
#   bin/restore.sh <имя копии> --replace       — вернуть базу, фото и состояние агента из копии
#   bin/restore.sh --undo <имя прежней базы>   — вернуть базу, которая была до восстановления
# Прежняя база не удаляется: она остаётся рядом под именем urbelyx_before_<время>. Фото только добавляются.
# Сначала копия разворачивается рядом и сверяется, и лишь потом ядро ненадолго останавливается для подмены.
. "$(dirname "$0")/lib.sh"
. "$DEPLOY_DIR/bin/backup-lib.sh"
usage() { echo "Использование: bin/restore.sh <имя копии> --replace | --undo <имя прежней базы>" >&2; exit 2; }

work=$(mktemp -d)
trap 'rm -rf "${work:?}"; drop_lock' EXIT
trap 'exit 130' INT TERM
stamp=$(date +%Y%m%d%H%M%S)
running=
all() { dc --profile bot --profile agent --profile ai "$@"; }

# Подмена базы: текущая → $1, $2 → urbelyx. Обе смены имени — одной транзакцией.
swap() {
  psql_db postgres -c "select pg_terminate_backend(pid) from pg_stat_activity where datname in ('urbelyx', '$2') and pid <> pg_backend_pid()" >/dev/null &&
    psql_db postgres -c "begin; alter database urbelyx rename to $1; alter database $2 rename to urbelyx; commit;"
}
stop_parts() {
  for s in bot agent ai server; do
    if [ -n "$(all ps --status running -q "$s")" ]; then running="$running $s"; all stop "$s"; fi
  done
}
start_parts() {
  dc up -d && wait_health || return 1
  for s in $running; do [ "$s" = server ] || all up -d --no-deps "$s"; done
}

if [ "${1:-}" = --undo ]; then
  old=${2:-}
  echo "$old" | grep -Eq '^urbelyx_before_[0-9]{14}$' || usage
  take_lock
  [ "$(psql_db postgres -c "select count(*) from pg_database where datname = '$old'")" = 1 ] || fail "нет базы $old"
  stop_parts
  swap "urbelyx_undone_$stamp" "$old" || { start_parts || true; fail "подмена не удалась"; }
  start_parts || fail "ядро не поднялось"
  echo "Возвращена база $old; отменённая осталась как urbelyx_undone_$stamp"
  exit 0
fi

name=${1:-}
[ "${2:-}" = --replace ] || usage
echo "$name" | grep -Eq '^[0-9]{8}-[0-9]{6}-(auto|update|manual)$' || usage
copy="$COPIES/$name"
[ -d "$copy" ] || fail "нет копии $copy"
take_lock

echo "1. Проверяю копию $name"
verify_copy "$copy"
need_space "$BACKUP_DIR" $(($(info_get "$name" db_kb) * 2)) "вторая база рядом"
bad_photos "$copy" > "$work/bad"
[ ! -s "$work/bad" ] || echo "ВНИМАНИЕ: фото нет на складе или испорчены: $(wc -l < "$work/bad" | tr -d ' ')" >&2

echo "2. Разворачиваю рядом, рабочая база пока не тронута"
psql_db postgres -c "set client_min_messages = warning" -c "drop database if exists urbelyx_restore" -c "create database urbelyx_restore"
psql_db postgres -c "$(db_rights_sql urbelyx_restore)"
dc exec -T db pg_restore -U postgres -d urbelyx_restore --exit-on-error < "$copy/db.dump" || fail "копия не восстановилась, рабочая база не тронута"
psql_db urbelyx_restore -c "$COUNTS_SQL" > "$work/counts"
diff "$copy/counts.txt" "$work/counts" >/dev/null || fail "данные отличаются от копии, рабочая база не тронута"
echo "   Данные совпали: $(rows_total "$work/counts")"
# Ответы жителям, которые в момент копии ждали отправки, с тех пор могли уйти: второй раз не шлём.
quiet=$(psql_db urbelyx_restore -c "with q as (update channel.outbox set failed_at = now(), error = 'восстановление из копии' where sent_at is null and failed_at is null returning 1) select count(*) from q")
echo "   Снято с отправки жителям: $quiet"

echo "3. Останавливаю ядро и подменяю базу"
stop_parts
if ! swap "urbelyx_before_$stamp" urbelyx_restore; then
  start_parts || true
  fail "подмена не удалась, работает прежняя база"
fi

echo "4. Возвращаю фото и состояние агента"
has_volume photos || docker volume create "$(volume photos)" >/dev/null
live_photos "$work/live"
cut -d' ' -f3- "$copy/photos.sha256" | sort | comm -23 - "$work/live" | while read -r f; do
  if [ -f "$PHOTO_STORE/$f" ]; then echo "$f"; fi
done > "$work/add"
if [ -s "$work/add" ]; then
  # Владелец файлов — как в образе ядра (node, 1000).
  tar -C "$PHOTO_STORE" -cf - -T "$work/add" | box -v "$(volume photos):/p" "$DB_IMAGE" sh -c 'cd /p && tar -xf - && chown -R 1000:1000 /p' ||
    echo "ВНИМАНИЕ: фото возвращены не все" >&2
fi
echo "   Добавлено фото: $(wc -l < "$work/add" | tr -d ' ')"
if [ -f "$copy/agent-state.tar" ] && has_volume agent-state; then
  # Метки агента — как в момент копии: он заново дочитает всё, что было после неё. Прежнее состояние остаётся в before-<время>.
  box -e STAMP="$stamp" -v "$(volume agent-state):/s" "$DB_IMAGE" sh -ec 'cd /s; own=$(stat -c %u:%g .); mkdir "before-$STAMP"
    for f in cursors.json outbox; do [ ! -e "$f" ] || mv "$f" "before-$STAMP/"; done
    tar -xf -; chown -R "$own" .' < "$copy/agent-state.tar" || echo "ВНИМАНИЕ: состояние агента не возвращено" >&2
fi

echo "5. Запускаю"
if ! start_parts; then
  dc logs --tail 30 migrate server >&2 || true
  echo "Ядро не поднялось — возвращаю прежнюю базу" >&2
  all stop server >&2 || true
  swap "urbelyx_failed_$stamp" "urbelyx_before_$stamp"
  start_parts || true
  exit 1
fi
echo "Восстановлено из $name. Прежняя база: urbelyx_before_$stamp (отменить: bin/restore.sh --undo urbelyx_before_$stamp)"
echo "После копии могли отключить сотрудников и сменить пароли — проверьте доступы."
