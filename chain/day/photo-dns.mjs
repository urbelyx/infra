// Подключается к боту только в проверке: имя поддельного склада снимков ведёт на эту же машину. Остальные имена как обычно.
import dns from 'node:dns';
import { syncBuiltinESMExports } from 'node:module';

const real = dns.lookup;
dns.lookup = (name, options, done) => {
  const cb = typeof options === 'function' ? options : done;
  if (!name.endsWith('.max-proverka.example')) return real(name, options, done);
  return options?.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4);
};
syncBuiltinESMExports();
