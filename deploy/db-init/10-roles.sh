#!/bin/sh
# Выполняется один раз, при первом создании тома базы.
# urbelyx_owner — владелец базы и таблиц, только для миграций; с bypassrls (нужно функциям входа).
# urbelyx_app — учётка программы: не суперпользователь, не владелец, правило строк на неё действует.
set -eu
psql -v ON_ERROR_STOP=1 -U postgres -d urbelyx \
  -v owner_pw="$OWNER_DB_PASSWORD" -v app_pw="$APP_DB_PASSWORD" <<'SQL'
-- bypassrls: функции входа (security definer) читают сотрудников до того, как организация известна.
create role urbelyx_owner login bypassrls password :'owner_pw';
create role urbelyx_app login password :'app_pw' nosuperuser nocreatedb nocreaterole;
alter database urbelyx owner to urbelyx_owner;
revoke all on database urbelyx from public;
grant connect on database urbelyx to urbelyx_app;
alter schema public owner to urbelyx_owner;
revoke create on schema public from public;
SQL
