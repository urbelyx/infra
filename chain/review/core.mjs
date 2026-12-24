// Сценарии ревью в ядре: тесты server на настоящей базе. Без DATABASE_URL они пропускаются, поэтому сразу отказ.
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { need, takeReport } from './files.mjs';
import { SCENARIOS } from './scenarios.mjs';

export const scenarios = SCENARIOS;

export function play() {
  need('DATABASE_URL', 'тесты ядра были бы пропущены');
  const server = join(need('CHAIN_SRC'), 'server');
  const all = readdirSync(join(server, 'src'), { recursive: true }).map((f) => `src/${f.replaceAll('\\', '/')}`).filter((f) => f.endsWith('.test.ts'));
  const text = new Map(all.map((f) => [f, readFileSync(join(server, f), 'utf8')]));
  const files = all.filter((f) => scenarios.some((s) => (s.tag ? text.get(f).includes(s.tag) : s.file === f)));
  let run;
  const report = JSON.parse(takeReport((out) => {
    run = spawnSync('npx', ['vitest', 'run', ...files, '--no-file-parallelism', '--reporter=default', '--reporter=json', `--outputFile.json=${out}`], { cwd: server, stdio: 'inherit' });
  }));
  const tests = report.testResults.flatMap((r) => r.assertionResults.map((t) => ({ file: relative(server, r.name).replaceAll('\\', '/'), name: t.fullName, status: t.status })));
  // Тест, которому положено падать (it.fails), в отчёте выглядит пройденным.
  for (const f of files.filter((x) => /\b(?:it|test|describe)\.fails\b/.test(text.get(x)))) tests.push({ file: f, name: 'в файле есть тест, которому положено падать (fails)', status: 'failed' });
  return { code: run.status, tests };
}
