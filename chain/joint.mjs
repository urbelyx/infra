// Совместная проверка веток на выдуманных данных: правила из разных PR вместе, в настоящих ядре, боте и панели.
// Запуск — run-joint.sh или release.mjs. Только пустая проверочная база.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { startMax } from './max-stub.mjs';
import { main, need, run, startBot, startCore, step, up } from './programs.mjs';
import { api, seed, PASSWORD } from './seed.mjs';

const PORT = { core: 3391, max: 3392, web: 3393 };
const core = `http://127.0.0.1:${PORT.core}`;
const web = `http://127.0.0.1:${PORT.web}`;
const call = api(core);
const max = startMax(PORT.max, 'joint-token');
const status = (p) => p.then(() => 200, (e) => e.status ?? Promise.reject(e));
const problems = [];
const check = (name, ok, detail = '') => { step(`${ok ? 'ок' : 'НЕ ПРОШЛО'}: ${name}${ok ? '' : ` (${detail})`}`); if (!ok) problems.push(name); };

async function doneTask(s, worker) {
  const t = await call(s.dispatcher.token, 'POST', '/tasks', { workTypeId: s.wt.id, serviceId: s.area.id, title: 'Течь', address: { text: `ул. Другая, ${Math.ceil(Math.random() * 1e6)}` } });
  await call(s.chief.token, 'POST', `/tasks/${t.id}/assign`, { assigneeId: worker.id });
  await call(worker.token, 'POST', `/tasks/${t.id}/start`, {});
  await call(worker.token, 'POST', `/tasks/${t.id}/complete`, { note: 'Готово' });
  return t;
}

async function rules(s, director, master) {
  const t = await doneTask(s, s.worker);
  const act = (who, action, body = {}) => status(call(who.token, 'POST', `/tasks/${t.id}/${action}`, body));
  const no = [await act(director, 'confirm'), await act(director, 'return', { reason: 'x' })];
  const open = await call(s.dispatcher.token, 'POST', '/tasks', { workTypeId: s.wt.id, serviceId: s.area.id, title: 'Течь', address: { text: 'ул. Другая, 5' } });
  no.push(await status(call(director.token, 'POST', `/tasks/${open.id}/cancel`, { reason: 'x' })));
  check('61: директор не принимает, не возвращает, не отменяет', no.every((c) => c === 403), no.join());
  const own = await doneTask(s, master);
  check('61: мастер не принимает свою работу', (await status(call(master.token, 'POST', `/tasks/${own.id}/confirm`, {}))) === 403);
  check('61: диспетчер не принимает работу', (await act(s.dispatcher, 'confirm')) === 403);
  check('46+ядро: причина возврата 501 знак отклонена', (await act(s.chief, 'return', { reason: 'я'.repeat(501) })) === 400);
  check('46+ядро: причина возврата 500 знаков принята', (await act(s.chief, 'return', { reason: 'я'.repeat(500) })) === 200);
  const todo = await call(s.dispatcher.token, 'POST', '/tasks', { workTypeId: s.wt.id, serviceId: s.area.id, title: 'Течь', address: { text: 'ул. Другая, 33' } });
  await call(s.dispatcher.token, 'POST', `/tasks/${todo.id}/assign`, { assigneeId: master.id });
  return { open, own, todo };
}

