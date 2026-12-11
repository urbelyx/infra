#!/bin/sh
# Сквозная проверка установки на ЧИСТОЙ машине (CI): заводит выдуманную организацию,
# входит админом с временным паролем, меняет пароль, выдаёт ключ агента и шлёт сигнал агента.
# На сервере с настоящими данными не запускать: останется проверочная организация.
set -eu
cd "$(dirname "$0")/.."
. ./.env
base="http://127.0.0.1:${SERVER_PORT:-3100}"
post() { curl -s --noproxy '*' -o /tmp/smoke.body -w '%{http_code}' -X POST "$base$1" -H 'content-type: application/json' ${3:+-H "authorization: Bearer $3"} -d "$2"; }
field() { sed -n "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p" /tmp/smoke.body; }

out=$(bin/org.sh create --name "Проверка установки" --admin-name "Проверка Админ" --admin-login smoke.admin 2>/dev/null)
org=$(echo "$out" | sed -n 's/^Организация //p')
temp=$(echo "$out" | tail -1)
[ -n "$org" ] || { echo "Организация не создана"; exit 1; }

[ "$(post /auth/login "{\"login\":\"smoke.admin\",\"password\":\"$temp\",\"client\":\"web\"}")" = 200 ] || { echo "Вход с временным паролем не прошёл"; exit 1; }
token=$(field token)
[ "$(post /auth/password "{\"currentPassword\":\"$temp\",\"newPassword\":\"smoke-pass-12345\"}" "$token")" = 204 ] || { echo "Смена пароля не прошла"; exit 1; }
code=$(curl -s --noproxy '*' -o /tmp/smoke.body -w '%{http_code}' "$base/services" -H "authorization: Bearer $token")
[ "$code" = 200 ] && grep -q '"isDefault":true' /tmp/smoke.body || { echo "Нет службы по умолчанию"; exit 1; }

key=$(bin/agent-key.sh issue "$org" "Проверка" 2>/dev/null | tail -1)
beat='{"connector":"accounting","agentVersion":"smoke","sourceReachable":true,"queueLength":0}'
[ "$(post /integration/heartbeat "$beat" "$key")" = 204 ] || { echo "Сигнал агента не принят: $(cat /tmp/smoke.body)"; exit 1; }

bin/backup.sh >/dev/null
echo "Установка проверена: вход, смена пароля, служба по умолчанию, ключ агента, копия базы"
