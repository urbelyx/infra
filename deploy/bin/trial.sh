#!/bin/sh
# Прогон рабочего дня в отдельном тестовом экземпляре (deploy/trial). Действующую установку не меняет.
#   bin/trial.sh check                  — только чтение: хватает ли сейчас запаса
#   bin/trial.sh run <образ прогона>    — запустить, следить за сервером, забрать отчёты и убрать за собой
#   bin/trial.sh stop | remove          — остановить сейчас | удалить всё, что оставил прогон
# Пределы (можно задать окружением): сколько должно оставаться у остальных программ сервера.
set -eu
here=$(cd "$(dirname "$0")/../trial" && pwd)
PROJECT=urbelyx-trial
START_MEM_MB=${START_MEM_MB:-2300}   # свободной памяти до начала: пределы прогона 1280 МБ и запас
START_LOAD=${START_LOAD:-1}           # средняя нагрузка до начала
MIN_MEM_MB=${MIN_MEM_MB:-800}        # меньше — стоп
MIN_DISK_GB=${MIN_DISK_GB:-15}
MAX_SWAP_MB=${MAX_SWAP_MB:-200}      # на сколько может вырасти подкачка
MAX_IOWAIT=${MAX_IOWAIT:-25}         # процентов времени процессора в ожидании диска, 30 секунд подряд
MAX_LOAD=${MAX_LOAD:-$(( $(nproc) + 1 ))}  # средняя нагрузка за минуту
MAX_MINUTES=${MAX_MINUTES:-45}
WATCH_URL=${WATCH_URL-http://127.0.0.1:3100/health}  # действующее ядро; пусто — не следить
REPORTS=${REPORTS:-$PWD/trial-reports}

dt() { TRIAL_IMAGE=${TRIAL_IMAGE:-none} docker compose -p "$PROJECT" -f "$here/compose.yaml" "$@"; }
mem() { awk '/^MemAvailable:/ {print int($2/1024)}' /proc/meminfo; }
swap() { awk '/^SwapTotal:/ {t=$2} /^SwapFree:/ {f=$2} END {print int((t-f)/1024)}' /proc/meminfo; }
disk() { df -Pk "$(docker info -f '{{.DockerRootDir}}')" | awk 'NR==2 {print int($4/1048576)}'; }
load() { cut -d' ' -f1 /proc/loadavg | cut -d. -f1; }
ticks() { awk '/^cpu / {t=0; for (i=2;i<=9;i++) t+=$i; print t, $6}' /proc/stat; }
alive() { [ -z "$WATCH_URL" ] || curl -fs --noproxy '*' -m 3 -o /dev/null "$WATCH_URL"; }
# Все чужие контейнеры: номер, время запуска, число перезапусков. До и после прогона должно совпасть.
others() { docker ps -q --no-trunc | while read -r c; do docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}} {{.Id}} {{.State.StartedAt}} {{.RestartCount}}' "$c"; done | grep -v "^$PROJECT " | sort || true; }
left() { for k in container volume network; do docker $k ls -q $([ $k = container ] && echo -a) --filter "label=com.docker.compose.project=$PROJECT"; done; }

check() {
  bad=0
  say() { [ "$2" = 1 ] && echo "ок: $1" || { echo "НЕЛЬЗЯ: $1"; bad=1; }; }
  m=$(mem); d=$(disk); l=$(load)
  say "свободной памяти $m МБ, нужно от $START_MEM_MB" "$([ "$m" -ge "$START_MEM_MB" ] && echo 1)"
  say "свободно на диске $d ГБ, нужно от $((MIN_DISK_GB + 5))" "$([ "$d" -ge $((MIN_DISK_GB + 5)) ] && echo 1)"
  say "нагрузка $l, предел $START_LOAD" "$([ "$l" -le "$START_LOAD" ] && echo 1)"
  say "действующее ядро отвечает (${WATCH_URL:-не проверяется})" "$(alive && echo 1)"
  say "прежнего прогона не осталось" "$([ -z "$(left)" ] && echo 1)"
  return $bad
}

# Память и процессор прогона в эту секунду: для отчёта о том, сколько он занимал на самом деле.
usage() { docker stats --no-stream --format '{{.Name}} {{.MemUsage}} {{.CPUPerc}}' $(dt ps -q 2>/dev/null) 2>/dev/null >> "$REPORTS/usage.txt" || true; }
peak() { awk '{u=$2; m=u+0; if (u ~ /GiB/) m*=1024; if (m>max[$1]) max[$1]=m; c=$(NF)+0; if (c>cpu[$1]) cpu[$1]=c} END {for (n in max) printf "Занимал %s: память до %d МБ, процессор до %d%% одного потока\n", n, max[n], cpu[n]}' "$REPORTS/usage.txt"; }

