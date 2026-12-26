#!/bin/sh
# Сценарии первой беты (beta.mjs): передача ремонта из Аварийной в ЖЭУ и ограничения доступа по ролям.
# DATABASE_URL — пустая база, CHAIN_SRC — папка с собранным server.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
. "$here/empty-base.sh"
node "$here/beta.mjs"
