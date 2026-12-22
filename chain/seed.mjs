// Выдуманная организация для сквозной проверки: службы, люди по ролям, дом, вид работ, словарь тем бота.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

export const PASSWORD = 'chain-password-1';

export function api(base) {
  return async (token, method, path, body) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json', 'idempotency-key': randomUUID() } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  };
}

/** Запустить команду ядра (org, agent-key) и вернуть её вывод. */
export const cli = (serverDir, databaseUrl, name, ...args) =>
  execFileSync('node', [`dist/cli/${name}.js`, ...args], { cwd: serverDir, env: { ...process.env, DATABASE_URL: databaseUrl }, encoding: 'utf8' }).trim();

async function firstLogin(call, login, temp) {
  const s = await call(null, 'POST', '/auth/login', { login, password: temp, client: 'web' });
  await call(s.token, 'POST', '/auth/password', { currentPassword: temp, newPassword: PASSWORD });
  return (await call(null, 'POST', '/auth/login', { login, password: PASSWORD, client: 'web' })).token;
}

export async function seed({ call, serverDir, databaseUrl }) {
  const out = cli(serverDir, databaseUrl, 'org', 'create', '--name', 'Проверка цепочки', '--admin-name', 'Проверка Админ',
    '--admin-login', 'chain.admin', '--service', 'Диспетчерская', '--delivery', 'manual');
  const orgId = out.match(/^Организация (\S+)/)[1];
  const admin = await firstLogin(call, 'chain.admin', out.split('\n').at(-1));
  const area = await call(admin, 'POST', '/services', { title: 'ЖЭУ-проверка', deliveryMode: 'via_master' });
  const person = async (name, login, roles, position) => {
    const p = await call(admin, 'POST', '/people', { name, roles, memberships: position ? [{ serviceId: area.id, position }] : [] });
    await call(admin, 'PUT', `/people/${p.id}/credentials`, { login, temporaryPassword: 'temporary-pass-1' });
    return { id: p.id, login, name, token: await firstLogin(call, login, 'temporary-pass-1') };
  };
  const dispatcher = await person('Проверка Диспетчер', 'chain.dispatcher', ['dispatcher']);
  const chief = await person('Проверка Начальник', 'chain.chief', ['chief'], 'chief');
  const worker = await person('Проверка Работник', 'chain.worker', ['worker'], 'worker');
  const wt = await call(admin, 'POST', '/work-types', { code: 'leak', title: 'Течь', dueMinutes: 120 });
  await call(admin, 'PUT', '/integration/topic-codes', { items: [{ connector: 'messenger', topicCode: 'pipe_leak', workTypeId: wt.id }] });
  const key = (role) => cli(serverDir, databaseUrl, 'agent-key', 'issue', orgId, `проверка-${role}`, role).split('\n').at(-1);
  await call(key('agent'), 'POST', '/integration/houses', {
    connector: 'accounting', readAt: new Date().toISOString(),
    items: [{ externalId: 'h1', address: { text: 'ул. Выдуманная, 15', street: 'Выдуманная', number: '15' }, active: true }],
  });
  const house = (await call(admin, 'GET', `/houses?q=${encodeURIComponent('Выдуманная')}`)).items[0];
  return { orgId, admin, dispatcher, chief, worker, area, wt, house, botKey: key('messenger') };
}
