// Поддельный MAX для сквозной проверки: отдаёт боту обновления, принимает его ответы и нажимает кнопки «за жителя».
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';

const CHAT = 700001;
const USER = { user_id: 700002, name: 'Проверка Житель', is_bot: false };

const readBody = async (req) => {
  const parts = [];
  for await (const p of req) parts.push(p);
  return parts.length ? JSON.parse(Buffer.concat(parts).toString('utf8')) : {};
};

export function startMax(port, token) {
  const updates = [];
  const sent = [];
  /** Сбои связи по заказу: { pattern, kind } на ближайшее подходящее сообщение бота. */
  const faults = [];
  let read = 0;
  let taken = 0;
  let polls = 0;
  let n = 0;
  const push = (u) => updates.push({ timestamp: Date.now(), ...u });
  const message = (body) => push({
    update_type: 'message_created',
    message: { recipient: { chat_id: CHAT, chat_type: 'dialog' }, sender: USER, body: { mid: `m${++n}`, ...body } },
  });

  async function route(req, res) {
    const url = new URL(req.url, 'http://max');
    const json = (o, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.headers.authorization !== token) return json({ code: 'verify.token' }, 401);
    if (url.pathname === '/updates') {
      polls++;
      // Справка MAX: без метки отдаётся только последнее обновление.
      const from = Number(url.searchParams.get('marker') ?? Math.max(0, updates.length - 1));
      taken = Math.max(taken, from);
      const until = Date.now() + Math.min(5, Number(url.searchParams.get('timeout') ?? 0)) * 1000;
      while (updates.length <= from && Date.now() < until) await sleep(50);
      return json({ updates: updates.slice(from), marker: updates.length });
    }
    if (url.pathname === '/subscriptions') return json({ subscriptions: [] });
    if (url.pathname === '/messages') {
      const body = await readBody(req);
      const i = faults.findIndex((f) => f.pattern.test(body.text));
      const fault = i >= 0 ? faults.splice(i, 1)[0].kind : null;
      if (fault === 'reject') return json({ code: 'temporary' }, 503);
      sent.push({ chat: Number(url.searchParams.get('chat_id')), text: body.text, buttons: (body.attachments?.[0]?.payload.buttons ?? []).flat() });
      if (fault === 'lose_reply') return res.destroy();
      return json({ message: {} });
    }
    return json({ success: true });
  }
  const server = createServer((req, res) => route(req, res).catch(() => res.destroy())).listen(port, '127.0.0.1');

  /** Дождаться сообщения бота, подходящего под образец; прочитанные раньше не считаются. */
  async function waitFor(pattern, seconds = 40) {
    const until = Date.now() + seconds * 1000;
    while (Date.now() < until) {
      const i = sent.findIndex((m, k) => k >= read && pattern.test(m.text));
      if (i >= 0) { read = i + 1; return sent[i]; }
      await sleep(100);
    }
    throw new Error(`Бот не написал жителю ${pattern}. Последнее: ${sent.at(-1)?.text ?? 'ничего'}`);
  }

  return {
    sent, waitFor, faults,
    /** MAX прислал все прежние события ещё раз: номера и время те же. Возвращает, сколько повторил. */
    repeatAll: () => { const n = updates.length; updates.push(...updates.slice()); return n; },
    /** Сколько событий бот уже забрал и подтвердил (следующий запрос пришёл с этой отметкой). */
    get taken() { return taken; },
    /** Сколько раз боты спросили обновления. */
    get polls() { return polls; },
    get queued() { return updates.length; },
    say: (text) => message({ text }),
    contact(phone) {
      const vcf = `BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Проверка Житель\r\nTEL;TYPE=cell:${phone}\r\nEND:VCARD`;
      message({ attachments: [{ type: 'contact', payload: { vcf_info: vcf, hash: createHmac('sha256', token).update(vcf).digest('hex') } }] });
    },
    press(from, text) {
      const b = from.buttons.find((x) => x.text === text);
      if (!b) throw new Error(`Нет кнопки «${text}» под «${from.text}»`);
      push({ update_type: 'message_callback', callback: { callback_id: `c${++n}`, payload: b.payload, user: USER }, message: { recipient: { chat_id: CHAT, chat_type: 'dialog' } } });
    },
    stop: () => { server.closeAllConnections(); server.close(); },
  };
}
