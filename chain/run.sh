#!/bin/sh
# Сквозная проверка заявки: житель (MAX) → диспетчер → начальник → работник → начальник → житель.
# Нужны: Node 22, PostgreSQL (DATABASE_URL — суперпользователь ПУСТОЙ проверочной базы), Java 17+ и Gradle.
# CHAIN_SRC — папка, где рядом лежат server, bot, web, android (с установленными npm-пакетами).
# CHAIN_ONLY=chain или shift — только цепочка или только контрольная смена (ей не нужны web, android, Java и Gradle).
# На сервере с настоящими данными не запускать.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
: "${DATABASE_URL:?нужен DATABASE_URL пустой проверочной базы}"
export CHAIN_SRC="${CHAIN_SRC:-$(cd "$here/../.." && pwd)}"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export PHOTOS_DIR="$work/photos"
mkdir -p "$PHOTOS_DIR"

(cd "$CHAIN_SRC/server" && npm run -s build)
(cd "$CHAIN_SRC/bot" && npm run -s build)
only="${CHAIN_ONLY:-}"
[ "$only" = shift ] || (cd "$CHAIN_SRC/web" && npx vite build --logLevel warn)

role=urbelyx_chain
psql "$DATABASE_URL" -qc "do \$\$ begin create role $role login password 'chain-only-not-secret'; exception when duplicate_object then null; end \$\$"
(cd "$CHAIN_SRC/server" && APP_DB_ROLE=$role node dist/db/migrate-cli.js)
export APP_DATABASE_URL=$(node -e "const u=new URL(process.env.DATABASE_URL);u.username='$role';u.password='chain-only-not-secret';console.log(u.href)")

# Сетевой слой приложения — обычный Kotlin без Android SDK: собираем его как JVM-проект и запускаем живой тест.
export CHAIN_APP="${CHAIN_APP:-gradle -q --console=plain -I '$here/review/mirror.gradle' --project-cache-dir '$work/gradle' -p '$here/app-jvm' test --tests '*CoreChainLiveTest' -PandroidDir='$CHAIN_SRC/android/android' --rerun-tasks}"
[ "$only" = shift ] || node "$here/chain.mjs"
[ "$only" = chain ] || node "$here/shift.mjs"
