// Бот жителей перестал их слышать: поправится ли он сам, узнает ли диспетчер и дойдут ли потом сообщения.
// Ядро с базой, бот и панель в браузере настоящие, MAX поддельный. Время настоящее, поэтому случаи идут одновременно:
// у каждого своя организация, свой бот и своя открытая панель. Запуск — run-silence.sh.
import { writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { rows } from '../load/ledger.mjs';
import { startCrowdMax } from '../load/max-crowd.mjs';
import { compareIds, troubles } from '../load/measure.mjs';
import { startResident } from '../load/resident.mjs';
import { main, need, startBot, startCore, step, stop, up } from '../programs.mjs';
import { openScreen, startWeb } from '../screen.mjs';
import { api, seed } from '../seed.mjs';
import { startDoor } from './door.mjs';
import { SCENES } from './scenes.mjs';

const SRC = need('CHAIN_SRC');
const PORT = Number(process.env.SILENCE_PORT ?? 5700);
const core = `http://127.0.0.1:${PORT}`;
const call = api(core);
/**
 * До минуты бот ещё верит недавнему событию, 5 минут молчит о заминке, потом его запрос очереди (полминуты) и панель (минута).
 * Столько же ждём там, где показывать нечего. После починки: до двух проверок бота по минуте, запрос очереди и панель.
 */
const SEEN_WITHIN_SEC = 480;
const CLEARED_WITHIN_SEC = 240;
/** Обычный разговор до номера заявки занимает секунд двадцать; MAX повторяет непринятое через 20, 50, 125 секунд. */
const TALK_SEC = 240;
const HOUSES = Array.from({ length: 8 }, (_, i) => ({ externalId: `t${i + 1}`, address: { text: `ул. Тихая, ${i + 1}`, street: 'Тихая', number: String(i + 1) }, active: true }));
const stops = [];

/** Мир одного случая: организация, поддельный MAX, внешний адрес, бот и панель диспетчера. */
async function world(scene, i, web) {
  const port = PORT + 10 * (i + 1);
  const s = await seed({ call, serverDir: `${SRC}/server`, databaseUrl: need('APP_DATABASE_URL'), name: `Проверка бота ${i + 1}`, prefix: `silence${i + 1}` });
  await call(s.agentKey, 'POST', '/integration/houses', { connector: 'accounting', readAt: new Date().toISOString(), items: HOUSES });
  const token = `silence-token-${i + 1}`;
  const door = startDoor({ port: port + 3, botPort: port + 2 });
  const webhook = scene.mode === 'webhook' ? { port: port + 2, url: door.url, secret: 'silence_secret_'.repeat(3) } : null;
  const max = startCrowdMax({ port: port + 1, token, latencyMs: 50, webhook, retryFirstMs: 20_000 });
  const w = { s, max, door, bot: null };
  w.startBot = async () => { w.bot = await startBot({ max, maxPort: port + 1, maxToken: token, core, coreKey: s.botKey, webhook }); };
  w.stopBot = () => stop(w.bot, 'SIGKILL');
  await w.startBot();
  const { page, close } = await openScreen(web, s.dispatcher.login);
  stops.push(() => { max.stop(); door.stop(); }, close);
  await page.getByText('Обновлено').waitFor();
  let n = 0;
  /** Житель пишет о беде и доводит разговор до номера заявки. */
  w.write = () => startResident(max, token, n, `Холодная батарея, Тихая ${++n} кв 1`);
  w.line = page.getByText(/Сообщения из MAX не приходят/);
  return w;
}

const within = (sec, promise) => Promise.race([promise.then(() => true), sleep(sec * 1000).then(() => false)]);
const since = (t) => Math.round((Date.now() - t) / 1000);

/** Номера заявок в ядре против номеров у жителей. Кого не ждали, тот может договаривать прямо сейчас: заявка уже есть, а номер в пути. Даём минуту сойтись. */
async function compared(orgId, residents) {
  for (let left = 30; ; left--) {
    const tasks = rows(need('DATABASE_URL'), `select number::int as n from core.tasks where org_id = '${orgId}'`).map((t) => t.n);
    const why = troubles(compareIds(tasks, residents.flatMap((r) => r.number ?? [])));
    if (!why.length || left === 0) return why;
    await sleep(2000);
  }
}

async function play(scene, i, web) {
  const w = await world(scene, i, web);
  const first = w.write();
  if (!(await within(TALK_SEC, first.done))) throw new Error(`${scene.name}: житель не получил номер ещё до поломки`);
  // Этот житель только что написал: ответ ему попадёт в самую поломку.
  const caught = w.write();
  await sleep(3000);
  await scene.breaks(w);
  const broken = Date.now();
  await sleep((scene.writeAfterSec ?? 5) * 1000);
  const during = [w.write(), w.write()];
  const seen = await w.line.waitFor({ timeout: SEEN_WITHIN_SEC * 1000 }).then(() => since(broken), () => null);
  const line = seen === null ? null : await w.line.innerText();
  await scene.heals(w);
  const healed = Date.now();
  const cleared = await w.line.waitFor({ state: 'detached', timeout: CLEARED_WITHIN_SEC * 1000 }).then(() => since(healed), () => null);
  const after = w.write();
  // Где MAX отдаёт сообщения чужой программе и считает доставленными, вернуть их нельзя.
  const waited = [...(scene.kept && scene.interrupted !== false ? [caught] : []), ...(scene.kept ? during : []), after];
  await within(TALK_SEC, Promise.all(waited.map((r) => r.done)));
  const silent = waited.filter((r) => r.number === null).length;
  const astray = await compared(w.s.orgId, [first, caught, ...during, after]);
  const why = [
    ...(scene.shown && seen === null ? ['диспетчер не узнал'] : []),
    ...(!scene.shown && seen !== null ? ['ложная тревога'] : []),
    ...(cleared === null ? ['после починки строка не ушла'] : []),
    ...(silent ? [`жителей без номера заявки: ${silent} из ${waited.length}`] : []),
    ...astray.map((x) => `номера заявок у жителей: ${x}`),
  ];
  return { случай: scene.name, увиделЧерезСекунд: seen, панель: line, послеПочинкиУшлоЧерезСекунд: scene.shown ? cleared : null, безОтвета: silent, ждали: waited.length, почему: why };
}

async function all() {
  startCore(PORT);
  await up(`${core}/health`);
  const web = await startWeb(PORT + 1, core);
  const only = process.env.SILENCE_ONLY?.split(',').map(Number);
  const report = await Promise.all(SCENES.filter((_, i) => !only || only.includes(i)).map(async (scene, i) => {
    await sleep(i * 10_000); // в каждой организации входят девять раз, а ядро с одного адреса пускает 60 входов в минуту
    const r = await play(scene, i, web).catch((e) => ({ случай: scene.name, почему: [e.message] }));
    step(`${r.почему.length ? 'НЕ ПРОШЛО' : 'ок'}: ${r.случай}
   ${r.панель === undefined ? 'до поломки не дошло' : r.панель ? `панель через ${r.увиделЧерезСекунд} с: «${r.панель}», после починки ушло через ${r.послеПочинкиУшлоЧерезСекунд} с` : 'панель об этом не говорила'}${r.ждали ? `; без номера заявки ${r.безОтвета} из ${r.ждали}` : ''}${r.почему.map((p) => `\n   ${p}`).join('')}`);
    return r;
  }));
  if (process.env.SILENCE_REPORT) writeFileSync(`${process.env.SILENCE_REPORT}.json`, JSON.stringify(report, null, 1));
  const bad = report.filter((r) => r.почему.length);
  if (bad.length) throw new Error(`Не прошло: ${bad.map((r) => r.случай).join('; ')}`);
  process.stdout.write('Связь с MAX: пройдено\n');
}

await main(all, () => { for (const s of stops) void s(); });
