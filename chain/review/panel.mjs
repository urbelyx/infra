// Сценарии ревью в панели: тесты web в настоящем браузере, ответы ядра выдуманные.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { need, takeReport } from './files.mjs';
import { PANEL } from './scenarios-ui.mjs';

export const scenarios = PANEL;
const SITE = 'http://127.0.0.1:5199';

/** Отчёт Playwright: вложенные describe, у теста несколько запусков. Пройден только тот, от которого ждали успеха и он успешен. */
function flat(suite, path = []) {
  const own = (suite.specs ?? []).map((s) => ({
    file: s.file, name: [...path, s.title].join(' '),
    status: s.tests.length && s.tests.every((t) => t.expectedStatus === 'passed' && t.status === 'expected') ? 'passed' : s.tests.some((t) => t.status === 'skipped') ? 'skipped' : 'failed',
  }));
  return [...own, ...(suite.suites ?? []).flatMap((x) => flat(x, [...path, x.title]))];
}

export async function play() {
  const web = join(need('CHAIN_SRC'), 'web');
  // Настройка web берёт уже запущенный сайт на этом порту: чужая сборка дала бы чужой ответ.
  if (await fetch(SITE).then(() => true, () => false)) throw new Error(`${SITE} занят другой программой: проверилась бы не та панель`);
  let run;
  const report = JSON.parse(takeReport((out) => {
    run = spawnSync('npx', ['playwright', 'test', ...new Set(scenarios.map((s) => s.file)), '--trace', 'off', '--reporter=list,json'],
      { cwd: web, stdio: 'inherit', env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_FILE: out } });
  }));
  return { code: run.status, tests: report.suites.flatMap((s) => flat(s)) };
}
