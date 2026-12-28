#!/bin/sh
# Полный рабочий день на выдуманных данных: run-day.sh [polling|webhook]. Только в облаке или в отдельном тестовом экземпляре.
# DATABASE_URL — суперпользователь ПУСТОЙ проверочной базы, CHAIN_SRC — папка, где лежат собранные server и bot.
# DAY_REPORT=<путь без расширения> — записать отчёт в .md и .json.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
. "$here/../empty-base.sh"
export DAY_MODE="${1:-polling}"
node "$here/day.mjs"
