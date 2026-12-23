// Сценарии сотрудников: распределение, отказы, замещение, передача, просрочка, возврат и приёмка.
const G = 'Сотрудники';

export function staffScenes({ book, people, staff, town, call }) {
  const { area, area2, emergency, power, plumbers } = town.services;
  const s = town.staff;
  const scene = (name, want, play) => book.scene(G, name, want, play);
  const calledIn = async (item, what, service, reason = null) => {
    const r = await staff.pushCalls([item]);
    if (r.created !== 1) throw new Error(`Звонок не принят: ${JSON.stringify(r).slice(0, 200)}`);
    const t = await staff.until('заявка из звонка', async () => (await call(s.dispatcher.token, 'GET', `/tasks?q=${encodeURIComponent(item.text)}`)).items[0]);
    book.expect(t.id, what, { first: service.id, reason });
    return staff.get(t.id);
  };
  const offerOf = (who, taskId, sec) => staff.until(`предложение для «${who.name}»`, async () =>
    (await call(who.token, 'GET', '/me/offers')).items.find((o) => o.taskId === taskId), sec);

  return Promise.all([
    scene('путь заявки жителя целиком', 'назначена, фото, отчёт, возврат, доделана, принята; жителю по одному сообщению', async (check) => {
      const p = people.resident('Полный путь');
      const r = await p.apply('Течёт стояк на кухне, Мирная 8 кв 31');
      const t = await staff.byNumber(r.number);
      book.expect(t.id, 'житель, полный путь', { first: area.id, reason: null });
      await staff.act(s.chief, t.id, 'assign', { assigneeId: s.worker.id });
      await staff.act(s.worker, t.id, 'start');
      await p.hear(new RegExp(`№${r.number} .*взята в работу`), 60);
      await staff.photo(s.worker, t.id);
      await staff.act(s.worker, t.id, 'complete', { note: 'Поставил хомут' });
      check('работник сам себя не принимает', await staff.status(staff.act(s.worker, t.id, 'confirm')), 403);
      check('диспетчер работу не принимает', await staff.status(staff.act(s.dispatcher, t.id, 'confirm')), 403);
      const back = await staff.act(s.chief, t.id, 'return', { reason: 'Капает снова' });
      check('вернулась тому же работнику', [back.status, back.assigneeId], ['assigned', s.worker.id]);
      await staff.act(s.worker, t.id, 'start');
      await staff.photo(s.worker, t.id);
      await staff.act(s.worker, t.id, 'complete', { note: 'Заменил участок трубы' });
      check('принята', (await staff.act(s.chief, t.id, 'confirm')).status, 'closed');
      await p.hear(new RegExp(`№${r.number} .*выполнена`), 60);
      check('«взята в работу» один раз', p.inbox().filter((m) => /взята в работу/.test(m.text)).length, 1);
      check('фото отчётов', (await staff.get(t.id)).photoCount, 2);
      return `№${t.number} закрыта, возврат один`;
    }),
    scene('исполнитель отказался', 'заявка ушла второму, первый её больше не видит', async (check) => {
      const t = await calledIn(staff.phoneCall('Трудовая 1', 'КРАН', 'заменить кран на кухне, отказ'), 'звонок, отказ исполнителя', plumbers);
      const first = await offerOf(s.plumber1, t.id);
      await staff.act(s.plumber1, t.id, 'offer/decline', { offerId: first.id, reason: 'busy' });
      const second = await offerOf(s.plumber2, t.id);
      await staff.act(s.plumber2, t.id, 'offer/accept', { offerId: second.id });
      check('исполнитель', (await staff.get(t.id)).assigneeId, s.plumber2.id);
      check('первый не видит', await staff.status(staff.get(t.id, s.plumber1)), 404);
      return `№${t.number} у второго исполнителя`;
    }),
    scene('отказались все', 'диспетчер и начальник получили сигнал, назначает человек', async (check) => {
      const t = await calledIn(staff.phoneCall('Трудовая 2', 'КРАН', 'заменить кран в ванной, отказ всех'), 'звонок, отказались все', plumbers);
      for (const who of [s.plumber1, s.plumber2]) await staff.act(who, t.id, 'offer/decline', { offerId: (await offerOf(who, t.id)).id, reason: 'no_parts' });
      await staff.signal(t.id, 'not_accepted');
      check('сам взять не может', await staff.status(staff.act(s.plumber1, t.id, 'take')), 409);
      const a = await staff.act(s.plumbersChief, t.id, 'assign', { assigneeId: s.plumber1.id });
      check('назначил начальник', a.assigneeId, s.plumber1.id);
      return `№${t.number} назначена вручную`;
    }),
    scene('начальник отсутствует, работает заместитель', 'заместитель назначает и принимает в своей службе, в чужой не может', async (check) => {
      const t = await calledIn(staff.phoneCall('Степная 3', 'ЗАСОР', 'засор на время отсутствия начальника'), 'звонок, замещение', area2);
      const now = Date.now();
      await call(s.hr.token, 'POST', '/absences', { personId: s.chief2.id, kind: 'sick', startsAt: new Date(now - 60_000).toISOString(), endsAt: new Date(now + 3_600_000).toISOString() });
      check('до замещения не назначает', (await staff.status(staff.act(s.deputy, t.id, 'assign', { assigneeId: s.worker3.id }))) !== 200);
      const stand = await call(s.hr.token, 'POST', `/services/${area2.id}/stand-ins`, { personId: s.deputy.id, kind: 'deputy', reason: 'Болезнь начальника' });
      const done = await staff.doWork(t.id, { chief: s.deputy, worker: s.worker3 });
      check('принял заместитель', done.status, 'closed');
      const other = await calledIn(staff.phoneCall('Трудовая 3', 'СВЕТ', 'свет, чужая служба для заместителя'), 'звонок, чужая служба', power);
      check('в чужой службе не назначает', (await staff.status(staff.act(s.deputy, other.id, 'assign', { assigneeId: s.electrician.id }))) !== 200);
      await call(s.hr.token, 'POST', `/services/${area2.id}/stand-ins/${stand.id}/end`, { reason: 'Начальник вышел' });
      return `№${t.number} закрыта заместителем`;
    }),
    scene('передача в другую службу: согласие', 'до согласия у прежней службы, после — у новой, срок прежний', async (check) => {
      const t = await calledIn(staff.phoneCall('Трудовая 4', 'ТЕЧЬ', 'течь у щитка, передать электрикам'), 'звонок, передача с согласием', area);
      await staff.act(s.chief, t.id, 'handovers', { serviceId: power.id, reason: 'Работа электриков' });
      check('до согласия не видит', await staff.status(staff.get(t.id, s.powerChief)), 404);
      const h = (await call(s.powerChief.token, 'GET', '/handovers')).items.find((x) => x.task.id === t.id);
      await call(s.powerChief.token, 'POST', `/handovers/${h.id}/accept`, {});
      const moved = await staff.get(t.id);
      check('служба и срок', [moved.serviceId, moved.dueAt], [power.id, t.dueAt]);
      return `№${t.number} у электриков`;
    }),
    scene('передача: отказ, решает диспетчер', 'после отказа спор у диспетчера, служба по его решению', async (check) => {
      const t = await calledIn(staff.phoneCall('Трудовая 5', 'ТЕЧЬ', 'течь, спор между службами'), 'звонок, спор служб', area);
      await staff.act(s.chief, t.id, 'handovers', { serviceId: power.id, reason: 'Не наша работа' });
      const h = (await call(s.powerChief.token, 'GET', '/handovers')).items.find((x) => x.task.id === t.id);
      await call(s.powerChief.token, 'POST', `/handovers/${h.id}/decline`, { reason: 'И не наша' });
      await staff.signal(t.id, 'transfer_dispute');
      await call(s.dispatcher.token, 'POST', `/handovers/${h.id}/settle`, { serviceId: area.id, reason: 'Остаётся в участке' });
      check('служба', (await staff.get(t.id)).serviceId, area.id);
      return `№${t.number} осталась в участке`;
    }),
    scene('никто не берёт, срок прошёл', 'сигнал о просрочке, заявка поднята к начальству', async (check) => {
      // Срок этого вида работ — минута: просрочка наступает по-настоящему, пока идёт день.
      const item = staff.phoneCall('Трудовая 6', 'МИНУТА', 'мелочь, которую никто не взял', { receivedAt: new Date().toISOString() });
      const t = await calledIn(item, 'звонок, просрочка', area);
      await staff.signal(t.id, 'overdue', 120);
      const up = await staff.until('подъём', async () => { const x = await staff.get(t.id); return x.escalationLevel >= 1 && x; }, 90);
      check('статус не изменился сам', up.status, 'new');
      return `№${t.number}, ступень ${up.escalationLevel}`;
    }),
    scene('опасность: запах газа', 'житель сразу получил памятку, начальнику аварийный сигнал, его приняли', async (check) => {
      const p = people.resident('Газ');
      p.say('В подъезде пахнет газом, Мирная 11 кв 32');
      await p.hear(/104|112/, 10);
      const r = await p.apply('Мирная 11 кв 32', { answers: [{ on: /что случилось/, say: 'Пахнет газом' }] });
      const t = await staff.byNumber(r.number);
      book.expect(t.id, 'житель, запах газа');
      const a = await staff.signal(t.id, 'emergency');
      await call(s.dispatcher.token, 'POST', `/signals/${a.id}/accept`, {});
      check('опасность в заявке', t.hazard, 'gas');
      return `№${t.number}, служба ${t.serviceName}`;
    }),
    scene('прорыв из СТЭК с передачей Аварийной', 'заявка в аварийной службе у дежурного', async (check) => {
      const t = await calledIn(staff.phoneCall('Степная 4', 'ПРОРЫВ', 'прорвало трубу в подвале', { routedTo: 'АВАРИЙНАЯ' }), 'звонок, прорыв', emergency);
      check('служба важнее участка', t.serviceId, emergency.id);
      return `№${t.number}: ${t.status}`;
    }),
    scene('звонок пришёл дважды, плановое отключение дважды', 'одна заявка и один черновик оповещения', async (check) => {
      const c = staff.phoneCall('Степная 5', 'ЗАСОР', 'засор, звонок пришёл дважды');
      await calledIn(c, 'звонок, повтор доставки', area2);
      const again = await staff.pushCalls([c]);
      check('повтор', [again.created, again.rejected.length], [0, 0]);
      const plan = staff.phoneCall('Степная 5', 'ВОДА', 'Плановое отключение холодной воды 24.12 с 9 до 17');
      await staff.pushCalls([plan]);
      await staff.pushCalls([plan]);
      const notices = (await call(s.dispatcher.token, 'GET', '/notices')).items.filter((x) => /Плановое отключение холодной воды/.test(x.text ?? ''));
      check('черновик один', notices.length, 1);
      return 'повторы ничего не создали';
    }),
    scene('закрыта консультацией', 'выезда нет, житель узнал один раз', async (check) => {
      const p = people.resident('Консультация');
      const r = await p.apply('Холодная батарея, Мирная 12 кв 33');
      const t = await staff.byNumber(r.number);
      book.expect(t.id, 'житель, консультация', { first: area.id, reason: null });
      await staff.act(s.dispatcher, t.id, 'resolve', { kind: 'consultation', note: 'Объяснил, как спустить воздух' });
      await p.hear(new RegExp(`№${r.number} .*закрыта без выезда`), 60);
      check('статус', (await staff.get(t.id)).resolution, 'consultation');
      return `№${t.number}`;
    }),
    scene('неизвестная тема звонка', 'в участке дома с пометкой «тема неизвестна»; после выбора вида работ пометка снята', async (check) => {
      const t = await calledIn(staff.phoneCall('Трудовая 7', 'НЕТ_В_СЛОВАРЕ', 'непонятная тема оператора'), 'звонок, тема неизвестна', area, 'unknown_topic');
      const done = await staff.act(s.dispatcher, t.id, 'classify', { workTypeId: town.works.day_sewer.id });
      check('служба после разбора', [done.serviceId, done.attentionReason ?? null], [area.id, null]);
      return `№${t.number} в участке`;
    }),
  ]);
}
