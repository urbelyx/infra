// Каждый запрос на чтение из договора ядра глазами каждой роли, поверх истории за два года: экран обязан открыться, без ошибки ядра и быстро.
// Список берётся из договора, поэтому новый экран или отбор попадает сюда сам; незнакомому параметру нужно дать пример значения (FILL).
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { rows } from '../load/ledger.mjs';
import { NOT_HISTORY } from './history.mjs';
import { LIMIT_MS } from './speed.mjs';

/** Обычному сотруднику такой экран не открывается, и это верно. */
const CLOSED = { '/me/login-requests': 'только с доверенного телефона' };
/** Ядро пускает с одного адреса 1200 запросов в минуту: начинаем не чаще, чтобы не получить отказ. */
const EVERY_MS = 55;

const ago = (days) => new Date(Date.now() - days * 86_400_000).toISOString();

/** Настоящие номера для адресов и отборов: последняя заявка с перепиской и фото, дом и счёт из истории. */
function samples(databaseUrl, town) {
  const org = `org_id = '${town.orgId}'`;
  const one = (sql) => rows(databaseUrl, sql)[0] ?? {};
  const task = one(`select task_id as id from channel.task_links where ${org} order by created_at desc limit 1`).id;
  const own = one(`select p.task_id as "taskId", p.id as "photoId" from core.task_photos p join core.tasks t on t.id = p.task_id where t.${org} and ${NOT_HISTORY} and p.report_id is null and p.deleted_at is null limit 1`);
  const sent = one(`select p.report_id as "reportId", p.id as "photoId" from core.task_photos p join core.tasks t on t.id = p.task_id where t.${org} and ${NOT_HISTORY} and p.report_id is not null and p.deleted_at is null limit 1`);
  const resident = one(`select m.task_id as "taskId", p.id as "photoId" from channel.photos p join channel.task_messages m on m.id = p.message_id where p.${org} limit 1`);
  const account = one(`select id from integration.accounts where ${org} and external_id = 'history-100'`).id;
  return {
    common: {
      taskId: task, personId: town.staff.worker.id, assigneeId: town.staff.worker.id, actorId: town.dispatcher.id, serviceId: town.area.id, partnerId: town.partner.id, workTypeId: town.works.day_leak.id,
      houseId: one(`select id from core.houses where ${org} and address->>'street' = 'Историческая' limit 1`).id, accountId: account, premiseId: account,
      outageId: one(`select id from core.outages where ${org} limit 1`).id, reportId: one(`select id from core.task_reports where ${org} limit 1`).id, exportId: one(`select id from integration.readings_exports where ${org} limit 1`).id,
    },
    '/tasks/{taskId}/photos/{photoId}': own, '/task-reports/{reportId}/photos/{photoId}': sent, '/tasks/{taskId}/resident-messages/photos/{photoId}': resident,
  };
}

/** Примеры значений там, где договор их не перечисляет. */
const FILL = {
  q: ['кран вечером', 'Историческая 17', '4321'], action: ['tasks.confirm', 'tasks'], objectType: ['task'], taskNumber: ['4321'], connector: ['accounting'], kind: ['stand_in'],
  minMonths: ['3'], newDays: ['30'], offset: ['1000'], after: ['1000'],
};

/** Все запросы одного адреса: без отборов, каждый отбор по одному, отрезок времени. */
function variants(path, op, shared, contract, ids) {
  const real = (x) => { while (x?.$ref) x = x.$ref.slice(2).split('/').reduce((o, k) => o[k], contract); return x ?? {}; };
  const params = [...(shared ?? []), ...(op.parameters ?? [])].map(real);
  if (params.some((p) => p.name === 'wait')) return []; // очередь для программы: чтение забирает из неё работу
  const known = { ...ids.common, ...ids[path] };
  const url = path.replace(/\{(\w+)\}/g, (_, k) => known[k] ?? `нет-${k}`);
  const filters = params.filter((p) => p.in === 'query').map((p) => {
    const schema = real(p.schema);
    const values = real(schema.items).enum ?? schema.enum ?? (schema.type === 'boolean' ? ['true', 'false'] : p.name === 'limit' ? [schema.maximum] : p.name === 'objectId' ? [known.taskId] : known[p.name] ? [known[p.name]] : FILL[p.name]);
    return { name: p.name, required: p.required, values: values ?? (['cursor', 'from', 'to'].includes(p.name) ? [] : null) };
  });
  const unknown = filters.filter((f) => !f.values).map((f) => f.name);
  const always = filters.filter((f) => f.required);
  const query = (extra) => { const q = new URLSearchParams([...always.filter((f) => f.name !== extra[0]?.[0]).map((f) => [f.name, f.values?.[0]]), ...extra]); return q.size ? `?${q}` : ''; };
  const period = filters.some((f) => f.name === 'from') ? [[['from', ago(400)], ['to', ago(300)]], [['from', ago(30)], ['to', ago(0)]]] : [];
  return [[], ...filters.flatMap((f) => (f.values ?? []).map((v) => [[f.name, v]])), ...period].map((extra) => ({ path, unknown, url: url + query(extra), title: `${path}${decodeURIComponent(query(extra)).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '…')}` }));
}

