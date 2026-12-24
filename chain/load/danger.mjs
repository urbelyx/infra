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
import { rows, spread } from './ledger.mjs';
import { startCrowdMax } from './max-crowd.mjs';
import { startMeter } from './meter.mjs';
import { startResident } from './resident.mjs';

const num = (k, d) => Number(process.env[k] ?? d);
const N = num('LOAD_N', 1000);
const MODE = process.env.LOAD_MODE ?? 'webhook';
const PORT = num('LOAD_PORT', 4900);
const HISTORY = num('DAY_HISTORY', 50_000);
/** Сколько сообщений об опасности и через сколько секунд одно за другим: первое — когда наплыв уже начался. */
const DANGERS = num('DANGER_N', 24);
const EVERY_SEC = 5;
/** Дольше этого, в секундах, ждать нельзя: памятка у жителя, сигнал в ядре, сигнал на экране диспетчера (панель сама обновляется раз в 10 секунд). */
const LIMIT = { памятка: num('DANGER_MEMO_SEC', 15), сигнал: num('DANGER_SIGNAL_SEC', 15), экран: num('DANGER_SCREEN_SEC', 25) };
const GIVE_UP_SEC = num('LOAD_LIMIT_SEC', 400);
/** Столько сотрудников держат панель открытой и обновляют списки, как это делает она. */
const STAFF = 20;
const WORDS = ['Пахнет газом', 'Искрит щиток, пахнет горелым', 'Хлещет кипяток из трубы', 'В подъезде дым', 'Человек застрял в лифте'];
const STREET = 'Тревожная';
const TOKEN = 'danger-token';
const SECRET = 'danger_secret_'.repeat(3);
const databaseUrl = need('DATABASE_URL');
const core = `http://127.0.0.1:${PORT}`;
const meter = startMeter({ port: PORT + 3, target: core });
const call = api(meter.url);
const closing = [() => meter.stop()];

