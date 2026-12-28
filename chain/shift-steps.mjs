// Шаги контрольной смены. Каждый шаг сам проверяет, что получилось, через те же запросы, что панель и приложение.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const PHONE_A = '+79000000011';
const PHONE_B = '+79000000022';
const secretA = (mark) => `Свищ на стояке у ${mark} организации`;
const secretB = (mark) => `Холодная батарея у ${mark} организации`;
const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
export const refused = (promise, status) => assert.rejects(promise, (e) => e.status === status, `ждали отказ ${status}`);

export const tasksOf = async (call, s, query = '') => (await call(s.dispatcher.token, 'GET', `/tasks?limit=100${query}`)).items;
const notices = async (call, s) => (await call(s.dispatcher.token, 'GET', '/notices')).items;
export const historyOf = async (call, s, id) => (await call(s.dispatcher.token, 'GET', `/tasks/${id}/history`)).items.map((h) => h.action);

const pushCalls = (call, s, items) => call(s.agentKey, 'POST', '/integration/calls', { connector: 'accounting', readAt: new Date().toISOString(), items });
const callA = (s, extra = {}) => ({
  externalId: 'call-1', receivedAt: s.shiftStart, topicCode: 'ТЕЧЬ', text: s.textA, applicantPhone: PHONE_A,
  address: { text: 'ул. Выдуманная, 15', houseExternalId: 'h1', premise: '3' }, state: 'transferred', ...extra,
});
const outage = (s, extra = {}) => ({
  externalId: 'outage-1', receivedAt: s.shiftStart, topicCode: 'ОТКЛ', text: 'Отключение воды с 9 до 12',
  address: { text: 'ул. Выдуманная, 15', houseExternalId: 'h1' }, state: 'open', ...extra,
});

/** Звонок А и плановое отключение: каждое доставлено два раза отдельными пачками. */
export async function planned(call, s, mark) {
  Object.assign(s, { shiftStart: ago(5), textA: secretA(mark), textB: secretB(mark) });
  for (const item of [callA(s), outage(s)]) {
    assert.deepEqual(outcome(await pushCalls(call, s, [item])), { created: 1, rejected: 0 });
    assert.deepEqual(outcome(await pushCalls(call, s, [item])), { created: 0, rejected: 0 });
  }
  const [a, ...rest] = await tasksOf(call, s);
  assert.equal(rest.length, 0, 'звонок А дал одну задачу, отключение — ни одной');
  assert.equal(a.description, s.textA);
  assert.equal(a.serviceId, s.area.id, 'служба — участок дома');
  return a;
}
const outcome = (r) => ({ created: r.created, rejected: r.rejected.length });

/** Дождаться, пока бот заберёт всё, что ему прислал MAX. */
async function drained(max) {
  for (let i = 0; i < 300; i++) {
    if (max.taken >= max.queued) return;
    await sleep(100);
  }
  throw new Error(`Бот не разобрал события MAX: ${max.taken} из ${max.queued}`);
}

/** Житель Б отправляет заявку один раз. gateway — ответ ядра на «Отправить» теряется, бот передаёт событие снова. */
export async function residentB(call, s, max, { gateway }) {
  max.say(`${s.textB}, Выдуманная 15 кв 9`);
  await max.waitFor(/телефон/i);
  max.contact(PHONE_B);
  const card = await max.waitFor(/Проверьте заявку/);
  if (gateway) {
    gateway.loseReply(/"button":"send"/);
    max.faults.push({ pattern: /Заявка №\d+ зарегистрирована/, kind: 'reject' });
  }
  max.press(card, 'Отправить');
  const number = Number((await max.waitFor(/Заявка №\d+ зарегистрирована/)).text.match(/№(\d+)/)[1]);
  await drained(max);
  if (gateway) assert.equal(gateway.lost, 1, 'ответ ядра терялся');
  const before = max.sent.length;
  assert.ok(max.repeatAll() >= 3, 'есть что повторять');
  await drained(max);
  await sleep(8000); // пауза на дописывание текста — 6 секунд: повтор не должен начать новую заявку
  assert.equal(max.sent.length, before, `на повтор событий бот ответил: ${max.sent.at(-1).text}`);
  const task = (await tasksOf(call, s)).find((t) => t.number === number);
  assert.ok(task, `житель и сотрудники видят один номер №${number}`);
  return task;
}

export async function twoTasksOneDraft(call, s, a, b) {
  assert.deepEqual((await tasksOf(call, s)).map((t) => t.id).sort(), [a.id, b.id].sort(), 'ровно две задачи');
  const [draft, ...more] = await notices(call, s);
  assert.equal(more.length, 0, 'черновик один');
  assert.equal(draft.status, 'draft');
}

