// Внешний адрес бота: через него MAX добирается до вебхука (туннель, роутер, сертификат). Его можно сломать или отдать другой программе.
import { createServer, request } from 'node:http';

export function startDoor({ port, botPort }) {
  /** open — ведёт к боту, shut — не отвечает, stranger — отвечает чужая программа, и на всё «принято». */
  let state = 'open';
  const server = createServer((req, res) => {
    if (state === 'shut') return res.destroy();
    if (state === 'stranger') { req.resume(); return res.writeHead(200).end(); }
    const up = request({ host: '127.0.0.1', port: botPort, method: req.method, path: req.url, headers: req.headers }, (r) => {
      res.writeHead(r.statusCode, r.headers);
      r.pipe(res);
    });
    up.on('error', () => res.destroy());
    req.pipe(up);
  }).listen(port, '127.0.0.1');
  return {
    url: `http://127.0.0.1:${port}/webhook/max`,
    set: (next) => { state = next; },
    stop: () => { server.closeAllConnections(); server.close(); },
  };
}
