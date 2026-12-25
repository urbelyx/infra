#!/bin/sh
# Собрать образ прогона из образов ядра и бота и сложить всё нужное в один файл. Не на сервере, где идёт прогон:
#   bin/trial-build.sh <образ server> <образ bot> <куда.tar.gz>
set -eu
root=$(cd "$(dirname "$0")/../.." && pwd)
server=${1:?укажите образ server}; bot=${2:?укажите образ bot}; file=${3:?укажите файл .tar.gz}
image="urbelyx/trial:${server##*:}-${bot##*:}"
# Сертификат поддельного склада снимков MAX: выдуманное имя, действует месяц, нигде больше не используется.
cert=$(mktemp -d); trap 'rm -rf "$cert"' EXIT
openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj /CN=photo.max-proverka.example \
  -addext subjectAltName=DNS:photo.max-proverka.example -keyout "$cert/photo-key.pem" -out "$cert/photo-cert.pem" 2>/dev/null
chmod 644 "$cert"/*; chmod 755 "$cert"
docker build -q --build-context cert="$cert" -f "$root/deploy/trial/Dockerfile" --build-arg SERVER_IMAGE="$server" --build-arg BOT_IMAGE="$bot" -t "$image" "$root" >/dev/null
docker image inspect postgres:16-alpine >/dev/null 2>&1 || docker pull -q postgres:16-alpine >/dev/null
# Своё имя у образа базы: иначе загрузка подменила бы на сервере метку postgres:16-alpine действующей установки.
docker tag postgres:16-alpine urbelyx/trial-db:16
docker save "$image" urbelyx/trial-db:16 | gzip > "$file"
echo "$image"