/** Обойти всё. Возвращает, что не открылось никому, где ядро ошиблось и что открывалось дольше всего. */
async function readEverything({ core, databaseUrl, town, contractFile }) {
  const { staff } = town;
  const who = { админ: town.admin, диспетчер: town.dispatcher.token, начальник: staff.chief.token, директор: staff.director.token, работник: staff.worker.token, кадры: staff.hr.token, агент: town.agentKey, бот: town.botKey, помощник: town.aiKey };
  const contract = JSON.parse(readFileSync(contractFile, 'utf8'));
  const ids = samples(databaseUrl, town);
  const seen = [];
  let next = 0;
  const get = async (role, x) => {
    await sleep(Math.max(0, next - performance.now()));
    const from = performance.now();
    next = from + EVERY_MS;
    const res = await fetch(core + x.url, { headers: { authorization: `Bearer ${who[role]}` } });
    const body = await res.text();
    seen.push({ ...x, role, status: res.status, ms: Math.round(performance.now() - from) });
    return res.ok && /json/.test(res.headers.get('content-type') ?? '') ? JSON.parse(body) : null;
  };
  const screens = Object.entries(contract.paths).filter(([, ops]) => ops.get).map(([path, ops]) => variants(path, ops.get, ops.parameters, contract, ids)).filter((list) => list.length);
  for (const [first, ...rest] of screens) {
    for (const role of Object.keys(who)) {
      const page = await get(role, first);
      if (seen.at(-1).status !== 200) continue;
      if (page?.nextCursor) await get(role, { ...first, url: `${first.url}${first.url.includes('?') ? '&' : '?'}cursor=${encodeURIComponent(page.nextCursor)}`, title: `${first.path}, вторая страница` });
      for (const x of rest) await get(role, x);
    }
  }
  const opened = new Set(seen.filter((x) => x.status === 200).map((x) => x.title));
  const never = [...new Set(seen.filter((x) => !opened.has(x.title) && !CLOSED[x.path]).map((x) => x.title))];
  return {
    запросов: seen.length, открылось: opened.size, экранов: screens.length,
    неОткрылось: never.map((t) => `${t}: ${[...new Set(seen.filter((x) => x.title === t).map((x) => x.status))].join(', ')}`),
    безПримера: [...new Set(screens.flat().flatMap((x) => x.unknown.map((u) => `${x.path} ${u}`)))],
    ошибки: seen.filter((x) => x.status >= 500 || x.status === 429).map((x) => `${x.title} (${x.role}): ${x.status}`),
    самыеДолгие: seen.filter((x) => x.status === 200).sort((a, b) => b.ms - a.ms).slice(0, 15).map(({ title, role, ms }) => ({ запрос: title, роль: role, мс: ms })),
  };
}

/** Сцена дня: идёт, пока ждём поздних сообщений, поэтому прогон не удлиняет. */
export const readScene = (book, options) => book.scene('Скорость', 'каждый экран и отбор, каждая роль, поверх истории за два года', 'всё открылось, ошибок ядра нет, дольше 3 с никто не ждал', async (check) => {
  const r = await readEverything(options);
  check('не открылось никому', r.неОткрылось, []);
  check('нет примера значения', r.безПримера, []);
  check('ошибки ядра', r.ошибки, []);
  check(`дольше ${LIMIT_MS / 1000} с`, r.самыеДолгие.filter((x) => x.мс > LIMIT_MS), []);
  const [top] = r.самыеДолгие;
  return `${r.экранов} экранов, ${r.открылось} видов с отборами, ${r.запросов} запросов; дольше всего ${top.мс} мс: ${top.запрос} (${top.роль})`;
});
