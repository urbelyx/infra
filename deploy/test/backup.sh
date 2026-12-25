#!/bin/sh
# Проверка копий и восстановления на ЧИСТОЙ машине (CI) после test/smoke.sh. Все данные выдуманные.
# На сервере с настоящими данными не запускать: скрипт портит и подменяет базу. Учебное восстановление там — bin/backup-drill.sh.
. "$(dirname "$0")/../bin/lib.sh"
. "$DEPLOY_DIR/bin/backup-lib.sh"
[ "$(psql_db urbelyx -c "select count(*) from core.organizations where name <> 'Проверка установки'")" = 0 ] || fail "здесь есть чужие данные — проверка только для чистой машины"

ok() { echo "ок: $*"; }
must_fail() { what=$1; shift; if "$@" >/tmp/backup-test.log 2>&1; then cat /tmp/backup-test.log; fail "должно было не пройти: $what"; fi; ok "$what"; }
newest() { copy_names | head -1; }
q() { psql_db urbelyx -c "$1"; }
photos="$(volume photos):/p"

# Выдуманные данные: 3 фото на диске и в базе, ответ жителю в очереди, метка агента.
org=$(q "select id from core.organizations limit 1")
task=$(q "insert into core.tasks (org_id, title, address, service_id, status, source_kind, due_at)
  select org_id, 'Проверка копии', '{}', id, 'new', 'manual', now() from core.services where org_id = '$org' limit 1 returning id" | head -1)
for n in 1 2 3; do
  id="00000000-0000-4000-8000-00000000000$n"
  sum=$(box -v "$photos" "$DB_IMAGE" sh -ec "mkdir -p /p/$org/$task; head -c 20000 /dev/urandom > /p/$org/$task/$id.jpg; chown -R 1000:1000 /p; sha256sum /p/$org/$task/$id.jpg" | cut -d' ' -f1)
  q "insert into core.task_photos (id, org_id, task_id, author_id, content_type, size_bytes, sha256)
     select '$id', '$org', '$task', id, 'image/jpeg', 20000, '$sum' from core.people where org_id = '$org' limit 1"
done
q "insert into channel.outbox (org_id, channel, chat_id, text) values ('$org', 'max', '1', 'Выдуманный ответ')"
docker volume create "$(volume agent-state)" >/dev/null
agent() { box -v "$(volume agent-state):/s" "$DB_IMAGE" sh -c "cd /s && $1"; }
pass=smoke-pass-12345   # выдуманный, его ставит test/smoke.sh
agent 'mkdir -p outbox && echo old > cursors.json && echo batch > outbox/000000000001.json'

# Копия под нагрузкой: в базу всё время пишут, а копия и её суммы должны быть одним снимком.
(i=0; while [ $i -lt 40 ]; do i=$((i + 1)); q "insert into channel.events (org_id, channel, event_id) select '$org', 'max', 'e$i-' || g from generate_series(1, 200) g"; done) &
load=$!
bin/backup.sh auto
wait $load
bin/backup-drill.sh
first=$(newest)
ok "копия под нагрузкой и учебное восстановление"

# Порча замечается.
photo="$PHOTO_STORE/$org/$task/00000000-0000-4000-8000-000000000001.jpg"
cp "$photo" /tmp/photo.good; echo x >> "$photo"
must_fail "испорченное фото на складе" bin/backup-drill.sh "$first"
cp /tmp/photo.good "$photo"
cp "$COPIES/$first/db.dump" /tmp/dump.good; echo x >> "$COPIES/$first/db.dump"
must_fail "испорченный файл базы" bin/backup-drill.sh "$first"
cp /tmp/dump.good "$COPIES/$first/db.dump"

# Нет места — копии нет, остатков нет, остальные целы, об ошибке видно.
env_set BACKUP_MIN_FREE_GB 9999999
must_fail "мало места на диске" bin/backup.sh
env_set BACKUP_MIN_FREE_GB 1
[ "$(copy_names | wc -l | tr -d ' ')" = "$(copy_names | grep -c "$first\|manual\|update")" ] || fail "лишняя копия"
[ -z "$(find "$COPIES" -name '.part-*')" ] || fail "остался кусок копии"
bin/status.sh | grep -q 'не сделана' || fail "status не показывает ошибку копии"

# Беда: пропали фото, удалена и добавлена задача, агент ушёл вперёд. Восстановить и сверить.
box -v "$photos" "$DB_IMAGE" sh -c 'find /p -name "*1.jpg" -o -name "*2.jpg" | xargs rm -f'
q "delete from core.signal_recipients where signal_id in (select id from core.signals where task_id = '$task'); delete from core.signals where task_id = '$task'; delete from core.task_photos; delete from core.tasks where id = '$task'; insert into channel.events (org_id, channel, event_id) values ('$org', 'max', 'after')"
agent 'echo new > cursors.json && rm outbox/*'
must_fail "восстановление без --replace" bin/restore.sh "$first"
bin/restore.sh "$first" --replace | tee /tmp/restore.log
[ "$(q "select count(*) from core.task_photos f join core.tasks t on t.id = f.task_id")" = 3 ] || fail "задача или фото не вернулись"
[ "$(q "select count(*) from channel.events where event_id = 'after'")" = 0 ] || fail "база не из копии"
[ "$(q "select count(*) from channel.outbox where sent_at is null and failed_at is null")" = 0 ] || fail "ответ жителю ушёл бы второй раз"
box -v "$photos" "$DB_IMAGE" sh -c 'cd /p && sha256sum -c -' < "$COPIES/$first/photos.sha256" >/dev/null || fail "фото в ядре не те"
box --user 1000:1000 -v "$photos" "$DB_IMAGE" sh -c "touch /p/$org/$task/w && rm /p/$org/$task/w" || fail "ядро не сможет писать фото"
[ "$(agent 'cat cursors.json outbox/*' | tr '\n' ' ')" = "old batch " ] || fail "метки агента не вернулись"
[ "$(curl -s --noproxy '*' -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:$(env_get SERVER_PORT)/auth/login" -H 'content-type: application/json' \
  -d "{\"login\":\"smoke.admin\",\"password\":\"$pass\",\"client\":\"web\"}")" = 200 ] || fail "вход после восстановления не работает"
ok "настоящее восстановление: база, фото, агент, вход"
bin/restore.sh --undo "$(grep -o 'urbelyx_before_[0-9]*' /tmp/restore.log | head -1)"
[ "$(q "select count(*) from channel.events where event_id = 'after'")" = 1 ] || fail "отмена не вернула прежнюю базу"
ok "отмена восстановления"

# Копия, с которой ядро не поднимается: скрипт сам возвращает прежнюю базу. Берём самую первую миграцию, она создаёт
# таблицу и второй раз не пройдёт; последняя бывает повторяемой (0045 только меняет проверки), и копия оказалась бы годной.
first_migration=$(q "select min(name) from core.schema_migrations")
q "delete from core.schema_migrations where name = '$first_migration'"
sleep 1; bin/backup.sh >/dev/null; broken=$(newest)
q "insert into core.schema_migrations (name) values ('$first_migration')"
must_fail "негодная копия — работает прежняя база" bin/restore.sh "$broken" --replace
[ "$(q "select min(name) from core.schema_migrations")" = "$first_migration" ] && wait_health >/dev/null || fail "прежняя база не вернулась"

# Срок хранения: 100 выдуманных дней. Остаются 14 дней + 8 недель + 6 месяцев (с пересечениями), руками сделанная — всегда.
i=1
while [ $i -le 100 ]; do
  t=$(($(date +%s) - i * 86400)); d=$(date -u -d "@$t" +%Y%m%d); dir="$COPIES/$d-010000-auto"
  mkdir "$dir"; : > "$dir/photos.sha256"
  printf 'kind=auto\nday=%s\nweek=%s\nmonth=%s\n' "$d" "$(date -u -d "@$t" +%G-%V)" "$(date -u -d "@$t" +%Y-%m)" > "$dir/info"
  i=$((i + 1))
done
mkdir "$COPIES/20200101-000000-manual"; : > "$COPIES/20200101-000000-manual/photos.sha256"; echo kind=manual > "$COPIES/20200101-000000-manual/info"
echo 0 > "$PHOTO_STORE/orphan.jpg"
bin/backup-prune.sh > /dev/null
autos=$(copy_names | grep -c auto)
[ "$autos" -ge 19 ] && [ "$autos" -le 24 ] || fail "осталось копий: $autos"
[ -d "$COPIES/$first" ] && [ -d "$COPIES/20200101-000000-manual" ] || fail "удалена нужная копия"
[ ! -e "$PHOTO_STORE/orphan.jpg" ] && [ -f "$photo" ] || fail "склад фото почищен неверно"
ok "срок хранения (по расписанию осталось $autos)"

# Вторая копия: выключена — не работает; включена — проверяем на локальной папке вместо облака.
must_fail "вторая копия выключена по умолчанию" bin/backup-offsite.sh run
repo=$(mktemp -d); back=$(mktemp -d)
mkdir -p secrets; random_password > secrets/offsite-password
env_set OFFSITE_REPO "$repo"; env_set OFFSITE_ENABLED true
bin/backup-offsite.sh run
bin/backup-offsite.sh run
bin/backup-offsite.sh fetch "$back"
diff -r "$COPIES/$first" "$back/copies/$first" && diff -r "$PHOTO_STORE" "$back/photos" || fail "из второй копии вернулось не то"
env_set OFFSITE_ENABLED false
ok "вторая копия: отправка, проверка, возврат"

# Расписание: чужие строки cron целы, повторное включение не задваивает; за день — одна копия.
if command -v crontab >/dev/null; then
  echo '5 5 * * * true # чужое' | crontab -
  bin/backup-schedule.sh on; bin/backup-schedule.sh on
  [ "$(crontab -l | wc -l | tr -d ' ')" = 2 ] || fail "cron: лишние строки"
  bin/backup-schedule.sh off
  [ "$(crontab -l)" = '5 5 * * * true # чужое' ] || fail "cron: задета чужая строка"
  crontab -r
  ok "расписание"
fi
env_set BACKUP_HOUR 0
rm -f "${BACKUP_DIR:?}/last-drill"   # выше были нарочно проваленные проверки
before=$(copy_names | wc -l)
bin/backup-cron.sh
[ "$(copy_names | wc -l)" = "$before" ] || fail "вторая копия за день"
grep -q '^result=ok' "$BACKUP_DIR/last-drill" || fail "ежемесячная проверка не прошла"
echo "Копии и восстановление проверены"
