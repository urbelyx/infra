// Поддельный MAX на много жителей. Два способа отдать события боту, как у настоящего: опрос и webhook.
// Помнит судьбу каждого события: когда создано, сколько раз отдавалось, когда бот его принял.
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { isMemo } from './measure.mjs';

/** Паузы повторов webhook по справке MAX: 60 с, дальше каждый раз в 2,5 раза дольше, всего 10 повторов. */
const RETRY_FIRST_MS = 60_000;
const RETRY_GROWTH = 2.5;
const RETRIES = 10;
const ACCEPT_MS = 30_000;
/** По справке MAX: сколько событий отдаётся за раз, если бот не сказал, и сколько можно попросить. */
const PAGE = 100;
const PAGE_MAX = 1000;

const readBody = async (req) => {
  const parts = [];
  for await (const p of req) parts.push(p);
  return parts.length ? JSON.parse(Buffer.concat(parts).toString('utf8')) : {};
};

/**
 * latencyMs — сколько MAX думает над каждым запросом бота; rps — предел запросов бота в секунду (0 — без предела).
 * webhook — { url, secret }: у бота уже есть подписка, MAX сам шлёт события. Подписаться может и сам бот. Без подписок он спрашивает /updates.
 * retryFirstMs — первая пауза перед повтором webhook: где время настоящее, её сокращают.
 * spoil — нарочная порча, чтобы проверить сам замер: «событие-потеряно», «событие-дважды», «памятки-нет», «памятка-дважды».
 */
export function startCrowdMax({ port, host = '127.0.0.1', token, latencyMs = 0, rps = 0, webhook = null, retryFirstMs = RETRY_FIRST_MS, spoil = null }) {
  const events = [];
  const sent = [];
  /** Что бот показал всплывающей строкой в ответ на кнопку: { id, at, text }. */
  const toasts = [];
  const waiting = new Map();
  const calls = { messages: 0, answers: 0, updates: 0, refused: 0, down: 0 };
  let marker = 0;
  let downUntil = 0;
  /** Подписки бота: адрес → секрет. */
  const hooks = new Map(webhook ? [[webhook.url, webhook.secret]] : []);
  let second = { at: 0, count: 0 };
  let stopped = false;
  let revoked = false;

  async function push(e, hook) {
    let pause = retryFirstMs;
    for (let i = 0; i <= RETRIES && !stopped; i++) {
      while (Date.now() < downUntil) await sleep(100);
      if (!hooks.has(hook)) break; // отписан: больше не присылает
      e.attempts++;
      const status = await fetch(hook, {
        method: 'POST', headers: { 'x-max-bot-api-secret': hooks.get(hook), 'content-type': 'application/json' },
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
    const nth = events.filter((x) => x.kind === kind).length;
    // Для MAX событие отдано, а бот его не видел; или пришло второй раз, но под новым номером, и сверка о нём не знает.
    e.hidden = spoil === 'событие-потеряно' && nth === 2;
    if (!e.hidden) for (const hook of hooks.keys()) void push(e, hook);
    if (spoil === 'событие-дважды' && nth === 2 && kind === 'text') {
      const twin = structuredClone(e.update);
      twin.message.body.mid += '-ещё';
      const copy = { ...e, update: twin, answers: [], stray: true };
      events.push(copy);
      for (const hook of hooks.keys()) void push(copy, hook);
    }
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
    if (req.headers.authorization !== token || revoked) return json({ code: 'verify.token' }, 401);
    const body = await readBody(req);
    if (latencyMs) await sleep(latencyMs);
    if (Date.now() < downUntil) { calls.down++; return json({ code: 'service.unavailable' }, 503); }
    if (tooOften()) { calls.refused++; return json({ code: 'too.many.requests' }, 429); }
    if (url.pathname === '/updates') {
      calls.updates++;
      // Справка MAX: без метки отдаётся только последнее обновление, а всё, что до переданной метки, считается прочитанным.
      const from = Number(url.searchParams.get('marker') ?? Math.max(0, events.length - 1));
      for (let i = marker; i < from; i++) events[i].acceptedAt ??= Date.now();
      marker = Math.max(marker, from);
      const until = Date.now() + Number(url.searchParams.get('timeout') ?? 0) * 1000;
      // Справка MAX: при подписке на вебхук опрос не работает.
      while ((events.length <= from || hooks.size > 0) && Date.now() < until && !stopped) await sleep(20);
      if (hooks.size > 0) return json({ updates: [], marker: from });
      const page = events.slice(from, from + Math.min(PAGE_MAX, Number(url.searchParams.get('limit') ?? PAGE)));
      for (const e of page) e.attempts++;
      return json({ updates: page.filter((e) => !e.hidden).map((e) => e.update), marker: from + page.length });
    }
    if (url.pathname === '/subscriptions') {
      if (req.method === 'POST') hooks.set(body.url, body.secret);
      return json(req.method === 'POST' ? { success: true } : { subscriptions: [...hooks.keys()].map((hook) => ({ url: hook, time: 0, update_types: null })) });
    }
    if (url.pathname === '/messages') {
      calls.messages++;
      const chat = Number(url.searchParams.get('chat_id'));
      const m = { chat, at: Date.now(), text: body.text, buttons: (body.attachments?.[0]?.payload.buttons ?? []).flat() };
      const copies = isMemo(m.text) ? { 'памятки-нет': 0, 'памятка-дважды': 2 }[spoil] ?? 1 : 1;
      for (let i = 0; i < copies; i++) sent.push(m);
      waiting.get(chat)?.();
      return json({ message: {} });
    }
    if (url.pathname === '/answers') {
      calls.answers++;
      toasts.push({ id: url.searchParams.get('callback_id'), at: Date.now(), text: body.notification ?? null });
    }
    return json({ success: true });
  }

  const server = createServer((req, res) => route(req, res).catch(() => res.destroy())).listen(port, host);
  return {
    events, sent, toasts, calls, emit,
    /** Сколько раз боты спросили обновления. */
    get polls() { return calls.updates; },
    /** Сообщения бота в один чат. */
    inbox: (chat) => sent.filter((m) => m.chat === chat),
    /** MAX недоступен столько миллисекунд: на всё отвечает 503 и сам ничего не присылает. */
    down: (ms) => { downUntil = Date.now() + ms; },
    hooks,
    /** Токен бота отозван: на всё 401. */
    revoke: (yes) => { revoked = yes; },
    /** Позвать, когда боту есть что показать этому жителю. */
    onMessage: (chat, fn) => waiting.set(chat, fn),
    stop: () => { stopped = true; server.closeAllConnections(); server.close(); },
  };
}
