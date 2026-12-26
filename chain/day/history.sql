-- История выдуманного предприятия за два года: закрытые заявки и всё, что к ним накопилось. Сегодняшние сценарии идут поверх неё.
-- Переменные: org, n (сколько заявок), area, dispatcher, chief, worker, worker2. Адреса «ул. Историческая», внешние номера «history-…».
\set ON_ERROR_STOP on
begin;
-- Номера, ссылки и числа ставим сами: проверки по одной строке на таком объёме заняли бы минуты.
set local session_replication_role = replica;

insert into core.houses (org_id, address, address_norm, address_tokens, service_id)
select :'org', jsonb_build_object('text', 'ул. Историческая, ' || k, 'street', 'Историческая', 'number', k::text), 'ул историческая ' || k, array['историческая', k::text], :'area'
from generate_series(1, 274) k;

create temp table h on commit drop as
  select id, address, row_number() over (order by id) - 1 as k from core.houses where org_id = :'org' and address->>'street' = 'Историческая';
create temp table w on commit drop as
  select id, title, row_number() over (order by code) - 1 as k, count(*) over () as total from core.work_types where org_id = :'org';
create temp table who on commit drop as select array[:'worker', :'worker2']::uuid[] as workers;

-- Заявки: семь из десяти из звонков СТЭК, остальные от жителей; каждая двадцатая закрыта отключением, каждая сороковая была о газе.
create temp table s on commit drop as
select g, gen_random_uuid() as id, gen_random_uuid() as report, gen_random_uuid() as assignment, gen_random_uuid() as signal,
  now() - interval '3 days' - interval '727 days' * (1 - g::float8 / :n) as at, g % 10 < 7 as by_call, g % 25 = 0 as cancelled, g % 20 = 1 as outage,
  case when g % 40 = 0 then 'gas' when g % 97 = 0 then 'burst' end as hazard, who.workers[1 + g % 2] as worker,
  h.id as house, h.address || jsonb_build_object('houseId', h.id, 'premise', (1 + g % 80)::text) as address, w.id as work, w.title
from generate_series(1, :n) g join h on h.k = g % 274 join w on w.k = g % w.total cross join who;
create index on s (id);

-- Отключения: у каждого своё начало, два дома и история. Закрытые ими заявки ссылаются на них.
create temp table o on commit drop as
  select k, gen_random_uuid() as id, now() - interval '3 days' - interval '3.6 days' * k as at from generate_series(0, 199) k;
insert into core.outages (id, org_id, resource, kind, state, reason, source_kind, service_id, actual_start_at, planned_end_at, actual_end_at, registered_by, registered_at, confirmed_by, confirmed_at, finished_by, finished_at)
select id, :'org', case when k % 2 = 0 then 'cold_water' else 'heating' end, case when k % 3 = 0 then 'planned' else 'emergency' end, 'finished', 'Старое отключение ' || k, 'dispatcher', :'area',
  at, at + interval '5 hours', at + interval '4 hours', :'dispatcher', at, :'dispatcher', at, :'dispatcher', at + interval '4 hours' from o;
insert into core.outage_places (org_id, outage_id, house_id, part, confirmed_at, restored_at, restored_by)
select :'org', o.id, h.id, 'house', o.at, o.at + interval '4 hours', :'dispatcher' from o join h on h.k in (o.k, (o.k + 1) % 274);
insert into core.outage_history (org_id, outage_id, at, actor_id, action)
select :'org', o.id, o.at + x.n * interval '1 hour', :'dispatcher', x.action from o cross join (values (0, 'registered'), (1, 'confirmed'), (2, 'terms'), (4, 'finished')) x(n, action);

insert into core.tasks (id, org_id, number, work_type_id, title, description, address, applicant_phone, service_id, status, source_kind, source_external_id, assignee_id, due_at, received_at, created_at,
  updated_at, started_at, done_at, closed_at, hazard, escalation_level, version, resolution_kind, outage_id, outage_link)
select s.id, :'org', s.g, s.work, s.title, 'Старое обращение ' || s.g || case s.hazard when 'gas' then ', пахнет газом' when 'burst' then ', прорвало трубу' else ', капает кран, просят прийти вечером' end,
  s.address, '+7900' || lpad((s.g % 10000000)::text, 7, '0'), :'area', case when s.cancelled then 'cancelled' else 'closed' end, case when s.by_call then 'call' else 'messenger' end, 'history-' || s.g,
  case when s.cancelled or s.outage then null else s.worker end, s.at + interval '1 day', s.at, s.at, s.at + interval '6 hours',
  s.at + interval '2 hours', s.at + interval '5 hours', s.at + interval '6 hours', s.hazard, case when s.hazard is null then 0 else 2 end, 7,
  case when s.outage and not s.cancelled then 'outage' end, case when s.outage then o.id end, case when s.outage then 'linked' end
