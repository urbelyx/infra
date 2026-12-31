#!/bin/sh
# Описание версии доходит до приложения целиком, по одному пункту в строке, а повторный выпуск не портит .env.
# Только для чистой машины (CI), после bin/install.sh.
. "$(dirname "$0")/../bin/lib.sh"
before=$(mktemp); old=$(mktemp); trap 'cat "$before" > .env; rm -f "$before" "$old"; dc up -d --no-deps server >/dev/null 2>&1 && wait_health >/dev/null' EXIT
cp .env "$before"
release() {
  python3 -c 'import json,sys
print(json.dumps({"version": "9.9.%s" % sys.argv[1], "versionCode": 90 + int(sys.argv[1]), "minimumBuild": 1, "sizeBytes": 1, "sha256": "a" * 64,
  "downloadUrl": "https://example.test/a.apk", "changelog": ["Пункт %d: %s" % (i, "слово " * 14) for i in range(int(sys.argv[2]))]}, ensure_ascii=False))' "$1" "$2" \
    | bin/app-version.sh --manifest-stdin
}
check() {
  dc exec -T server wget -qO- http://127.0.0.1:3000/app/version | python3 -c 'import json,sys
def find(o):
    if isinstance(o, dict):
        if "notes" in o: return o["notes"]
        o = list(o.values())
    for v in o if isinstance(o, list) else []:
        r = find(v)
        if r: return r
lines = (find(json.load(sys.stdin)) or "").split("\n")
want = int(sys.argv[1])
bad = [l for l in lines if not (l.startswith("Пункт ") and l.endswith("слово"))]
ok = not bad and (len(lines) == want if want else 10 < len(lines) < 30)
sys.exit(0 if ok else "Описание версии испорчено: строк %d, плохие: %s" % (len(lines), bad[:2]))' "$1"
}
release 1 9 >/dev/null; check 9
wc -l < .env > "$old"
release 2 9 >/dev/null; check 9
[ "$(wc -l < .env)" = "$(cat "$old")" ] || { echo "Повторный выпуск добавил в .env лишние строки" >&2; exit 1; }
release 3 30 >/dev/null; check 0
echo "Описание версии доходит до приложения целиком"
