#!/bin/sh
# Каждое рабочее место за входом из локальной сети ядро видит под своим адресом, а назваться чужим адресом нельзя.
#   test/lan-address.sh <образ панели> <образ ядра>
# Вместо ядра — его же библиотека с тем же TRUST_PROXY: отвечает, какой адрес увидела. Своя сеть и контейнеры, установка не задевается.
set -eu
web=${1:?укажите образ панели}; core=${2:?укажите образ ядра}
dir=$(cd "$(dirname "$0")/.." && pwd); net=urbelyx-lan-check
trust=$(sed -n 's/.*TRUST_PROXY: ${TRUST_PROXY:-\(.*\)}$/\1/p' "$dir/compose.yaml")
lan=$(sed -n 's/.*LAN_PROXY: ${LAN_PROXY:-\(.*\)}$/\1/p' "$dir/compose.yaml")
[ -n "$trust" ] && [ -n "$lan" ] || { echo "В compose.yaml нет TRUST_PROXY или LAN_PROXY" >&2; exit 1; }
clean() { docker rm -f lc-core lc-web lc-lan >/dev/null 2>&1 || true; docker network rm $net $net-office >/dev/null 2>&1 || true; }
trap clean EXIT; clean
# Рабочие места — в «офисной» сети 192.168, как в ИРКЦ; серверная часть — в сети Docker.
docker network create --subnet 172.31.250.0/24 $net >/dev/null
docker network create --subnet 192.168.250.0/24 $net-office >/dev/null
docker run -d --name lc-core --network $net --network-alias server "$core" node --input-type=module -e "
  import Fastify from 'fastify'; const app = Fastify({ trustProxy: '$trust' });
  app.get('/*', async (r) => 'адрес=' + r.ip); await app.listen({ host: '0.0.0.0', port: 3000 });" >/dev/null
docker run -d --name lc-web --network $net --network-alias web -e LAN_PROXY="$lan" "$web" >/dev/null
docker run -d --name lc-lan --network $net -e LAN_SITES=panel.test -e LAN_DEFAULT_SNI=panel.test -v "$dir/lan/Caddyfile:/etc/caddy/Caddyfile:ro" "${GATEWAY_IMAGE:-caddy:2-alpine}" >/dev/null
docker network connect --alias panel.test $net-office lc-lan
docker network connect --alias direct.test $net-office lc-web
ask() { # адрес рабочего места, адрес страницы, чужой адрес в заголовке
  docker run --rm --network $net-office --ip "$1" "$core" wget -qO- --no-check-certificate ${3:+--header "X-Forwarded-For: $3"} "$2" 2>/dev/null
}
same() { [ "$2" = "адрес=$3" ] || { echo "$1: ядро увидело «$2», ждали $3" >&2; docker logs --tail 5 lc-lan >&2; exit 1; }; }
i=0; until ask 192.168.250.9 https://panel.test:8443/api/x >/dev/null; do i=$((i + 1)); [ $i -lt 15 ] || { docker logs lc-lan >&2; exit 1; }; sleep 1; done
same "первое место" "$(ask 192.168.250.11 https://panel.test:8443/api/x)" 192.168.250.11
same "второе место" "$(ask 192.168.250.12 https://panel.test:8443/api/x)" 192.168.250.12
same "чужой адрес через вход" "$(ask 192.168.250.11 https://panel.test:8443/api/x 192.168.250.99)" 192.168.250.11
same "чужой адрес прямо в панель" "$(ask 192.168.250.11 http://direct.test:8080/api/x 192.168.250.99)" 192.168.250.11
echo "Рабочие места различаются, подставить чужой адрес нельзя"
