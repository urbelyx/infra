// Сколько сотрудник ждёт ответа ядра: время каждого запроса панели и приложения за весь день.

/** Дольше этого человек считает, что программа зависла. Пачки звонков от агента сюда не входят, у них свой предел. */
export const LIMIT_MS = 3000;
const BATCH = /^POST \/integration\//;

const route = (method, path) => `${method} ${path.split('?')[0].replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '{id}')}`;

export function stopwatch(call) {
  const times = new Map();
  return {
    async call(token, method, path, ...rest) {
      const from = performance.now();
      try { return await call(token, method, path, ...rest); } finally {
        const key = route(method, path);
        times.set(key, [...(times.get(key) ?? []), performance.now() - from]);
      }
    },
    /** Самые долгие запросы: по каждому — сколько раз, половина и худший, в миллисекундах. */
    slowest(count = 10) {
      return [...times].map(([запрос, ms]) => {
        const a = ms.toSorted((x, y) => x - y);
        return { запрос, раз: a.length, половина: Math.round(a[Math.floor((a.length - 1) / 2)]), худший: Math.round(a.at(-1)) };
      }).filter((x) => !BATCH.test(x.запрос)).sort((x, y) => y.худший - x.худший).slice(0, count);
    },
  };
}
