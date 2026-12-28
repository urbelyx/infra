#!/bin/sh
# Совместная проверка правил из разных частей (joint.mjs). DATABASE_URL — пустая база, CHAIN_SRC — папка с собранными server, bot и web.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
. "$here/empty-base.sh"
node "$here/joint.mjs"
