#!/bin/sh
# Перенос данных старой системы ИРКЦ (irkc-dispatch-bot) в новую платформу. Повторяемо: повторный запуск ничего не задваивает.
#   migrate/old-irkc.sh <копия старой базы .dump> <номер организации> [<файл справки .json>]
#
# 1. Вся старая база целиком восстанавливается рядом, в отдельную базу irkc_legacy того же PostgreSQL (архив: ничего не теряется).
#    Доступ к ней только у postgres: ядро и учётка программы её не видят. Повторный запуск архив не перезаписывает
#    (заново — только явно: OLD_IRKC_REFRESH=1).
# 2. Жители MAX (resident_profiles, channel=max) → channel.residents: имя, телефон (подтверждён в старом боте).
#    Telegram и VK не переносятся: в новой платформе канал только MAX (они остаются в архиве).
# 3. Справка бота (если указан файл) → channel.reference_topics через ядро (reference import).
# Печатаются только числа: ни имён, ни телефонов.
. "$(dirname "$0")/../bin/lib.sh"

dump=${1:?укажите копию старой базы (.dump)}
org=${2:?укажите номер организации}
ref=${3:-}
echo "$org" | grep -Eq '^[0-9a-f-]{36}$' || { echo "Номер организации — UUID" >&2; exit 2; }
[ -f "$dump" ] || { echo "Нет файла $dump" >&2; exit 1; }
[ -z "$ref" ] || [ -f "$ref" ] || { echo "Нет файла $ref" >&2; exit 1; }

psql_new() { dc exec -T db psql -v ON_ERROR_STOP=1 -U postgres -d urbelyx -Atq "$@"; }
psql_old() { dc exec -T db psql -v ON_ERROR_STOP=1 -U postgres -d irkc_legacy -Atq "$@"; }

counts() {
  psql_new -c "select 'жители MAX: ' || count(*) from channel.residents where org_id = '$org' and channel = 'max'"
  psql_new -c "select 'темы справки: ' || count(*) || ' (отвечает бот: ' || count(*) filter (where status = 'agreed') || ')' from channel.reference_topics where org_id = '$org'"
}

[ "$(psql_new -c "select count(*) from core.organizations where id = '$org'")" = 1 ] || { echo "Организации $org нет" >&2; exit 1; }
echo "До переноса:"; counts

# 1. Архив старой базы.
exists=$(psql_new -c "select count(*) from pg_database where datname = 'irkc_legacy'")
if [ "$exists" = 1 ] && [ "${OLD_IRKC_REFRESH:-0}" = 1 ]; then
  psql_new -c "drop database irkc_legacy"
  exists=0
fi
if [ "$exists" = 0 ]; then
  psql_new -c "create database irkc_legacy"
  psql_new -c "revoke all on database irkc_legacy from public"
  dc exec -T db pg_restore -U postgres -d irkc_legacy --no-owner --no-privileges --exit-on-error < "$dump"
  echo "Архив старой базы восстановлен в irkc_legacy"
else
  echo "Архив irkc_legacy уже есть — не перезаписываю (заново: OLD_IRKC_REFRESH=1)"
fi
psql_old -c "select 'в архиве таблиц: ' || count(*) from information_schema.tables where table_schema not in ('pg_catalog', 'information_schema') and table_type = 'BASE TABLE'"

# 2. Жители MAX. Копия идёт через psql: из архива в поток и сразу во временную таблицу новой базы.
total=$(psql_old -c "select count(*) from resident_profiles where channel = 'max'")
tmp=$(mktemp); trap 'rm -f "$tmp"' EXIT
psql_old -c "\\copy (select channel_identifier, nullif(left(btrim(coalesce(name, '')), 200), ''), nullif(left(btrim(phone), 32), ''), phone_verified_at is not null from resident_profiles where channel = 'max' and channel_identifier ~ '^[0-9]{1,64}\$') to stdout with (format csv)" > "$tmp"
{
  echo "create temp table old_residents (external_id text, name text, phone text, verified boolean);"
  echo "copy old_residents from stdin with (format csv);"
  cat "$tmp"
  echo '\.'
  cat <<SQL
insert into channel.residents (org_id, channel, external_id, name, phone, phone_verified)
select '$org', 'max', external_id, name, phone, coalesce(verified, false) from old_residents
on conflict (org_id, channel, external_id) do update
  set phone = coalesce(channel.residents.phone, excluded.phone),
      phone_verified = channel.residents.phone_verified or (channel.residents.phone is null and excluded.phone_verified),
      name = coalesce(channel.residents.name, excluded.name),
      updated_at = now();
select 'жителей MAX в старой базе: $total, подходящих к переносу: ' || count(*) from old_residents;
SQL
} | psql_new -f -
rm -f "$tmp"

# 3. Справка бота.
if [ -n "$ref" ]; then
  dc run --rm --no-deps -T -v "$(cd "$(dirname "$ref")" && pwd)/$(basename "$ref"):/tmp/reference.json:ro" server node dist/cli/reference.js import "$org" /tmp/reference.json
fi

echo "После переноса:"; counts
