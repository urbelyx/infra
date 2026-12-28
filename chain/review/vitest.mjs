// Запуск тестов по списку сценариев там, где тесты на vitest: ядро и бот.
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { need, takeReport } from './files.mjs';

/** part — папка программы в CHAIN_SRC. Запускаются только файлы, где есть тесты из списка. */
export function playVitest(part, scenarios, flags = []) {
  const home = join(need('CHAIN_SRC'), part);
  const all = readdirSync(join(home, 'src'), { recursive: true }).map((f) => `src/${f.replaceAll('\\', '/')}`).filter((f) => f.endsWith('.test.ts'));
  const text = new Map(all.map((f) => [f, readFileSync(join(home, f), 'utf8')]));
  const files = all.filter((f) => scenarios.some((s) => (s.tag ? text.get(f).includes(s.tag) : s.file === f)));
  // Без имён файлов vitest запустил бы всё подряд.
  if (!files.length) throw new Error(`${part}: ни одного теста из списка сценариев`);
  let run;
  const report = JSON.parse(takeReport((out) => {
    run = spawnSync('npx', ['vitest', 'run', ...files, ...flags, '--reporter=default', '--reporter=json', `--outputFile.json=${out}`], { cwd: home, stdio: 'inherit' });
  }));
  const tests = report.testResults.flatMap((r) => r.assertionResults.map((t) => ({ file: relative(home, r.name).replaceAll('\\', '/'), name: t.fullName, status: t.status })));
  // Тест, которому положено падать (it.fails), в отчёте выглядит пройденным.
  for (const f of files.filter((x) => /\b(?:it|test|describe)\.fails\b/.test(text.get(x)))) tests.push({ file: f, name: 'в файле есть тест, которому положено падать (fails)', status: 'failed' });
  return { code: run.status, tests };
}
