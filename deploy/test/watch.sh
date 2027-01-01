#!/bin/sh
# Сторож (deploy/watch/watch.sh) на поддельном ядре: зовёт один раз, напоминает, сообщает о возвращении, не молчит о недоставленном.
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
dir=$(mktemp -d); port=${WATCH_TEST_PORT:-18099}
cat > "$dir/core.py" <<'PY'
import http.server, sys
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        how = open(sys.argv[2]).read().strip()
        self.send_response({'ok': 200, 'degraded': 503}.get(how, 502)); self.end_headers()
        if how in ('ok', 'degraded'): self.wfile.write(('{"status":"%s"}' % how).encode())
    def log_message(self, *a): pass
http.server.HTTPServer(('127.0.0.1', int(sys.argv[1])), H).serve_forever()
PY
echo ok > "$dir/how"; : > "$dir/got"; : > "$dir/log"
python3 "$dir/core.py" "$port" "$dir/how" & core=$!
trap 'kill $core 2>/dev/null; rm -rf "$dir"' EXIT
printf '#!/bin/sh\n[ ! -f "%s/deaf" ] || exit 1\necho "$1" >> "%s/got"\n' "$dir" "$dir" > "$dir/notify"; chmod +x "$dir/notify"
look() { WATCH_URL="http://127.0.0.1:$port/health" WATCH_NOTIFY="$dir/notify" WATCH_STATE="$dir/state" WATCH_DAILY="${DAILY-}" no_proxy=127.0.0.1 sh "$here/watch/watch.sh" >> "$dir/log"; }
got() { [ "$(wc -l < "$dir/got" | tr -d ' ')" = "$1" ] && { [ -z "${2:-}" ] || tail -1 "$dir/got" | grep -q "$2"; } || { echo "$3: пришло" >&2; cat "$dir/got" >&2; exit 1; }; }
i=0; until curl -s --noproxy '*' "http://127.0.0.1:$port/" >/dev/null; do i=$((i + 1)); [ $i -lt 50 ] || exit 1; sleep 0.1; done

look; got 0 '' "всё работает"
echo bad > "$dir/how"; look; look; got 0 '' "две неудачи ещё не тревога"
echo ok > "$dir/how"; look; echo bad > "$dir/how"; look; look; got 0 '' "удача обнуляет счёт"
touch "$dir/deaf"; look; got 0 '' "сообщение не ушло"
rm "$dir/deaf"; look; got 1 'не отвечает снаружи' "недоставленное повторяется"
look; look; got 1 '' "пока лежит, второй раз сразу не зовёт"
echo $(($(date +%s) - 1900)) > "$dir/state/told"; look; got 2 'не отвечает' "через полчаса напоминает"
echo ok > "$dir/how"; look; got 3 'снова работает' "сообщает о возвращении"; look; got 3 '' "о возвращении один раз"
echo degraded > "$dir/how"; look; look; look; got 4 'а база нет' "ядро без базы"
echo ok > "$dir/how"; look; got 5 'снова работает' "база вернулась"
hour=$(date +%H | sed 's/^0//'); DAILY=$hour look; DAILY=$hour look; got 6 'Сторож работает' "раз в день говорит о себе"
mkdir "$dir/state/lock"; echo bad > "$dir/how"; look; [ ! -f "$dir/state/bad" ] || { echo "второй запуск сразу не должен считать" >&2; exit 1; }
echo "Сторож зовёт, напоминает и сообщает о возвращении"
