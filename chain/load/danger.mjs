// Опасность посреди наплыва: жители пишут все сразу, в базе история за два года, и между ними приходят сообщения об опасности.
// Сколько ждёт памятку житель и через сколько сигнал появляется на экране диспетчера. Запуск — run-danger.sh.
import { writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { fillHistory } from '../day/history.mjs';
import { startCast } from '../day/resident.mjs';
import { buildTown } from '../day/town.mjs';
import { main, need, startBot, startCore, step, up } from '../programs.mjs';
import { openScreen, startWeb } from '../screen.mjs';
import { api } from '../seed.mjs';
import { delivery, eventId, rows } from './ledger.mjs';
import { startCrowdMax } from './max-crowd.mjs';
import { between, DANGERS as KINDS, delays, isMemo, spread, troubles } from './measure.mjs';
import { startMeter } from './meter.mjs';
import { startResident } from './resident.mjs';

const num = (k, d) => Number(process.env[k] ?? d);
const N = num('LOAD_N', 1000);
const MODE = process.env.LOAD_MODE ?? 'webhook';
const PORT = num('LOAD_PORT', 4900);
const HISTORY = num('DAY_HISTORY', 50_000);
/** Сколько сообщений об опасности и через сколько секунд одно за другим, в среднем: первое — когда наплыв уже начался. */
const DANGERS = num('DANGER_N', 24);
const EVERY_SEC = 5;
/**
 * Ядро смотрит сигналы раз в 5 секунд, панель раз в 10. Ровный шаг попадал бы всегда в одно и то же место этих часов и показал бы не худшее,
 * а случайно удобное. Поэтому сообщения сдвинуты, каждый раз на другую часть шага, но одинаково от прогона к прогону.
 */
const saidAfter = (i) => (i + ((i * 0.618) % 1)) * EVERY_SEC * 1000;
/** Дольше этого, в секундах, ждать нельзя: памятка у жителя, ядро отдало диспетчеру аварийный сигнал, его строка на экране (панель обновляется раз в 10 секунд). */
const LIMIT = { памятка: num('DANGER_MEMO_SEC', 15), сигнал: num('DANGER_SIGNAL_SEC', 15), экран: num('DANGER_SCREEN_SEC', 25) };
const GIVE_UP_SEC = num('LOAD_LIMIT_SEC', 400);
/** Столько сотрудников держат панель открытой и обновляют списки, как это делает она. */
const STAFF = 20;
/** Столько телефонов работников открыто: приложение само перечитывает список, как это делает WorkApp (раз в 20 секунд). */
const PHONES = num('DANGER_PHONES', 30);
const PHONE_EVERY_SEC = 20;
const STREET = 'Тревожная';
const TOKEN = 'danger-token';
const SECRET = 'danger_secret_'.repeat(3);
const databaseUrl = need('DATABASE_URL');
const core = `http://127.0.0.1:${PORT}`;
const meter = startMeter({ port: PORT + 3, target: core });
const call = api(meter.url);
const closing = [() => meter.stop()];

/** Когда строка аварийного сигнала впервые появилась на экране: { номер заявки: время }. Место в ней может быть ещё не названо. */
const watchScreen = `(() => {
  globalThis.firstSeen = {};
  const look = () => { for (const tr of document.querySelectorAll('tr.sig.emg')) { const n = /№(\\d+)/.exec(tr.textContent)?.[1]; if (n) globalThis.firstSeen[n] ??= Date.now(); } };
  new MutationObserver(look).observe(document, { subtree: true, childList: true, characterData: true });
})()`;

/** Сотрудники за панелями: списки заявок и сигналов обновляются всё время. */
function openPanels(tokens) {
  let on = true;
  const ms = [];
  let errors = 0;
  const loops = Array.from({ length: STAFF }, async (_, i) => {
    await sleep(i * (10_000 / STAFF));
    while (on) {
      for (const path of ['/tasks?limit=50', '/signals?scope=mine', '/signals?scope=all']) {
        const t = Date.now();
        await call(tokens[i % tokens.length], 'GET', path).then(() => ms.push(Date.now() - t), () => { errors++; });
      }
      await sleep(10_000);
    }
  });
  return async () => { on = false; await Promise.race([Promise.all(loops), sleep(12_000)]); return { ...spread(ms), отказов: errors }; };
}

/** Телефоны работников с открытым списком: каждый круг — сигналы, свои заявки и предложения. */
function openPhones(people) {
  let on = true;
  const ms = [];
  let errors = 0;
  const loops = Array.from({ length: PHONES }, async (_, i) => {
    const who = people[i % people.length];
    await sleep(i * (PHONE_EVERY_SEC * 1000 / PHONES));
    while (on) {
      for (const path of ['/signals?scope=mine', `/tasks?assigneeId=${who.id}&status=assigned&status=in_progress&status=done&sort=due&limit=100`, '/me/offers']) {
        const t = Date.now();
        await call(who.token, 'GET', path).then(() => ms.push(Date.now() - t), () => { errors++; });
      }
      await sleep(PHONE_EVERY_SEC * 1000);
    }
  });
  return async () => { on = false; await Promise.race([Promise.all(loops), sleep((PHONE_EVERY_SEC + 2) * 1000)]); return { телефонов: PHONES, ...spread(ms), отказов: errors }; };
}

/** Когда ядро впервые отдало диспетчеру аварийный сигнал: { номер заявки: время }. Просрочки и другие сигналы не в счёт. */
function watchSignals(token) {
  const seen = new Map();
  let on = true;
  const loop = (async () => {
    while (on) {
      const { items } = await call(token, 'GET', '/signals?scope=mine').catch(() => ({ items: [] }));
      for (const s of items) if (s.kind === 'emergency' && s.taskNumber && !seen.has(s.taskNumber)) seen.set(s.taskNumber, Date.now());
      await sleep(500);
    }
  })();
  return { seen, stop: async () => { on = false; await loop; } };
}

async function danger() {
  startCore(PORT);
  await up(`${core}/health`);
  const town = await buildTown({
    call, serverDir: `${need('CHAIN_SRC')}/server`, databaseUrl: need('APP_DATABASE_URL'), name: 'Опасность посреди наплыва (проверка)', prefix: `alarm${Date.now().toString(36)}`,
    more: { Северная: 50, Южная: 50, [STREET]: DANGERS },
  });
  if (HISTORY) step(`история предприятия: ${await fillHistory({ databaseUrl, town, tasks: HISTORY })}`);
  const web = await startWeb(PORT + 4, meter.url); // через счётчик: ошибка ядра видна и там, где её пережила панель
  const screen = await openScreen(web, town.dispatcher.login, watchScreen);
  closing.push(() => void screen.close());
  await screen.page.getByTitle('Сигналы', { exact: true }).click();
  await screen.page.getByRole('heading', { name: 'Сигналы' }).waitFor();

  const webhook = MODE === 'webhook' ? { port: PORT + 2, url: `http://127.0.0.1:${PORT + 2}/webhook/max`, secret: SECRET } : null;
  const max = startCrowdMax({ port: PORT + 1, token: TOKEN, latencyMs: num('LOAD_MAX_LATENCY_MS', 100), rps: num('LOAD_MAX_RPS', 30), webhook, spoil: process.env.MEASURE_SPOIL });
  closing.push(() => max.stop());
  await startBot({ max, maxPort: PORT + 1, maxToken: TOKEN, core: meter.url, coreKey: town.botKey, webhook });
  const { resident } = startCast({ max, token: TOKEN, photos: null });
  const panels = openPanels([town.dispatcher.token, town.staff.chief.token, town.staff.director.token, town.staff.chief2.token]);
  const { worker, worker2, worker3, worker4, duty, electrician, plumber1, plumber2 } = town.staff;
  const phones = openPhones([worker, worker2, worker3, worker4, duty, electrician, plumber1, plumber2]);
  const signals = watchSignals(town.dispatcher.token);

  step(`${N} жителей пишут одновременно, способ: ${MODE}; ${DANGERS} сообщений об опасности, примерно каждые ${EVERY_SEC} с, вразнобой с часами ядра и панели`);
  const from = Date.now();
  const street = (i) => (i % 2 ? 'Северная' : 'Южная');
  const crowd = Array.from({ length: N }, (_, i) => startResident(max, TOKEN, i, `Холодная батарея, ${street(i)} ${(Math.floor(i / 2) % 50) + 1} кв ${i + 1}`));
  const people = [];
  for (let i = 1; i <= DANGERS; i++) {
    await sleep(Math.max(0, from + saidAfter(i) - Date.now()));
    const p = resident(`Опасность-${i}`);
    const kind = KINDS[i % KINDS.length];
    const words = kind.say;
    const me = { house: String(i), kind, words, p, saidAt: Date.now(), number: null, endedAt: null };
    people.push(me);
    me.done = p.apply(`${words}, ${STREET} ${i} кв ${i}`, { answers: [{ on: /что случилось|Опишите/i, say: words }], sec: GIVE_UP_SEC }).then((r) => { me.number = r.number; me.endedAt = r.last.at; }, (e) => { me.trouble = e.message; });
  }
  /** Какие заявки завели жители, написавшие об опасности: { чат: [номера] }. */
  const taskNumbers = () => Map.groupBy(rows(databaseUrl, `select l.chat_id as chat, t.number from channel.task_links l join core.tasks t on t.id = l.task_id where l.org_id = '${town.orgId}' and l.chat_id in (${people.map((me) => `'${me.p.chat}'`)})`), (x) => Number(x.chat));
  const onScreen = () => screen.page.evaluate('globalThis.firstSeen');
  const until = Date.now() + GIVE_UP_SEC * 1000;
  // Ждём всех: и опасных, и обычных. Иначе обращение, которое ещё в пути, не отличить от потерянного.
  await Promise.race([Promise.all([...people, ...crowd].map((x) => x.done)), sleep(until - Date.now())]);
  const missing = (shown) => [...taskNumbers().values()].filter((own) => !own.some((t) => shown[t.number])).length;
  while (Date.now() < until && (taskNumbers().size < DANGERS || missing(await onScreen()))) await sleep(1000);

  const shown = await onScreen();
  await signals.stop();
  const own = taskNumbers();
  const heard = new Map(rows(databaseUrl, `select event_id as id, extract(epoch from received_at) * 1000 as at from channel.events where org_id = '${town.orgId}'`).map((e) => [e.id, Number(e.at)]));
  const tenth = (ms) => (ms === null ? null : Math.round(ms / 100) / 10);
  const list = people.map((me) => {
    const after = (at) => tenth(between(me.saidAt, at));
    const mine = max.events.filter((e) => e.chat === me.p.chat && !e.stray);
    const memos = me.p.inbox().filter((m) => isMemo(m.text, me.kind));
    const tasks = (own.get(me.p.chat) ?? []).map((t) => t.number);
    return {
      дом: me.house, слова: me.words, вЯдре: after(heard.get(eventId(mine[0].update))), памятка: after(memos[0]?.at),
      сигнал: after(signals.seen.get(tasks[0])), экран: after(shown[tasks[0]]), номер: after(me.p.inbox().find((m) => new RegExp(`№${tasks[0]}(?!\\d)`).test(m.text))?.at), конец: after(me.endedAt), заявок: tasks.length,
      // Повторил слова об опасности — получит памятку ещё раз; чаще, чем писал, — это уже лишние.
      памятокЛишних: Math.max(0, memos.length - mine.filter((e) => e.update.message?.body?.text?.includes(me.words)).length), ...(me.trouble ? { ошибка: me.trouble } : {}),
    };
  });
  const of = (k) => delays(list.map((x) => (x[k] === null ? null : x[k] * 1000)));
  const events = delivery({ databaseUrl, orgId: town.orgId, max });
  const got = crowd.filter((r) => r.number !== null).length;
  const report = {
    способ: MODE, жителей: N, историяЗаявок: HISTORY, опасностей: DANGERS, секунд: Math.round((Date.now() - from) / 1000),
    доЯдра: of('вЯдре'), памяткаЖителю: of('памятка'), сигналОтданДиспетчеру: of('сигнал'), сигналНаЭкране: of('экран'), номерЗаявки: of('номер'), разговорОкончен: of('конец'),
    наплывПолучилНомер: got, событий: events, спискиВПанелях: await panels(), спискиВТелефонах: await phones(), ответыЯдра: meter.report(),
  };
  process.stdout.write(`${JSON.stringify(report, null, 1)}\n`);
  if (process.env.DANGER_REPORT) writeFileSync(`${process.env.DANGER_REPORT}.json`, JSON.stringify({ report, list }, null, 1));
  const bad = Object.entries(LIMIT).flatMap(([k, sec]) => {
    const late = list.filter((x) => x[k] === null || x[k] > sec);
    return late.length ? [`${k} дольше ${sec} с или нет совсем: ${late.length} из ${DANGERS}`] : [];
  });
  for (const [k, what] of [['вЯдре', 'не дошло до ядра'], ['номер', 'номера заявки нет'], ['конец', 'разговор не окончен']]) {
    const none = list.filter((x) => x[k] === null).length;
    if (none) bad.push(`${what}: ${none} из ${DANGERS}`);
  }
  const other = people.filter((me) => me.number !== null && me.number !== own.get(me.p.chat)?.[0].number);
  if (other.length) bad.push(`житель получил чужой номер: ${other.length} из ${DANGERS}`);
  if (list.some((x) => x.заявок > 1)) bad.push(`заявок больше одной: ${list.filter((x) => x.заявок > 1).length} из ${DANGERS}`);
  if (list.some((x) => x.памятокЛишних)) bad.push(`памятка пришла лишний раз: ${list.filter((x) => x.памятокЛишних).length} из ${DANGERS}`);
  if (got !== N) bad.push(`из наплыва номер получили ${got} из ${N}`);
  bad.push(...troubles(events).map((x) => `события ${x}`));
  const { ошибокЯдра, безОтвета } = report.ответыЯдра;
  if (ошибокЯдра || безОтвета) bad.push(`ошибок ядра: ${ошибокЯдра}, без ответа: ${безОтвета}`);
  if (report.спискиВПанелях.отказов) bad.push(`списки в панелях не открылись: ${report.спискиВПанелях.отказов}`);
  if (report.спискиВТелефонах.отказов) bad.push(`списки в телефонах не обновились: ${report.спискиВТелефонах.отказов}`);
  if (bad.length) throw new Error(bad.join('; '));
  process.stdout.write('Опасность посреди наплыва: пройдено\n');
}

await main(danger, () => closing.forEach((f) => f()));