// Замещение (server 61): отметка в журнале, личное полномочие начальника и своё полномочие заместителя.
// Вид полномочия берём из договора; нет вида, кроме замещения и приёмки, — случаи о полномочиях пропускаем.
async function deputy(s, director) {
  const reason = 'Проверка';
  const other = await call(s.admin, 'POST', '/services', { title: 'Другая служба', deliveryMode: 'via_master' });
  const senior = await s.person('Проверка Старший', 'senior', ['worker'], 'worker');
  const hr = await s.person('Проверка Кадры', 'hr', ['personnel']);
  const rights = JSON.parse(readFileSync(`${need('CHAIN_SRC')}/server/contract/rights.json`, 'utf8'));
  const power = rights.standIns.find((x) => !['deputy', 'acceptance'].includes(x.code) && x.scopes.includes('service'));
  const give = (personId, toDeputy) => call(hr.token, 'POST', '/delegations', { personId, kind: power.code, serviceId: s.area.id, toDeputy, reason });
  // Своё право от роли полномочием не проверить: берём то, чего у работника и заместителя нет.
  const has = async () => (await call(senior.token, 'GET', '/me')).grants.some((g) => power?.grants.includes(g.permission) && !base.has(g.permission));
  const base = new Set([...(await call(senior.token, 'GET', '/me')).grants.map((g) => g.permission), ...rights.standIns.find((x) => x.code === 'deputy').grants]);

  const t = await call(s.dispatcher.token, 'POST', '/tasks', { workTypeId: s.wt.id, serviceId: s.area.id, title: 'Течь', address: { text: 'ул. Другая, 9' } });
  const far = await call(s.dispatcher.token, 'POST', '/tasks', { workTypeId: s.wt.id, serviceId: other.id, title: 'Течь', address: { text: 'ул. Другая, 11' } });
  const assign = (id) => status(call(senior.token, 'POST', `/tasks/${id}/assign`, { assigneeId: s.worker.id }));
  check('61: до замещения работник не назначает', (await assign(t.id)) !== 200);
  const stand = await call(hr.token, 'POST', `/services/${s.area.id}/stand-ins`, { personId: senior.id, kind: 'deputy', reason });
  check('61: заместитель назначает в своей службе, в чужой — нет', (await assign(t.id)) === 200 && (await assign(far.id)) !== 200);
  const own = await doneTask(s, senior);
  check('61: заместитель не принимает свою работу', (await status(call(senior.token, 'POST', `/tasks/${own.id}/confirm`, {}))) === 403);
  const log = (await call(director.token, 'GET', '/journal?limit=100')).items.find((e) => e.action === 'tasks.assign' && e.objectId === t.id);
  check('61: в журнале действие заместителя помечено', JSON.stringify(log?.details?.deputyIn ?? null) === JSON.stringify([s.area.id]), JSON.stringify(log?.details));
  if (power) {
    const kept = await give(s.chief.id, false);
    check(`61: полномочие начальника «${power.title}» без разрешения не перешло`, !(await has()));
    await call(hr.token, 'POST', `/delegations/${kept.id}/end`, { reason });
    await give(s.chief.id, true);
    check('61: с разрешением перешло', await has());
    await give(senior.id, false);
  } else step('пропущено: в договоре пока нет полномочий, кроме замещения и приёмки');
  await call(hr.token, 'POST', `/services/${s.area.id}/stand-ins/${stand.id}/end`, { reason });
  check('61: после замещения заместитель больше не назначает', (await assign(t.id)) !== 200);
  if (power) check('61: своё полномочие после замещения осталось', await has());
}

