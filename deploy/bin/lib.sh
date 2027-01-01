# Общие части скриптов. Подключается через `. "$(dirname "$0")/lib.sh"`.
set -eu
DEPLOY_DIR=$(cd "$(dirname "$0")/.." && pwd)
cd "$DEPLOY_DIR"

dc() { docker compose --env-file .env -f compose.yaml "$@"; }

env_get() { sed -n "s/^$1=//p" .env | tail -1; }

# Заменить или добавить строку КЛЮЧ=значение в .env.
env_set() {
  if grep -q "^$1=" .env; then
    # Знаки \, & и | в значении для sed особые: без экранирования они испортили бы строку.
    value=$(printf '%s' "$2" | sed 's/[\&|]/\\&/g')
    tmp=$(mktemp) && sed "s|^$1=.*|$1=$value|" .env > "$tmp" && cat "$tmp" > .env && rm -f "$tmp"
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

# Что с ядром: ok — работает вместе с базой; no_db — запущено, но базы не видит; down — не отвечает.
# С договора 0.70.0 ядро без базы отвечает кодом 503, прежние версии — кодом 200 и словом degraded. Понимаем оба.
core_state() {
  said=$(dc exec -T server wget -qO- http://127.0.0.1:3000/health 2>&1) || true
  case "$said" in *'"status":"ok"'*) echo ok ;; *'"degraded"'* | *' 503 '*) echo no_db ;; *) echo down ;; esac
}
db_works() { dc exec -T db pg_isready -q -U postgres -d urbelyx >/dev/null 2>&1; }

# Ждать, пока ядро заработает, до 60 секунд. Итог — в HEALTH: ok, down (виновата сама версия) или no_db (лежит база, версия ни при чём).
wait_health() {
  url="http://$(env_get SERVER_BIND | sed 's/^0\.0\.0\.0$/127.0.0.1/'):$(env_get SERVER_PORT)/health"
  i=0
  while [ $i -lt "${HEALTH_TRIES:-30}" ]; do
    HEALTH=$(core_state)
    if [ "$HEALTH" = ok ]; then echo "Ядро отвечает ($url)"; return 0; fi
    i=$((i + 1)); sleep 2
  done
  if [ "$HEALTH" = no_db ] && ! db_works; then
    echo "Ядро запущено, но не работает база. Смотрите: docker compose logs db" >&2
    return 1
  fi
  [ "$HEALTH" = down ] && echo "Ядро не ответило за 60 секунд" >&2 || echo "База работает, а ядро её не видит" >&2
  HEALTH=down
  return 1
}

# Дошёл ли запрос до ядра по этому адресу. Ответ ядра без базы тоже годится: панель и вход здесь ни при чём, возвращать их не нужно.
reaches_core() { curl -sk --noproxy '*' -m 8 "$1" | grep -q '"status"'; }

# Название и рисунки для людей (BRAND_NAME, BRAND_DIR). Проверка до запуска: при ошибке остаётся прежняя панель.
BRAND_FILES="logo-dark.svg logo-light.svg mark-dark.svg favicon.svg icon.png"
brand_check() {
  name=$(env_get BRAND_NAME); dir=$(env_get BRAND_DIR)
  [ -n "$name$dir" ] || return 0
  [ -n "$name" ] && [ -n "$dir" ] || { echo "BRAND_NAME и BRAND_DIR задаются в .env вместе" >&2; return 1; }
  # Те же знаки, что разрешает ядро (src/brand.ts).
  rest=$(printf %s "$name" | LC_ALL=C tr -d 'A-Za-z0-9 .\200-\377-')
  case "$name" in *«* | *»*) rest=« ;; esac
  [ -z "$rest" ] || { echo "BRAND_NAME: только буквы, цифры, пробел, точка и дефис, без кавычек" >&2; return 1; }
  case "$dir" in ./* | /*) ;; *) echo "BRAND_DIR начинается с ./ или с /" >&2; return 1 ;; esac
  for f in $BRAND_FILES; do [ -s "$dir/$f" ] || { echo "Нет рисунка $dir/$f" >&2; return 1; }; done
  # Панель работает учёткой без прав: рисунки должны читаться всем.
  [ -z "$(find "$dir/" \( ! -perm -o=r -o -type d ! -perm -o=x \))" ] || { echo "Рисунки закрыты от панели: chmod -R a+rX $dir" >&2; return 1; }
}
# Что люди видят на самом деле. Только предупреждает: прежние образы этой настройки не знают, а вернуться на них можно всегда.
brand_seen() {
  name=$(env_get BRAND_NAME); dir=$(env_get BRAND_DIR)
  [ -n "$name" ] || return 0
  curl -fs --noproxy '*' "$1/" | grep -qF "<title>$name</title>" || echo "ВНИМАНИЕ: во вкладке панели не «$name» (прежний образ панели?)" >&2
  curl -fs --noproxy '*' "$1/brand/logo-dark.svg" | cmp -s - "$dir/logo-dark.svg" || echo "ВНИМАНИЕ: логотип в панели не из $dir" >&2
  core=$(dc exec -T server node -e 'import("/app/dist/brand.js").then((m) => console.log(m.brandName()))' 2>/dev/null) || core=
  if [ "$core" = "$name" ]; then echo "Название: $name"; return 0; fi
  if [ -z "$core" ]; then echo "ВНИМАНИЕ: этот образ ядра название из .env не знает, в его сообщениях оно прежнее" >&2; return 0; fi
  echo "ВНИМАНИЕ: в сообщениях ядра ещё «$core». Перезапустите ядро: bin/update.sh --image $(env_get SERVER_IMAGE)" >&2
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
