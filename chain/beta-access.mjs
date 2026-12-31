// Действующие ограничения доступа по ролям — все действия ядра подряд, список и права берутся из договора собранного ядра.
// 1. У роли нет права — любое действие с ним отвечает 403. 2. Право есть, но заявка, дом и житель чужие — данных в ответах нет,
// изменить ничего нельзя. 3. Своим всё видно: иначе пустой ответ сошёл бы за защиту. Данные выдуманные.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { money } from './beta-money.mjs';
import { need, step } from './programs.mjs';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xda, 0, 4, 0, 0, 1, 0xff, 0xd9]);
/** Всё, что по заявке и лицевому счёту знает только тот, кому это нужно для работы. */
const SECRET = {
  phone: '9000000051', words: 'Тайные слова жителя', premise: 'кв. 951', note: 'Тайная запись работника', report: 'Тайный отчёт',
  payer: 'Тайнов', payerPhone: '9000000052',
};
const leaks = (text) => Object.entries(SECRET).filter(([, v]) => text.includes(v)).map(([k]) => k);

/** Кому открыто самое важное. Права берутся из договора, поэтому лишнее право, выданное там по ошибке, видно только отсюда. */
const ONLY = {
  'accounts.view': ['chief', 'director', 'dispatcher'], 'debts.view': ['director'], 'charges.view': ['director'], 'payments.view': ['director'],
  'receipts.view': ['director'], 'power.manage': ['director'], 'readings.manage': ['director'],
  'journal.view': ['admin', 'chief', 'director', 'personnel'], 'tasks.assign': ['chief', 'dispatcher', 'master'], 'tasks.confirm': ['chief'],
  'tasks.cancel': ['chief', 'dispatcher'], 'tasks.handover': ['chief', 'dispatcher'], 'people.appoint': ['admin', 'personnel'],
  'people.manage': ['admin', 'chief', 'personnel'], 'people.privileged': ['admin'], 'settings.manage': ['admin'],
};

const contract = (name) => JSON.parse(readFileSync(join(need('CHAIN_SRC'), 'server/contract', name), 'utf8'));

const WORDS = ['проверка', 'proverka', '1', '123456', '12345678', '2026-12', '2026-12-01', '08:00', 'T1', 'a'.repeat(64)];

/** Самое короткое тело, которое проходит проверку формы: иначе вместо отказа по правам пришла бы ошибка в поле. */
function sample(schema, all) {
  if (!schema) return undefined;
  if (schema.$ref) return sample(all[schema.$ref.split('/').at(-1)], all);
  if (schema.const !== undefined) return schema.const;
  if (schema.enum) return schema.enum[0];
  const variants = schema.oneOf ?? schema.anyOf;
  if (variants) return sample(variants[0], all);
  if (schema.allOf) {
    const parts = schema.allOf.map((x) => sample(x, all));
    return typeof parts[0] === 'object' ? Object.assign({}, ...parts) : parts[0];
  }
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  if (type === 'object' || schema.properties) {
    const props = Object.keys(schema.properties ?? {});
    const names = schema.required?.length ? schema.required : props.slice(0, schema.minProperties ?? 0);
    return Object.fromEntries(names.map((k) => [k, sample(schema.properties?.[k] ?? {}, all)]));
  }
  if (type === 'array') return Array.from({ length: schema.minItems ?? 0 }, () => sample(schema.items, all));
  if (type === 'integer' || type === 'number') return Math.max(schema.minimum ?? 1, 1);
  if (type === 'boolean') return true;
  if (schema.format === 'uuid') return randomUUID();
  if (schema.format === 'date-time') return new Date().toISOString();
  if (schema.format === 'date') return new Date().toISOString().slice(0, 10);
  if (schema.pattern) return WORDS.find((w) => new RegExp(schema.pattern).test(w)) ?? '';
  return 'проверка'.padEnd(schema.minLength ?? 0, 'а').slice(0, schema.maxLength ?? 100);
}

