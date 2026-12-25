#!/bin/sh
# Проверка запрета ставить непроверенную версию (release_gate в bin/lib.sh). На копии папки, ничего не запускает.
set -eu
src=$(cd "$(dirname "$0")/.." && pwd)
dir=$(mktemp -d); trap 'rm -rf "$dir"' EXIT
mkdir "$dir/bin"; cp "$src/bin/lib.sh" "$dir/bin/"
echo 'SERVER_IMAGE=urbelyx/server:old' > "$dir/.env"
printf '#!/bin/sh\n. "$(dirname "$0")/lib.sh"\nrelease_gate server "$1"\nenv_set SERVER_IMAGE "$1"\n' > "$dir/bin/try.sh"
steps=$(sed -n "s/^  { code: '\([a-z-]*\)'.*/\1/p" "$src/../chain/release.mjs" | xargs)
[ "$steps" = "$(sed -n 's/^RELEASE_STEPS="\(.*\)"$/\1/p' "$src/bin/lib.sh")" ] || { echo "Список проверок в bin/lib.sh и chain/release.mjs разный: $steps" >&2; exit 1; }
report() {
  { printf '{\n "result": "%s",\n "parts": {\n  "server": "%s"\n },\n "steps": [\n' "$1" "$2"; for s in ${3-$steps}; do printf '  {\n   "code": "%s"\n  },\n' "$s"; done; echo ' ]}'; } > "$dir/report.json"
}
try() { RELEASE_REPORT="$dir/report.json" sh "$dir/bin/try.sh" "urbelyx/server:$1" >/dev/null 2>&1; }
ok() { try "$1" || { echo "Не поставилась: $2" >&2; exit 1; }; }
no() { if try "$1"; then echo "Поставилась: $2" >&2; exit 1; fi; }

no new "версия без отчёта"
report failed new; no new "версия с красным отчётом"
report passed other; no new "отчёт о другом коммите"
for s in $steps; do report passed new "$(echo "$steps" | tr ' ' '\n' | grep -vx "$s" | xargs)"; no new "отчёт без проверки $s"; done
report passed new; no new-local "незаписанные правки"
ok new "проверенная версия"
rm "$dir/report.json"
ok old "возврат на прежнюю версию"
ok new "проверенная раньше версия"
no next "следующая версия без отчёта"
WITHOUT_RELEASE_CHECK="авария" ok next "крайний случай с причиной"
grep -q 'next без проверки: авария' "$dir/release-journal.txt" || { echo "Причина не записана" >&2; exit 1; }
echo "Запрет непроверенных версий работает"