// Опасность в тексте → сигнал → приём → отметка у другого человека (server 58) и просьба о передаче (server 63).
async function alarmAndHandover(s) {
  const t = await call(s.dispatcher.token, 'POST', '/tasks', { workTypeId: s.wt.id, serviceId: s.area.id, title: 'Течь', description: 'В подъезде пахнет газом', address: { text: 'ул. Другая, 21' } });
  const find = async (who, kind, scope = 'mine') => {
    for (let i = 0; i < 40; i++) {
      const x = (await call(who.token, 'GET', `/signals?scope=${scope}`)).items.find((g) => g.taskId === t.id && g.kind === kind);
      if (x?.recipients.length) return x;
      await new Promise((r) => setTimeout(r, 500));
    }
    return null;
  };
  const alarm = await find(s.chief, 'emergency');
  check('58: «пахнет газом» дало аварийный сигнал начальнику службы', !!alarm);
  if (!alarm) return null;
  await call(s.chief.token, 'POST', `/signals/${alarm.id}/accept`, {});
  const seen = (await call(s.dispatcher.token, 'GET', '/signals?scope=all')).items.find((x) => x.id === alarm.id);
  check('58: диспетчер видит, кто принял', seen?.state === 'accepted' && seen.acceptedBy?.id === s.chief.id, JSON.stringify(seen?.acceptedBy));

  const other = await call(s.admin, 'POST', '/services', { title: 'Соседняя служба', deliveryMode: 'via_master' });
  const boss = await s.person('Проверка Сосед', 'boss2', ['chief'], 'chief', other.id);
  const h = await call(s.chief.token, 'POST', `/tasks/${t.id}/handovers`, { serviceId: other.id, reason: 'Не наша работа' });
  check('63: до согласия принимающий начальник заявку не видит', (await status(call(boss.token, 'GET', `/tasks/${t.id}`))) === 404);
  const id = h.id ?? (await call(boss.token, 'GET', '/handovers')).items.find((x) => x.task.id === t.id)?.id;
  await call(boss.token, 'POST', `/handovers/${id}/accept`, {});
  const moved = await call(boss.token, 'GET', `/tasks/${t.id}`);
  check('63: после согласия заявка у новой службы, срок прежний', moved.serviceId === other.id && moved.dueAt === t.dueAt);
  check('63+61: прежний начальник ею больше не распоряжается', (await status(call(s.chief.token, 'POST', `/tasks/${t.id}/assign`, { assigneeId: s.worker.id }))) !== 200);
  // Службу сигнала меняет фоновая проверка (раз в 5 секунд).
  let still;
  for (let i = 0; i < 30 && still?.serviceId !== other.id; i++) {
    await new Promise((r) => setTimeout(r, 500));
    still = (await call(s.dispatcher.token, 'GET', '/signals?scope=all')).items.find((x) => x.taskId === t.id && x.kind === 'emergency');
  }
  check('63+58: аварийный сигнал при передаче не пропал и сменил службу', still?.serviceId === other.id, JSON.stringify(still?.serviceId));

  check('63+58: приём прежнего начальника снят', still?.acceptedBy === null, still?.acceptedBy?.name);
  await call(boss.token, 'POST', `/signals/${still.id}/accept`, {});

  // Диспетчер передал сразу заявку, аварийный сигнал которой уже принял прежний начальник.
  const d = await call(s.dispatcher.token, 'POST', '/tasks', { workTypeId: s.wt.id, serviceId: s.area.id, title: 'Течь', description: 'Пахнет газом', address: { text: 'ул. Другая, 23' } });
  const signalOf = async () => (await call(s.dispatcher.token, 'GET', '/signals?scope=all')).items.find((x) => x.taskId === d.id && x.kind === 'emergency');
  let g;
  for (let i = 0; i < 40 && !g?.recipients.length; i++) { await new Promise((r) => setTimeout(r, 500)); g = await signalOf(); }
  await call(s.chief.token, 'POST', `/signals/${g.id}/accept`, {});
  await call(s.dispatcher.token, 'POST', `/tasks/${d.id}/transfer`, { serviceId: other.id, reason: 'Ваша работа' });
  for (let i = 0; i < 40 && !g.recipients.some((r) => r.personId === boss.id); i++) { await new Promise((r) => setTimeout(r, 500)); g = await signalOf(); }
  check('63+58: о переданной аварии узнал начальник новой службы', g.recipients.some((r) => r.personId === boss.id), `служба ${g.serviceId === other.id ? 'новая' : 'прежняя'}, принял ${g.acceptedBy?.name}, получателей ${g.recipients.length}`);
  return t;
}

// Решения владельца 23.12 после ревью: данные до принятия, авария при правке, исполнитель — только тот, кто вправе выполнять.
async function afterReview(s) {
  const secret = { applicantName: 'Тайный Житель', applicantPhone: '+79000000077', description: 'Тайный текст жителя' };
  const t = await call(s.dispatcher.token, 'POST', '/tasks', { workTypeId: s.wt.id, serviceId: s.area.id, title: 'Течь', ...secret, address: { text: 'ул. Другая, 31, кв 77' } });
  check('64: до принятия работник не открывает карточку', (await status(call(s.worker.token, 'GET', `/tasks/${t.id}`))) === 404);
  const lists = [await call(s.worker.token, 'GET', '/me/offers'), await call(s.worker.token, 'GET', '/tasks'), await call(s.worker.token, 'GET', `/tasks?q=${encodeURIComponent(`№${t.number}`)}`)];
  const mine = lists[0].open.find((x) => x.taskId === t.id);
  check('64: свободная заявка видна кратко', !!mine);
  check('64: в списках и поиске нет данных жителя', !/Тайн|79000000077|кв\.? ?77/i.test(JSON.stringify(lists)), JSON.stringify(mine));
  check('65: начальника исполнителем не назначить', (await status(call(s.dispatcher.token, 'POST', `/tasks/${t.id}/assign`, { assigneeId: s.chief.id }))) === 409);
  await call(s.dispatcher.token, 'POST', `/tasks/${t.id}/assign`, { assigneeId: s.worker.id });
  check('64: после назначения телефон открыт', (await call(s.worker.token, 'GET', `/tasks/${t.id}`)).applicantPhone === secret.applicantPhone);
  await call(s.dispatcher.token, 'PATCH', `/tasks/${t.id}`, { description: 'Пахнет газом в подъезде' });
  let alarm;
  for (let i = 0; i < 40 && !alarm; i++) {
    await new Promise((r) => setTimeout(r, 500));
    alarm = (await call(s.dispatcher.token, 'GET', '/signals?scope=all')).items.find((x) => x.taskId === t.id && x.kind === 'emergency');
  }
  check('58: признак аварии при правке дал сигнал', !!alarm);
}

