#!/bin/sh
# Ядро останавливается само, пока бот ждёт сообщений (он ждёт их всегда). Иначе каждое обновление убивало бы ядро посреди работы (код 137).
# Только для чистой машины (CI), после smoke.sh: выдаёт проверочный ключ бота и перезапускает ядро.
. "$(dirname "$0")/../bin/lib.sh"
org=$(bin/org.sh list 2>/dev/null | head -1 | cut -d' ' -f1)
key=$(bin/agent-key.sh issue "$org" "Проверка остановки" messenger 2>/dev/null | tail -1)
[ -n "$key" ] || { echo "Ключ бота не выдан" >&2; exit 1; }
answer=$(mktemp)
curl -s --noproxy '*' -o "$answer" -w '%{http_code}' "http://127.0.0.1:$(env_get SERVER_PORT)/channel/outbox?wait=25" -H "authorization: Bearer $key" > "$answer.code" &
waiting=$!
sleep 3
kill -0 "$waiting" 2>/dev/null || { echo "Бот не ждёт, проверять нечего: $(cat "$answer.code" "$answer")" >&2; exit 1; }
id=$(dc ps -q server)
from=$(date +%s)
dc stop server >/dev/null 2>&1
took=$(($(date +%s) - from))
code=$(docker inspect -f '{{.State.ExitCode}}' "$id")
wait "$waiting" || true
[ "$code" = 0 ] || { echo "Ядро остановилось с кодом $code за $took с" >&2; dc logs --tail 10 server >&2; exit 1; }
[ "$(cat "$answer.code")" = 200 ] || { echo "Бот не получил ответа при остановке: $(cat "$answer.code")" >&2; exit 1; }
rm -f "$answer" "$answer.code"
dc up -d --no-deps server >/dev/null 2>&1
wait_health >/dev/null
echo "Ядро остановилось само за $took с, пока бот ждал сообщений"
