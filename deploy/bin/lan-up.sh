#!/bin/sh
# Вход в панель из локальной сети по имени (профиль lan).
#   bin/lan-up.sh [--import-ca <том Docker прежнего Caddy с tls internal>]
# Нужно в .env: LAN_BIND (адрес сервера в локальной сети), LAN_SITES (имена через запятую), LAN_DEFAULT_SNI (адрес сервера).
# Порты LAN_HTTP_PORT/LAN_HTTPS_PORT (по умолчанию 80/443) должны быть свободны: прежний вход сначала остановить.
# --import-ca переносит центр сертификации прежнего Caddy: устройства, которые ему доверяют, не увидят предупреждения.
. "$(dirname "$0")/lib.sh"

import=
if [ "${1:-}" = --import-ca ]; then import=${2:?укажите том}; fi
for k in LAN_BIND LAN_SITES LAN_DEFAULT_SNI; do
  [ -n "$(env_get "$k")" ] || { echo "В .env не задано $k" >&2; exit 1; }
done
[ -n "$(dc --profile web ps -q web 2>/dev/null)" ] || { echo "Панель не запущена — сначала bin/web-up.sh" >&2; exit 1; }

if [ -n "$import" ]; then
  vol="$(sed -n 's/^name: *//p' compose.yaml)_lan-data"
  docker volume inspect "$import" >/dev/null || { echo "Нет тома $import" >&2; exit 1; }
  docker volume create "$vol" >/dev/null
  docker run --rm -v "$import:/from:ro" -v "$vol:/to" caddy:2.10-alpine sh -ec \
    'if [ -d /to/caddy/pki ]; then echo "Центр сертификации уже есть — не перезаписываю"; else mkdir -p /to/caddy && cp -a /from/caddy/pki /to/caddy/; chown -R 0:0 /to/caddy; echo "Центр сертификации перенесён"; fi'
fi

dc --profile web --profile lan up -d --no-deps lan

bind=$(env_get LAN_BIND)
port=$(env_get LAN_HTTPS_PORT); port=${port:-443}
i=0
while [ $i -lt 15 ]; do
  if curl -fsk --noproxy '*' -o /dev/null "https://$bind:$port/" && curl -fsk --noproxy '*' -o /dev/null "https://$bind:$port/api/health"; then
    echo "Вход из локальной сети отвечает: https://$bind:$port"
    exit 0
  fi
  i=$((i + 1)); sleep 2
done
echo "Вход из локальной сети не ответил за 30 секунд" >&2
dc --profile web --profile lan logs --tail 30 lan >&2
exit 1