export async function access({ core, call, check }, s, other) {
  const { operations } = contract('rights.json');
  const { paths, components } = contract('openapi.json');
  const closed = operations.filter((o) => !o.public && o.permission);

  // Вторая служба того же вида: у неё те же роли, но заявка и дом — первой.
  const area2 = await call(s.admin, 'POST', '/services', { title: 'ЖЭУ-проверка-2', deliveryMode: 'via_master' });
  const master = await s.person('Проверка Мастер', 'acc-master', ['master'], 'master');
  const mate = await s.person('Проверка Напарник', 'acc-mate', ['worker'], 'worker');
  const chief2 = await s.person('Проверка Начальник-2', 'acc-chief2', ['chief'], 'chief', area2.id);
  const master2 = await s.person('Проверка Мастер-2', 'acc-master2', ['master'], 'master', area2.id);
  const worker2 = await s.person('Проверка Работник-2', 'acc-worker2', ['worker'], 'worker', area2.id);
  const director = await s.person('Проверка Директор', 'acc-director', ['director']);
  const hr = await s.person('Проверка Кадры', 'acc-hr', ['personnel']);
  const admin = { id: randomUUID(), name: 'Администратор', token: s.admin };

  await call(s.admin, 'PUT', '/houses/services', { items: [{ houseId: s.house.id, serviceId: s.area.id }] });
  const push = (path, items, extra = {}) => call(s.agentKey, 'POST', `/integration/${path}`, { connector: 'accounting', readAt: new Date().toISOString(), items, ...extra });
  await push('accounts', [{ externalId: 'a1', number: '900001', houseExternalId: 'h1', premise: '951', active: true }]);
  await push('contacts', [{ accountExternalId: 'a1', payerName: `${SECRET.payer} Т. Т.`, phones: [{ number: `+7${SECRET.payerPhone}`, kind: 'mobile' }] }], { full: true, fullEnd: true, cursor: 'c1' });

  const task = await call(s.dispatcher.token, 'POST', '/tasks', {
    workTypeId: s.wt.id, serviceId: s.area.id, title: 'Течь', description: SECRET.words, applicantPhone: `+7${SECRET.phone}`,
    address: { houseId: s.house.id, text: 'ул. Выдуманная, 15', premise: SECRET.premise },
  });
  await call(s.chief.token, 'POST', `/tasks/${task.id}/assign`, { assigneeId: s.worker.id });
  await call(s.worker.token, 'POST', `/tasks/${task.id}/start`, {});
  await call(s.worker.token, 'POST', `/tasks/${task.id}/notes`, { text: SECRET.note });
  const photo = await fetch(`${core}/tasks/${task.id}/photos`, { method: 'POST', headers: { authorization: `Bearer ${s.worker.token}`, 'content-type': 'image/jpeg' }, body: JPEG }).then((r) => r.json());
  // Отчёт ждёт обещанное фото, поэтому заявка остаётся открытой, а чужие действия с ней — возможными.
  const now = new Date().toISOString();
  const [reportId, reportPhoto] = [randomUUID(), randomUUID()];
  await call(s.worker.token, 'POST', `/tasks/${task.id}/reports`, { id: reportId, text: SECRET.report, photoIds: [reportPhoto], performedAt: now, composedAt: now, sentAt: now });
  const account = (await call(s.dispatcher.token, 'GET', '/accounts?q=900001')).items[0];

  const known = {
    taskId: task.id, photoId: photo.id, reportId, houseId: s.house.id, serviceId: s.area.id, accountId: account.id, personId: s.worker.id, workTypeId: s.wt.id,
  };
  const parameters = (o) => [...(paths[o.path].parameters ?? []), ...(paths[o.path][o.method.toLowerCase()].parameters ?? [])]
    .map((p) => (p.$ref ? components.parameters[p.$ref.split('/').at(-1)] : p));
  const address = (o) => o.path.replace(/\{(\w+)\}/g, (_, k) => known[k] ?? sample(parameters(o).find((p) => p.name === k)?.schema ?? { format: 'uuid' }, components.schemas));
  const query = (o) => {
    const must = parameters(o).filter((p) => p.in === 'query' && p.required);
    const value = (p) => known[p.name] ?? (p.name === 'q' ? SECRET.payer : sample(p.schema, components.schemas));
    return must.length ? `?${must.map((p) => `${p.name}=${encodeURIComponent(value(p))}`).join('&')}` : '';
  };
  const request = async (who, o, over = {}, path = address(o) + query(o)) => {
    const content = paths[o.path][o.method.toLowerCase()].requestBody?.content ?? {};
    const [type, spec] = Object.entries(content)[0] ?? [];
    const made = type === 'application/json' ? sample(spec.schema, components.schemas) : undefined;
    // Поля, которых в теле нет, не добавляем: лишнее поле — ошибка формы, а не отказ по правам.
    const body = made && typeof made === 'object' ? Object.fromEntries(Object.entries(made).map(([k, v]) => [k, over[k] ?? v])) : made;
    const res = await fetch(core + path, {
      method: o.method,
      headers: { authorization: `Bearer ${who.token}`, 'idempotency-key': randomUUID(), ...(type ? { 'content-type': type.includes('*') ? 'image/jpeg' : type } : {}) },
      body: !type ? undefined : body !== undefined ? JSON.stringify(body) : JPEG,
    });
    const text = await res.text();
    // Отказ не по правам, а по форме или по числу запросов ничего не доказывает.
    if (res.status === 429 || res.status >= 500) throw new Error(`${o.method} ${path}: ${res.status} ${text.slice(0, 200)}`);
    return { status: res.status, text };
  };

  // 1. Нет права — отказ, что бы ни прислали.
  const { roles } = contract('rights.json');
  const extra = Object.entries(ONLY).filter(([p, who]) => roles.filter((r) => r.grants.some((g) => g.permission === p)).map((r) => r.code).sort().join() !== who.join());
  check('важные права ровно у тех ролей, у которых решено', extra.length === 0, extra.map(([p]) => p).join());
  for (const [title, who] of [['работник', s.worker], ['мастер', master], ['начальник', s.chief], ['диспетчер', s.dispatcher], ['директор', director], ['кадры', hr], ['администратор', admin]]) {
    const mine = new Set((await call(who.token, 'GET', '/me')).grants.map((g) => g.permission));
    const denied = closed.filter((o) => !mine.has(o.permission));
    const wrong = [];
    for (const o of denied) {
      const r = await request(who, o);
      if (r.status !== 403) wrong.push(`${o.method} ${o.path} ${r.status}`);
    }
    check(`${title}: ${denied.length} действий без права закрыты`, denied.length > 0 && wrong.length === 0, wrong.join('; '));
  }

  // 2. Право есть, а заявка, дом и житель чужие.
  const before = JSON.stringify([await call(s.chief.token, 'GET', `/tasks/${task.id}`), (await call(s.chief.token, 'GET', `/tasks/${task.id}/history`)).items.length]);
  const reads = closed.filter((o) => o.method === 'GET');
  const writes = closed.filter((o) => o.method !== 'GET' && /\{(taskId|reportId)\}/.test(o.path));
  const search = [SECRET.phone, SECRET.words, SECRET.premise, `№${task.number}`].map((q) => `/tasks?q=${encodeURIComponent(q)}`);
  const strangers = [
    ['начальник другой службы', chief2], ['мастер другой службы', master2], ['работник другой службы', worker2], ['напарник из той же службы', mate],
    ['кадры', hr], ['администратор', admin], ['диспетчер другой организации', other.dispatcher], ['администратор другой организации', { id: randomUUID(), token: other.admin }],
  ];
  const list = closed.find((o) => o.operationId === 'listTasks');
  for (const [title, who] of strangers) {
    const seen = [];
    for (const o of reads) {
      const r = await request(who, o);
      if (r.status === 400 && !r.text.includes('не найден')) seen.push(`${o.path}: запрос не проверен, 400`);
      if (leaks(r.text).length) seen.push(`${o.path}: ${leaks(r.text)}`);
    }
    for (const path of search) {
      const r = await request(who, list, {}, path);
      if (r.status === 200 && JSON.parse(r.text).items.some((t) => t.id === task.id)) seen.push(path);
    }
    check(`${title}: в ${reads.length} ответах и поиске нет данных чужой заявки и жителя`, seen.length === 0, seen.join('; '));
    const passed = [];
    for (const o of writes) {
      const r = await request(who, o, { assigneeId: who.id, serviceId: area2.id, workTypeId: s.wt.id });
      // Напарник видит свободные заявки своей службы и вправе узнать, что эту уже взяли.
      const taken = who === mate && o.operationId === 'takeTask' && r.text.includes('already_taken');
      if (r.status !== 403 && r.status !== 404 && !taken) passed.push(`${o.method} ${o.path} ${r.status} ${r.text.slice(0, 80)}`);
    }
    check(`${title}: ${writes.length} действий с чужой заявкой не проходят`, passed.length === 0, passed.join('; '));
  }
  const after = JSON.stringify([await call(s.chief.token, 'GET', `/tasks/${task.id}`), (await call(s.chief.token, 'GET', `/tasks/${task.id}/history`)).items.length]);
  check('после всех попыток заявка и её история не изменились', before === after);

  // Соседняя служба со своей заявкой в том же доме узнаёт о чужой работе, но не о жителе (требование владельца 25.12).
  await call(s.dispatcher.token, 'POST', '/tasks', { workTypeId: s.wt.id, serviceId: area2.id, title: 'Другая работа', address: { houseId: s.house.id, text: 'ул. Выдуманная, 15' } });
  const house = await call(chief2.token, 'GET', `/houses/${s.house.id}/now`);
  const alien = house.tasks.find((t) => t.id === task.id);
  check('служба со своей заявкой в доме видит чужую без данных жителя', !!alien && !alien.visible && alien.assigneeName === null && leaks(JSON.stringify(house)).length === 0, JSON.stringify(alien ?? null));

  // 3. Кому заявка нужна для работы, видит всё.
  for (const [title, who] of [['исполнитель', s.worker], ['мастер службы', master], ['начальник службы', s.chief], ['диспетчер', s.dispatcher], ['директор', director]]) {
    const t = await call(who.token, 'GET', `/tasks/${task.id}`);
    const notes = await call(who.token, 'GET', `/tasks/${task.id}/notes`);
    check(`${title}: видит телефон, квартиру, слова жителя и записи`, ['phone', 'words', 'premise', 'note'].every((k) => leaks(JSON.stringify([t, notes])).includes(k)));
  }
  const card = JSON.stringify(await call(s.chief.token, 'GET', `/accounts/${account.id}`));
  check('начальник службы, где стоит дом, видит карточку жителя', leaks(card).includes('payer') && leaks(card).includes('payerPhone'));
  await money({ call, check, push, request }, {
    account, house: s.house, reads, director,
    staff: [['исполнитель', s.worker], ['мастер', master], ['начальник', { ...s.chief, seesCard: true }], ['диспетчер', { ...s.dispatcher, seesCard: true }], ['кадры', hr], ['администратор', admin]],
  });
  step(`проверено действий ядра: ${closed.length}`);
}
