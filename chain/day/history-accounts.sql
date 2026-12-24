-- Копия учётной системы по размерам настоящей: 1200 домов, 29 тысяч лицевых счетов, долги и квитанции по месяцам, оплаты, приборы и показания,
-- привязки счетов в боте, файлы показаний, отключения света за долг, домовые чаты. Идёт сразу после history.sql, переменные те же.
\set ON_ERROR_STOP on
begin;
set local session_replication_role = replica;

-- Дома: 274 своих уже есть, остальные без участка. Семь счетов из десяти — в своих домах.
insert into core.houses (org_id, address, address_norm, address_tokens)
select :'org', jsonb_build_object('text', 'ул. Архивная, ' || k, 'street', 'Архивная', 'number', k::text), 'ул архивная ' || k, array['архивная', k::text] from generate_series(1, 926) k;
create temp table h on commit drop as
  select id, address, address_norm, address_tokens, row_number() over (order by address->>'street' desc, id) - 1 as k from core.houses where org_id = :'org' and address->>'street' in ('Историческая', 'Архивная');
insert into integration.houses (org_id, connector, external_id, address, address_norm, address_tokens, floors, entrances, built_year, active, read_at)
select :'org', 'accounting', 'history-' || k, address, address_norm, address_tokens, 5, 4, 1975, true, now() from h;
insert into core.house_links (org_id, connector, external_id, house_id, is_primary) select :'org', 'accounting', 'history-' || k, id, true from h;

create temp table a on commit drop as
select n, 'history-' || n as ext, gen_random_uuid() as id, case when n < 20000 then n % 274 else 274 + n % 926 end as house, case when n < 20000 then 1 + n / 274 else 1 + (n - 20000) / 926 end as premise, n % 15 > 0 as active
from generate_series(0, 28999) n;
insert into integration.accounts (id, org_id, connector, external_id, number, house_external_id, premise, entrance, floor, opened_on, active, read_at)
select id, :'org', 'accounting', ext, (800000000 + n)::text, 'history-' || house, premise::text, '1', '2', '2010-01-01', active, now() from a;
insert into integration.contacts (org_id, connector, account_external_id, payer_name, phones, phone_keys, active, read_at)
select :'org', 'accounting', ext, 'Плательщик ' || n, jsonb_build_array(jsonb_build_object('number', '+7902' || lpad(n::text, 7, '0'), 'kind', 'mobile')), array['902' || lpad(n::text, 7, '0')], true, now() from a;

-- Долги: действующий снимок каждого месяца и десять заменённых ночных за последний.
create temp table ds on commit drop as
select k, gen_random_uuid() as id, date_trunc('month', now()) - greatest(k, 0) * interval '1 month' as month from generate_series(-10, 11) k;
insert into integration.debt_snapshots (id, org_id, connector, period, mark, complete, status, read_at)
select id, :'org', 'accounting', to_char(month, 'YYYY-MM'), 'history-' || k, true, case when k < 0 then 'replaced' else 'current' end, now() - interval '1 hour' - abs(k) * interval '1 day' from ds;
insert into integration.debts (snapshot_id, org_id, account_external_id, amount, overdue_months, power_off_since)
select ds.id, :'org', a.ext, a.n % 97 * 137.5 - 400, a.n % 14, case when a.n % 100 = 0 then current_date - a.n % 300 end from ds cross join a where a.n % 5 < 3;
insert into integration.debt_first_seen (org_id, connector, account_external_id, first_seen_at) select :'org', 'accounting', ext, now() - n % 700 * interval '1 day' from a where n % 5 < 3;

create temp table rs on commit drop as select k, gen_random_uuid() as id, date_trunc('month', now()) - k * interval '1 month' as month from generate_series(0, 11) k;
insert into integration.receipt_snapshots (id, org_id, connector, period, mark, complete, status, read_at)
select id, :'org', 'accounting', to_char(month, 'YYYY-MM'), 'history-' || k, true, 'current', now() - interval '1 hour' from rs;
insert into integration.receipts (snapshot_id, org_id, account_external_id, opening_balance, charged, paid, to_pay, closing_balance)
select rs.id, :'org', a.ext, 100, 2500 + a.n % 900, 2000, 600 + a.n % 5000, 600 from rs cross join a;
insert into integration.payments (org_id, connector, external_id, account_external_id, paid_on, amount, period, channel, read_at)
select :'org', 'accounting', 'history-' || a.n || '-' || k, a.ext, current_date - k * 30 - a.n % 28, 2000 + a.n % 900, to_char(now() - k * interval '30 days', 'YYYY-MM'), 'bank', now() from a cross join generate_series(1, 8) k;

