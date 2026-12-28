// Обязательная проверка перед выпуском: одна команда, один отчёт с точными коммитами. Без зелёного отчёта
// deploy/bin/update.sh, bot-up.sh, web-up.sh и agent-up.sh новую версию не ставят.
//   DATABASE_URL=<суперпользователь проверочной базы> CHAIN_SRC=<папка с server, bot, agent, web, android> node chain/release.mjs
// Для каждой части создаётся своя пустая база и потом удаляется. RELEASE_REPORT=<путь без расширения> — куда писать отчёт.
// Части можно пройти на разных машинах (RELEASE_ONLY=day,load), а потом сложить: node chain/release.mjs merge <папка с отчётами частей>.
import { execFileSync, spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const need = (k) => process.env[k] ?? (() => { throw new Error(`Не задано ${k}`); })();
const [mode, folder] = process.argv.slice(2);
const SRC = mode === 'merge' ? '' : need('CHAIN_SRC');
const base = mode === 'merge' ? '' : need('DATABASE_URL');
const out = process.env.RELEASE_REPORT ?? '/tmp/urbelyx-release/report';
const only = process.env.RELEASE_ONLY?.split(',');
mkdirSync(dirname(out), { recursive: true });

/**
 * На какой секунде наплыва что останавливают: бот как при обновлении, бот при сбое, ядро при сбое. Последним — снова бот, в самую тяжёлую минуту:
 * он уже отложил события, которых ядро не осилило, и пошёл дальше.
 */
const RESTARTS = '3:SIGTERM,12:SIGKILL,24:core:SIGKILL,stuck:SIGKILL';
/** Программы сборки: их точные коммиты попадают в отчёт. Первые три — на Node, собираются здесь. */
const PARTS = ['server', 'bot', 'agent', 'web', 'android'];

const STEPS = [
  // Сначала сам измеритель: на заведомо плохих случаях он обязан показать ошибку, иначе его числам верить нельзя.
  { code: 'measure', title: 'Измеритель замечает пропажи, повторы и чужие сообщения', cmd: ['load/measure-check.mjs'] },
  { code: 'review-core', title: 'Сценарии независимых ревью: ядро', cmd: ['review/run-review.sh', 'core'] },
  { code: 'review-bot', title: 'Сценарии независимых ревью: бот', cmd: ['review/run-review.sh', 'bot'] },
  { code: 'review-panel', title: 'Сценарии независимых ревью: панель', cmd: ['review/run-review.sh', 'panel'] },
  { code: 'review-app', title: 'Сценарии независимых ревью: приложение', cmd: ['review/run-review.sh', 'app'] },
  { code: 'chain', title: 'Цепочка заявки: житель, диспетчер, начальник, работник (панель и приложение)', cmd: ['run.sh'], env: { CHAIN_ONLY: 'chain' } },
  { code: 'shift', title: 'Контрольная смена: повторы, потерянные ответы, две организации', cmd: ['run.sh'], env: { CHAIN_ONLY: 'shift' } },
  { code: 'joint', title: 'Правила разных частей вместе', cmd: ['run-joint.sh'] },
  { code: 'beta', title: 'Сценарии первой беты: ремонт переходит из Аварийной в ЖЭУ, чужое не видно и не меняется ни у одной роли', cmd: ['run-beta.sh'] },
  { code: 'day', title: 'Рабочий день целиком, MAX отдаёт события опросом', cmd: ['day/run-day.sh', 'polling'], report: 'DAY_REPORT' },
  // Второй день идёт поверх истории за два года: на пустой базе медленный экран не виден.
  { code: 'day-webhook', title: 'Рабочий день поверх истории за два года, MAX присылает события сам (webhook), все экраны открываются быстро', cmd: ['day/run-day.sh', 'webhook'], report: 'DAY_REPORT', env: { DAY_HISTORY: '50000' } },
  { code: 'load', title: 'Нагрузка: 200 жителей одновременно', cmd: ['load/run-load.sh', '200', 'polling'] },
  // Бота останавливают посреди наплыва мягко и внезапно, потом внезапно падает ядро. Ни одно сообщение жителя не должно пропасть.
  // Десять событий ядро не может записать до последнего перезапуска: бот не проходит мимо них, а MAX приносит снова.
  { code: 'restart', title: 'Перезапуск бота и ядра посреди наплыва, MAX отдаёт события опросом, часть событий ядро записало не сразу', cmd: ['load/run-load.sh', '200', 'polling'], env: { LOAD_RESTARTS: RESTARTS, LOAD_STUCK: '10' } },
  { code: 'restart-webhook', title: 'Перезапуск бота и ядра посреди наплыва, MAX присылает события сам (webhook), часть событий ядро записало не сразу', cmd: ['load/run-load.sh', '200', 'webhook'], env: { LOAD_RESTARTS: RESTARTS, LOAD_STUCK: '10' } },
  // Так же выглядит и пропавший на три минуты интернет: ответы жителям должны дождаться, а не списаться.
  { code: 'outage', title: 'MAX недоступен три минуты посреди наплыва', cmd: ['load/run-load.sh', '200', 'polling'], env: { LOAD_MAX_DOWN: '15:180' } },
  // Житель получает памятку с телефонами, а не «Получено»; после подъёма ядра доходит всё, даже если бота тем временем перезапустили.
  { code: 'core-down', title: 'Ядро лежит полторы минуты: жители предупреждены, ни одно сообщение не потеряно', cmd: ['load/run-coredown.sh'], env: { DOWN_SEC: '90' } },
  { code: 'db-refuse', title: 'База обрывает соединения минуту: ядро не падает, сообщения дошли', cmd: ['load/run-dbdown.sh'], env: { DB_FAIL: 'refuse' } },
  { code: 'db-silent', title: 'База минуту молчит: ядро не виснет, сообщения дошли', cmd: ['load/run-dbdown.sh'], env: { DB_FAIL: 'silent' } },
  { code: 'silence', title: 'Бот работает, а жителей не слышит: поправляется сам или об этом узнаёт диспетчер', cmd: ['silence/run-silence.sh'], report: 'SILENCE_REPORT' },
  { code: 'stek', title: 'Звонки СТЭК перестали читаться, а агент на связи: диспетчер узнаёт, звонки не теряются', cmd: ['stek/run-stek.sh'] },
  { code: 'stek-batch', title: 'После простоя СТЭК приходит 497 звонков одного дома: тревога в другом доме их не ждёт', cmd: ['stek/run-batch.sh'] },
  { code: 'danger', title: 'Опасность посреди наплыва поверх истории за два года: памятка жителю и сигнал диспетчеру вовремя', cmd: ['load/run-danger.sh', '200', 'webhook'], report: 'DANGER_REPORT' },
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

/** Собрать программы и пройти проверки одну за другой. */
async function playAll() {
  const parts = Object.fromEntries(PARTS.map((r) => [r, versionOf(join(SRC, r))]));
  parts.infra = versionOf(join(here, '..'), true);
  for (const r of PARTS.slice(0, 3)) execFileSync('npm', ['run', '-s', 'build'], { cwd: join(SRC, r), stdio: 'inherit' });
  // Панель нужна цепочке и совместной проверке: собираем один раз из того же коммита.
  if (parts.web) execFileSync('npx', ['vite', 'build', '--logLevel', 'warn'], { cwd: join(SRC, 'web'), stdio: 'inherit' });
  const steps = [];
  for (const s of STEPS.filter((x) => !only || only.includes(x.code))) {
    process.stdout.write(`— ${s.title}\n`);
    const r = await play(s);
    steps.push(r);
    process.stdout.write(`${r.ok ? 'ок' : 'НЕ ПРОШЛО'} (${r.sec} с)${r.ok ? '' : `\n${readFileSync(r.log, 'utf8').split('\n').slice(-25).join('\n')}`}\n`);
  }
  return { parts, steps, why: [] };
}

/** Отчёты частей, пройденных порознь, в один: коммиты обязаны совпадать, ни одна проверка не пропала и не взята дважды. */
function merge(reports) {
  const parts = reports[0]?.parts ?? {};
  const same = reports.every((r) => JSON.stringify(r.parts) === JSON.stringify(parts));
  const all = reports.flatMap((r) => r.steps);
  const steps = STEPS.flatMap((s) => all.filter((x) => x.code === s.code));
  const twice = STEPS.filter((s) => all.filter((x) => x.code === s.code).length > 1).map((s) => s.title);
  return { parts, steps, why: [...(same ? [] : ['части проверяли разные коммиты']), ...(twice.length ? [`пройдено дважды: ${twice.join(', ')}`] : [])] };
}

function finish({ parts, steps, why: before }) {
  const missing = STEPS.filter((s) => !steps.some((x) => x.code === s.code)).map((s) => s.title);
  const why = [...before, ...steps.filter((s) => !s.ok).map((s) => s.title), ...(missing.length ? [`не запускалось: ${missing.join('; ')}`] : []),
    ...[...PARTS, 'infra'].filter((r) => !parts[r] || parts[r].endsWith('-local')).map((r) => (parts[r] ? `в ${r} есть незаписанные правки` : `нет папки ${r}`))];
  const passed = why.length === 0;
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
  // Пройдена только часть списка: это не отчёт для выпуска, но сама часть может быть зелёной.
  const partOk = only && steps.length === only.length && steps.every((s) => s.ok);
  process.stdout.write(`\n${passed ? 'Проверка перед выпуском пройдена' : partOk ? 'Эта часть пройдена, для выпуска нужны все' : `Проверка перед выпуском НЕ пройдена: ${why.join('; ')}`}\nОтчёт: ${out}.md\n`);
  process.exit(passed || partOk ? 0 : 1);
}

const reportsIn = (dir) => readdirSync(dir, { recursive: true }).filter((f) => f.endsWith('report.json')).map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')));
finish(mode === 'merge' ? merge(reportsIn(folder)) : await playAll());
