// Провод между ядром и базой, который можно выдернуть. refuse — базы нет, соединение отклоняют; silent — база принимает соединение и молчит.
import { connect, createServer } from 'node:net';

export function startCable({ port, host = '127.0.0.1', target = 5432 }) {
  let mode = 'open';
  const live = new Set();
  const server = createServer((a) => {
    live.add(a);
    a.on('close', () => live.delete(a)).on('error', () => {});
    if (mode === 'refuse') return a.destroy();
    if (mode === 'silent') return;
    const b = connect(target, host);
    live.add(b);
    b.on('close', () => { live.delete(b); a.destroy(); }).on('error', () => a.destroy());
    a.on('close', () => b.destroy());
    a.on('data', (d) => { if (mode !== 'silent') b.write(d); });
    b.on('data', (d) => { if (mode !== 'silent') a.write(d); });
  }).listen(port, '127.0.0.1');
  return {
    refuse: () => { mode = 'refuse'; for (const s of live) s.destroy(); },
    silent: () => { mode = 'silent'; },
    mend: () => { mode = 'open'; for (const s of live) s.destroy(); },
    stop: () => { for (const s of live) s.destroy(); server.close(); },
  };
}
