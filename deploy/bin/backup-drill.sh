#!/bin/sh
# Учебное восстановление: копия поднимается в отдельной временной базе без сети и портов и сравнивается с тем, что было.
#   bin/backup-drill.sh [<имя копии>]      — без имени берётся самая свежая
# Рабочая база, ядро и том с фото не затрагиваются. Временная база удаляется в конце.
. "$(dirname "$0")/lib.sh"
. "$DEPLOY_DIR/bin/backup-lib.sh"

box_name="$PROJECT-drill"
work=$(mktemp -d)
name=
finish() {
  code=$?
  [ -z "${LOCK_MINE:-}" ] || docker rm -fv "$box_name" >/dev/null 2>&1 || true
  rm -rf "${work:?}"
  if [ -n "$name" ]; then
    { echo "day=$(local_time +%Y%m%d)"; echo "month=$(local_time +%Y-%m)"; echo "copy=$name"
      if [ "$code" = 0 ]; then echo "result=ok"; else echo "result=fail"; fi; } > "$BACKUP_DIR/last-drill"
  fi
  drop_lock
}
trap finish EXIT
trap 'exit 130' INT TERM
take_lock

wanted=${1:-$(copy_names | head -1)}
[ -n "$wanted" ] || fail "копий ещё нет — сначала bin/backup.sh"
copy="$COPIES/$wanted"
[ -d "$copy" ] || fail "нет копии $copy"
name=$wanted
echo "Учебное восстановление копии $name"
verify_copy "$copy"
docker_dir=$(docker info -f '{{.DockerRootDir}}')
[ -d "$docker_dir" ] || docker_dir=$BACKUP_DIR
need_space "$docker_dir" $(($(info_get "$name" db_kb) * 2)) "временная база"

docker rm -fv "$box_name" >/dev/null 2>&1 || true
docker run -d --name "$box_name" --network none --cpus 1 \
  -e POSTGRES_DB=urbelyx -e POSTGRES_PASSWORD="$(random_password)" \
  -e OWNER_DB_PASSWORD="$(random_password)" -e APP_DB_PASSWORD="$(random_password)" \
  -v "$DEPLOY_DIR/db-init:/docker-entrypoint-initdb.d:ro" "$DB_IMAGE" >/dev/null
i=0
# Адрес 127.0.0.1 отвечает только после первичной настройки базы.
until docker exec "$box_name" pg_isready -q -h 127.0.0.1 -U postgres -d urbelyx; do
  i=$((i + 1)); [ $i -lt 60 ] || fail "временная база не поднялась"; sleep 1
done
docker exec -i "$box_name" pg_restore -U postgres -d urbelyx --exit-on-error < "$copy/db.dump" || fail "копия не восстановилась"

sql() { docker exec -i "$box_name" psql -v ON_ERROR_STOP=1 -U postgres -d urbelyx -Atq "$@"; }
sql -c "$COUNTS_SQL" > "$work/counts"
if ! diff "$copy/counts.txt" "$work/counts" > "$work/diff"; then
  cut -d'|' -f1 "$work/diff" >&2
  fail "данные после восстановления отличаются (таблицы выше)"
fi
echo "Данные совпали: $(rows_total "$work/counts")"

# Учётка ядра видит таблицы, но без организации — ни одной строки (правило строк восстановилось).
seen=$(sql -c "set role urbelyx_app; select count(*) from core.people") || fail "у учётки ядра нет прав после восстановления"
[ "$seen" = 0 ] || fail "правило строк не действует: учётка ядра без организации видит чужие данные"
echo "Права и правило строк на месте"

bad_photos "$copy" > "$work/bad"
if [ -s "$work/bad" ]; then cat "$work/bad" >&2; fail "фото не на месте: $(wc -l < "$work/bad" | tr -d ' ')"; fi
echo "Фото на месте и целы: $(info_get "$name" photos)"
tar -tf "$copy/settings.tar" > "$work/settings"
grep -q '^\./env$' "$work/settings" || fail "в копии нет настроек (.env)"
echo "Восстановление проверено: $name"
