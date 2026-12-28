#!/bin/sh
# Место чтения MAX переживает новый контейнер бота: том bot-state доступен учётке бота, хотя остальное только для чтения.
#   test/bot-state.sh <папка с кодом bot>    Самого бота не запускает и к MAX не обращается.
. "$(dirname "$0")/../bin/lib.sh"
BOT_IMAGE=$(build_image "${1:?укажите папку с кодом bot}" bot)
export BOT_IMAGE
inside() { dc --profile bot run --rm --no-deps -T --entrypoint sh bot -c "$1"; }
inside 'echo kept > "$BOT_STATE_DIR/check"'
[ "$(inside 'cat "$BOT_STATE_DIR/check" && rm "$BOT_STATE_DIR/check"')" = kept ] || { echo "Место чтения MAX не пережило новый контейнер бота" >&2; exit 1; }
echo "Место чтения MAX переживает новый контейнер бота"
