// Настоящий агент подключений: его план, цикл чтения, очередь на диске и отправка. Подменён только источник строк.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const MINUTE = 60_000;

export async function startAgent({ src, coreUrl, key, stek }) {
  const part = (path) => import(pathToFileURL(join(src, 'agent/dist', path)).href);
  const [{ startState, tick }, { Outbox }, { Cursors }, { CoreClient }, { UnreachableError }, { STEK_PLAN }] = await Promise.all(
    ['src/run/loop.js', 'src/run/outbox.js', 'src/run/cursors.js', 'src/core/client.js', 'src/sql/source.js', 'connectors/stek/streams.js'].map(part));
  const dir = mkdtempSync(join(tmpdir(), 'agent-state-'));
  const state = startState();
  const log = [];
  let shift = 0;
  const core = new CoreClient(coreUrl, () => key, fetch, () => Date.now() + shift);
  const d = {
    connector: 'accounting', source: stek.source, outbox: new Outbox(dir), cursors: new Cursors(dir), map: { timeZoneOffset: '+05:00' },
    pack: { version: 'проверка', queries: STEK_PLAN.map((p) => ({ id: p.queryId, stream: p.stream, params: p.mode === 'incremental' ? ['cursor'] : [], maxRows: 1000, sql: p.stream })) },
    log: (event, data = {}) => log.push({ event, ...data }), now: () => core.now(), core, plans: STEK_PLAN, agentVersion: 'проверка',
  };
  const aged = (stream, ms) => {
    const mark = d.cursors.get(stream);
    if (mark.lastRunAt) d.cursors.set(stream, { ...mark, lastRunAt: new Date(Date.parse(mark.lastRunAt) - ms).toISOString() });
  };
  return {
    dir, log,
    /** Такой ошибкой агент узнаёт, что связи с базой СТЭК нет. */
    offline: () => new UnreachableError('ESOCKET'),
    /** Перевести часы на машине агента. */
    moveClock: (minutes) => { shift += minutes * MINUTE; },
    /** Настала ночь: всем ночным спискам пора. */
    night() {
      const hour = new Date(Date.now() + 5 * 60 * MINUTE).getUTCHours();
      d.plans = STEK_PLAN.map((p) => (p.window ? { ...p, window: { fromHour: hour, toHour: (hour + 3) % 24 } } : p));
      for (const p of d.plans) if (p.window) aged(p.stream, 20 * 60 * MINUTE);
    },
    /** Прошла минута: прежние чтения стали старше, агент сделал два круга, как в жизни раз в 30 секунд. */
    async minute() {
      for (const p of STEK_PLAN) aged(p.stream, MINUTE);
      for (let i = 0; i < 2; i++) await tick(d, state);
    },
  };
}
