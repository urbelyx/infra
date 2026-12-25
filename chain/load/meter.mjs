// Счётчик ответов ядра. Стоит между ботом с панелью и ядром, ничего не меняет и не задерживает: видно каждую ошибку, даже если бот её пережил.
import { Agent, createServer, request } from 'node:http';

const route = (req) => `${req.method} ${req.url.split('?')[0].replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '{id}')}`;

const readBody = async (req) => {
  const parts = [];
  for await (const p of req) parts.push(p);
  return Buffer.concat(parts);
};

export function startMeter({ port, target }) {
  const answers = { всего: 0, ошибокЯдра: 0, останавливалось: 0, безОтвета: 0 };
  const refused = {};
  /** Какие события жителей ядро «не осилит»: по номеру события. Нужно, чтобы проверить, что будет с ними дальше. */
  let broken = null;
  /** Сколько раз «не осилено» каждое из них. */
  const times = new Map();
  const agent = new Agent({ keepAlive: true });
  const { hostname, port: corePort } = new URL(target);
  const note = (req, what) => { refused[`${route(req)}: ${what}`] = (refused[`${route(req)}: ${what}`] ?? 0) + 1; };
  async function forward(req, res) {
    const body = broken && req.method === 'POST' && req.url === '/channel/events' ? await readBody(req) : null;
    const id = body && JSON.parse(body).eventId;
    if (body && broken?.(id)) {
      times.set(id, (times.get(id) ?? 0) + 1);
      note(req, '500 нарочно');
      return res.writeHead(500).end();
    }
    const up = request({ hostname, port: corePort, method: req.method, path: req.url, headers: req.headers, agent }, (r) => {
      answers.всего++;
      if (r.statusCode >= 500) answers.ошибокЯдра++;
      if (r.statusCode === 503) answers.останавливалось++;
      if (r.statusCode >= 400) note(req, r.statusCode);
      res.writeHead(r.statusCode, r.headers);
      r.pipe(res);
    });
    up.on('error', () => {
      if (res.closed) return; // спрашивающий ушёл сам, ядро ни при чём
      answers.безОтвета++;
      note(req, 'нет ответа');
      res.destroy();
    });
    res.on('close', () => { if (!res.writableFinished) up.destroy(); });
    if (body) up.end(body);
    else req.pipe(up);
  }
  const server = createServer((req, res) => forward(req, res).catch(() => res.destroy())).listen(port, '127.0.0.1');
  server.keepAliveTimeout = 0; // соединение закрывает спрашивающий: закрой его мы сами, новый запрос мог бы попасть в уже закрытое
  return {
    url: `http://127.0.0.1:${port}`,
    /** Сколько ответов дало ядро, сколько из них ошибок 5xx (в том числе 503 — ядро занято или останавливается), сколько раз не ответило. отказы — все ответы от 400 и выше по адресам. */
    report: () => ({ ...answers, отказы: refused }),
    /** Отвечать 500 на события, про которые what(номер) скажет «да»; null — ядро исправно. */
    breakEvents: (what) => { broken = what; },
    brokenTimes: (id) => times.get(id) ?? 0,
    /** Бот перезапущен и своих прежних попыток не помнит: счёт отказов тоже с начала. */
    forgetTimes: () => times.clear(),
    stop: () => { server.closeAllConnections(); server.close(); agent.destroy(); },
  };
}
