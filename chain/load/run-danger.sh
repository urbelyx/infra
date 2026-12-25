#!/bin/sh
# Опасность посреди наплыва, поверх истории за два года: run-danger.sh <жителей> [webhook|polling].
# DATABASE_URL — суперпользователь ПУСТОЙ проверочной базы, CHAIN_SRC — папка с собранными server, bot и web.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
. "$here/../empty-base.sh"
export LOAD_N="${1:-1000}" LOAD_MODE="${2:-webhook}"
node "$here/danger.mjs"
