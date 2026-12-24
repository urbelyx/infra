// Счётчик ответов ядра. Стоит между ботом с панелью и ядром, ничего не меняет и не задерживает: видно каждую ошибку, даже если бот её пережил.
import { Agent, createServer, request } from 'node:http';

const route = (req) => `${req.method} ${req.url.split('?')[0].replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '{id}')}`;

export function startMeter({ port, target }) {
  const answers = { всего: 0, ошибокЯдра: 0, безОтвета: 0 };
  const refused = {};
  const agent = new Agent({ keepAlive: true });
  const { hostname, port: corePort } = new URL(target);
  const note = (req, what) => { refused[`${route(req)}: ${what}`] = (refused[`${route(req)}: ${what}`] ?? 0) + 1; };
  const server = createServer((req, res) => {
    const up = request({ hostname, port: corePort, method: req.method, path: req.url, headers: req.headers, agent }, (r) => {
      answers.всего++;
      if (r.statusCode >= 500) answers.ошибокЯдра++;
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
    req.pipe(up);
  }).listen(port, '127.0.0.1');
  server.keepAliveTimeout = 0; // соединение закрывает спрашивающий: закрой его мы сами, новый запрос мог бы попасть в уже закрытое
  return {
    url: `http://127.0.0.1:${port}`,
    /** Сколько ответов дало ядро, сколько из них ошибок 5xx, сколько раз не ответило. отказы — все ответы от 400 и выше по адресам. */
    report: () => ({ ...answers, отказы: refused }),
    stop: () => { server.closeAllConnections(); server.close(); agent.destroy(); },
  };
}
