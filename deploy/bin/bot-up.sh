#!/bin/sh
# Запуск или обновление бота MAX (профиль bot).
#   bin/bot-up.sh --build <папка с кодом bot> | --image <образ>
# Нужно в .env (права только владельцу): MAX_BOT_TOKEN, BOT_CORE_KEY (bin/agent-key.sh issue <орг> "Бот MAX" messenger).
# BOT_MODE=polling — бот сам опрашивает MAX: подписки на вебхук в MAX быть не должно, иначе MAX не отдаёт обновления опросом.
# BOT_MODE=webhook — ещё MAX_WEBHOOK_URL и MAX_WEBHOOK_SECRET: подписку бот ставит сам.
. "$(dirname "$0")/lib.sh"

case "${1:-}" in
  --build) image=$(build_image "${2:?укажите папку с кодом bot}" bot) ;;
  --image) image=${2:?укажите образ} ;;
  *) echo "Использование: bin/bot-up.sh --build <папка bot> | --image <образ>" >&2; exit 2 ;;
esac

for k in MAX_BOT_TOKEN BOT_CORE_KEY; do
  [ -n "$(env_get "$k")" ] || { echo "В .env не задано $k" >&2; exit 1; }
done
[ -n "$(dc ps -q server 2>/dev/null)" ] || { echo "Ядро не запущено — сначала bin/install.sh" >&2; exit 1; }

release_gate bot "$image"
prev=$(env_get BOT_IMAGE)
env_set BOT_IMAGE "$image"
dc --profile bot up -d --no-deps bot

# Бот не слушает порт в режиме опроса: проверяем, что контейнер не перезапускается и написал о старте.
sleep 8
if [ -n "$(dc --profile bot ps --status running -q bot)" ] && [ "$(docker inspect -f '{{.RestartCount}}' "$(dc --profile bot ps -q bot)")" = 0 ]; then
  echo "Бот запущен (образ $image)"
  dc --profile bot logs --tail 5 bot
  exit 0
fi

echo "Бот не запустился" >&2
dc --profile bot logs --tail 30 bot >&2
if [ -n "$prev" ] && [ "$prev" != "urbelyx/bot:none" ] && [ "$prev" != "$image" ]; then
  echo "Возвращаю прежний образ $prev" >&2
  env_set BOT_IMAGE "$prev"
  dc --profile bot up -d --no-deps bot
fi
exit 1
