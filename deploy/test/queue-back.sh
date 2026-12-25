#!/bin/sh
# Возврат на версию ядра, которая не знает об очереди сообщений: неразобранное попадает в файл, чужие для неё сигналы сняты, из базы ничего не пропало.
# Только на ЧИСТОЙ машине (CI) после test/smoke.sh: данные выдуманные. Прежнюю версию изображает образ без папки migrations.
. "$(dirname "$0")/../bin/lib.sh"
. "$DEPLOY_DIR/bin/backup-lib.sh"
. "$DEPLOY_DIR/bin/queue-lib.sh"
q() { psql_db urbelyx -c "$1"; }
is() { [ "$2" = "$3" ] || fail "$1: ждали «$3», а там «$2»"; }
files() { find "$BACKUP_DIR" -name 'ne-razobrano-*' | wc -l | tr -d ' '; }
[ "$(q "select count(*) from core.organizations where name <> 'Проверка установки'")" = 0 ] || fail "здесь есть чужие данные — проверка только для чистой машины"
if [ "$(queue_in_db)" = 0 ]; then echo "В этой версии ядра очереди сообщений ещё нет, проверять нечего"; exit 0; fi

# Работающее ядро успело бы разобрать выдуманные сообщения раньше проверки.
dc stop server
org=$(q "select id from core.organizations limit 1")
q "insert into channel.residents (org_id, channel, external_id, name, phone) values ('$org', 'max', 'queue-back', 'Выдуманный Житель', '+79000000001')"
event() { q "insert into channel.events (org_id, channel, event_id, chat_id, state, payload, error, urgent) values ('$org', 'max', '$1', 'chat-$1', '$2', '$3', $4, $5)"; }
word() { printf '{"kind":"message","text":"%s","sender":{"id":"queue-back"}}' "$1"; }
event b-new new "$(word 'Капает кран, Учебная 1')" null false
event b-gas stuck "$(word 'Пахнет газом, Учебная 2')" "'failed'" true
event b-held held "$(word 'Слова ещё в разговоре')" null false
event b-start new '{"kind":"started","text":"/start TAINYI-KOD","sender":{"id":"queue-back"}}' null false
event b-form stuck '{"value":"незнакомая форма"}' "'bad_form'" false
one=00000000-0000-4000-8000-0000000000b1; two=00000000-0000-4000-8000-0000000000b2
q "insert into core.signals (org_id, kind, subject_id, service_id) select '$org', 'unparsed', '$one', id from core.services where org_id = '$org' limit 1;
   insert into core.signals (org_id, kind, subject_id, service_id) select '$org', 'emergency', '$two', id from core.services where org_id = '$org' limit 1"

mkdir -p "$BACKUP_DIR"; before=$(files)
leave_queue "$(env_get SERVER_IMAGE)" || fail "версия очередь знает, а возврат не прошёл"
is "версия очередь знает: файла быть не должно" "$(files)" "$before"

# Папку для списка не создать, а прежнюю версию ставят всё равно: сообщения на месте, чужой сигнал снят, аварийный идёт.
# Ядро здесь не запускаем: выдуманные сообщения оно разобрало бы само.
if (dc() { case "$1" in start) ;; *) docker compose --env-file .env -f compose.yaml "$@" ;; esac; }; BACKUP_DIR=/dev/null/net; leave_queue "$DB_IMAGE") 2>/dev/null; then fail "список не записан, а возврат прошёл"; fi
leave_without_list 2>/dev/null
is "сообщения ждут новую версию" "$(q "select string_agg(state, ' ' order by event_id) from channel.events where event_id like 'b-%'")" "stuck stuck held new new"
is "чужой сигнал снят, аварийный нет" "$(q "select string_agg(kind || ' ' || (ended_at is null), ', ' order by kind) from core.signals where subject_id in ('$one', '$two')")" "emergency true, unparsed false"
q "update core.signals set ended_at = null, end_reason = null where subject_id = '$one'"

leave_queue "$DB_IMAGE" || fail "возврат не прошёл"
list=$(find "$BACKUP_DIR" -name 'ne-razobrano-*' | sort | tail -1)
[ -f "$list" ] || fail "файла с сообщениями нет"
is "в заголовке четыре сообщения" "$(head -1 "$list" | grep -c 'разобрала: 4')" 1
is "опасное стоит первым" "$(sed -n 3,4p "$list" | grep -c 'ЕСТЬ ПРИЗНАК ОПАСНОСТИ\|Пахнет газом')" 2
is "слова, имя и телефон" "$(grep -c 'Капает кран, Учебная 1\|Выдуманный Житель · +79000000001$' "$list")" 3
is "кода входа и слов из разговора в файле нет" "$(grep -c 'TAINYI\|ещё в разговоре' "$list" || true)" 0
is "файл виден только владельцу" "$(find "$list" -perm 600 | wc -l | tr -d ' ')" 1
is "в базе всё на месте и ждёт человека" "$(q "select count(*) from channel.events where event_id in ('b-new', 'b-gas', 'b-start', 'b-form') and state = 'stuck' and error is null and payload is not null")" 4
is "слова разговора не тронуты" "$(q "select state from channel.events where event_id = 'b-held'")" held
is "сняты только чужие сигналы" "$(q "select string_agg(kind || ' ' || (ended_at is null), ', ' order by kind) from core.signals where subject_id in ('$one', '$two')")" "emergency true, unparsed false"
q "delete from channel.events where event_id like 'b-%'; delete from channel.residents where external_id = 'queue-back'; delete from core.signals where subject_id in ('$one', '$two')"
rm -f "$list"
before=$(files)
leave_queue "$DB_IMAGE" || fail "пустая очередь: возврат не прошёл"
is "ждать нечему — файла нет" "$(files)" "$before"
# База не отвечает — об этом сказано, а не «сообщений нет».
if (psql_db() { return 2; }; leave_queue "$DB_IMAGE") 2>/dev/null; then fail "база молчит, а возврат прошёл как пустой"; fi
dc up -d server >/dev/null && wait_health >/dev/null
echo "Возврат на прежнюю версию ядра не теряет неразобранные сообщения"