/** Во второй организации свои данные под теми же номерами; чужую задачу не открыть и не изменить. */
export async function isolated(call, one, two, { a, b, a2, b2 }) {
  assert.deepEqual([a2.number, b2.number], [a.number, b.number], 'номера заявок в организациях совпадают');
  assert.deepEqual([a2.description, a2.source], [two.textA, a.source], 'внешний номер тот же, текст свой');
  for (const [me, alien, mark] of [[one, a2, 'второй'], [two, a, 'первой']]) {
    await refused(call(me.dispatcher.token, 'GET', `/tasks/${alien.id}`), 404);
    await refused(call(me.dispatcher.token, 'POST', `/tasks/${alien.id}/cancel`, { reason: 'чужая' }), 404);
    assert.deepEqual(await tasksOf(call, me, `&q=${encodeURIComponent(`у ${mark} организации`)}`), [], 'поиск чужого не находит');
  }
}

/** Выездная работа: отчёт, возврат с причиной, повторное выполнение, приёмка начальником службы. */
export async function visitWithReturn(call, s, a) {
  let version = (await call(s.chief.token, 'GET', `/tasks/${a.id}`)).version;
  const act = async (who, action, body = {}, key = randomUUID()) => {
    const t = await call(who.token, 'POST', `/tasks/${a.id}/${action}`, { ...body, expectedVersion: version }, key);
    version = t.version;
    return t;
  };
  await act(s.chief, 'assign', { assigneeId: s.worker.id });
  await act(s.worker, 'start');
  const key = randomUUID();
  const report = { note: 'Поставил хомут', expectedVersion: version };
  const done = await act(s.worker, 'complete', { note: report.note }, key);
  // Ответ на отчёт потерялся, приложение прислало ту же команду с тем же ключом.
  assert.deepEqual(await call(s.worker.token, 'POST', `/tasks/${a.id}/complete`, report, key), done);
  const back = await act(s.chief, 'return', { reason: 'Капает снова' });
  assert.deepEqual([back.status, back.assigneeId, back.returnReason], ['assigned', s.worker.id, 'Капает снова']);
  await act(s.worker, 'start');
  await act(s.worker, 'complete', { note: 'Заменил участок трубы' });
  const closed = await act(s.chief, 'confirm');
  assert.equal(closed.status, 'closed');
  const notes = (await call(s.chief.token, 'GET', `/tasks/${a.id}/notes`)).items;
  const texts = notes.sort((x, y) => x.createdAt.localeCompare(y.createdAt)).map((n) => n.text);
  assert.deepEqual(texts, ['Поставил хомут', 'Капает снова', 'Заменил участок трубы'], 'обе попытки и причина сохранены по разу');
}

export async function closeByAdvice(call, s, max, b) {
  const text = new RegExp(`№${b.number} .*закрыта без выезда`);
  max.faults.push({ pattern: text, kind: 'reject' });
  await call(s.dispatcher.token, 'POST', `/tasks/${b.id}/resolve`, { kind: 'consultation', note: 'Объяснил, как спустить воздух' });
  await max.waitFor(text);
}

/** Поздние повторы: звонок уже завершён в СТЭК, тему отключения перенастроили, MAX снова прислал всё. */
export async function lateRepeats(call, s, max, a) {
  await s.topics(s.wt.id);
  const r = await pushCalls(call, s, [callA(s, { state: 'finished' }), outage(s, { state: 'finished' })]);
  assert.deepEqual(outcome(r), { created: 0, rejected: 0 });
  const t = await call(s.dispatcher.token, 'GET', `/tasks/${a.id}`);
  assert.deepEqual([t.status, t.externalState], ['closed', 'finished']);
  max.repeatAll();
  await drained(max);
  await sleep(16_000); // новости заявок уходят жителю раз в 15 секунд
}

export async function totals(call, s, max, a, b) {
  await twoTasksOneDraft(call, s, a, b);
  const tasks = await tasksOf(call, s);
  assert.deepEqual(tasks.map((t) => t.status), ['closed', 'closed']);
  assert.deepEqual(tasks.filter((t) => t.resolution === null).map((t) => t.id), [a.id], 'одна выездная работа');
  assert.deepEqual(tasks.filter((t) => t.resolution !== null).map((t) => t.id), [b.id], 'одна консультация');
  const actions = [await historyOf(call, s, a.id), await historyOf(call, s, b.id)];
  const count = (action) => actions.flat().filter((x) => x === action).length;
  assert.deepEqual([count('created'), count('return'), count('complete'), count('confirm'), count('resolve')], [2, 1, 2, 1, 1], 'журнал');

  const once = (re) => assert.equal(max.sent.filter((m) => re.test(m.text)).length, 1, `жителю один раз: ${re}`);
  once(/Заявка №\d+ зарегистрирована/);
  once(/закрыта без выезда/);
  max.press(max.sent.at(-1), 'Мои заявки');
  const mine = (await max.waitFor(/Ваши последние заявки/)).text;
  assert.match(mine, new RegExp(`№${b.number} — .*закрыта без выезда`));
  const card = await call(s.dispatcher.token, 'GET', `/tasks/${b.id}`);
  const talk = await call(s.dispatcher.token, 'GET', `/tasks/${b.id}/resident-messages`);
  const seenByB = JSON.stringify([max.sent, card, talk]);
  for (const alien of [s.textA, PHONE_A, 'хомут', 'Капает снова', 'Отключение воды', `№${a.number} `]) {
    assert.ok(!seenByB.includes(alien), `у Б видно чужое: ${alien}`);
  }
}
