// Отдельные случаи смены: нет дежурного, смена исполнителя, тихая история. Идут во второй организации после сверки.
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { need } from './programs.mjs';
import { cli } from './seed.mjs';
import { historyOf, refused, tasksOf } from './shift-steps.mjs';

export async function noDuty(call, s) {
  const emergency = await call(s.admin, 'POST', '/services', { title: 'Аварийная-проверка', deliveryMode: 'on_duty' });
  await call(s.admin, 'PATCH', `/people/${s.worker.id}`, { memberships: [{ serviceId: s.area.id, position: 'worker' }, { serviceId: emergency.id, position: 'worker' }] });
  const create = (n) => call(s.dispatcher.token, 'POST', '/tasks', { workTypeId: s.wt.id, serviceId: emergency.id, title: 'Течь', address: { text: `ул. Другая, ${n}` } });
  const waiting = await create(1);
  assert.deepEqual([waiting.status, waiting.assigneeId, waiting.attentionReason], ['new', null, 'no_one_on_duty']);
  assert.ok((await tasksOf(call, s, '&needsAttention=true')).some((t) => t.id === waiting.id), 'диспетчер видит её среди требующих внимания');
  const hour = 3_600_000;
  await call(s.admin, 'POST', `/services/${emergency.id}/duty`, {
    personId: s.worker.id, startsAt: new Date(Date.now() - hour).toISOString(), endsAt: new Date(Date.now() + hour).toISOString(),
  });
  const delivered = await create(2);
  assert.deepEqual([delivered.status, delivered.assigneeId, delivered.needsAttention], ['assigned', s.worker.id, false]);
  assert.equal((await call(s.dispatcher.token, 'GET', `/tasks/${waiting.id}`)).status, 'new', 'прежняя сама никому не ушла');
}

export async function replaceWorker(call, s, max, b) {
  const second = await s.person('Проверка Сменщик', 'worker2', ['worker'], 'worker');
  const act = (who, action, body = {}) => call(who.token, 'POST', `/tasks/${b.id}/${action}`, body);
  await act(s.chief, 'assign', { assigneeId: s.worker.id });
  await act(s.worker, 'start');
  await max.waitFor(new RegExp(`№${b.number} .*взята в работу`));
  await act(s.chief, 'assign', { assigneeId: second.id });
  await refused(call(s.worker.token, 'GET', `/tasks/${b.id}`), 404);
  await refused(act(s.worker, 'complete', { note: 'от прежнего' }), 404);
  await act(second, 'start');
  await act(second, 'complete', { note: 'Развоздушил стояк' });
  await act(s.chief, 'confirm');
  // Сообщение дошло, а ответ MAX потерялся: бот отправит его ещё раз, но заявка от этого не меняется.
  const text = new RegExp(`№${b.number} .*выполнена`);
  max.faults.push({ pattern: text, kind: 'lose_reply' });
  await max.waitFor(text);
  await max.waitFor(text);
  await sleep(16_000);
  assert.equal(max.sent.filter((m) => text.test(m.text)).length, 2, 'повтор ровно один');
  assert.equal(max.sent.filter((m) => /взята в работу/.test(m.text)).length, 1);
  const actions = await historyOf(call, s, b.id);
  assert.deepEqual(actions.filter((x) => x !== 'created' && x !== 'escalate'), ['assign', 'start', 'assign', 'start', 'complete', 'confirm']);
}

/** Тихая заявка из старой системы и рядом обычная просроченная: подъём к начальству обязан случиться только у второй. */
export async function overdueAndQuiet(call, s) {
  const old = new Date(Date.now() - 20 * 86_400_000).toISOString();
  const dir = await mkdtemp(join(tmpdir(), 'chain-quiet-'));
  const file = join(dir, 'old.json');
  await writeFile(file, JSON.stringify({ items: [{
    number: 'OLD-1', createdAt: old, status: 'new', topic: 'Отопление', description: 'Из прошлого', address: 'ул. Выдуманная, 15, кв. 4',
    phone: null, priority: null, test: false, messages: [], events: [], reports: [], photos: [],
  }] }));
  const load = () => cli(`${need('CHAIN_SRC')}/server`, need('APP_DATABASE_URL'), 'legacy-tasks', 'import', s.orgId, s.dispatcher.id, file, dir);
  assert.match(load(), /Перенесено: 1, уже были: 0/);
  assert.match(load(), /Перенесено: 0, уже были: 1/);
  const quiet = await tasksOf(call, s, '&quiet=true');
  assert.equal(quiet.length, 1);
  await refused(call(s.dispatcher.token, 'POST', `/tasks/${quiet[0].id}/assign`, { assigneeId: s.worker.id }), 409);
  await call(s.agentKey, 'POST', '/integration/calls', { connector: 'accounting', readAt: new Date().toISOString(), items: [
    { externalId: 'late-1', receivedAt: old, topicCode: 'ТЕЧЬ', text: 'Давняя течь', address: { text: 'ул. Третья, 3' }, state: 'open' },
  ] });
  const live = (await tasksOf(call, s)).find((t) => t.description === 'Давняя течь');
  const read = (id) => call(s.dispatcher.token, 'GET', `/tasks/${id}`);
  return {
    async check() {
      let level = 0;
      for (let i = 0; i < 80 && level === 0; i++) {
        level = (await read(live.id)).escalationLevel;
        if (level === 0) await sleep(1000);
      }
      assert.ok(level >= 2, 'обычная просроченная поднята');
      const t = await read(quiet[0].id);
      assert.deepEqual([t.status, t.escalationLevel, t.needsAttention, t.emergencyGroup], ['new', 0, false, null]);
      assert.ok(!(await tasksOf(call, s)).some((x) => x.id === t.id), 'в обычной очереди тихой нет');
    },
  };
}
