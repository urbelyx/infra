#!/bin/sh
# Обновление ядра: копия базы → новый образ → миграции → запуск → проверка.
# Не прошла проверка — возврат на прошлый образ (миграции только «добавляющие», прошлая версия с ними работает).
# Ставится версия, которая не знает об очереди сообщений, — неразобранные выписываются в файл для диспетчера (bin/queue-lib.sh).
# Нужен зелёный отчёт проверки перед выпуском: RELEASE_REPORT=<report.json> (README, «Проверка перед выпуском»).
#   bin/update.sh --build <папка server> | --image <образ>
. "$(dirname "$0")/lib.sh"
. "$DEPLOY_DIR/bin/backup-lib.sh"
. "$DEPLOY_DIR/bin/queue-lib.sh"

case "${1:-}" in
  --build) image=$(build_image "${2:?укажите папку с кодом server}") ;;
  --image) image=${2:?укажите образ} ;;
  *) echo "Использование: bin/update.sh --build <папка server> | --image <образ>" >&2; exit 2 ;;
esac

release_gate server "$image"
previous=$(env_get SERVER_IMAGE)
ensure_two_factor_key
"$DEPLOY_DIR/bin/backup.sh" update
leave_queue "$image" || fail "неразобранные сообщения не выписаны, версия не менялась"
env_set SERVER_IMAGE "$image"
env_set APP_VERSION "${image##*:}"
if dc up -d && wait_health; then
  echo "Обновлено: $previous → $image"
  exit 0
fi
# Прежней версии лежащая база не поможет, а возврат спрятал бы настоящую причину.
if [ "${HEALTH:-}" = no_db ]; then
  echo "Новая версия $image стоит и ждёт базу: возвращать прежнюю незачем. Поднимите базу и проверьте: bin/status.sh" >&2
  exit 1
fi
echo "Новая версия не поднялась — возвращаю $previous" >&2
dc logs --tail 30 migrate server >&2 || true
leave_queue "$previous" || leave_without_list
env_set SERVER_IMAGE "$previous"
env_set APP_VERSION "${previous##*:}"
dc up -d server
wait_health || true
exit 1
