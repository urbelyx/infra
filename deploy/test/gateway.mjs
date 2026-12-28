// Внешний шлюз закрывает запросы программ (агент, бот, помощник) и пропускает людей. Список берётся из договора ядра,
// поэтому новый запрос программы без строки в gateway/Caddyfile проверку не пройдёт.
//   node test/gateway.mjs <папка с кодом server>    Шлюз и ядро уже запущены. Без ключа ядро отвечает 401, шлюз на закрытое — 404.
import { readFileSync } from 'node:fs';

const [src, site = 'http://127.0.0.1:8443'] = process.argv.slice(2);
const read = (name) => JSON.parse(readFileSync(`${src}/contract/${name}.json`, 'utf8'));
const { roles } = read('rights');
const holders = (permission) => roles.filter((r) => r.grants.some((g) => g.permission === permission)).map((r) => r.code);
const isProgram = (code) => ['agent', 'messenger', 'assistant'].includes(code);
// Тем же адресом люди читают подсказки помощника, поэтому он открыт; ключ помощника там всё равно нужен.
const SHARED = ['POST /ai/suggestions'];

async function status(method, path) {
  for (let i = 0; ; i += 1) {
    try {
      return (await fetch(site + path, { method })).status;
    } catch (e) {
      if (i === 15) throw e;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

const wrong = [];
let closed = 0;
for (const [path, ops] of Object.entries(read('openapi').paths)) {
  for (const [method, op] of Object.entries(ops)) {
    const who = op['x-permission'] ? holders(op['x-permission']) : [];
    const name = `${method.toUpperCase()} ${path}`;
    if (!who.length || !who.every(isProgram) || SHARED.includes(name)) continue;
    closed += 1;
    const got = await status(method.toUpperCase(), path.replace(/\{\w+\}/g, '00000000-0000-4000-8000-000000000000'));
    if (got !== 404) wrong.push(`${name}: ${got}, а запрос программы снаружи закрыт`);
  }
}
for (const path of ['/me', '/tasks', '/integration/status', '/ai/suggestions']) {
  const got = await status('GET', path);
  if (got !== 401) wrong.push(`GET ${path}: ${got}, а людям без входа ядро отвечает 401`);
}
if (wrong.length || closed < 15) {
  console.error(`Шлюз пропускает не то (закрытых запросов ${closed}):\n${wrong.join('\n')}`);
  process.exit(1);
}
console.log(`Шлюз закрывает все запросы программ (${closed}) и пропускает людей`);
