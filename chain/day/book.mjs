// Книга прогона: что должно было случиться и что случилось. Каждая заявка в базе должна быть чьей-то ожидаемой.
import assert from 'node:assert/strict';

const seconds = (ms) => Math.round(ms / 100) / 10;

export function startBook() {
  const scenes = [];
  const expected = [];
  return {
    scenes, expected,
    /**
     * Один сценарий. want — ожидаемый итог словами, play(check) делает шаги и возвращает фактический итог словами.
     * Ошибка записывается и не мешает остальным сценариям.
     */
    async scene(group, name, want, play) {
      const s = { group, name, want, got: null, ok: true, problems: [], sec: 0 };
      scenes.push(s);
      const from = Date.now();
      const check = (what, actual, right = true) => {
        try { assert.deepEqual(actual, right); } catch {
          s.ok = false;
          s.problems.push(`${what}: ждали ${JSON.stringify(right)}, вышло ${JSON.stringify(actual)}`);
        }
      };
      try { s.got = (await play(check)) ?? null; } catch (e) {
        s.ok = false;
        s.problems.push(e.message.slice(0, 400));
      }
      s.sec = seconds(Date.now() - from);
      process.stdout.write(`${s.ok ? 'ок       ' : 'НЕ ПРОШЛО'} ${group}: ${name} (${s.sec} с)${s.problems.map((p) => `\n            ${p}`).join('')}\n`);
      return s;
    },
    /** Обращение, из которого обязана получиться ровно одна заявка. first — служба, куда она должна попасть сразу. */
    expect: (id, what, { first = null, reason = undefined } = {}) => expected.push({ id: id ?? null, what, first, reason }),
  };
}

/** Сверка книги с базой: потери, лишние заявки и дубли, маршрут, чужие чаты, повторные сообщения. */
export function reconcile({ book, tasks, routes, sent, cast, services }) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const title = (id) => services.get(id) ?? id;
  const claimed = new Set();
  const lost = [];
  const wrongRoute = [];
  const twice = [];
  for (const e of book.expected) {
    if (!e.id || !byId.has(e.id)) { lost.push(e.what); continue; }
    if (claimed.has(e.id)) twice.push(`№${byId.get(e.id).number}: ${e.what}`);
    claimed.add(e.id);
    const r = routes.get(e.id);
    if (e.first && r?.serviceId !== e.first) wrongRoute.push(`№${byId.get(e.id).number} ${e.what}: ждали «${title(e.first)}», попала в «${title(r?.serviceId)}»`);
    if (e.reason !== undefined && (r?.attentionReason ?? null) !== e.reason) wrongRoute.push(`№${byId.get(e.id).number} ${e.what}: ждали пометку ${e.reason}, вышло ${r?.attentionReason ?? null}`);
  }
  const extra = tasks.filter((t) => !claimed.has(t.id)).map((t) => `№${t.number} ${t.title}: ${t.description ?? 'без текста'}`);
  const strangers = [...new Set(sent.filter((m) => !cast.has(m.chat)).map((m) => m.chat))];
  const news = new Map();
  for (const m of sent) {
    const kind = /№(\d+).*(зарегистрирована|взята в работу|выполнена|отменена|закрыта без выезда)/.exec(m.text);
    if (kind) news.set(`${m.chat} №${kind[1]} ${kind[2]}`, (news.get(`${m.chat} №${kind[1]} ${kind[2]}`) ?? 0) + 1);
  }
  const repeated = [...news].filter(([, n]) => n > 1).map(([k, n]) => `${k}: ${n} раза`);
  return { lost, extra: [...extra, ...twice], wrongRoute, strangers, repeated };
}