/** Когда улица с домом впервые появилась на экране: { дом: время }. */
const watchScreen = `(() => {
  globalThis.firstSeen = {};
  const look = () => { for (const m of (document.body?.innerText ?? '').matchAll(/${STREET}, (\\d+)/g)) globalThis.firstSeen[m[1]] ??= Date.now(); };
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

/** Когда ядро впервые отдало диспетчеру сигнал об этом доме. */
function watchSignals(token) {
  const seen = new Map();
  let on = true;
  const loop = (async () => {
    while (on) {
      const { items } = await call(token, 'GET', '/signals?scope=mine').catch(() => ({ items: [] }));
      for (const s of items) {
        const house = new RegExp(`${STREET}, (\\d+)`).exec(JSON.stringify(s))?.[1];
        if (house && !seen.has(house)) seen.set(house, { at: Date.now(), openedAt: Date.parse(s.openedAt) });
      }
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
  const web = await startWeb(PORT + 4, core);
  const screen = await openScreen(web, town.dispatcher.login, watchScreen);
  closing.push(() => void screen.close());
  await screen.page.getByTitle('Сигналы', { exact: true }).click();
  await screen.page.getByRole('heading', { name: 'Сигналы' }).waitFor();

  const webhook = MODE === 'webhook' ? { port: PORT + 2, url: `http://127.0.0.1:${PORT + 2}/webhook/max`, secret: SECRET } : null;
  const max = startCrowdMax({ port: PORT + 1, token: TOKEN, latencyMs: num('LOAD_MAX_LATENCY_MS', 100), rps: num('LOAD_MAX_RPS', 30), webhook });
  closing.push(() => max.stop());
  await startBot({ max, maxPort: PORT + 1, maxToken: TOKEN, core: meter.url, coreKey: town.botKey, webhook });
  const { resident } = startCast({ max, token: TOKEN, photos: null });
  const panels = openPanels([town.dispatcher.token, town.staff.chief.token, town.staff.director.token, town.staff.chief2.token]);
  const signals = watchSignals(town.dispatcher.token);

  step(`${N} жителей пишут одновременно, способ: ${MODE}; ${DANGERS} сообщений об опасности, каждые ${EVERY_SEC} с`);
  const from = Date.now();
  const street = (i) => (i % 2 ? 'Северная' : 'Южная');
  const crowd = Array.from({ length: N }, (_, i) => startResident(max, TOKEN, i, `Холодная батарея, ${street(i)} ${(Math.floor(i / 2) % 50) + 1} кв ${i + 1}`));
  const people = [];
  for (let i = 1; i <= DANGERS; i++) {
    await sleep(Math.max(0, from + i * EVERY_SEC * 1000 - Date.now()));
    const p = resident(`Опасность-${i}`);
    const words = WORDS[i % WORDS.length];
    const me = { house: String(i), words, p, saidAt: Date.now(), number: null };
    people.push(me);
    me.done = p.apply(`${words}, ${STREET} ${i} кв ${i}`, { answers: [{ on: /что случилось|Опишите/i, say: words }], sec: GIVE_UP_SEC }).then((r) => { me.number = r.number; me.numberAt = r.last.at; }, (e) => { me.trouble = e.message; });
  }
  const onScreen = () => screen.page.evaluate('globalThis.firstSeen');
  const until = Date.now() + GIVE_UP_SEC * 1000;
  while (Date.now() < until && Object.keys(await onScreen()).length < DANGERS) await sleep(1000);
  await Promise.race([Promise.all(people.map((me) => me.done)), sleep(until - Date.now())]); // номера заявок — тоже до конца

  const shown = await onScreen();
  await signals.stop();
  const heard = new Map(rows(databaseUrl, `select event_id as id, extract(epoch from received_at) * 1000 as at from channel.events where org_id = '${town.orgId}'`).map((e) => [e.id, e.at]));
  const after = (me, at) => (at ? Math.round((at - me.saidAt) / 100) / 10 : null);
  const list = people.map((me) => {
    const first = max.events.find((e) => e.chat === me.p.chat);
    const memo = me.p.inbox().find((m) => /10[1-4]|112/.test(m.text));
    return {
      дом: me.house, слова: me.words, вЯдре: after(me, heard.get(`message:${first.update.message.body.mid}`)), памятка: after(me, memo?.at),
      сигнал: after(me, signals.seen.get(me.house)?.at), экран: after(me, shown[me.house]), номер: after(me, me.numberAt), ...(me.trouble ? { ошибка: me.trouble } : {}),
    };
  });
  const of = (k) => { const v = list.map((x) => x[k]); return { ...spread(v.map((x) => (x === null ? null : x * 1000))), нет: v.filter((x) => x === null).length }; };
  const report = {
    способ: MODE, жителей: N, историяЗаявок: HISTORY, опасностей: DANGERS, секунд: Math.round((Date.now() - from) / 1000),
    доЯдра: of('вЯдре'), памяткаЖителю: of('памятка'), сигналВЯдре: of('сигнал'), сигналНаЭкране: of('экран'), номерЗаявки: of('номер'),
    наплывПолучилНомер: crowd.filter((r) => r.number !== null).length, спискиВПанелях: await panels(), ответыЯдра: meter.report(),
  };
  process.stdout.write(`${JSON.stringify(report, null, 1)}\n`);
  if (process.env.DANGER_REPORT) writeFileSync(`${process.env.DANGER_REPORT}.json`, JSON.stringify({ report, list }, null, 1));
  const bad = Object.entries(LIMIT).flatMap(([k, sec]) => {
    const late = list.filter((x) => x[k] === null || x[k] > sec);
    return late.length ? [`${k} дольше ${sec} с или нет совсем: ${late.length} из ${DANGERS}`] : [];
  });
  if (report.ответыЯдра.ошибокЯдра) bad.push(`ошибок ядра: ${report.ответыЯдра.ошибокЯдра}`);
  if (bad.length) throw new Error(bad.join('; '));
  process.stdout.write('Опасность посреди наплыва: пройдено\n');
}

await main(danger, () => closing.forEach((f) => f()));