from s left join o on o.k = s.g / 20 % 200;
insert into core.task_numbers as c (org_id, last) values (:'org', :n) on conflict (org_id) do update set last = greatest(c.last, excluded.last);

insert into audit.journal (org_id, actor_id, action, object_type, object_id, details, created_at)
select :'org', case when x.k = 0 then null else :'dispatcher'::uuid end, x.action, 'task', s.id::text,
  case x.k when 0 then jsonb_build_object('source', 'call', 'status', 'new', 'serviceId', :'area', 'delivery', 'via_master') || case when s.hazard is null then '{}'::jsonb else jsonb_build_object('hazard', s.hazard, 'dangers', jsonb_build_array(s.hazard)) end
    when 6 then case when s.hazard is null then '{}'::jsonb else jsonb_build_object('dangersEnded', jsonb_build_array(s.hazard)) end
    else jsonb_build_object('from', 'new', 'to', 'assigned', 'assigneeId', s.worker) end, s.at + x.k * interval '40 minutes'
from s cross join (values (0, 'tasks.created'), (1, 'tasks.assign'), (2, 'tasks.start'), (3, 'tasks.note'), (4, 'tasks.complete'), (5, 'tasks.confirm'), (6, 'tasks.emergency_resolved')) x(k, action)
where x.k < 6 or s.hazard is not null;

-- Сигналы: у каждой второй заявки; получатели — диспетчер и начальник.
insert into core.signals (id, org_id, kind, subject_id, task_id, service_id, opened_at, step, round, next_at, ended_at, end_reason)
select signal, :'org', case when hazard is not null then 'emergency' when g % 3 = 0 then 'overdue' else 'review' end, id, id, :'area', at, 1, 2, at, at + interval '6 hours', case when hazard is not null then 'resolved' else 'cause_gone' end
from s where hazard is not null or g % 2 = 0;
insert into core.signal_recipients (org_id, signal_id, person_id, step, round, reason, created_at, outcome, sent_at)
select :'org', s.signal, x.who, 0, x.round, x.reason, s.at, 'sent', s.at from s cross join (values (:'dispatcher'::uuid, 1, 'dispatcher'), (:'chief'::uuid, 2, 'chief')) x(who, round, reason) where s.hazard is not null or s.g % 2 = 0;

-- Работа по заявкам: записи, фото, отчёты, раздача и передача между службами.
insert into core.task_notes (org_id, task_id, author_id, kind, text, created_at, performed_at, composed_at, sent_at)
select :'org', id, worker, x.kind, 'Старая запись ' || g, at + x.h * interval '1 hour', at, at, at from s cross join (values ('progress', 3), ('complete', 5)) x(kind, h) where not cancelled;
insert into core.task_photos (id, org_id, task_id, author_id, content_type, size_bytes, sha256, created_at, width, height)
select gen_random_uuid(), :'org', id, worker, 'image/jpeg', 200000, encode(sha256(id::text::bytea), 'hex'), at + interval '5 hours', 1200, 1600 from s where g % 3 = 0;
insert into core.task_reports (id, org_id, task_id, author_id, service_id, assignment_id, chain_id, revision, content_hash, text, seen, state, performed_at, composed_at, sent_at, received_at, decided_by, decided_at)
select report, :'org', id, worker, :'area', assignment, report, 1, encode(sha256(report::text::bytea), 'hex'), 'Сделано ' || g, jsonb_build_object('title', title, 'address', address, 'workTypeId', work, 'description', 'Старое обращение ' || g, 'workTypeTitle', title),
  'submitted', at + interval '5 hours', at + interval '5 hours', at + interval '5 hours', at + interval '5 hours', null, null from s where g % 2 = 1 and not cancelled and not outage;
