#!/bin/sh
# Первая установка новой платформы.
#   bin/install.sh --build <папка с кодом server>   — собрать образ ядра на месте
#   bin/install.sh --image <образ>                   — взять готовый образ
# Создаёт .env со случайными паролями (если его нет), проверяет, что порт свободен, поднимает базу, миграции и ядро.
. "$(dirname "$0")/lib.sh"

case "${1:-}" in
  --build) image=$(build_image "${2:?укажите папку с кодом server}") ;;
  --image) image=${2:?укажите образ} ;;
  *) echo "Использование: bin/install.sh --build <папка server> | --image <образ>" >&2; exit 2 ;;
esac

if [ ! -f .env ]; then
  umask 077
  cp .env.example .env
  env_set POSTGRES_PASSWORD "$(random_password)"
  env_set OWNER_DB_PASSWORD "$(random_password)"
  env_set APP_DB_PASSWORD "$(random_password)"
  echo "Создан .env со случайными паролями (доступ только у владельца файла). Пароли не показываются."
fi
chmod 600 .env
ensure_two_factor_key
env_set SERVER_IMAGE "$image"
env_set APP_VERSION "${image##*:}"

port=$(env_get SERVER_PORT)
if [ -z "$(dc ps -q server 2>/dev/null)" ] && command -v ss >/dev/null && ss -ltn | grep -q ":$port "; then
  echo "Порт $port уже занят другой программой. Укажите свободный SERVER_PORT в .env и запустите снова." >&2
  exit 1
fi

dc up -d
dc logs migrate | tail -5
wait_health
dc ps
