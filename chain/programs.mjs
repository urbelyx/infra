// Запуск настоящих программ (ядро, бот, панель) для сквозных проверок и их остановка.
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

export const need = (k) => process.env[k] ?? (() => { throw new Error(`Не задано ${k}`); })();
export const step = (text) => process.stdout.write(`— ${text}\n`);

const children = [];

export function run(name, dir, cmd, args, env = {}) {
  const p = spawn(cmd, args, { cwd: `${need('CHAIN_SRC')}/${dir}`, env: { ...process.env, ...env }, detached: true, stdio: ['ignore', 'inherit', 'inherit'] });
  children.push(p);
  return p;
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

export const startBot = ({ maxPort, maxToken, core, coreKey }) =>
  run('bot', 'bot', 'node', ['dist/main.js'], { BOT_MODE: 'polling', MAX_BOT_TOKEN: maxToken, MAX_API_URL: `http://127.0.0.1:${maxPort}`, CORE_URL: core, CORE_KEY: coreKey });

/** Выполнить проверку, остановить всё запущенное и выйти с кодом 0 или 1. */
export async function main(check, onStop) {
  let code = 0;
  try {
    await check();
  } catch (e) {
    process.stderr.write(`Разрыв: ${e.stack}\n`);
    code = 1;
  } finally {
    for (const c of children) try { process.kill(-c.pid, 'SIGTERM'); } catch { /* уже завершился */ }
    onStop();
  }
  setTimeout(() => process.exit(code), 500);
}
