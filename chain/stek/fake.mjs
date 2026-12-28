// Поддельная СТЭК и дорога от агента к ядру. Настоящей учётной системы здесь нет: журнал звонков живёт в памяти.
import { createServer } from 'node:http';

/** Местное время СТЭК хранится без пояса, драйвер отдаёт его как UTC с теми же цифрами. */
const localNow = () => new Date(Date.now() + 5 * 3_600_000);

/** from — с какого номера идут звонки: у каждого случая свои. */
export function startStek(from) {
  const calls = [];
  let last = from;
  const faults = new Map();
  const lists = {
    units: [{ external_id: 1, name: 'ЖЭУ-проверка', active: 1 }],
    houses: [{ external_id: 'h1', address_text: 'ул. Выдуманная, 15', street: 'Выдуманная', house_number: '15', active: 1 }],
    accounts: [{ external_id: 5, number: '0005', house_external_id: 'h1', premise: '3', active: 1 }],
    debts: [{ account_external_id: 5, amount: 10, overdue_months: 0, period: new Date('2026-11-01T00:00:00Z') }],
  };
  return {
    /** Номера всех записанных звонков. */
    get ids() { return calls.map((c) => String(c.external_id)); },
    /** Оператор СТЭК записал звонок. */
    call(extra = {}) {
      const id = ++last;
      calls.push({ external_id: id, cursor: id, received_at: localNow(), topic_code: 'ТЕЧЬ', text: `Звонок ${id}`, address_text: `ул. Выдуманная, ${id}`, state: 'open', ...extra });
    },
    /** Оператор дописал к своему первому звонку: в СТЭК это та же запись с новой меткой изменения. */
    correct(text) { calls[0] = { ...calls[0], text, cursor: ++last }; },
    /** Что не так с чтением: поток (или all) → ошибка, а null — «запрос проходит, но новых строк нет». */
    fail: (stream, fault) => faults.set(stream, fault),
    heal: () => faults.clear(),
    /** То же, что агент видит вместо базы. Имя потока приходит вместо текста запроса. */
    source: {
      async read(stream, params, maxRows) {
        for (const key of ['all', stream]) {
          if (!faults.has(key)) continue;
          const fault = faults.get(key);
          if (fault) throw fault;
          return { rows: [], truncated: false };
        }
        const fresh = () => calls.filter((c) => c.cursor > Number(params.cursor ?? 0)).sort((a, b) => a.cursor - b.cursor);
        const rows = stream === 'calls' ? fresh() : lists[stream] ?? [];
        return { rows: rows.slice(0, maxRows), truncated: rows.length > maxRows };
      },
      close: async () => {},
    },
  };
}

/** Дорога к ядру: на выбранные адреса вместо ядра отвечает ошибкой. */
export function startRoad({ port, target }) {
  let bad = null;
  async function route(req, res) {
    const parts = [];
    for await (const p of req) parts.push(p);
    if (bad?.path === req.url) {
      res.writeHead(bad.status, { 'content-type': 'application/json' });
      return res.end('{"code":"проверка"}');
    }
    const body = Buffer.concat(parts);
    const headers = Object.fromEntries(['authorization', 'content-type'].filter((h) => req.headers[h]).map((h) => [h, req.headers[h]]));
    const r = await fetch(`${target}${req.url}`, { method: req.method, headers, body: body.length ? body : undefined });
    const answer = Buffer.from(await r.arrayBuffer());
    res.writeHead(r.status, { 'content-type': r.headers.get('content-type') ?? 'application/json' });
    res.end(answer);
  }
  const server = createServer((req, res) => route(req, res).catch(() => res.destroy())).listen(port, '127.0.0.1');
  return {
    url: `http://127.0.0.1:${port}`,
    refuse: (path, status) => { bad = { path, status }; },
    heal: () => { bad = null; },
    stop: () => { server.closeAllConnections(); server.close(); },
  };
}
