#!/bin/sh
# База лежит: ядро говорит об этом кодом 503, а скрипты не принимают это за плохую версию и ничего не возвращают.
# Только для чистой машины (CI), после bin/install.sh: останавливает базу и поднимает её снова.
#   test/no-db.sh [образ другой версии ядра]   — с образом проверяется и bin/update.sh
. "$(dirname "$0")/../bin/lib.sh"
fail() { echo "$1" >&2; exit 1; }
before=$(mktemp); manifest=$(mktemp); log=$(mktemp)
cp .env "$before"
back() { dc start db >/dev/null 2>&1; cat "$before" > .env; dc up -d --no-deps server >/dev/null 2>&1; rm -f "$before" "$manifest" "$log"; }
trap back EXIT
export HEALTH_TRIES=5
started() { docker inspect -f '{{.State.StartedAt}}' "$(dc ps -q server)"; }

[ "$(core_state)" = ok ] || fail "ядро не готово, проверять нечего"
up=$(started)
dc stop db >/dev/null 2>&1
code=$(curl -s --noproxy '*' -o /dev/null -w '%{http_code}' "http://127.0.0.1:$(env_get SERVER_PORT)/health")
[ "$code" = 503 ] || fail "без базы /health отвечает $code, ждали 503"
if wait_health 2>/dev/null; then fail "ядро без базы принято за исправное"; fi
[ "$HEALTH" = no_db ] || fail "лежащая база принята за плохую версию ($HEALTH)"
[ "$(started)" = "$up" ] || fail "ядро без базы перезапустилось"

# Без базы ядро начинает отвечать не сразу: при запуске оно дважды до 15 секунд ищет её (server, src/main.ts).
HEALTH_TRIES=20
echo '{"version": "9.8.7", "versionCode": 987, "minimumBuild": 1, "sizeBytes": 1, "sha256": "'"$(printf 'a%.0s' $(seq 64))"'", "downloadUrl": "https://example.test/a.apk"}' > "$manifest"
if bin/app-version.sh --manifest-stdin < "$manifest" > "$log" 2>&1; then fail "app-version.sh не заметил, что базы нет"; fi
[ "$(env_get APP_ANDROID_LATEST_BUILD)" = 987 ] || { cat "$log" >&2; dc logs --tail 20 server >&2; fail "app-version.sh вернул прежние значения из-за лежащей базы"; }
dc start db >/dev/null 2>&1
HEALTH_TRIES=30 wait_health >/dev/null || fail "база вернулась, а ядро её не видит"

if [ -n "${1:-}" ]; then
  was=$(env_get SERVER_IMAGE)
  # База ложится сразу после замены контейнера ядра: миграции уже прошли.
  (old=$(dc ps -q server); while now=$(dc ps -q server); [ -z "$now" ] || [ "$now" = "$old" ]; do sleep 0.2; done; dc stop -t 1 db >/dev/null 2>&1) &
  if WITHOUT_RELEASE_CHECK="проверка без базы" bin/update.sh --image "$1" > "$log" 2>&1; then fail "update.sh не заметил, что базы нет"; fi
  wait
  [ "$(env_get SERVER_IMAGE)" = "$1" ] || { cat "$log" >&2; fail "update.sh откатил исправную версию на $was из-за лежащей базы"; }
fi
echo "Лежащая база: ядро отвечает 503, исправная версия не откатывается"
