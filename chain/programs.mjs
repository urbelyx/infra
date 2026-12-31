// Запуск настоящих программ (ядро, бот, панель) для сквозных проверок и их остановка.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export const need = (k) => process.env[k] ?? (() => { throw new Error(`Не задано ${k}`); })();
export const step = (text) => process.stdout.write(`— ${text}\n`);

const children = [];
/** Место чтения MAX у ботов: переживает перезапуск бота, но не прогон. */
const botState = mkdtempSync(join(tmpdir(), 'bot-state-'));

export function run(name, dir, cmd, args, env = {}) {
  const p = spawn(cmd, args, { cwd: `${need('CHAIN_SRC')}/${dir}`, env: { ...process.env, ...env }, detached: true, stdio: ['ignore', 'inherit', 'inherit'] });
  children.push(p);
  return p;
}

/** Остановить программу и дождаться, пока она выйдет: SIGTERM — как при обновлении, SIGKILL — как при сбое или нехватке памяти. */
export async function stop(p, signal) {
  const gone = new Promise((go) => p.once('exit', go));
  process.kill(-p.pid, signal);
  await gone;
}

export async function up(url) {
  for (let i = 0; i < 100; i++) {
    if (await fetch(url).then((r) => r.ok, () => false)) return;
    await sleep(200);
  }
  throw new Error(`Не поднялось: ${url}`);
}

export const startCore = (port) =>
  run('core', 'server', 'node', ['dist/main.js'], { DATABASE_URL: need('APP_DATABASE_URL'), PORT: String(port), HOST: '127.0.0.1', PHOTOS_DIR: need('PHOTOS_DIR') });

/** Запустить бота и дождаться, пока он слушает: написанное раньше MAX отдал бы только последним сообщением. webhook — { port, url, secret }, без него опрос. */
export async function startBot({ max, maxPort, maxToken, core, coreKey, webhook = null, env = {} }) {
  const polls = max.polls;
  const p = run('bot', 'bot', 'node', ['dist/main.js'], {
    MAX_BOT_TOKEN: maxToken, MAX_API_URL: `http://127.0.0.1:${maxPort}`, CORE_URL: core, CORE_KEY: coreKey, BOT_STATE_DIR: botState,
    ...(webhook ? { BOT_MODE: 'webhook', PORT: String(webhook.port), MAX_WEBHOOK_URL: webhook.url, MAX_WEBHOOK_SECRET: webhook.secret } : { BOT_MODE: 'polling' }), ...env,
  });
  if (webhook) await up(`http://127.0.0.1:${webhook.port}/health`);
  for (let i = 0; !webhook && max.polls === polls; i++) {
    if (i === 1000) throw new Error('Бот не начал опрашивать MAX');
    await sleep(20);
  }
  return p;
}

/** Выполнить проверку, остановить всё запущенное и выйти с кодом 0 или 1. */
export async function main(check, onStop) {
  let code = 0;
  try {
    await check();
  } catch (e) {
    process.stderr.write(`Разрыв: ${e.stack}\n`);
    code = 1;
  } finally {
    const gone = children.filter((c) => c.exitCode === null && c.signalCode === null).map((c) => new Promise((go) => c.once('exit', go)));
    for (const c of children) try { process.kill(-c.pid, 'SIGTERM'); } catch { /* уже завершился */ }
    onStop();
    // При остановке бот дописывает своё состояние: папку убираем, когда он вышел, иначе удаление падает на свежем файле.
    await Promise.race([Promise.all(gone), sleep(10_000)]);
    rmSync(botState, { recursive: true, force: true });
  }
  setTimeout(() => process.exit(code), 500);
}
