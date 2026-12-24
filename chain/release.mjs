// Обязательная проверка перед выпуском: одна команда, один отчёт с точными коммитами. Без зелёного отчёта
// deploy/bin/update.sh, bot-up.sh и web-up.sh новую версию не ставят.
//   DATABASE_URL=<суперпользователь проверочной базы> CHAIN_SRC=<папка с server, bot, web, android> node chain/release.mjs
// Для каждой части создаётся своя пустая база и потом удаляется. RELEASE_REPORT=<путь без расширения> — куда писать отчёт.
import { execFileSync, spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const need = (k) => process.env[k] ?? (() => { throw new Error(`Не задано ${k}`); })();
const SRC = need('CHAIN_SRC');
const base = need('DATABASE_URL');
const out = process.env.RELEASE_REPORT ?? '/tmp/urbelyx-release/report';
const only = process.env.RELEASE_ONLY?.split(',');
mkdirSync(dirname(out), { recursive: true });

const STEPS = [
  { code: 'review-core', title: 'Сценарии независимых ревью: ядро', cmd: ['review/run-review.sh', 'core'] },
  { code: 'review-panel', title: 'Сценарии независимых ревью: панель', cmd: ['review/run-review.sh', 'panel'] },
  { code: 'review-app', title: 'Сценарии независимых ревью: приложение', cmd: ['review/run-review.sh', 'app'] },
  { code: 'chain', title: 'Цепочка заявки: житель, диспетчер, начальник, работник (панель и приложение)', cmd: ['run.sh'], env: { CHAIN_ONLY: 'chain' } },
  { code: 'shift', title: 'Контрольная смена: повторы, потерянные ответы, две организации', cmd: ['run.sh'], env: { CHAIN_ONLY: 'shift' } },
  { code: 'joint', title: 'Правила разных частей вместе', cmd: ['run-joint.sh'] },
  { code: 'day', title: 'Рабочий день целиком, MAX отдаёт события опросом', cmd: ['day/run-day.sh', 'polling'], report: 'DAY_REPORT' },
  { code: 'day-webhook', title: 'Рабочий день целиком, MAX присылает события сам (webhook)', cmd: ['day/run-day.sh', 'webhook'], report: 'DAY_REPORT' },
  { code: 'load', title: 'Нагрузка: 200 жителей одновременно', cmd: ['load/run-load.sh', '200', 'polling'] },
];

const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
/** Коммит и отметка, если в папке есть незаписанные правки: такой отчёт для выпуска не годится. */
function versionOf(dir, always = false) {
  if (!always && !existsSync(join(dir, 'package.json')) && !existsSync(join(dir, 'android'))) return null;
  const dirty = git(dir, 'status', '--porcelain', '--untracked-files=no') !== '';
  return `${git(dir, 'rev-parse', '--short=12', 'HEAD')}${dirty ? '-local' : ''}`;
}

const sql = (text) => execFileSync('psql', [base, '-qXc', text], { stdio: ['ignore', 'ignore', 'inherit'] });
const databaseOf = (name) => { const u = new URL(base); u.pathname = `/${name}`; return u.href; };

function play(step) {
  const name = `release_${step.code.replaceAll('-', '_')}`;
  sql(`drop database if exists ${name} with (force)`);
  sql(`create database ${name}`);
  const log = `${out}-${step.code}.log`;
  const file = createWriteStream(log);
  const from = Date.now();
  const p = spawn(join(here, step.cmd[0]), step.cmd.slice(1), {
    env: { ...process.env, ...step.env, DATABASE_URL: databaseOf(name), CHAIN_SRC: SRC, ...(step.report ? { [step.report]: `${out}-${step.code}` } : {}) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  p.stdout.pipe(file, { end: false });
  p.stderr.pipe(file, { end: false });
  return new Promise((done) => p.on('close', (code) => {
    file.end();
    sql(`drop database if exists ${name} with (force)`);
    done({ code: step.code, title: step.title, ok: code === 0, sec: Math.round((Date.now() - from) / 1000), log });
  }));
}

const parts = Object.fromEntries(['server', 'bot', 'web', 'android'].map((r) => [r, versionOf(join(SRC, r))]));
parts.infra = versionOf(join(here, '..'), true);
for (const r of ['server', 'bot']) execFileSync('npm', ['run', '-s', 'build'], { cwd: join(SRC, r), stdio: 'inherit' });
// Панель нужна цепочке и совместной проверке: собираем один раз из того же коммита.
if (parts.web) execFileSync('npx', ['vite', 'build', '--logLevel', 'warn'], { cwd: join(SRC, 'web'), stdio: 'inherit' });

const steps = [];
for (const s of STEPS.filter((x) => !only || only.includes(x.code))) {
  process.stdout.write(`— ${s.title}\n`);
  const r = await play(s);
  steps.push(r);
  process.stdout.write(`${r.ok ? 'ок' : 'НЕ ПРОШЛО'} (${r.sec} с)${r.ok ? '' : `\n${readFileSync(r.log, 'utf8').split('\n').slice(-25).join('\n')}`}\n`);
}
const passed = steps.length === STEPS.length && steps.every((s) => s.ok) && Object.values(parts).every((v) => v && !v.endsWith('-local'));
const why = [...steps.filter((s) => !s.ok).map((s) => s.title), ...(steps.length < STEPS.length ? ['запущены не все проверки'] : []),
  ...Object.entries(parts).filter(([, v]) => !v || v.endsWith('-local')).map(([r, v]) => (v ? `в ${r} есть незаписанные правки` : `нет папки ${r}`))];
writeFileSync(`${out}.json`, `${JSON.stringify({ result: passed ? 'passed' : 'failed', at: new Date().toISOString(), parts, steps: steps.map(({ log, ...s }) => s) }, null, 1)}\n`);
writeFileSync(`${out}.md`, `# Проверка перед выпуском: ${passed ? 'ПРОЙДЕНА' : 'НЕ ПРОЙДЕНА'}
${why.length ? `\nПричины: ${why.join('; ')}.\n` : ''}
| Часть | Коммит |
|---|---|
${Object.entries(parts).map(([r, v]) => `| ${r} | ${v ?? 'нет'} |`).join('\n')}

| | Проверка | Секунд |
|---|---|---|
${steps.map((s) => `| ${s.ok ? 'да' : 'НЕТ'} | ${s.title} | ${s.sec} |`).join('\n')}

Данные выдуманные, MAX и СТЭК поддельные. Не проверяет: живой MAX, живой СТЭК, уведомления на телефон, экраны приложения.
`);
process.stdout.write(`\n${passed ? 'Проверка перед выпуском пройдена' : `Проверка перед выпуском НЕ пройдена: ${why.join('; ')}`}\nОтчёт: ${out}.md\n`);
process.exit(passed ? 0 : 1);
