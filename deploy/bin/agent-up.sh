#!/bin/sh
# Запуск или обновление агента подключений рядом с ядром.
#   bin/agent-up.sh --build <папка с кодом agent> | --image <образ>
# До запуска в папке AGENT_ETC (по умолчанию /opt/urbelyx-agent/etc) должны лежать настройки агента,
# файл запросов, пароль базы учётной системы и ключ ядра (bin/agent-key.sh). Их кладут на месте, не в git.
. "$(dirname "$0")/lib.sh"

case "${1:-}" in
  --build) image=$(build_image "${2:?укажите папку с кодом agent}" agent) ;;
  --image) image=${2:?укажите образ} ;;
  *) echo "Использование: bin/agent-up.sh --build <папка agent> | --image <образ>" >&2; exit 2 ;;
esac

etc=$(env_get AGENT_ETC)
etc=${etc:-/opt/urbelyx-agent/etc}
[ -f "$etc/agent.config.json" ] || { echo "В $etc нет agent.config.json — сначала положите туда настройки и ключи" >&2; exit 1; }
[ -n "$(dc ps -q server 2>/dev/null)" ] || { echo "Ядро не запущено — сначала bin/install.sh" >&2; exit 1; }

release_gate agent "$image"
env_set AGENT_IMAGE "$image"
env_set AGENT_ETC "$etc"
dc --profile agent up -d agent
sleep 5
dc --profile agent ps agent
dc --profile agent logs --tail 20 agent
