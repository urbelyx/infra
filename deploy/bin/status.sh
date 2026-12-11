#!/bin/sh
# Что запущено и отвечает ли ядро.
. "$(dirname "$0")/lib.sh"
dc ps
echo "Образ: $(env_get SERVER_IMAGE)"
wait_health
