#!/bin/sh
# Сторож: смотрит на платформу СНАРУЖИ, с другой машины, и зовёт человека, когда она перестала отвечать.
# На самом сервере платформы смысла не имеет: вместе с ним замолчит и сторож. Ничего не знает о жителях и сотрудниках, ключей платформы у него нет.
# Один запуск — одна проверка; запускает cron раз в минуту (README, «Сторож»).
#
#   WATCH_URL     адрес /health снаружи: https://<имя>/health (шлюз) или https://<имя>/api/health (панель)
#   WATCH_NOTIFY  программа, которая доставит сообщение; текст — первым параметром. Не задана — только печать
#   WATCH_STATE   папка с памятью сторожа (по умолчанию рядом, ./state)
#   WATCH_AFTER   после скольких неудач подряд звать (3)
#   WATCH_AGAIN   через сколько минут напоминать, пока не поднялось (30)
#   WATCH_DAILY   час проверочного сообщения «сторож жив» (8); пусто — не слать. Не пришло утром — сломан сам сторож
set -eu
url=${WATCH_URL:?укажите WATCH_URL}
after=${WATCH_AFTER:-3}; again=${WATCH_AGAIN:-30}; daily=${WATCH_DAILY-8}
state=${WATCH_STATE:-$(cd "$(dirname "$0")" && pwd)/state}
mkdir -p "$state"

# Два запуска сразу (прошлый ещё ждёт ответа) посчитали бы одну неудачу дважды. Замок от прерванного запуска снимается через 5 минут.
find "$state/lock" -maxdepth 0 -mmin +5 -exec rmdir {} \; 2>/dev/null || true
mkdir "$state/lock" 2>/dev/null || exit 0
trap 'rmdir "$state/lock"' EXIT

get() { cat "$state/$1" 2>/dev/null || echo "$2"; }
put() { printf '%s\n' "$2" > "$state/$1.new" && mv "$state/$1.new" "$state/$1"; }
# Не доставлено — вернёт отказ: тогда следующий запуск попробует снова.
say() {
  echo "$(date '+%Y-%m-%d %H:%M') $1"
  [ -z "${WATCH_NOTIFY:-}" ] || "$WATCH_NOTIFY" "$1"
}
minutes() { echo $((($(date +%s) - $1) / 60)); }

# Как оно сейчас: ok; no_db — ядро отвечает, а база нет; down — ответа нет или отвечает не ядро.
body=$(curl -s -m 10 "$url" 2>/dev/null) || body=
case "$body" in *'"status":"ok"'*) now=ok ;; *'"status":"degraded"'*) now=no_db ;; *) now=down ;; esac

if [ "$now" = ok ]; then
  if [ "$(get told '')" != '' ]; then
    say "Платформа снова работает. Не работала $(minutes "$(get since "$(date +%s)")") мин." && rm -f "$state/told" "$state/since" "$state/bad" || true
  else
    rm -f "$state/since" "$state/bad"
  fi
else
  bad=$(($(get bad 0) + 1)); put bad "$bad"
  [ -f "$state/since" ] || put since "$(date +%s)"
  told=$(get told '')
  if [ "$bad" -ge "$after" ] && { [ -z "$told" ] || [ "$(minutes "$told")" -ge "$again" ]; }; then
    if [ "$now" = no_db ]; then what="Ядро отвечает, а база нет: заявки не принимаются"; else what="Платформа не отвечает снаружи: сервер, интернет или сама программа"; fi
    say "$what. Уже $(minutes "$(get since 0)") мин." && put told "$(date +%s)" || true
  fi
fi

# Раз в день сторож говорит о себе.
if [ -n "$daily" ] && [ "$(date +%H | sed 's/^0//')" = "$daily" ] && [ "$(get daily '')" != "$(date +%F)" ]; then
  if [ "$now" = ok ]; then word="платформа отвечает"; else word="платформа НЕ отвечает"; fi
  say "Сторож работает, $word." && put daily "$(date +%F)" || true
fi
