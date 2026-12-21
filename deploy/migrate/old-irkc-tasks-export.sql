-- Выгрузка открытых заявок старой системы ИРКЦ из архива irkc_legacy для переноса в ядро (server cli legacy-tasks).
-- Только чтение. Результат — JSON с данными жителей: хранить вне репозитория, после переноса удалить.
-- Тест: слово «тест» в тексте или номер из списка :test (номера через запятую, без пробелов; пусто — '').
-- Запуск: docker compose --env-file .env -f compose.yaml exec -T db psql -U postgres -d irkc_legacy -qtA -v test='' \
--   < migrate/old-irkc-tasks-export.sql > ~/urbelyx-switch/legacy-tasks.json
with open as (
  select a.* from applications a
  where a.status in ('new', 'in_progress', 'awaiting_review', 'needs_clarification') and a.archived_at is null
)
select json_build_object('items', coalesce(json_agg(json_build_object(
  'number', a.public_number,
  'createdAt', a.created_at,
  'status', a.status,
  'topic', coalesce(t.name, a.topic),
  'description', a.description,
  'address', a.address,
  'phone', a.phone,
  'priority', a.priority,
  'test', (a.description ilike '%тест%' or a.public_number = any(string_to_array(:'test', ','))),
  'messages', coalesce((select json_agg(json_build_object('at', m.created_at, 'direction', m.direction, 'kind', m.kind, 'body', m.body) order by m.created_at)
                        from application_conversation_messages m where m.application_id = a.id), '[]'),
  'events', coalesce((select json_agg(json_build_object('at', h.created_at, 'action', h.action) order by h.created_at, h.id)
                      from application_history h where h.application_id = a.id), '[]'),
  'reports', coalesce((select json_agg(json_build_object('at', r.reported_at, 'result', r.result, 'state', r.state) order by r.reported_at)
                       from application_completion_reports r where r.application_id = a.id), '[]'),
  'photos', coalesce((select json_agg(json_build_object('at', p.created_at, 'file', p.preview_filename) order by p.created_at)
                      from application_attachments p where p.application_id = a.id), '[]')
) order by a.created_at), '[]'))
from open a left join application_topics t on t.id = a.topic_id;
