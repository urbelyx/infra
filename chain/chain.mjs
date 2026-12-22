// Сквозная проверка: одна заявка жителя проходит все роли на настоящих программах —
// бот (из bot), ядро и база (server), панель в браузере (web), приложение (сетевой слой android).
// Поддельные только MAX и сведения о людях и домах. Запуск — run.sh.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { startMax } from './max-stub.mjs';
import { panel } from './panel.mjs';
import { api, seed } from './seed.mjs';

const need = (k) => process.env[k] ?? (() => { throw new Error(`Не задано ${k}`); })();
const SRC = need('CHAIN_SRC');
const databaseUrl = need('APP_DATABASE_URL');
const PORT = { core: 3191, max: 3192, web: 3193 };
const core = `http://127.0.0.1:${PORT.core}`;
const web = `http://127.0.0.1:${PORT.web}`;
const shots = process.env.CHAIN_SHOTS ?? '/tmp/chain-shots';
mkdirSync(shots, { recursive: true });
const children = [];

function run(name, dir, cmd, args, env = {}) {
  const p = spawn(cmd, args, { cwd: `${SRC}/${dir}`, env: { ...process.env, ...env }, detached: true, stdio: ['ignore', 'inherit', 'inherit'] });
  children.push(p);
  return p;
}
async function up(url) {
  for (let i = 0; i < 100; i++) {
    if (await fetch(url).then((r) => r.ok, () => false)) return;
    await sleep(200);
  }
  throw new Error(`Не поднялось: ${url}`);
}
const step = (text) => process.stdout.write(`— ${text}\n`);

/** Шаги приложения: начальник назначает и возвращает, работник делает. Свою команду задаёт run.sh. */
function app(env) {
  const p = run('app', '.', 'sh', ['-c', need('CHAIN_APP')], env);
  return new Promise((ok, no) => p.on('exit', (c) => (c === 0 ? ok() : no(new Error(`Приложение: код ${c}`)))));
}

/** Житель пишет боту и отправляет заявку. Возвращает номер, который назвал ему бот. */
async function submit(max) {
  max.say('Здравствуйте! Течёт батарея в комнате, Выдуманная 15 кв 7');
  await max.waitFor(/телефон/i);
  max.contact('+79000000001');
  const danger = await max.waitFor(/опасность/i);
  max.press(danger, 'Нет');
  const card = await max.waitFor(/Проверьте заявку/);
  assert.match(card.text, /Выдуманная, 15, кв\. 7/);
  max.press(card, 'Отправить');
  return Number((await max.waitFor(/Заявка №\d+ принята/)).text.match(/№(\d+)/)[1]);
}

async function chain(max) {
  const call = api(core);
  const s = await seed({ call, serverDir: `${SRC}/server`, databaseUrl });
  await call(s.admin, 'PUT', '/houses/services', { items: [{ houseId: s.house.id, serviceId: s.area.id }] });
  // Заявки не из бота: номер у жителя должен совпадать с номером у сотрудников, а не считаться отдельно.
  for (let i = 0; i < 3; i++) await call(s.dispatcher.token, 'POST', '/tasks', { workTypeId: s.wt.id, title: 'Течь', address: { text: `ул. Другая, ${i + 1}` } });
  run('bot', 'bot', 'node', ['dist/main.js'], { BOT_MODE: 'polling', MAX_BOT_TOKEN: 'chain-token', MAX_API_URL: `http://127.0.0.1:${PORT.max}`, CORE_URL: core, CORE_KEY: s.botKey });

  const number = await submit(max);
  step(`житель: заявка №${number} принята`);
  const { chromium } = createRequire(`${SRC}/web/package.json`)('@playwright/test');
  const p = await panel({ chromium, web, shots });
  try {
    await p.dispatcherSees(s.dispatcher.login, number, { service: s.area.title });
    step('диспетчер: видит заявку в панели, служба — по участку дома');
    await app({ CHAIN_URL: core, CHAIN_NUMBER: String(number), CHAIN_CHIEF: s.chief.login, CHAIN_WORKER: s.worker.login, CHAIN_WORKER_ID: s.worker.id });
    step('приложение: назначение, фото, отчёт, возврат, повторный отчёт');
    await max.waitFor(new RegExp(`№${number} .*взята в работу`));
    await p.chiefConfirms(s.chief.login, number);
    step('начальник: видит фото и отчёт, подтвердил в панели');
    await max.waitFor(new RegExp(`№${number} .*выполнена`));
  } finally { await p.close(); }
  await sleep(16_000);
  const mine = max.sent.filter((m) => /взята в работу|выполнена|отменена/.test(m.text)).map((m) => m.text);
  assert.equal(mine.length, 2, `Лишние сообщения жителю: ${mine.join(' | ')}`);
  max.press(max.sent.at(-1), 'Мои заявки');
  assert.match((await max.waitFor(/Ваши последние заявки/)).text, new RegExp(`№${number} — .*: выполнена`));
  step('житель: «взята в работу» и «выполнена» — по одному разу, «Мои заявки» — выполнена');
}

const max = startMax(PORT.max, 'chain-token');
let code = 0;
try {
  run('core', 'server', 'node', ['dist/main.js'], { DATABASE_URL: databaseUrl, PORT: String(PORT.core), HOST: '127.0.0.1', PHOTOS_DIR: need('PHOTOS_DIR') });
  run('web', 'web', 'npx', ['vite', 'preview', '--port', String(PORT.web), '--strictPort', '--host', '127.0.0.1'], { CORE_URL: core });
  await Promise.all([up(`${core}/health`), up(web)]);
  await chain(max);
  process.stdout.write('Цепочка пройдена целиком\n');
} catch (e) {
  process.stderr.write(`Разрыв: ${e.stack}\n`);
  code = 1;
} finally {
  for (const c of children) try { process.kill(-c.pid, 'SIGTERM'); } catch { /* уже завершился */ }
  max.stop();
}
setTimeout(() => process.exit(code), 500);
