#!/bin/sh
# Организации: bin/org.sh create --name <название> --admin-name <имя> --admin-login <логин> [--service <служба>]
#              bin/org.sh list
# Временный пароль администратора печатается один раз.
. "$(dirname "$0")/lib.sh"
dc run --rm --no-deps -T server node dist/cli/org.js "$@"