// Решение владельца 23.12: отключение сотрудника не закрывает и не теряет его работу.
async function disabledWorker(s) {
  const w = await s.person('Проверка Уволенный', 'gone', ['worker'], 'worker');
  const make = async (n) => {
    const t = await call(s.dispatcher.token, 'POST', '/tasks', { workTypeId: s.wt.id, serviceId: s.area.id, title: 'Течь', address: { text: `ул. Другая, ${n}` } });
    await call(s.dispatcher.token, 'POST', `/tasks/${t.id}/assign`, { assigneeId: w.id });
    return t;
  };
  const t = await make(41);
  await call(w.token, 'POST', `/tasks/${t.id}/start`, {});
  await call(w.token, 'POST', `/tasks/${t.id}/notes`, { text: 'Перекрыл воду' });
  const active = (on) => call(s.admin, 'PATCH', `/people/${w.id}`, { active: on, reason: 'Проверка' });
  const open = async () => (await call(s.dispatcher.token, 'GET', '/signals?scope=all')).items.filter((x) => x.taskId === t.id && x.kind === 'needs_manual');
  const until = async (n) => { let r; for (let i = 0; i < 40; i++) { r = await open(); if (r.length === n) break; await new Promise((x) => setTimeout(x, 500)); } return r.length; };
  const history = async () => JSON.stringify((await call(s.chief.token, 'GET', `/tasks/${t.id}/history`)).items.map((x) => x.action ?? x.type));
  const was = await history();
  await active(false);
  check('67: диспетчер узнал о заявке отключённого', (await until(1)) === 1);
  const now = await call(s.chief.token, 'GET', `/tasks/${t.id}`);
  check('67: начатая заявка не закрыта и осталась за ним', now.status === 'in_progress' && now.assigneeId === w.id, now.status);
  check('67: запись о работе и история на месте', (await call(s.chief.token, 'GET', `/tasks/${t.id}/notes`)).items.length === 1 && (await history()).includes(was.slice(1, -1)));
  await active(true);
  check('67: включили снова — сигнал закрыт', (await until(0)) === 0);
  await new Promise((x) => setTimeout(x, 7000));
  check('67: второго сигнала нет', (await open()).length === 0);
  await active(false);
  await until(1);
  await new Promise((x) => setTimeout(x, 7000));
  check('67: снова отключили — ровно один сигнал', (await open()).length === 1);
  await call(s.dispatcher.token, 'POST', `/tasks/${t.id}/assign`, { assigneeId: s.worker.id });
  check('67: назначили другого — сигнал закрыт, запись прежнего сохранилась', (await until(0)) === 0 && (await call(s.chief.token, 'GET', `/tasks/${t.id}/notes`)).items.length === 1);
}

async function operationKey(s) {
  const t = await call(s.dispatcher.token, 'POST', '/tasks', { workTypeId: s.wt.id, serviceId: s.area.id, title: 'Течь', address: { text: 'ул. Другая, 7' } });
  await call(s.chief.token, 'POST', `/tasks/${t.id}/assign`, { assigneeId: s.worker.id });
  await call(s.worker.token, 'POST', `/tasks/${t.id}/start`, {});
  const key = randomUUID();
  const send = (note) => call(s.worker.token, 'POST', `/tasks/${t.id}/complete`, { note }, key);
  const both = await Promise.all([send('Готово'), send('Готово')]);
  assert.deepEqual(both[0], both[1]);
  const again = await send('Готово');
  const notes = (await call(s.chief.token, 'GET', `/tasks/${t.id}/notes`)).items;
  check('59: два одновременных и поздний повтор дали один отчёт', notes.length === 1 && again.status === 'done', `записей ${notes.length}`);
  const other = await send('Другой текст').then(() => null, (e) => e);
  check('59: тот же ключ с другими данными — 409', other?.status === 409 && /idempotency_key_reused/.test(other.body), other?.message);
}

async function complaint(s) {
  startBot({ maxPort: PORT.max, maxToken: 'joint-token', core, coreKey: s.botKey });
  max.say('Выдуманная 15 кв 7, батареи холодные, сделайте перерасчёт');
  await max.waitFor(/телефон/i);
  max.contact('+79000000033');
  const card = await max.waitFor(/Проверьте заявку/);
  max.press(card, 'Отправить');
  const number = Number((await max.waitFor(/Заявка №\d+ принята/)).text.match(/№(\d+)/)[1]);
  const t = (await call(s.dispatcher.token, 'GET', `/tasks?q=${encodeURIComponent(`№${number}`)}`)).items[0];
  check('60: жалоба рядом с вопросом о перерасчёте стала заявкой с полным текстом', /батареи холодные/i.test(t.description) && /перерасч/i.test(t.description), t.description);
  max.say('нет света, когда включат? Выдуманная 15 кв 8');
  await max.waitFor(/Оформлю заявку/i);
  check('60: «нет света, когда включат?» начинает заявку', true);
}

