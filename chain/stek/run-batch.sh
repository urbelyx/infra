#!/bin/sh
# Большая пачка звонков одного дома и тревога в другом. DATABASE_URL — пустая база, CHAIN_SRC — папка с собранным server.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
. "$here/../empty-base.sh"
node "$here/batch.mjs"
