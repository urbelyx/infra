# Очередь входящих сообщений жителей и версия ядра, которая о ней не знает. Подключается после lib.sh и backup-lib.sh.
# Ядро с миграцией 0047 сначала записывает сообщение, потом разбирает. Прежнее ядро с этой базой работает, но двух вещей не видит:
#   1. записанного и ещё не разобранного: второй раз MAX эти сообщения не пришлёт, и без этого файла о них никто бы не узнал;
#   2. вида сигнала «прочитайте сообщение»: на незнакомом виде оно спотыкается при отправке, и вместе с ним не ушли бы аварийные.
# Из базы ничего не удаляется. Когда новая версия вернётся, эти сообщения она сама уже не разбирает (диспетчер мог завести заявки по файлу),
# а показывает человеку: связать с заявкой или закрыть.
QUEUE_MIGRATION=0047_incoming_queue.sql

# 1 — очередь в базе есть, 0 — нет, ошибка — база не ответила.
queue_in_db() { psql_db urbelyx -c "select count(*) from core.schema_migrations where name = '$QUEUE_MIGRATION'"; }
knows_queue() { docker run --rm --network none --entrypoint ls "$1" "migrations/$QUEUE_MIGRATION" >/dev/null 2>&1; }

# Слова, которые бот ещё держит в разговоре (held), прежнее ядро разберёт само. За /start бывает код входа — его не пишем.
WAITING_SQL="select count(*) from channel.events where state in ('new', 'stuck');
select format(E'\n%s · %s · %s%s\n%s', to_char(coalesce(e.sent_at, e.received_at) at time zone :'tz', 'DD.MM.YYYY HH24:MI'),
    coalesce(r.name, e.payload->'sender'->>'name', 'имя неизвестно'), coalesce(r.phone, e.payload->'contact'->>'phone', 'телефон неизвестен'),
    case when e.urgent then ' · ЕСТЬ ПРИЗНАК ОПАСНОСТИ' else '' end,
    case when e.payload->>'kind' = 'started' or e.payload->>'text' ~ '^/start' then '(открыл бота)' when e.payload->>'kind' = 'button' then '(нажал кнопку)'
      else coalesce(nullif(e.payload->>'text', ''), '(без слов: снимок, контакт или незнакомая форма)') end)
from channel.events e left join channel.residents r on r.org_id = e.org_id and r.channel = e.channel and r.external_id = e.payload->'sender'->>'id'
where e.state in ('new', 'stuck') order by e.urgent desc, coalesce(e.sent_at, e.received_at);
select E'\nКонец списка.';"
# Пустая причина неудачи значит «само не пробовать» (server: channel/repo/incoming.ts, recover).
NO_UNPARSED_SQL="update core.signals set ended_at = now(), end_reason = 'version_back' where kind = 'unparsed' and ended_at is null;"
TO_PEOPLE_SQL="begin;
update channel.events set state = 'stuck', error = null, try_after = null where state in ('new', 'stuck');
$NO_UNPARSED_SQL
commit;"

# leave_queue <образ, который сейчас поставят>. Образ очередь знает или её ещё нет в базе — ничего не делает.
# Вызывают с «||»: внутри set -e не действует, поэтому каждая неудача возвращается явно, а ядро остаётся запущенным.
leave_queue() {
  found=$(queue_in_db) || return 1
  if [ "$found" = 0 ]; then return 0; fi
  if knows_queue "$1"; then return 0; fi
  echo "Версия $1 не знает об очереди сообщений: выписываю неразобранные" >&2
  dc stop server >&2 || return 1
  mkdir -p "$BACKUP_DIR" && chmod 700 "$BACKUP_DIR" || { dc start server >&2; return 1; }
  list="$BACKUP_DIR/ne-razobrano-$(local_time +%Y%m%d-%H%M%S).txt"
  if ! { echo "$WAITING_SQL" | dc exec -T db psql -v ON_ERROR_STOP=1 -v tz="$BACKUP_TZ" -U postgres -d urbelyx -Atq > "$list" &&
    [ "$(tail -1 "$list")" = 'Конец списка.' ] && psql_db urbelyx -c "$TO_PEOPLE_SQL"; }; then
    rm -f "$list"; dc start server >&2; return 1
  fi
  waiting=$(head -1 "$list")
  if [ "$waiting" = 0 ]; then rm -f "$list"; echo "Неразобранных сообщений нет" >&2; return 0; fi
  sed -i.raw "1s/.*/Сообщения жителей, которые программа записала, но не разобрала: $waiting. Прочитайте и заведите заявки сами./" "$list" && rm -f "$list.raw"
  echo "ВНИМАНИЕ: неразобранных сообщений жителей: $waiting. Отдайте диспетчеру: $list" >&2
}

# Список выписать не вышло (нет места, нет прав), а прежнюю версию ставят всё равно: новая не поднялась. Сами сообщения не трогаем, их разберёт
# новая версия, когда вернётся. Чужой вид сигнала снимаем: иначе прежнее ядро перестало бы отправлять и аварийные.
leave_without_list() {
  dc stop server >&2 || true
  psql_db urbelyx -c "$NO_UNPARSED_SQL" || echo "ВНИМАНИЕ: база не ответила. Прежняя версия может не отправлять уведомления: снимите в core.signals открытые unparsed" >&2
  echo "ВНИМАНИЕ: неразобранные сообщения не выписаны. Они в базе: channel.events, state new и stuck" >&2
}
