// Нагрузка: N жителей пишут одновременно. Ждём не «сколько успело за минуту», а чем закончилось каждое обращение.
// Запуск — run-load.sh. Настройки — из окружения, все необязательные, кроме базы и папки с программами.
import { writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { main, need, startBot, startCore, step, stop, up } from '../programs.mjs';
import { api, seed } from '../seed.mjs';
import { ledger } from './ledger.mjs';
import { startCrowdMax } from './max-crowd.mjs';
import { spread, troubles } from './measure.mjs';
import { startMeter } from './meter.mjs';
import { startResident } from './resident.mjs';

const num = (k, d) => Number(process.env[k] ?? d);
const N = num('LOAD_N', 50);
const MODE = process.env.LOAD_MODE ?? 'polling';
const LIMIT_SEC = num('LOAD_LIMIT_SEC', 900);
const HOUSES = num('LOAD_HOUSES', 100);
/**
 * Перезапуски посреди наплыва: «3:SIGTERM,10:SIGKILL,20:core:SIGKILL» — на какой секунде, кого (не названо — бота) и как остановить;
 * потом программа лежит LOAD_DOWN_SEC. Вместо секунды «stuck»: как только бот отчаялся в каждом нажатии из LOAD_STUCK и пошёл дальше.
 */
const RESTARTS = (process.env.LOAD_RESTARTS ?? '').split(',').filter(Boolean).map((x) => {
  const parts = x.split(':');
  return { at: parts[0] === 'stuck' ? 'stuck' : Number(parts[0]), who: parts.length > 2 ? parts[1] : 'bot', signal: parts.at(-1) };
});
/** Столько отказов подряд бот терпит на одном событии (STUCK_AFTER в src/polling.ts бота), прежде чем заняться остальными. */
const GAVE_UP = 4;
const DOWN_SEC = num('LOAD_DOWN_SEC', 3);
/** Недоступность самого MAX: «10:180» — с какой секунды и на сколько секунд. */
const [MAX_DOWN_AT, MAX_DOWN_SEC] = (process.env.LOAD_MAX_DOWN ?? '').split(':').map(Number);
/** У стольких первых жителей ядро не справляется с нажатием «Отправить» (ошибка 500), пока не пройдут все перезапуски. */
const STUCK = num('LOAD_STUCK', 0);
/** Житель, который столько секунд не дождался ответа, повторяет последнее действие; 0 — ждёт сколько угодно. */
const IMPATIENT_SEC = num('LOAD_IMPATIENT_SEC', 0);
/**
 * При внезапной остановке бот не успевает подтвердить то, что отправляет прямо сейчас: до 8 ответов сразу. Их житель получит дважды.
 * А кто сам жмёт одно и то же по нескольку раз, тот и ответов получает несколько.
 */
const REPEATS_ALLOWED = IMPATIENT_SEC ? Infinity : 8 * RESTARTS.filter((r) => r.who === 'bot' && r.signal === 'SIGKILL').length;
/** Пока само ядро останавливается (503) или лежит, оно не отвечает — это не ошибка. Важно, чтобы ничего не пропало. */
const CORE_RESTARTS = RESTARTS.some((r) => r.who === 'core');
const TEXT = process.env.LOAD_TEXT ?? 'Холодная батарея';
const PORT = num('LOAD_PORT', 4300);
const TOKEN = 'load-token';
const SECRET = 'load-secret-'.repeat(4).replaceAll('-', '_');
const core = `http://127.0.0.1:${PORT}`;
const meter = startMeter({ port: PORT + 3, target: core });
const call = api(meter.url);
let max;

async function houses(s) {
  const items = Array.from({ length: HOUSES }, (_, i) => ({ externalId: `load-${i + 1}`, address: { text: `ул. Нагрузочная, ${i + 1}`, street: 'Нагрузочная', number: String(i + 1) }, active: true }));
  await call(s.agentKey, 'POST', '/integration/houses', { connector: 'accounting', readAt: new Date().toISOString(), items });
}

/** Диспетчер всё это время смотрит список заявок: приём не должен мешать работе людей. */
function watchPanel(token) {
  const ms = [];
  let errors = 0;
  let stop = false;
  const loop = (async () => {
    while (!stop) {
      const t = Date.now();
      await call(token, 'GET', '/tasks?limit=50').then(() => ms.push(Date.now() - t), () => { errors++; });
      await sleep(500);
    }
  })();
  return async () => { stop = true; await loop; return { ...spread(ms), отказов: errors }; };
}

/** Ядро отказало боту в каждом из этих нажатий столько раз, что бот их отложил. */
async function givenUp(ids) {
  for (const until = Date.now() + 300_000; !ids().every((id) => meter.brokenTimes(id) >= GAVE_UP); await sleep(200)) {
    if (Date.now() > until) throw new Error('Бот так и не отложил нажатия, на которых ядро отвечает ошибкой');
  }
  await sleep(1000);
}

async function crowd() {
  const env = { DATABASE_URL: need('APP_DATABASE_URL') };
  const startedCore = async () => { const p = startCore(PORT); await up(`${core}/health`); return p; };
  const running = { core: await startedCore() };
  const s = await seed({ call, serverDir: `${need('CHAIN_SRC')}/server`, databaseUrl: env.DATABASE_URL, name: 'Проверка нагрузки', prefix: `load${Date.now().toString(36)}` });
  await houses(s);
  const webhook = MODE === 'webhook' ? { port: PORT + 2, url: `http://127.0.0.1:${PORT + 2}/webhook/max`, secret: SECRET } : null;
  max = startCrowdMax({ port: PORT + 1, token: TOKEN, latencyMs: num('LOAD_MAX_LATENCY_MS', 100), rps: num('LOAD_MAX_RPS', 30), webhook, spoil: process.env.MEASURE_SPOIL });
  const bot = () => startBot({ max, maxPort: PORT + 1, maxToken: TOKEN, core: meter.url, coreKey: s.botKey, webhook });
  running.bot = await bot();
  const panel = watchPanel(s.dispatcher.token);
  step(`${N} жителей пишут одновременно, способ: ${MODE}`);
  const from = Date.now();
  const residents = Array.from({ length: N }, (_, i) => startResident(max, TOKEN, i, `${TEXT}, Нагрузочная ${(i % HOUSES) + 1} кв ${i + 1}`, IMPATIENT_SEC * 1000));
  if (MAX_DOWN_SEC) setTimeout(() => { max.down(MAX_DOWN_SEC * 1000); step(`MAX недоступен ${MAX_DOWN_SEC} с`); }, MAX_DOWN_AT * 1000);
  meter.breakEvents((id) => residents.slice(0, STUCK).some((r) => id === `button:${r.sendId}`));
  const restarts = (async () => {
    for (const { at, who, signal } of RESTARTS) {
      if (at === 'stuck') await givenUp(() => residents.slice(0, STUCK).map((r) => r.sendId ? `button:${r.sendId}` : null));
      else await sleep(Math.max(0, from + at * 1000 - Date.now()));
      const t = Date.now();
      const second = Math.round((t - from) / 1000);
      await stop(running[who], signal);
      const left = Math.round((Date.now() - t) / 100) / 10;
      if (who === 'bot') meter.forgetTimes();
      await sleep(DOWN_SEC * 1000);
      running[who] = await (who === 'bot' ? bot() : startedCore());
      step(`${who === 'bot' ? 'бот' : 'ядро'}: остановка (${signal}) на ${second}-й секунде, вышел за ${left} с, поднят через ${DOWN_SEC} с`);
    }
    meter.breakEvents(null);
  })();
  const done = await Promise.race([Promise.all(residents.map((r) => r.done)).then(() => true), sleep(LIMIT_SEC * 1000).then(() => false)]);
  await restarts;
  const took = Math.round((Date.now() - from) / 100) / 10;
  // Поздние повторы: выданное, но не подтверждённое сообщение ядро выдаёт снова через 2 минуты.
  if (done) await sleep(num('LOAD_SETTLE_SEC', 130) * 1000);
  const out = ledger({ databaseUrl: need('DATABASE_URL'), orgId: s.orgId, max, residents });
  const отказовБота = max.events.flatMap((e) => e.answers).filter((status) => status !== 200).length;
  const report = { способ: MODE, всеПолучилиНомер: done, секунд: took, панель: await panel(), ...out.summary, ответыЯдра: meter.report(), отказовБота };
  process.stdout.write(`${JSON.stringify(report, null, 1)}\n`);
  if (process.env.LOAD_REPORT) writeFileSync(process.env.LOAD_REPORT, JSON.stringify({ report, fates: out.fates }, null, 1));
  const good = report.судьбы['заявка есть, номер у жителя'] ?? 0;
  const { ошибокЯдра, останавливалось, безОтвета } = report.ответыЯдра;
  const broken = CORE_RESTARTS ? ошибокЯдра - останавливалось : ошибокЯдра + безОтвета;
  const astray = troubles(report.событий);
  if (good !== N || report.заявок !== N || report.повторныеСообщенияЖителю > REPEATS_ALLOWED || broken > 0 || astray.length) {
    throw new Error(`Чисто прошли ${good} из ${N}, заявок ${report.заявок}, повторных сообщений ${report.повторныеСообщенияЖителю} (допустимо ${REPEATS_ALLOWED}), ошибок ядра ${broken}, события: ${astray.join('; ') || 'дошли все'}`);
  }
}

await main(crowd, () => { max?.stop(); meter.stop(); });
