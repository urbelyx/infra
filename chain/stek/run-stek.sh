#!/bin/sh
# Чтение звонков СТЭК остановилось при работающем агенте. DATABASE_URL — пустая база, CHAIN_SRC — папка с собранными server, web и agent.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
. "$here/../empty-base.sh"
node "$here/stek.mjs"
