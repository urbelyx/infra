# Общие части скриптов. Подключается через `. "$(dirname "$0")/lib.sh"`.
set -eu
DEPLOY_DIR=$(cd "$(dirname "$0")/.." && pwd)
cd "$DEPLOY_DIR"

dc() { docker compose --env-file .env -f compose.yaml "$@"; }

env_get() { sed -n "s/^$1=//p" .env | tail -1; }

# Заменить или добавить строку КЛЮЧ=значение в .env.
env_set() {
  if grep -q "^$1=" .env; then
    tmp=$(mktemp) && sed "s|^$1=.*|$1=$2|" .env > "$tmp" && cat "$tmp" > .env && rm -f "$tmp"
  else
    printf '%s=%s\n' "$1" "$2" >> .env
  fi
}

random_password() { od -An -N24 -tx1 /dev/urandom | tr -d ' \n'; }
# Ключ шифрования секретов второго шага входа (32 байта, hex). Создаётся один раз; потерять его — сбросить всем второй шаг.
ensure_two_factor_key() {
  [ -n "$(env_get TWO_FACTOR_KEY)" ] && return 0
  (umask 077; env_set TWO_FACTOR_KEY "$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')")
  echo "В .env создан ключ второго шага входа (TWO_FACTOR_KEY). Храните .env в копиях."
}

# Собрать образ из папки с кодом (Dockerfile в корне); печатает имя образа. Второй параметр — имя (server, agent).
build_image() {
  src=$1
  name=${2:-server}
  [ -f "$src/Dockerfile" ] || { echo "В $src нет Dockerfile" >&2; exit 1; }
  sha=$(git -C "$src" rev-parse --short=12 HEAD 2>/dev/null || date +%Y%m%d%H%M%S)
  if [ -n "$(git -C "$src" status --porcelain 2>/dev/null)" ]; then sha="$sha-local"; fi
  # BUILD_NETWORK=host — сборка через сеть сервера, если сеть Docker не тянет загрузки.
  docker build -q ${BUILD_NETWORK:+--network "$BUILD_NETWORK"} -t "urbelyx/$name:$sha" "$src" >&2
  echo "urbelyx/$name:$sha"
}

# Ждать ответа /health ядра до 60 секунд.
wait_health() {
  url="http://$(env_get SERVER_BIND | sed 's/^0\.0\.0\.0$/127.0.0.1/'):$(env_get SERVER_PORT)/health"
  i=0
  while [ $i -lt 30 ]; do
    if dc exec -T server wget -qO- http://127.0.0.1:3000/health >/dev/null 2>&1; then
      echo "Ядро отвечает ($url)"; return 0
    fi
    i=$((i + 1)); sleep 2
  done
  echo "Ядро не ответило за 60 секунд" >&2
  return 1
}

# Новую версию ставим только с зелёным отчётом проверки перед выпуском (chain/release.mjs) ровно об этом коммите.
#   release_gate <server|bot|agent|web> <образ>    RELEASE_REPORT=<report.json> — где отчёт.
# Возврат на образ, который уже стоял, отчёта не требует. Крайний случай — WITHOUT_RELEASE_CHECK="<причина>": причина останется в журнале.
# В отчёте обязаны быть все проверки списка (те же, что в chain/release.mjs): отчёт, сделанный до появления новой проверки, не годится.
RELEASE_STEPS="measure review-core review-bot review-panel review-app chain shift joint beta day day-webhook load restart restart-webhook outage core-down db-refuse db-silent silence stek stek-batch danger"
release_gate() {
  part=$1; tag=${2##*:}; journal="$DEPLOY_DIR/release-journal.txt"
  now=$(env_get "$(echo "$part" | tr a-z A-Z)_IMAGE")
  if [ "$now" = "$2" ] || grep -qF " $part $tag " "$journal" 2>/dev/null; then return 0; fi
  note() {
    { [ -z "$now" ] || grep -qF " $part ${now##*:} " "$journal" 2>/dev/null || echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $part ${now##*:} стоял прежде"
      echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $part $tag $1"; } >> "$journal"
  }
  if [ -n "${WITHOUT_RELEASE_CHECK:-}" ]; then
    echo "ВНИМАНИЕ: $part $tag ставится без проверки перед выпуском: $WITHOUT_RELEASE_CHECK" >&2
    note "без проверки: $WITHOUT_RELEASE_CHECK"; return 0
  fi
  report=${RELEASE_REPORT:-}
  [ -f "$report" ] || { echo "Нет отчёта проверки перед выпуском. Запустите chain/release.mjs и укажите RELEASE_REPORT=<report.json>" >&2; return 1; }
  grep -q '"result": "passed"' "$report" || { echo "Проверка перед выпуском не пройдена: $report" >&2; return 1; }
  grep -q "\"$part\": \"$tag\"" "$report" || { echo "Отчёт $report о другом коммите $part, а ставится $tag" >&2; return 1; }
  for step in $RELEASE_STEPS; do
    grep -q "\"code\": \"$step\"" "$report" || { echo "В отчёте $report нет проверки $step: он сделан до её появления. Запустите chain/release.mjs заново" >&2; return 1; }
  done
  note "проверено"
}