async function panelButtons(s, director, master, { open, own, todo }) {
  const { chromium } = createRequire(`${need('CHAIN_SRC')}/web/package.json`)('@playwright/test');
  const browser = await chromium.launch();
  const see = async (who, number) => {
    const page = await (await browser.newContext({ locale: 'ru-RU', viewport: { width: 1366, height: 900 } })).newPage();
    await page.goto(web);
    await page.getByLabel('Логин').fill(who.login);
    await page.getByLabel('Пароль').fill(PASSWORD);
    await page.getByRole('button', { name: 'Войти' }).click();
    await page.getByLabel('Поиск по всем заявкам').fill(`№${number}`);
    await page.getByText(/найдено 1\b/).waitFor();
    await page.locator('tbody tr').first().click();
    const card = page.getByLabel('Карточка заявки');
    await card.getByText(`№${number}`, { exact: true }).waitFor();
    await page.waitForTimeout(500);
    const buttons = await card.getByRole('button').allInnerTexts();
    await page.screenshot({ path: `${process.env.CHAIN_SHOTS ?? '/tmp'}/joint-${who.login}-${number}.png` });
    await page.context().close();
    return buttons;
  };
  try {
    const d = [...(await see(director, own.number)), ...(await see(director, open.number))];
    check('61+40: в панели у директора нет «Подтвердить», «Вернуть», «Отменить»', !d.some((b) => /Подтвердить|Вернуть|Отменить/.test(b)), d.join('|'));
    const m = await see(master, own.number);
    check('61+40: в панели мастер не видит «Подтвердить» на своей работе', !m.some((b) => /Подтвердить/.test(b)), m.join('|'));
    const w = [await see(master, todo.number), await see(s.chief, todo.number)];
    check('46 панель: «Начать работу» есть у назначенного мастера и нет у начальника', w[0].some((b) => /Начать/.test(b)) && !w[1].some((b) => /Начать/.test(b)), w.map((x) => x.join('|')).join(' // '));
    const c = await see(s.chief, own.number);
    check('61+40: начальник службы видит «Подтвердить»', c.some((b) => /Подтвердить/.test(b)), c.join('|'));
    const page = await (await browser.newContext({ locale: 'ru-RU', viewport: { width: 1366, height: 900 } })).newPage();
    await page.goto(web);
    await page.getByLabel('Логин').fill(s.dispatcher.login);
    await page.getByLabel('Пароль').fill(PASSWORD);
    await page.getByRole('button', { name: 'Войти' }).click();
    const signalsLink = page.getByTitle('Сигналы');
    await signalsLink.click();
    await page.getByText('Все открытые').click();
    const row = page.locator('tr.sig.emg', { hasText: 'Другая, 21' });
    await row.waitFor();
    const text = await row.innerText();
    await page.screenshot({ path: `${process.env.CHAIN_SHOTS ?? '/tmp'}/joint-signals.png` });
    check('58+44: в панели диспетчера видна авария и кто принял', /Другая, 21/.test(text) && /Проверка Сосед/.test(text), text.replace(/\s+/g, ' '));
  } finally { await browser.close(); }
}

await main(async () => {
  startCore(PORT.core);
  run('web', 'web', 'npx', ['vite', 'preview', '--port', String(PORT.web), '--strictPort', '--host', '127.0.0.1'], { CORE_URL: core });
  await Promise.all([up(`${core}/health`), up(web)]);
  const s = await seed({ call, serverDir: `${need('CHAIN_SRC')}/server`, databaseUrl: need('APP_DATABASE_URL'), name: 'Проверка сборки', prefix: 'joint' });
  const director = await s.person('Проверка Директор', 'director', ['director']);
  const master = await s.person('Проверка Мастер', 'master', ['master', 'worker'], 'master');
  const cards = await rules(s, director, master);
  await afterReview(s);
  await disabledWorker(s);
  await operationKey(s);
  await deputy(s, director);
  await alarmAndHandover(s);
  await panelButtons(s, director, master, cards);
  await complaint(s);
  if (problems.length) throw new Error(`Не прошло: ${problems.length}`);
  process.stdout.write('Совместная проверка пройдена\n');
}, () => max.stop());
