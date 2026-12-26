// Сценарии первой беты на настоящем ядре и выдуманных данных: передача одной заявки из Аварийной в ЖЭУ (beta-handover.mjs),
// действующие ограничения доступа по ролям (beta-access.mjs) и разные должности в двух службах (beta-positions.mjs). Запуск — run-beta.sh или release.mjs. Только пустая проверочная база.
import { access } from './beta-access.mjs';
import { handover } from './beta-handover.mjs';
import { positions } from './beta-positions.mjs';
import { main, need, startCore, step, up } from './programs.mjs';
import { api, seed } from './seed.mjs';

const PORT = 3491;
const core = `http://127.0.0.1:${PORT}`;
const call = api(core);
const problems = [];
const check = (name, ok, detail = '') => {
  step(`${ok ? 'ок' : 'НЕ ПРОШЛО'}: ${name}${ok ? '' : ` (${detail})`}`);
  if (!ok) problems.push(name);
};
const organization = (name, prefix) => seed({ call, serverDir: `${need('CHAIN_SRC')}/server`, databaseUrl: need('APP_DATABASE_URL'), name, prefix });

// Здесь тысячи запросов подряд с одного адреса: обычный предел дал бы «слишком много запросов» вместо отказа по правам.
Object.assign(process.env, { RATE_LIMIT_PER_MINUTE: '100000', RATE_LIMIT_LOGIN_PER_ADDRESS_MINUTE: '1000' });

await main(async () => {
  startCore(PORT);
  await up(`${core}/health`);
  const s = await organization('Проверка беты', 'beta');
  const other = await organization('Другая организация', 'alien');
  await handover({ call, core, check }, s);
  await access({ core, call, check }, s, other);
  await positions({ call, check }, s);
  if (problems.length) throw new Error(`Не прошло: ${problems.length}`);
  process.stdout.write('Сценарии беты пройдены\n');
}, () => {});
