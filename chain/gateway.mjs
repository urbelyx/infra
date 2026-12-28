// Ненадёжная связь между ботом и ядром: по заказу ядро запрос выполнило, а ответ до бота не дошёл.
import { createServer } from 'node:http';

export function startGateway(port, target) {
  const lose = [];
  let lost = 0;
  async function route(req, res) {
    const parts = [];
    for await (const p of req) parts.push(p);
    const body = Buffer.concat(parts);
    const headers = Object.fromEntries(['authorization', 'content-type'].filter((h) => req.headers[h]).map((h) => [h, req.headers[h]]));
    const r = await fetch(`${target}${req.url}`, { method: req.method, headers, body: body.length ? body : undefined });
    const answer = Buffer.from(await r.arrayBuffer());
    const i = r.ok ? lose.findIndex((re) => re.test(body.toString('utf8'))) : -1;
    if (i >= 0) {
      lose.splice(i, 1);
      lost++;
      return res.destroy();
    }
    res.writeHead(r.status, { 'content-type': r.headers.get('content-type') ?? 'application/json' });
    res.end(answer);
  }
  const server = createServer((req, res) => route(req, res).catch(() => res.destroy())).listen(port, '127.0.0.1');
  return {
    /** Потерять ответ на ближайший запрос, тело которого подходит под образец. */
    loseReply: (pattern) => lose.push(pattern),
    get lost() { return lost; },
    stop: () => { server.closeAllConnections(); server.close(); },
  };
}
