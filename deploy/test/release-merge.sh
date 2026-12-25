#!/bin/sh
# Отчёт перед выпуском складывается из частей, пройденных на разных машинах (chain/release.mjs merge). Чего не хватает или что разошлось, то не пройдено.
set -eu
src=$(cd "$(dirname "$0")/../.." && pwd)
dir=$(mktemp -d); trap 'rm -rf "$dir"' EXIT
steps=$(sed -n "s/^  { code: '\([a-z-]*\)'.*/\1/p" "$src/chain/release.mjs" | xargs)
part() { # проверка, прошла ли, коммит ядра, папка
  mkdir -p "$dir/in/${4:-$1}"
  printf '{"result":"failed","parts":{"server":"%s","bot":"b","agent":"g","web":"w","android":"a","infra":"i"},"steps":[{"code":"%s","title":"%s","ok":%s,"sec":1}]}' "$3" "$1" "$1" "$2" > "$dir/in/${4:-$1}/report.json"
}
whole() { rm -rf "$dir/in"; for s in $steps; do part "$s" true c1; done; }
merge() { RELEASE_REPORT="$dir/out/report" node "$src/chain/release.mjs" merge "$dir/in" >/dev/null 2>&1; }
no() { if merge || grep -q '"result": "passed"' "$dir/out/report.json"; then echo "Сложилось в зелёный отчёт: $1" >&2; exit 1; fi; }

whole; merge && grep -q '"result": "passed"' "$dir/out/report.json" || { echo "Полный набор не сложился" >&2; exit 1; }
for s in $steps; do whole; rm -r "$dir/in/$s"; no "нет проверки $s"; done
whole; part day false c1; no "одна проверка красная"
whole; part day true c2; no "части на разных коммитах"
whole; part day true c1 again; no "проверка пройдена дважды"
whole; for s in $steps; do part "$s" true c1-local; done; no "незаписанные правки"
rm -rf "$dir/in"; mkdir "$dir/in"; no "отчётов нет вовсе"
echo "Отчёт из частей складывается верно"
