// Постоянные тесты по сценариям независимых ревью: запускает их там, где они живут, и сверяет со списком.
//   node review.mjs core|bot|panel|app    ядро (server), бот (bot), панель (web), приложение (android) из папки CHAIN_SRC
import { blindSpots, judge } from './judge.mjs';

const PARTS = { core: 'ядро', bot: 'бот', panel: 'панель', app: 'приложение' };
const part = process.argv[2];
if (!PARTS[part]) throw new Error(`Укажите часть: ${Object.keys(PARTS).join(', ')}`);

const blind = blindSpots();
if (blind.length) throw new Error(`Сверка не замечает: ${blind.join(', ')}`);

const { scenarios, play } = await import(`./${part}.mjs`);
const from = Date.now();
const { code, tests, why = [] } = await play();
const wrong = judge(scenarios, tests);
if (code !== 0 && !wrong.length) wrong.push(`тесты завершились с кодом ${code}`);
process.stdout.write(`\nСценарии ревью, ${PARTS[part]}: ${scenarios.length}, тестов ${tests.length}, ${Math.round((Date.now() - from) / 1000)} с\n`);
if (wrong.length) {
  process.stdout.write(`${why.map((w) => `Причина: ${w}\n`).join('')}${wrong.map((w) => `НЕТ: ${w}`).join('\n')}\nСценарии ревью НЕ подтверждены: ${wrong.length}\n`);
  process.exit(1);
}
process.stdout.write('Все сценарии подтверждены\n');
