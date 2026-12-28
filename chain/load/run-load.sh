#!/bin/sh
# Нагрузка на выдуманных данных: run-load.sh <жителей> [polling|webhook]. Только в облаке или в отдельном тестовом экземпляре.
# DATABASE_URL — суперпользователь ПУСТОЙ проверочной базы, CHAIN_SRC — папка, где лежат собранные server и bot.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
. "$here/../empty-base.sh"
export LOAD_N="${1:-50}" LOAD_MODE="${2:-polling}"
node "$here/crowd.mjs"
