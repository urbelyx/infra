// Нагрузка: N жителей пишут одновременно. Ждём не «сколько успело за минуту», а чем закончилось каждое обращение.
// Запуск — run-load.sh. Настройки — из окружения, все необязательные, кроме базы и папки с программами.
import { writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { main, need, run, startCore, step, up } from '../programs.mjs';
import { api, seed } from '../seed.mjs';
import { ledger, spread } from './ledger.mjs';
import { startCrowdMax } from './max-crowd.mjs';
import { startMeter } from './meter.mjs';
import { startResident } from './resident.mjs';

const num = (k, d) => Number(process.env[k] ?? d);
const N = num('LOAD_N', 50);
const MODE = process.env.LOAD_MODE ?? 'polling';
const LIMIT_SEC = num('LOAD_LIMIT_SEC', 900);
const HOUSES = num('LOAD_HOUSES', 100);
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

async function crowd() {
  const env = { DATABASE_URL: need('APP_DATABASE_URL') };
  startCore(PORT);
  await up(`${core}/health`);
  const s = await seed({ call, serverDir: `${need('CHAIN_SRC')}/server`, databaseUrl: env.DATABASE_URL, name: 'Проверка нагрузки', prefix: `load${Date.now().toString(36)}` });
  await houses(s);
  const webhook = MODE === 'webhook' ? { url: `http://127.0.0.1:${PORT + 2}/webhook/max`, secret: SECRET } : null;
  max = startCrowdMax({ port: PORT + 1, token: TOKEN, latencyMs: num('LOAD_MAX_LATENCY_MS', 100), rps: num('LOAD_MAX_RPS', 30), webhook });
  run('bot', 'bot', 'node', ['dist/main.js'], {
    BOT_MODE: MODE, PORT: String(PORT + 2), MAX_WEBHOOK_SECRET: SECRET, MAX_BOT_TOKEN: TOKEN,
    MAX_API_URL: `http://127.0.0.1:${PORT + 1}`, CORE_URL: meter.url, CORE_KEY: s.botKey,
  });
  if (webhook) await up(`http://127.0.0.1:${PORT + 2}/health`);
  const panel = watchPanel(s.dispatcher.token);
  step(`${N} жителей пишут одновременно, способ: ${MODE}`);
  const from = Date.now();
  const residents = Array.from({ length: N }, (_, i) => startResident(max, TOKEN, i, `${TEXT}, Нагрузочная ${(i % HOUSES) + 1} кв ${i + 1}`));
  const done = await Promise.race([Promise.all(residents.map((r) => r.done)).then(() => true), sleep(LIMIT_SEC * 1000).then(() => false)]);
  const took = Math.round((Date.now() - from) / 100) / 10;
  // Поздние повторы: выданное, но не подтверждённое сообщение ядро выдаёт снова через 2 минуты.
  if (done) await sleep(num('LOAD_SETTLE_SEC', 130) * 1000);
  const out = ledger({ databaseUrl: need('DATABASE_URL'), orgId: s.orgId, max, residents });
  const отказовБота = max.events.flatMap((e) => e.answers).filter((status) => status !== 200).length;
  const report = { способ: MODE, всеПолучилиНомер: done, секунд: took, панель: await panel(), ...out.summary, ответыЯдра: meter.report(), отказовБота };
  process.stdout.write(`${JSON.stringify(report, null, 1)}\n`);
  if (process.env.LOAD_REPORT) writeFileSync(process.env.LOAD_REPORT, JSON.stringify({ report, fates: out.fates }, null, 1));
  const good = report.судьбы['заявка есть, номер у жителя'] ?? 0;
  const broken = report.ответыЯдра.ошибокЯдра + report.ответыЯдра.безОтвета;
  if (good !== N || report.заявок !== N || report.повторныеСообщенияЖителю > 0 || broken > 0) {
    throw new Error(`Чисто прошли ${good} из ${N}, заявок ${report.заявок}, повторных сообщений ${report.повторныеСообщенияЖителю}, ошибок ядра ${broken}`);
  }
}

await main(crowd, () => { max?.stop(); meter.stop(); });