create temp table m on commit drop as select a.n, a.ext, k, 'history-' || a.n || '-' || k as meter from a cross join generate_series(1, 2) k where a.active;
insert into integration.meters (org_id, connector, external_id, account_external_id, service, serial_number, digits, installed_on, verified_on, next_verification_on, tariffs, active, read_at)
select :'org', 'accounting', meter, ext, case k when 1 then 'ХВС' else 'Электроэнергия' end, 'СН' || n || k, 6, '2020-01-01', '2020-01-01', current_date + (n % 1500 - 200), 1, true, now() from m;
insert into integration.readings (org_id, connector, external_id, meter_external_id, account_external_id, read_on, period, value, consumption, input_type, tariff, read_at)
select :'org', 'accounting', meter || '-' || x, meter, ext, current_date - x * 30, to_char(now() - x * interval '30 days', 'YYYY-MM'), 1000 - x * 10, 10, '1', 0, now() from m cross join generate_series(1, 6) x;

-- Бот: привязанные счета, показания жителей и собранные из них файлы.
create temp table l on commit drop as
select r.id as resident, r.external_id as chat, gen_random_uuid() as id, a.n, a.ext from (select id, external_id, row_number() over (order by external_id) - 1 as k from channel.residents where org_id = :'org' and name like 'Старый житель %') r join a on a.n = r.k * 6 + 1;
insert into channel.account_links (id, org_id, resident_id, channel, chat_id, connector, account_external_id, status, method, reason, phone_key, created_at)
select id, :'org', resident, 'max', chat, 'accounting', ext, case when n % 40 = 1 then 'pending' else 'confirmed' end, case when n % 40 = 1 then null else 'phone' end, case when n % 40 = 1 then 'phone_mismatch' end, '902' || lpad(n::text, 7, '0'), now() - n % 700 * interval '1 day' from l;
create temp table e on commit drop as select k, gen_random_uuid() as id from generate_series(0, 23) k;
insert into integration.readings_exports (id, org_id, file_name, body, sha256, rows, status, created_at, created_by, decided_at, decided_by)
select id, :'org', 'X_' || to_char(now() - (k + 1) * interval '30 days', 'YYYYMMDD') || '_1.xml', repeat('<reading/>', 20000), encode(sha256(id::text::bytea), 'hex'), 1500, 'checked', now() - (k + 1) * interval '30 days', :'dispatcher', now() - (k + 1) * interval '30 days', :'dispatcher' from e;
insert into channel.meter_submissions (org_id, resident_id, link_id, connector, meter_external_id, account_external_id, value, previous_value, previous_read_on, status, problem, export_id, created_at)
select :'org', l.resident, l.id, 'accounting', 'history-' || l.n || '-1', l.ext, 1100 - e.k, 1000 - e.k, current_date - 30, 'exported', null, e.id, now() - (e.k + 1) * interval '30 days' from l cross join e where l.n % 40 <> 1;
insert into channel.meter_submissions (org_id, resident_id, link_id, connector, meter_external_id, account_external_id, value, previous_value, previous_read_on, status, problem, created_at)
select :'org', l.resident, l.id, 'accounting', 'history-' || l.n || '-2', l.ext, 1100, 1000, current_date - 30, case when l.n % 9 = 1 then 'review' else 'accepted' end, case when l.n % 9 = 1 then 'jump' end, now() - interval '1 day' from l where l.n % 40 <> 1;

-- Отключения света за долг (по старым заявкам) и домовые чаты с темами за неделю.
insert into core.task_field_work (task_id, org_id, kind, account_id, debt, months, notice_delivered_on, notice_method, outcome, result_at, entered_at, entered_by, created_at)
select t.id, :'org', case when t.number % 2 = 0 then 'cutoff' else 'restore' end, a.id, 5000, 4, t.created_at::date, 'hand', 'done', t.done_at, t.closed_at, :'dispatcher', t.created_at
from core.tasks t join a on a.n = t.number % 29000 where t.org_id = :'org' and t.source_external_id like 'history-%' and t.number % 25 = 7;
insert into channel.house_chats (org_id, channel, chat_id, title, house_id, last_message_at, linked_at, linked_by, created_at)
select :'org', 'max', '-' || (700000000 + k), 'Старый чат ' || k, case when k % 10 > 0 then id end, now() - interval '1 day', now() - interval '300 days', :'dispatcher', now() - interval '300 days' from h where k < 274;
insert into channel.house_chat_topics (org_id, house_chat_id, problem, summary, status, first_at, last_at)
select :'org', c.id, 'pipe_leak', 'Старая тема ' || x, 'closed', now() - x * interval '10 hours', now() - x * interval '10 hours' from channel.house_chats c cross join generate_series(1, 12) x where c.org_id = :'org';
insert into integration.stream_state (org_id, connector, stream, cursor, last_read_at, last_full_at)
select :'org', 'accounting', x, null, now(), now() from unnest(array['accounts', 'debts', 'payments', 'receipts']) x on conflict do nothing;
commit;
analyze;
select (select count(*) from integration.accounts where org_id = :'org') || ' лицевых счетов, ' || (select count(*) from integration.debts where org_id = :'org') || ' строк долгов, '
  || (select count(*) from integration.readings where org_id = :'org') || ' показаний';
