# Общая подготовка проверок: пустая база, учётка программы без прав владельца, временная папка для фото. Подключается точкой.
: "${DATABASE_URL:?нужен DATABASE_URL пустой проверочной базы}" "${CHAIN_SRC:?нужен CHAIN_SRC}"
busy=$(psql "$DATABASE_URL" -XAtc "select count(*) from pg_tables where schemaname not in ('pg_catalog','information_schema')")
[ "$busy" = 0 ] || { echo "База не пустая ($busy таблиц): проверка идёт только на пустой" >&2; exit 2; }
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export PHOTOS_DIR="$work"
role=urbelyx_chain
psql "$DATABASE_URL" -qc "do \$\$ begin create role $role login password 'chain-only-not-secret'; exception when duplicate_object then null; end \$\$"
(cd "$CHAIN_SRC/server" && APP_DB_ROLE=$role node dist/db/migrate-cli.js)
export APP_DATABASE_URL=$(node -e "const u=new URL(process.env.DATABASE_URL);u.username='$role';u.password='chain-only-not-secret';console.log(u.href)")
