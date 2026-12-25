// Сценарии опасности и отключённых сотрудников (решения владельца 23.12): отчёт не снимает аварию,
// работа отключённого не считается выполненной сама, решает начальник, без него заместитель, без обоих диспетчер.
const G = 'Опасность и отчёты';

export function dangerScenes({ book, people, staff, town, call }) {
  const { area, area3, emergency } = town.services;
  const s = town.staff;
  const scene = (name, want, play) => book.scene(G, name, want, play);
  const calledIn = async (item, what, service) => {
    const r = await staff.pushCalls([item]);
    if (r.created !== 1) throw new Error(`Звонок не принят: ${JSON.stringify(r).slice(0, 200)}`);
    const t = await staff.until('заявка из звонка', async () => (await call(s.dispatcher.token, 'GET', `/tasks?q=${encodeURIComponent(item.text)}`)).items[0]);
    book.expect(t.id, what, { first: service.id });
    return staff.get(t.id);
  };
  const reportOf = (who, id) => call(who.token, 'GET', `/task-reports/${id}`);
  const decide = (who, id, action, body = {}) => call(who.token, 'POST', `/task-reports/${id}/${action}`, body);

  /** Работник начал аварийную заявку, отправил отчёт с двумя фото, дошло одно, и его отключили. */
  async function interrupted(check, leaver, house, text) {
    const t = await calledIn(staff.phoneCall(house, 'ТЕЧЬ', `${text}, пахнет газом`), `звонок, ${text}`, area3);
    await staff.act(s.dispatcher, t.id, 'assign', { assigneeId: leaver.id });
    await staff.act(leaver, t.id, 'start');
    const r = await staff.report(leaver, t.id, { text: 'Заменил кран', photos: 2, uploaded: 1 });
    await call(town.admin, 'PATCH', `/people/${leaver.id}`, { active: false, reason: 'Проверка' });
    check('отключённому доступ не вернулся', await staff.reportPhoto(leaver, r.id, r.next), 401);
    const held = await staff.until('отчёт на ручной проверке', async () => { const x = await reportOf(s.dispatcher, r.id); return x.state === 'awaiting_review' && x; }, 90);
    check('неполный отчёт сохранён', [held.holdReason, held.photosUploaded, held.photosExpected, held.text, Boolean(held.authorOffAt)], ['author_off', 1, 2, 'Заменил кран', true]);
    const now = await staff.get(t.id);
    check('заявка сама не выполнена', now.status, 'in_progress');
    check('аварию отчёт не снял', Boolean(await staff.danger(now)));
    return { task: t, id: r.id };
  }
  /** Кому ядро отправило отчёт на проверку. */
  const askedAbout = async (taskId) => (await staff.signal(taskId, 'report_review')).recipients.map((r) => r.personId);
  const asked = (who, taskId) => staff.until(`отчёт у «${who.name}»`, async () => (await askedAbout(taskId)).includes(who.id));

  /** Начальник, потом заместитель, потом диспетчер: одна служба, поэтому по очереди. */
  async function disabledReports() {
    await scene('работника отключили во время отправки отчёта', 'отчёт с «1 из 2 фото» у начальника, заявка сама не закрыта, принять можно только после «Авария устранена»', async (check) => {
      const { task, id } = await interrupted(check, s.leaver1, 'Луговая 1', 'отчёт отключённого, начальник');
      await asked(s.chief3, task.id);
      check('начальник доступен: диспетчер проверку не назначает', await staff.status(decide(s.dispatcher, id, 'recheck', { assigneeId: s.worker4.id })), 403);
      check('при аварии отчёт не принять', await staff.refusal(decide(s.chief3, id, 'accept')), 'emergency_active');
      await staff.endDanger(s.chief3, await staff.danger(await staff.get(task.id)));
      check('начальник принял вручную', (await decide(s.chief3, id, 'accept')).state, 'accepted');
      check('заявка закрыта его решением', (await staff.get(task.id)).status, 'closed');
      const steps = (await call(s.chief3.token, 'GET', `/tasks/${task.id}/history`)).items.map((x) => x.action);
      check('в истории удержание, снятие аварии и решение', ['report_held', 'emergency_resolved', 'report_accepted'].filter((x) => !steps.includes(x)), []);
      const last = await reportOf(s.chief3, id);
      check('записаны время отправки, отключения и решения', [last.sentAt, last.authorOffAt, last.decidedAt, last.decidedByName].every(Boolean));
      return `№${task.number} закрыта решением начальника`;
    });

    const now = Date.now();
    await call(s.hr.token, 'POST', '/absences', { personId: s.chief3.id, kind: 'sick', startsAt: new Date(now - 60_000).toISOString(), endsAt: new Date(now + 3_600_000).toISOString() });
    await scene('отчёт отключённого, начальника и заместителя нет', 'отчёт у диспетчера: принять он не может, назначает повторную проверку', async (check) => {
      const { task, id } = await interrupted(check, s.leaver2, 'Луговая 2', 'отчёт отключённого, диспетчер');
      await asked(s.dispatcher, task.id);
      check('диспетчер не принимает', await staff.status(decide(s.dispatcher, id, 'accept')), 403);
      await decide(s.dispatcher, id, 'recheck', { assigneeId: s.worker4.id, note: 'Проверить кран' });
      const t = await staff.get(task.id);
      check('проверяет другой исполнитель', [t.status, t.assigneeId], ['assigned', s.worker4.id]);
      check('прежний отчёт сохранён', (await reportOf(s.dispatcher, id)).photosUploaded, 1);
      check('авария действует', Boolean(await staff.danger(t)));
      return `№${task.number} на повторной проверке`;
    });

    await call(s.hr.token, 'POST', `/services/${area3.id}/stand-ins`, { personId: s.deputy3.id, kind: 'deputy', reason: 'Болезнь начальника' });
    await scene('отчёт отключённого, начальник болеет, есть заместитель', 'отчёт у заместителя, он его отклоняет', async (check) => {
      const { task, id } = await interrupted(check, s.leaver3, 'Луговая 3', 'отчёт отключённого, заместитель');
      await asked(s.deputy3, task.id);
      check('заместитель отклонил', (await decide(s.deputy3, id, 'reject', { reason: 'Не видно крана' })).state, 'rejected');
      const t = await staff.get(task.id);
      check('заявка не закрыта', t.status === 'closed' || t.status === 'done', false);
      check('авария действует', Boolean(await staff.danger(t)));
      return `№${task.number} осталась открытой`;
    });
  }

  return Promise.all([
    scene('опасность: запах газа', 'житель сразу получил памятку; «Выполнено» сигнал не сняло, принята после «Авария устранена»', async (check) => {
      const p = people.resident('Газ');
      p.say('В подъезде пахнет газом, Мирная 11 кв 32');
      await p.hear(/104|112/, 10);
      const r = await p.apply('Мирная 11 кв 32', { answers: [{ on: /что случилось/, say: 'Пахнет газом' }] });
      const t = await staff.byNumber(r.number);
      book.expect(t.id, 'житель, запах газа');
      const a = await staff.signal(t.id, 'emergency');
      await call(s.dispatcher.token, 'POST', `/signals/${a.id}/accept`, {});
      check('опасность в заявке', t.hazard, 'gas');
      if (t.serviceId !== area.id) await staff.act(s.dispatcher, t.id, 'transfer', { serviceId: area.id, reason: 'Дом участка' });
      await staff.act(s.dispatcher, t.id, 'assign', { assigneeId: s.worker2.id });
      await staff.act(s.worker2, t.id, 'start');
      await staff.closeDanger(check, t.id, { worker: s.worker2, chief: s.chief });
      await p.hear(new RegExp(`№${r.number} .*выполнена`), 60);
      return `№${t.number}, сначала была в службе «${t.serviceName}»`;
    }),
    scene('прорыв из СТЭК с передачей Аварийной', 'заявка в аварийной службе; отчёт дежурного сигнал не снял, снял начальник', async (check) => {
      const t = await calledIn(staff.phoneCall('Степная 4', 'ПРОРЫВ', 'прорвало трубу в подвале, хлещет кипяток', { routedTo: 'АВАРИЙНАЯ' }), 'звонок, прорыв', emergency);
      check('служба важнее участка', t.serviceId, emergency.id);
      await staff.signal(t.id, 'emergency');
      if (t.assigneeId !== s.duty.id) await staff.act(s.emergencyChief, t.id, 'assign', { assigneeId: s.duty.id });
      await staff.act(s.duty, t.id, 'start');
      await staff.closeDanger(check, t.id, { worker: s.duty, chief: s.emergencyChief });
      return `№${t.number} закрыта после слова начальника`;
    }),
    disabledReports(),
  ]);
}
