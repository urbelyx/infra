#!/bin/sh
# DATABASE_URL — суперпользователь ПУСТОЙ проверочной базы, CHAIN_SRC — папка, где лежат собранные server и bot.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
. "$here/../empty-base.sh"
node "$here/coredown.mjs"
