#!/bin/sh
# Запуск или обновление веб-панели рядом с ядром.
#   bin/web-up.sh --build <папка с кодом web> | --image <образ>
# Панель — только оболочка: вся логика в ядре, /api/* передаётся ядру по сети compose (server:3000).
. "$(dirname "$0")/lib.sh"

case "${1:-}" in
  --build) image=$(build_image "${2:?укажите папку с кодом web}" web) ;;
  --image) image=${2:?укажите образ} ;;
  *) echo "Использование: bin/web-up.sh --build <папка web> | --image <образ>" >&2; exit 2 ;;
esac

[ -n "$(dc ps -q server 2>/dev/null)" ] || { echo "Ядро не запущено — сначала bin/install.sh" >&2; exit 1; }

brand_check
release_gate web "$image"
prev=$(env_get WEB_IMAGE)
env_set WEB_IMAGE "$image"
dc --profile web up -d --no-deps web

bind=$(env_get WEB_BIND); bind=${bind:-127.0.0.1}
[ "$bind" = 0.0.0.0 ] && bind=127.0.0.1
port=$(env_get WEB_PORT); port=${port:-8090}
i=0
while [ $i -lt 15 ]; do
  if curl -fs --noproxy '*' -o /dev/null "http://$bind:$port/" && curl -fs --noproxy '*' -o /dev/null "http://$bind:$port/api/health"; then
    echo "Панель отвечает: http://$bind:$port (образ $image)"
    brand_seen "http://$bind:$port"
    exit 0
  fi
  i=$((i + 1)); sleep 2
done

echo "Панель не ответила за 30 секунд" >&2
dc --profile web logs --tail 30 web >&2
if [ -n "$prev" ] && [ "$prev" != "urbelyx/web:none" ] && [ "$prev" != "$image" ]; then
  echo "Возвращаю прежний образ $prev" >&2
  env_set WEB_IMAGE "$prev"
  dc --profile web up -d --no-deps web
fi
exit 1
