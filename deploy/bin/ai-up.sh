#!/bin/sh
# Запуск или обновление помощника ИИ (профиль ai).
#   bin/ai-up.sh --build <папка с кодом ai> | --image <образ>
# Нужно в .env (права только владельцу): AI_CORE_KEY (bin/agent-key.sh issue <орг> "Помощник" assistant), AI_URL, AI_KEY, AI_MODEL.
# Помощник работает, только когда у организации включена галочка residentAi; без помощника бот отвечает по правилам.
. "$(dirname "$0")/lib.sh"

case "${1:-}" in
  --build) image=$(build_image "${2:?укажите папку с кодом ai}" ai) ;;
  --image) image=${2:?укажите образ} ;;
  *) echo "Использование: bin/ai-up.sh --build <папка ai> | --image <образ>" >&2; exit 2 ;;
esac

for k in AI_CORE_KEY AI_URL AI_KEY AI_MODEL; do
  [ -n "$(env_get "$k")" ] || { echo "В .env не задано $k" >&2; exit 1; }
done
[ -n "$(dc ps -q server 2>/dev/null)" ] || { echo "Ядро не запущено — сначала bin/install.sh" >&2; exit 1; }

prev=$(env_get AI_IMAGE)
env_set AI_IMAGE "$image"
dc --profile ai up -d --no-deps ai

# Помощник не слушает порт: проверяем, что контейнер не перезапускается и написал о старте.
sleep 8
if [ -n "$(dc --profile ai ps --status running -q ai)" ] && [ "$(docker inspect -f '{{.RestartCount}}' "$(dc --profile ai ps -q ai)")" = 0 ]; then
  echo "Помощник запущен (образ $image)"
  dc --profile ai logs --tail 5 ai
  exit 0
fi

echo "Помощник не запустился" >&2
dc --profile ai logs --tail 30 ai >&2
if [ -n "$prev" ] && [ "$prev" != "urbelyx/ai:none" ] && [ "$prev" != "$image" ]; then
  echo "Возвращаю прежний образ $prev" >&2
  env_set AI_IMAGE "$prev"
  dc --profile ai up -d --no-deps ai
fi
exit 1
