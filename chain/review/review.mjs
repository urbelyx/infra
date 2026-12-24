// Постоянные тесты по трём ревью: запускает их в самом ядре (CHAIN_SRC/server) и сверяет со списком scenarios.mjs.
// DATABASE_URL — пустая проверочная база. Без неё тесты ядра пропускаются, поэтому проверка сразу не проходит.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { blindSpots, judge } from './judge.mjs';
import { SCENARIOS } from './scenarios.mjs';

const need = (k) => process.env[k] || (() => { throw new Error(`Не задано ${k}: тесты по ревью были бы пропущены`); })();
need('DATABASE_URL');
const server = join(need('CHAIN_SRC'), 'server');

const blind = blindSpots();
if (blind.length) throw new Error(`Сверка не замечает: ${blind.join(', ')}`);

const all = readdirSync(join(server, 'src'), { recursive: true }).map((f) => `src/${f.replaceAll('\\', '/')}`).filter((f) => f.endsWith('.test.ts'));
const text = new Map(all.map((f) => [f, readFileSync(join(server, f), 'utf8')]));
const tags = SCENARIOS.filter((s) => s.tag).map((s) => s.tag);
const files = all.filter((f) => SCENARIOS.some((s) => s.file === f) || tags.some((t) => text.get(f).includes(t)));

const dir = mkdtempSync(join(tmpdir(), 'review-'));
const out = join(dir, 'report.json');
const from = Date.now();
const run = spawnSync('npx', ['vitest', 'run', ...files, '--no-file-parallelism', '--reporter=default', '--reporter=json', `--outputFile.json=${out}`], { cwd: server, stdio: 'inherit' });
const report = JSON.parse(readFileSync(out, 'utf8'));
rmSync(dir, { recursive: true });

const tests = report.testResults.flatMap((r) => r.assertionResults.map((t) => ({ file: relative(server, r.name).replaceAll('\\', '/'), name: t.fullName, status: t.status })));
const wrong = judge(SCENARIOS, tests);
if (run.status !== 0 && !wrong.length) wrong.push(`vitest завершился с кодом ${run.status}`);
process.stdout.write(`\nСценариев трёх ревью ${SCENARIOS.length}, файлов ${files.length}, тестов ${tests.length}, ${Math.round((Date.now() - from) / 1000)} с\n`);
if (wrong.length) {
  process.stdout.write(`${wrong.map((w) => `НЕТ: ${w}`).join('\n')}\nСценарии ревью НЕ подтверждены: ${wrong.length}\n`);
  process.exit(1);
}
process.stdout.write('Все сценарии трёх ревью подтверждены\n');
