#!/bin/sh
# Версия приложения Urbelyx в ядре: что отдаёт GET /app/version и с какой сборки ядро требует обновиться (426).
#   bin/app-version.sh --manifest-stdin      — latest.json выпуска (scripts/release-staff-apk.sh) на вход
#   bin/app-version.sh --show                — что стоит сейчас
# Меняет только строки APP_ANDROID_* в .env и перезапускает ядро; при неответе ядра возвращает прежние значения.
. "$(dirname "$0")/lib.sh"

KEYS="APP_ANDROID_LATEST_BUILD APP_ANDROID_LATEST_VERSION APP_ANDROID_MIN_BUILD APP_ANDROID_DOWNLOAD_URL APP_ANDROID_SHA256 APP_ANDROID_SIZE_BYTES APP_ANDROID_NOTES"

show() { for k in $KEYS; do printf '%s=%s\n' "$k" "$(env_get "$k")"; done; }

case "${1:-}" in
  --show) show; exit 0 ;;
  --manifest-stdin) ;;
  *) echo "Использование: bin/app-version.sh --manifest-stdin < latest.json | --show" >&2; exit 2 ;;
esac

manifest=$(mktemp); trap 'rm -f "$manifest" "$manifest.env" "$manifest.old"' EXIT
cat > "$manifest"
# Проверка и перевод в строки .env — без eval: значения только из разрешённого набора знаков.
python3 - "$manifest" > "$manifest.env" <<'PY'
import json, re, sys
m = json.load(open(sys.argv[1], encoding='utf-8'))
def need(ok, what):
    if not ok: raise SystemExit(f'Неверный выпуск: {what}')
code = m.get('versionCode'); minimum = m.get('minimumBuild', m.get('minimumVersionCode'))
need(isinstance(code, int) and code > 0, 'versionCode')
need(minimum is None or (isinstance(minimum, int) and 0 < minimum <= code), 'minimumBuild')
version = str(m.get('version', ''))
need(re.fullmatch(r'\d+\.\d+\.\d+', version) is not None, 'version')
url = str(m.get('downloadUrl', ''))
need(re.fullmatch(r'https://[A-Za-z0-9.-]+(:\d+)?/[A-Za-z0-9._/~-]*', url) is not None, 'downloadUrl (только https, без пробелов и параметров)')
sha = str(m.get('sha256', '')).lower()
need(re.fullmatch(r'[0-9a-f]{64}', sha) is not None, 'sha256')
size = m.get('sizeBytes'); need(isinstance(size, int) and size > 0, 'sizeBytes')
# Приложение показывает каждую строку notes отдельным пунктом. Ядро берёт до 2000 знаков, поэтому лишнее
# отбрасывается целыми пунктами. В .env перенос строки пишется как \n: в двойных кавычках compose его раскрывает.
notes = []
for item in m.get('changelog', []):
    item = re.sub(r'[^0-9A-Za-zА-Яа-яЁё ,.;:?!()«»—–/-]', ' ', str(item)).strip()
    if len('\n'.join([*notes, item])) > 2000: break
    if item: notes.append(item)
notes = '\\n'.join(notes)
print(f'APP_ANDROID_LATEST_BUILD={code}')
print(f'APP_ANDROID_LATEST_VERSION={version}')
print(f'APP_ANDROID_MIN_BUILD={minimum or 0}')
print(f'APP_ANDROID_DOWNLOAD_URL={url}')
print(f'APP_ANDROID_SHA256={sha}')
print(f'APP_ANDROID_SIZE_BYTES={size}')
print(f'APP_ANDROID_NOTES="{notes}"')
PY

show > "$manifest.old"
while IFS= read -r line; do env_set "${line%%=*}" "${line#*=}"; done < "$manifest.env"
dc up -d --no-deps server
if wait_health; then
  echo "Версия приложения в ядре:"; show
  exit 0
fi
if [ "$HEALTH" = no_db ]; then
  echo "Версия приложения записана, но база не работает. Поднимите её и проверьте: bin/status.sh" >&2
  exit 1
fi
echo "Ядро не ответило — возвращаю прежние значения" >&2
while IFS= read -r line; do env_set "${line%%=*}" "${line#*=}"; done < "$manifest.old"
dc up -d --no-deps server
exit 1
