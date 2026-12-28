#!/bin/sh
# Название и рисунки берутся из .env, а ошибка в них не роняет работающую панель.
# Только для чистой машины (CI), после bin/web-up.sh.
. "$(dirname "$0")/../bin/lib.sh"
image=$(env_get WEB_IMAGE)
page=http://127.0.0.1:$(env_get WEB_PORT)
try() { env_set BRAND_NAME "$1"; env_set BRAND_DIR "$2"; bin/web-up.sh --image "$image"; }
title() { curl -fs "$page/" | sed -n 's|.*<title>\(.*\)</title>.*|\1|p'; }
bad() { if try "$1" "$2" >/dev/null 2>&1; then echo "Поставилось: $3" >&2; exit 1; fi; [ "$(title)" = Urbelyx ] || { echo "Панель изменилась: $3" >&2; exit 1; }; }

part=$(mktemp -d); trap 'rm -rf "$part"' EXIT
cp brand/yadro/*.svg "$part/"
chmod 755 "$part"
bad Ядро "" "название без рисунков"
bad "" ./brand/yadro "рисунки без названия"
bad Ядро ./brand/net "папки нет"
bad Ядро "$part" "не все рисунки"
bad 'Ядро<b>' ./brand/yadro "лишние знаки в названии"
cp brand/yadro/icon.png "$part/"; chmod 600 "$part/icon.png"
bad Ядро "$part" "рисунок закрыт от панели"

said=$(try Ядро ./brand/yadro 2>&1) || { echo "$said" >&2; exit 1; }
[ "$(title)" = Ядро ] || { echo "Во вкладке «$(title)», ждали «Ядро»" >&2; exit 1; }
for f in $BRAND_FILES; do curl -fs "$page/brand/$f" | cmp - "brand/yadro/$f"; done
# Ядро запущено раньше настройки: скрипт обязан об этом сказать, а после перезапуска ядра замолчать.
echo "$said" | grep -q 'Перезапустите ядро' || { echo "Нет предупреждения о старом названии в ядре: $said" >&2; exit 1; }
dc up -d server >/dev/null 2>&1 && wait_health >/dev/null
try Ядро ./brand/yadro 2>&1 | grep -qx 'Название: Ядро' || { echo "Ядро не взяло название из .env" >&2; exit 1; }

try "" "" >/dev/null 2>&1
[ "$(title)" = Urbelyx ] || { echo "Без настройки во вкладке «$(title)», ждали Urbelyx" >&2; exit 1; }
dc up -d server >/dev/null 2>&1 && wait_health >/dev/null
echo "Название и рисунки берутся из .env, без них Urbelyx"