# Причина остановки или пусто. Кратковременные всплески диска и нагрузки прощаются, нехватка памяти и места — нет.
trouble() {
  m=$(mem); [ "$m" -ge "$MIN_MEM_MB" ] || { echo "свободной памяти $m МБ"; return; }
  d=$(disk); [ "$d" -ge "$MIN_DISK_GB" ] || { echo "свободно на диске $d ГБ"; return; }
  s=$(( $(swap) - swap0 )); [ "$s" -le "$MAX_SWAP_MB" ] || { echo "подкачка выросла на $s МБ"; return; }
  [ "$slow" -lt 6 ] || { echo "ожидание диска больше $MAX_IOWAIT% полминуты"; return; }
  [ "$busy" -lt 6 ] || { echo "нагрузка выше $MAX_LOAD полминуты"; return; }
  [ "$silent" -lt 2 ] || { echo "действующее ядро не отвечает"; return; }
  [ $(( $(date +%s) - started )) -le $((MAX_MINUTES * 60)) ] || echo "прогон идёт дольше $MAX_MINUTES минут"
}

remove() {
  dt down -v --remove-orphans --timeout 5 >/dev/null 2>&1 || true
  if [ "${KEEP_IMAGES:-}" != 1 ]; then docker image ls --format '{{.Repository}}:{{.Tag}}' | grep -E '^urbelyx/trial(-db)?:' | xargs -r docker image rm >/dev/null; fi
  [ -z "$(left)" ] || { echo "Осталось после прогона:"; left; return 1; }
  echo "Убрано: контейнеры, база, фото, сеть прогона. Общий кэш и чужие тома не тронуты."
}

run() {
  TRIAL_IMAGE=${1:?укажите образ прогона}
  export TRIAL_IMAGE
  docker image inspect "$TRIAL_IMAGE" >/dev/null 2>&1 || { echo "Образа $TRIAL_IMAGE здесь нет: docker load -i <файл из trial-build.sh>" >&2; exit 2; }
  check || { echo "Прогон не начат" >&2; exit 3; }
  mkdir -p "$REPORTS"; : > "$REPORTS/usage.txt"
  others > "$REPORTS/others-before.txt"
  swap0=$(swap); started=$(date +%s); slow=0; busy=0; silent=0; why=; minmem=$(mem)
  trap 'dt kill >/dev/null 2>&1 || true; remove; exit 130' INT TERM HUP
  dt up -d --no-build --pull never
  runner=$(dt ps -aq runner)
  set -- $(ticks); t0=$1; w0=$2
  while [ "$(docker inspect -f '{{.State.Running}}' "$runner")" = true ]; do
    sleep 5
    set -- $(ticks); wait_pct=$(( ($2 - w0) * 100 / ($1 - t0 + 1) )); t0=$1; w0=$2
    [ "$wait_pct" -gt "$MAX_IOWAIT" ] && slow=$((slow + 1)) || slow=0
    [ "$(load)" -ge "$MAX_LOAD" ] && busy=$((busy + 1)) || busy=0
    alive && silent=0 || silent=$((silent + 1))
    m=$(mem); [ "$m" -lt "$minmem" ] && minmem=$m
    usage
    why=$(trouble)
    [ -z "$why" ] || { dt kill >/dev/null 2>&1; break; }
  done
  docker cp "$runner:/reports/." "$REPORTS/" >/dev/null 2>&1 || true
  docker logs "$runner" > "$REPORTS/run.log" 2>&1 || true
  code=$(docker inspect -f '{{.State.ExitCode}}' "$runner")
  remove || code=1
  others > "$REPORTS/others-after.txt"
  if cmp -s "$REPORTS/others-before.txt" "$REPORTS/others-after.txt"; then echo "Остальные контейнеры не перезапускались и не менялись"; else echo "ВНИМАНИЕ: остальные контейнеры изменились"; diff "$REPORTS/others-before.txt" "$REPORTS/others-after.txt" || true; code=1; fi
  echo "Меньше всего свободной памяти за прогон: $minmem МБ"
  peak
  [ -z "$why" ] || { echo "Прогон остановлен сам: $why"; code=4; }
  grep -E '^(ок|НЕ ПРОШЛО)' "$REPORTS/run.log" || true
  echo "Отчёты: $REPORTS"
  exit "$code"
}

case "${1:-}" in
  check) check ;;
  run) shift; run "$@" ;;
  stop) dt kill ;;
  remove) remove ;;
  *) echo "Использование: bin/trial.sh check | run <образ прогона> | stop | remove" >&2; exit 2 ;;
esac