insert into core.task_dispatch (task_id, org_id, cycle, state, reason, started_at, closed_at)
select id, :'org', 1, 'closed', 'accepted', at, at + interval '10 minutes' from s where g % 5 < 2;
insert into core.task_offers (org_id, task_id, person_id, cycle, status, offered_at, expires_at, answered_at)
select :'org', s.id, who.workers[x.k], 1, x.status, s.at, s.at + interval '5 minutes', s.at + interval '3 minutes' from s cross join who cross join (values (1, 'accepted'), (2, 'withdrawn')) x(k, status) where s.g % 5 < 2;
insert into core.task_handovers (org_id, task_id, state, cause, from_service_id, to_service_id, reason, requested_by, requested_at, answered_by, answered_at)
select :'org', s.id, 'accepted', 'direct', v.id, :'area', 'Их дом', :'chief', s.at, :'dispatcher', s.at + interval '10 minutes'
from s cross join (select id from core.services where org_id = :'org' and id <> :'area' order by title limit 1) v where s.g % 50 = 3;

-- СТЭК и канал жителей.
insert into integration.calls (org_id, connector, external_id, received_at, topic_code, state, routed_to, external_due_at, task_id, read_at)
select :'org', 'accounting', 'history-' || g, at, 'ТЕЧЬ', 'finished', null, at + interval '1 day', id, at + interval '7 hours' from s where by_call;
insert into core.house_notices (org_id, house_id, address_text, title, text, source_kind, source_external_id, received_at)
select :'org', id, address->>'text', 'Плановые работы', 'Старое оповещение', 'call', 'history-notice-' || k, now() - interval '30 days' - k * interval '2 days' from h;
create temp table r on commit drop as select k, gen_random_uuid() as id, (900000000 + k)::text as chat from generate_series(0, greatest(:n / 12, 1)::int - 1) k;
insert into channel.residents (id, org_id, channel, external_id, name, phone, phone_verified) select id, :'org', 'max', chat, 'Старый житель ' || k, '+7901' || lpad(k::text, 7, '0'), true from r;
insert into channel.dialogs (org_id, channel, chat_id, resident_id, state) select :'org', 'max', chat, id, '{}'::jsonb from r;
create temp table m on commit drop as select s.*, r.id as resident, r.chat from s join r on r.k = s.g / 10 % (select count(*) from r) where not s.by_call;
insert into channel.task_links (task_id, org_id, channel, chat_id, resident_id, number, notified_status, created_at) select id, :'org', 'max', chat, resident, g, case when cancelled then 'cancelled' else 'closed' end, at from m;
insert into channel.events (org_id, channel, event_id, received_at) select :'org', 'max', 'history-' || g || '-' || k, at + k * interval '20 seconds' from m cross join generate_series(1, 8) k;
insert into channel.outbox (org_id, channel, chat_id, text, created_at, attempts, sent_at, task_id)
select :'org', 'max', chat, 'Старое сообщение ' || k || ' о заявке №' || g, at + k * interval '1 hour', 1, at + k * interval '1 hour', case when k > 2 then id end from m cross join generate_series(1, 5) k;
insert into channel.task_messages (org_id, task_id, side, kind, text, author_id, created_at)
select :'org', id, x.side, 'message', 'Старое слово по заявке ' || g, case when x.side = 'staff' then :'dispatcher'::uuid end, at + interval '1 hour' from m cross join (values ('resident'), ('staff')) x(side);
insert into channel.task_ratings (task_id, org_id, resident_id, score, created_at) select id, :'org', resident, 1 + g % 5, at + interval '7 hours' from m where g % 3 = 0 and not cancelled;

-- Люди: входы и дежурства.
insert into auth.sessions (token_hash, org_id, person_id, client, created_at, expires_at, revoked_at)
select sha256(('history-' || k)::bytea), :'org', case when k % 2 = 0 then :'dispatcher'::uuid else :'worker'::uuid end, 'web', now() - k * interval '6 hours', now() - k * interval '5 hours', now() - k * interval '5 hours' from generate_series(20, 2900) k;
insert into auth.login_events (org_id, person_id, at, result, client) select :'org', :'worker', now() - k * interval '6 hours', 'success', 'web' from generate_series(20, 2900) k;
insert into core.duty_shifts (org_id, service_id, person_id, starts_at, ends_at)
select :'org', :'area', case when k % 2 = 0 then :'worker'::uuid else :'worker2'::uuid end, now() - interval '3 days' - k * interval '12 hours', now() - interval '3 days' - k * interval '12 hours' + interval '12 hours' from generate_series(1, 1450) k;
update core.organizations set signals_since = now() - interval '735 days' where id = :'org';
commit;
analyze;
select (select count(*) from core.tasks where org_id = :'org') || ' заявок, ' || (select count(*) from audit.journal where org_id = :'org') || ' записей журнала, ' || (select count(*) from core.signals where org_id = :'org') || ' сигналов, '
  || (select count(*) from channel.outbox where org_id = :'org') || ' сообщений жителям';
