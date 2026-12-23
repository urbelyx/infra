// Поддельный MAX на много жителей. Два способа отдать события боту, как у настоящего: опрос и webhook.
// Помнит судьбу каждого события: когда создано, сколько раз отдавалось, когда бот его принял.
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';

/** Паузы повторов webhook по справке MAX: 60 с, дальше каждый раз в 2,5 раза дольше, всего 10 повторов. */
const RETRY_FIRST_MS = 60_000;
const RETRY_GROWTH = 2.5;
const RETRIES = 10;
const ACCEPT_MS = 30_000;
const PAGE = 100;

const readBody = async (req) => {
  const parts = [];
  for await (const p of req) parts.push(p);
  return parts.length ? JSON.parse(Buffer.concat(parts).toString('utf8')) : {};
};

/**
 * latencyMs — сколько MAX думает над каждым запросом бота; rps — предел запросов бота в секунду (0 — без предела).
 * webhook — { url, secret }: MAX сам шлёт события; без него бот спрашивает /updates.
 */
export function startCrowdMax({ port, host = '127.0.0.1', token, latencyMs = 0, rps = 0, webhook = null }) {
  const events = [];
  const sent = [];
  const waiting = new Map();
  const calls = { messages: 0, answers: 0, updates: 0, refused: 0 };
  let marker = 0;
  let second = { at: 0, count: 0 };
  let stopped = false;

  async function push(e) {
    let pause = RETRY_FIRST_MS;
    for (let i = 0; i <= RETRIES && !stopped; i++) {
      e.attempts++;
      const status = await fetch(webhook.url, {
        method: 'POST', headers: { 'x-max-bot-api-secret': webhook.secret, 'content-type': 'application/json' },
        body: JSON.stringify(e.update), signal: AbortSignal.timeout(ACCEPT_MS),
      }).then((r) => r.status, () => 0);
      e.answers.push(status);
      if (status === 200) { e.acceptedAt = Date.now(); return; }
      if (i === RETRIES) break;
      await sleep(pause, undefined, { ref: false });
      pause *= RETRY_GROWTH;
    }
    e.lost = true;
  }

  /** Новое событие жителя. Возвращает запись, по которой видно его судьбу. */
  function emit(chat, kind, update) {
    const e = { chat, kind, createdAt: Date.now(), attempts: 0, answers: [], acceptedAt: null, lost: false, update: { timestamp: Date.now(), ...update } };
    events.push(e);
    if (webhook) void push(e);
    return e;
  }

  function tooOften() {
    if (!rps) return false;
    const now = Math.floor(Date.now() / 1000);
    if (second.at !== now) second = { at: now, count: 0 };
    return ++second.count > rps;
  }

  async function route(req, res) {
    const url = new URL(req.url, 'http://max');
    const json = (o, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.headers.authorization !== token) return json({ code: 'verify.token' }, 401);
    const body = await readBody(req);
    if (latencyMs) await sleep(latencyMs);
    if (tooOften()) { calls.refused++; return json({ code: 'too.many.requests' }, 429); }
    if (url.pathname === '/updates') {
      calls.updates++;
      const from = Number(url.searchParams.get('marker') ?? 0);
      for (let i = marker; i < from; i++) events[i].acceptedAt ??= Date.now();
      marker = Math.max(marker, from);
      const until = Date.now() + Number(url.searchParams.get('timeout') ?? 0) * 1000;
      while (events.length <= from && Date.now() < until && !stopped) await sleep(20);
      const page = events.slice(from, from + Math.min(PAGE, Number(url.searchParams.get('limit') ?? PAGE)));
      for (const e of page) e.attempts++;
      return json({ updates: page.map((e) => e.update), marker: from + page.length });
    }
    if (url.pathname === '/messages') {
      calls.messages++;
      const chat = Number(url.searchParams.get('chat_id'));
      sent.push({ chat, at: Date.now(), text: body.text, buttons: (body.attachments?.[0]?.payload.buttons ?? []).flat() });
      waiting.get(chat)?.();
      return json({ message: {} });
    }
    if (url.pathname === '/answers') calls.answers++;
    return json({ success: true });
  }

  const server = createServer((req, res) => route(req, res).catch(() => res.destroy())).listen(port, host);
  return {
    events, sent, calls, emit,
    /** Сообщения бота в один чат. */
    inbox: (chat) => sent.filter((m) => m.chat === chat),
    /** Позвать, когда боту есть что показать этому жителю. */
    onMessage: (chat, fn) => waiting.set(chat, fn),
    stop: () => { stopped = true; server.closeAllConnections(); server.close(); },
  };
}
