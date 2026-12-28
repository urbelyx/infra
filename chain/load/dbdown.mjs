// Отказала сама база, а ядро живо: доходят ли потом слова жителей, даже если бота за это время перезапустили.
// DB_FAIL=refuse — соединения отклоняются, silent — база принимает соединение и молчит. Запуск — run-dbdown.sh.
import { setTimeout as sleep } from 'node:timers/promises';
import { main, need, startCore, step, stop, up } from '../programs.mjs';
import { api } from '../seed.mjs';
import { startCable } from './cable.mjs';
import { judge, startWorld, verdict } from './story.mjs';

const DOWN = Number(process.env.DOWN_SEC ?? 60);
const WAIT = Number(process.env.WAIT_SEC ?? 200);
const HOW = process.env.DB_FAIL ?? 'refuse';
const PEOPLE = 10;
const PORT = Number(process.env.LOAD_PORT ?? 7400);
const core = `http://127.0.0.1:${PORT}`;
const cable = startCable({ port: PORT + 50 });
// Программа ходит в базу через провод, а команды подготовки — напрямую: они останавливают этот процесс, и провод бы встал.
process.env.CLI_DATABASE_URL = need('APP_DATABASE_URL');
const through = new URL(need('APP_DATABASE_URL'));
through.port = String(PORT + 50);
process.env.APP_DATABASE_URL = through.href;
const call = api(core);

async function health() {
  const t = Date.now();
  const answer = await fetch(`${core}/health`, { signal: AbortSignal.timeout(25_000) }).then(async (x) => `${x.status} ${await x.text()}`, (e) => e.name);
  return `${answer} за ${Date.now() - t} мс`;
}

/** Как Docker: упало — поднять снова. */
let falls = 0;
let on = true;
function keepCore() {
  startCore(PORT).once('exit', (code) => {
    if (!on) return;
    falls++;
    step(`ядро упало само (код ${code})`);
    setTimeout(keepCore, 1000);
  });
}

async function all() {
  keepCore();
  await up(`${core}/health`);
  const worlds = [];
  for (const [i, [mode, restart]] of [['polling', false], ['polling', true], ['webhook', false], ['webhook', true]].entries()) {
    const w = await startWorld({ mode, i, name: `База лежит ${i}`, prefix: `db${i}`, port: PORT + 100 + 10 * i, core, call });
    worlds.push(Object.assign(w, { restart, имя: `${mode}, бота ${restart ? '' : 'не '}перезапускали` }));
  }
  // Бот уже работал: своё первое место чтения он записывает только после первого ответа MAX.
  for (const w of worlds) w.press(50);
  await sleep(35_000);
  cable[HOW]();
  const from = Date.now();
  step(`база отказала (${HOW})`);
  for (const w of worlds) {
    for (let n = 0; n < PEOPLE; n++) setTimeout(() => w.write(n), 3000 + n * 1500);
    setTimeout(() => w.press(51), 10_000);
  }
  await sleep(3000);
  step(`/health: ${await health()}`);
  await sleep(Math.max(0, DOWN * 500 - (Date.now() - from)));
  for (const w of worlds.filter((x) => x.restart)) { await stop(w.bot, 'SIGKILL'); await w.startBot(); step(`${w.имя}: бот поднят снова`); }
  await sleep(Math.max(0, DOWN * 1000 - (Date.now() - from)));
  cable.mend();
  const back = Date.now();
  step(`база вернулась, ядро за это время падало само ${falls} раз`);
  for (const until = back + WAIT * 1000; Date.now() < until && !worlds.every((w) => w.settled());) await sleep(1000);
  await sleep(10_000); // лишние повторы тоже должны успеть прийти
  judge(worlds.map((w) => ({ имя: w.имя, ...verdict(w, from, back, { told: !w.restart || DOWN >= 120 }) })));
}
await main(all, () => { on = false; cable.stop(); });
