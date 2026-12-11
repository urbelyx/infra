#!/bin/sh
# Ключ агента подключений: bin/agent-key.sh issue <номер организации> <название>
#                          bin/agent-key.sh revoke <номер организации> <номер ключа>
# Ключ печатается один раз — сразу положите его в настройки агента.
. "$(dirname "$0")/lib.sh"
dc run --rm --no-deps -T server node dist/cli/agent-key.js "$@"
