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
