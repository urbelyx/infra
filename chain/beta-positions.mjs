// Один человек в двух службах с разной должностью (договор с 0.52.0): в одной мастер или начальник, в другой работник.
// Чужая заявка той службы ему не видна, своя видна и выполняется, распоряжается он только у себя. Сюда же ожидание: откладывает так же.
import { PASSWORD } from './seed.mjs';

const DAY = 86_400_000;

export async function positions({ call, check }, s) {
  const b = await call(s.admin, 'POST', '/services', { title: 'Аварийная-проверка-2', deliveryMode: 'via_master' });
  const two = async (name, login, roles, position) => {
    const p = await s.person(name, login, roles, position);
    await call(s.admin, 'PATCH', `/people/${p.id}`, { memberships: [{ serviceId: s.area.id, position }, { serviceId: b.id, position: 'worker' }], reason: 'проверка' });
    p.token = (await call(null, 'POST', '/auth/login', { login: p.login, password: PASSWORD, client: 'web' })).token;
    return p;
  };
  const master = await two('Проверка Мастер-двух', 'pos-master', ['master'], 'master');
  const chief = await two('Проверка Начальник-двух', 'pos-chief', ['chief'], 'chief');
  const mate = await s.person('Проверка Сосед', 'pos-mate', ['worker'], 'worker', b.id);
  let n = 0;
  const task = async (serviceId, to) => {
    const t = await call(s.dispatcher.token, 'POST', '/tasks', { workTypeId: s.wt.id, title: 'Течь', serviceId, address: { text: `ул. Другая, ${++n}` } });
    return to ? call(s.dispatcher.token, 'POST', `/tasks/${t.id}/assign`, { assigneeId: to.id }) : t;
  };
  const [here, foreign, mine] = [await task(s.area.id), await task(b.id, mate), await task(b.id, master)];

  const me = await call(master.token, 'GET', '/me');
  const where = me.grants.find((g) => g.permission === 'tasks.assign')?.serviceIds ?? [];
  check('должности: ядро называет мастеру только его службу', where.length === 1 && where[0] === s.area.id, JSON.stringify(where));

  const status = (p, method, path, body) => call(p.token, method, path, body).then(() => 200, (e) => e.status);
  const until = new Date(Date.now() + 3 * DAY).toISOString().slice(0, 10);
  const wait = { reason: 'material', until };
  const cases = [
    ['мастер отдаёт заявку своей службы', 200, master, 'POST', `/tasks/${here.id}/assign`, { assigneeId: s.worker.id }],
    ['мастер откладывает заявку своей службы', 200, master, 'POST', `/tasks/${here.id}/wait`, wait],
    ['мастер продолжает её раньше срока', 200, master, 'DELETE', `/tasks/${here.id}/wait`],
    ['чужая заявка соседей ему не видна', 404, master, 'GET', `/tasks/${foreign.id}`],
    ['отдать чужую заявку соседей нельзя', 404, master, 'POST', `/tasks/${foreign.id}/assign`, { assigneeId: master.id }],
    ['отложить чужую заявку соседей нельзя', 404, master, 'POST', `/tasks/${foreign.id}/wait`, wait],
    ['начальник соседям заявку не отменяет', 404, chief, 'POST', `/tasks/${foreign.id}/cancel`, { reason: 'проверка' }],
    ['свою заявку у соседей видит', 200, master, 'GET', `/tasks/${mine.id}`],
    ['отдать её другому не может', 403, master, 'POST', `/tasks/${mine.id}/assign`, { assigneeId: mate.id }],
    ['начинает', 200, master, 'POST', `/tasks/${mine.id}/start`, {}],
    ['откладывает', 200, master, 'POST', `/tasks/${mine.id}/wait`, wait],
    ['диспетчер отложить не может', 403, s.dispatcher, 'POST', `/tasks/${mine.id}/wait`, wait],
    ['сам снимает ожидание', 200, master, 'DELETE', `/tasks/${mine.id}/wait`],
  ];
  for (const [name, expected, ...request] of cases) {
    const got = await status(...request);
    check(`должности: ${name}`, got === expected, `ответ ${got}, ждали ${expected}`);
  }
  const listed = (await call(master.token, 'GET', '/tasks?limit=100')).items.map((t) => t.id);
  check('должности: в списке своя служба и только свои у соседей', listed.includes(here.id) && listed.includes(mine.id) && !listed.includes(foreign.id), `${listed.length}`);
}
