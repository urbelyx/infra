// Массовые случаи: авария одного дома, отключение, звонки, накопившиеся за время простоя, остановка ядра под нагрузкой.
const G = 'Массовые';
const many = (n, fn) => Promise.all(Array.from({ length: n }, (_, i) => fn(i)));

export function massScenes({ book, people, staff, town, call, size, restart }) {
  const { area, area2 } = town.services;
  const s = town.staff;
  const scene = (name, want, play) => book.scene(G, name, want, play);
  const listOf = async (q) => {
    const items = [];
    for (let cursor = ''; cursor !== null;) {
      const page = await call(s.dispatcher.token, 'GET', `/tasks?limit=100&${q}${cursor && `&cursor=${encodeURIComponent(cursor)}`}`);
      items.push(...page.items);
      cursor = page.nextCursor ?? null;
    }
    return items;
  };

  return {
    /** Много жителей и звонков об одной беде одного дома в одно время. */
    accident: () => scene(`авария одного дома: ${size.accident} жителей и ${size.accident} звонков сразу`, 'каждое обращение отдельной заявкой, одна группа аварии, один аварийный сигнал; до «Авария устранена» работу не принять', async (check) => {
      const calls = staff.pushCalls(Array.from({ length: size.accident }, (_, i) => staff.phoneCall('Озёрная 1', 'ТЕПЛО', `нет отопления, звонок ${i}`)));
      const from = Date.now();
      const written = await many(size.accident, (i) => people.resident(`Авария ${i}`).apply(`Холодная батарея, Озёрная 1 кв ${100 + i}`));
      const slowest = Math.round((Date.now() - from) / 1000);
      check('звонки приняты', (await calls).created, size.accident);
      const tasks = await listOf(`houseId=${town.houses['Озёрная 1']}`);
      const numbers = new Set(written.map((r) => r.number));
      check('у каждого жителя свой номер', numbers.size, size.accident);
      tasks.forEach((t) => book.expect(t.id, `авария: ${t.description}`, { first: area.id }));
      check('заявок', tasks.length, size.accident * 2);
      check('все номера жителей на месте', written.every((r) => tasks.some((t) => t.number === r.number)));
      const groups = await staff.until('все в одной аварии', async () => {
        const g = new Set((await listOf(`houseId=${town.houses['Озёрная 1']}`)).map((t) => t.emergencyGroup));
        return g.size === 1 && [...g][0] ? [...g] : null;
      });
      const alarms = (await call(s.dispatcher.token, 'GET', '/signals?scope=all')).items.filter((x) => x.kind === 'emergency' && x.subjectId === groups[0]);
      check('аварийный сигнал один', alarms.length, 1);
      const done = tasks[0].id;
      await staff.act(s.chief, done, 'assign', { assigneeId: s.worker2.id });
      await staff.act(s.worker2, done, 'start');
      await staff.closeDanger(check, done, { worker: s.worker2, chief: s.chief });
      check('остальные заявки аварии открыты', (await listOf(`houseId=${town.houses['Озёрная 1']}`)).filter((t) => t.status === 'new').length, tasks.length - 1);
      return `${tasks.length} заявок, одна группа, последний житель получил номер за ${slowest} с`;
    }),

    outage: () => scene(`массовое отключение: ${size.outage} жителей и ${size.outage} звонков`, 'жителям названы причина и срок, ремонтных заявок нет, своя поломка идёт в работу', async (check) => {
      const houseIds = ['Степная 6', 'Степная 7'].map((h) => town.houses[h]);
      const o = await call(s.dispatcher.token, 'POST', '/outages', { resource: 'cold_water', kind: 'emergency', reason: 'Порыв на вводе', source: { kind: 'dispatcher' },
        actualStartAt: new Date(Date.now() - 3_600_000).toISOString(), plannedEndAt: new Date(Date.now() + 3 * 3_600_000).toISOString(), places: houseIds.map((houseId) => ({ houseId })) });
      await call(s.dispatcher.token, 'POST', `/outages/${o.id}/confirm`, {});
      // Списком подтверждаются только звонки, где понятны все слова: с чужим словом ядро просит решить отдельно.
      const items = Array.from({ length: size.outage }, (_, i) => staff.phoneCall(i % 2 ? 'Степная 6' : 'Степная 7', 'ВОДА', `нет холодной воды, заявка ${i}`));
      const [told, r, own] = await Promise.all([
        many(size.outage, async (i) => {
          const p = people.resident(`Отключение ${i}`);
          await p.apply(`Нет холодной воды, Степная ${i % 2 ? 6 : 7} кв ${200 + i}`, { answers: [{ on: /во всём доме или только у вас/, press: 'Во всём доме' }] });
          return p.inbox().some((m) => /Порыв на вводе/.test(m.text) && /Обещают восстановить/.test(m.text));
        }),
        staff.pushCalls(items),
        people.resident('Своя неисправность').apply('Нет холодной воды только у нас, у соседей есть, Степная 6 кв 299'),
      ]);
      check('каждому названы причина и срок', told.filter(Boolean).length, size.outage);
      check('звонки приняты', r.created, size.outage);
      const linked = await listOf(`outageId=${o.id}`);
      linked.forEach((t) => book.expect(t.id, `отключение: ${t.description}`));
      const waiting = linked.filter((t) => t.outage?.link === 'check');
      check('звонки ждут диспетчера без исполнителя', [waiting.length, waiting.every((t) => t.assigneeId === null)], [size.outage, true]);
      check('обращения жителей закрыты без ремонта', linked.filter((t) => t.status === 'closed' && t.resolution === 'outage').length, size.outage);
      for (let i = 0; i < waiting.length; i += 100) await call(s.dispatcher.token, 'POST', `/outages/${o.id}/tasks`, { taskIds: waiting.slice(i, i + 100).map((t) => t.id) });
      check('после подтверждения списком ни одной ждущей', (await listOf(`outageId=${o.id}&outageLink=check`)).length, 0);
      const mine = await staff.byNumber(own.number);
      book.expect(mine.id, 'отключение: своя неисправность', { first: area2.id });
      check('своя неисправность — обычная заявка', [mine.status, mine.outage ?? null], ['new', null]);
      await call(s.dispatcher.token, 'POST', `/outages/${o.id}/restore`, { restoredAt: new Date().toISOString() });
      return `${linked.length} обращений связано, своя неисправность №${mine.number} в работе`;
    }),

    backlog: () => scene(`звонки СТЭК после простоя: ${size.backlog}, пачками по 500, пачка повторена`, 'все приняты по одному разу, каждая пачка быстрее 60 секунд', async (check) => {
      const old = (i) => new Date(Date.now() - 10 * 3_600_000 + i * 20_000).toISOString();
      const topics = ['ТЕЧЬ', 'ТЕПЛО', 'ЗАСОР', 'ПОДЪЕЗД'];
      // Треть звонков — один дом: так бывает, когда за время простоя случилась авария.
      const items = Array.from({ length: size.backlog }, (_, i) => {
        const same = i % 3 === 0;
        return staff.phoneCall(same ? 'Озёрная 2' : `Озёрная ${3 + (i % 4)}`, same ? 'ТЕПЛО' : topics[i % 4], `звонок за время простоя ${i}`, { receivedAt: old(i) });
      });
      let slowest = 0;
      const send = async (part) => {
        const t = Date.now();
        const r = await staff.pushCalls(part);
        slowest = Math.max(slowest, (Date.now() - t) / 1000);
        return r;
      };
      let created = 0;
      for (let i = 0; i < items.length; i += 500) created += (await send(items.slice(i, i + 500))).created;
      check('принято', created, size.backlog);
      const again = await send(items.slice(0, 500));
      check('повтор пачки ничего не создал', [again.created, again.rejected.length], [0, 0]);
      const tasks = await listOf(`q=${encodeURIComponent('звонок за время простоя')}`);
      check('заявок', tasks.length, size.backlog);
      tasks.forEach((t) => book.expect(t.id, t.description, { first: area.id }));
      check('пачка быстрее 60 с', slowest < 60);
      return `${tasks.length} заявок, самая долгая пачка ${slowest.toFixed(1)} с`;
    }),

    crash: () => restart && scene(`ядро упало, пока пишут ${size.crash} жителей`, 'после подъёма каждый получил номер, дублей нет', async (check) => {
      const waiting = many(size.crash, (i) => people.resident(`Падение ${i}`).apply(`Засорилась канализация, Степная 8 кв ${300 + i}`));
      waiting.catch(() => {});
      const { downSec } = await restart(size.downSec);
      const from = Date.now();
      const done = await waiting;
      const tasks = await listOf(`houseId=${town.houses['Степная 8']}`);
      done.forEach((r) => book.expect(tasks.find((t) => t.number === r.number)?.id, `житель во время падения, №${r.number}`, { first: area2.id }));
      check('номеров', new Set(done.map((r) => r.number)).size, size.crash);
      check('заявок', tasks.length, size.crash);
      return `ядро лежало ${downSec} с, все получили номер через ${Math.round((Date.now() - from) / 1000)} с после подъёма`;
    }),
  };
}
