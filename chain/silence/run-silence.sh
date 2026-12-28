#!/bin/sh
# Бот не слышит жителей: видит ли это диспетчер. DATABASE_URL — пустая база, CHAIN_SRC — папка с собранными server, bot и web.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
. "$here/../empty-base.sh"
node "$here/silence.mjs"
