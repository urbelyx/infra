-- Словарь «жалоба из MAX → вид работ» для ИРКЦ, по образцу словаря звонков учётной системы (connector accounting).
-- Бот определяет вид неисправности (urbelyx/server, channel/service/problem-words.ts); здесь — какой вид работ ему соответствует.
-- Служба задачи берётся так же, как у звонков: из вида работ (если он важнее дома) или участок дома; без вида работ — диспетчер.
-- Течь бот уточняет по тому, что течёт (server channel/service/topic-code.ts), как «Течь трубы отопления / ГВС / ХВС / канализации»
-- в словаре звонков. Не указаны (идут диспетчеру): pipe_leak без уточнения («течёт кран» — как «Протечка» в словаре звонков),
-- intercom_door, garbage_chute, lift_failure (у ИРКЦ нет таких видов работ; домофоны — сторонние организации, бот даёт справку).
-- Запуск: docker compose --env-file .env -f compose.yaml exec -T db psql -U postgres -d urbelyx -v ON_ERROR_STOP=1 -v org=<номер организации> < migrate/irkc-messenger-topics.sql
-- Повторный запуск ничего не задваивает. Строки других подключений не трогаются.
begin;
create temp table want (kind text, work_type text) on commit drop;
insert into want values
  ('explosion', 'emergency'),
  ('gas', 'emergency'),
  ('sewer_blockage', 'sewer'),
  ('roof_leak', 'roof'),
  ('no_heating', 'heating'),
  ('weak_heating', 'heating'),
  ('no_electricity', 'power'),
  ('electrical_fault', 'power'),
  ('stairway_light', 'power'),
  ('no_hot_water', 'gvs'),
  ('no_water', 'hvs'),
  ('pipe_leak.heating', 'heating'),
  ('pipe_leak.gvs', 'gvs'),
  ('pipe_leak.hvs', 'hvs'),
  ('pipe_leak.sewer', 'sewer');

select set_config('urbelyx.import_org', :'org', true);

-- Все виды работ должны быть у организации: иначе остановка, ничего не меняется.
do $$
declare missing text;
begin
  select string_agg(distinct w.work_type, ', ') into missing
  from want w where not exists (select 1 from core.work_types t where t.org_id = current_setting('urbelyx.import_org')::uuid and t.code = w.work_type);
  if missing is not null then raise exception 'Нет видов работ у организации: %', missing; end if;
end $$;

insert into integration.topic_codes (org_id, connector, topic_code, work_type_id)
select :'org', 'messenger', w.kind, t.id from want w join core.work_types t on t.org_id = :'org' and t.code = w.work_type
on conflict (org_id, connector, topic_code) do update set work_type_id = excluded.work_type_id;

insert into audit.journal (org_id, action, object_type, details)
values (:'org', 'integration.topic_codes', 'dictionary', jsonb_build_object('connector', 'messenger', 'count', (select count(*) from want), 'by', 'migrate/irkc-messenger-topics.sql'));

select 'словарь messenger: ' || count(*) from integration.topic_codes where org_id = :'org' and connector = 'messenger';
commit;
