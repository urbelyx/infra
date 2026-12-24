// Ядро лежит DOWN_SEC секунд. Что в это время видит житель и через сколько после подъёма его слова доходят до ядра: опрос и webhook рядом,
// половину ботов посреди отказа внезапно перезапускают.
// Запуск — run-coredown.sh.
import { setTimeout as sleep } from 'node:timers/promises';
import { main, startCore, step, stop, up } from '../programs.mjs';
import { api } from '../seed.mjs';
import { judge, startWorld, verdict } from './story.mjs';

const DOWN = Number(process.env.DOWN_SEC ?? 300);
const WAIT = Number(process.env.WAIT_SEC ?? 1500);
const PORT = Number(process.env.LOAD_PORT ?? 7300);
const core = `http://127.0.0.1:${PORT}`;
const call = api(core);
/** На какой секунде после остановки пишет каждый житель. */
const OFFSETS = [5, 60, 120, 180, 240, 290].filter((x) => x < DOWN);

async function all() {
  const program = startCore(PORT);
  await up(`${core}/health`);
  const worlds = [];
  for (const [i, [mode, restart]] of [['polling', false], ['polling', true], ['webhook', false], ['webhook', true]].entries()) {
    const w = await startWorld({ mode, i, name: `Ядро лежит ${i}`, prefix: `down${i}`, port: PORT + 10 * (i + 1), core, call });
    worlds.push(Object.assign(w, { restart, имя: `${mode}, бота ${restart ? '' : 'не '}перезапускали` }));
  }
  // Бот уже работал: своё первое место чтения он записывает только после первого ответа MAX.
  for (const w of worlds) w.press(49);
  await sleep(35_000);
  await stop(program, 'SIGTERM');
  const from = Date.now();
  step('ядро остановлено');
  for (const w of worlds) {
    for (const [n, sec] of OFFSETS.entries()) setTimeout(() => w.write(n), sec * 1000);
    setTimeout(() => w.press(50), Math.min(30, DOWN / 2) * 1000);
  }
  await sleep(DOWN * 500);
  for (const w of worlds.filter((x) => x.restart)) { await stop(w.bot, 'SIGKILL'); await w.startBot(); step(`${w.имя}: бот поднят снова`); }
  await sleep(Math.max(0, DOWN * 1000 - (Date.now() - from)));
  startCore(PORT);
  await up(`${core}/health`);
  const back = Date.now();
  step(`ядро поднято через ${Math.round((back - from) / 1000)} с`);
  for (const until = back + WAIT * 1000; Date.now() < until && !worlds.every((w) => w.settled());) await sleep(1000);
  await sleep(10_000); // лишние повторы тоже должны успеть прийти
  judge(worlds.map((w) => ({ имя: w.имя, ...verdict(w, from, back) })));
}
await main(all, () => {});
