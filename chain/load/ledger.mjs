// Сверка: что стало с каждым обращением. Сравнивает журнал поддельного MAX и жителей с базой ядра напрямую.
import { execFileSync } from 'node:child_process';

/** Запрос к базе от имени владельца проверочной базы; ответ — массив объектов. */
export function rows(databaseUrl, sql) {
  const out = execFileSync('psql', [databaseUrl, '-XAtc', `select coalesce(json_agg(q), '[]') from (${sql}) q`], { encoding: 'utf8', maxBuffer: 1 << 28 });
  return JSON.parse(out);
}

const quantile = (values, p) => {
  const a = values.filter((v) => v !== null).sort((x, y) => x - y);
  return a.length ? a[Math.floor((a.length - 1) * p)] : null;
};
const seconds = (ms) => (ms === null ? null : Math.round(ms / 100) / 10);
const mean = (values) => { const a = values.filter((v) => v !== null); return a.length ? a.reduce((n, v) => n + v, 0) / a.length : null; };
export const spread = (values) => ({ mean: seconds(mean(values)), median: seconds(quantile(values, 0.5)), p95: seconds(quantile(values, 0.95)), max: seconds(quantile(values, 1)) });
const count = (list) => list.reduce((m, x) => ({ ...m, [x]: (m[x] ?? 0) + 1 }), {});

/** Номер, под которым ядро помнит событие MAX: так его называет бот. */
const eventId = (u) => (u.update_type === 'message_callback' ? `button:${u.callback.callback_id}` : `message:${u.message.body.mid}`);

/** Одинаковые подряд сообщения одному жителю: он прочитал то же самое дважды. */
function repeats(max) {
  const last = new Map();
  let n = 0;
  for (const m of max.sent) {
    if (last.get(m.chat) === m.text) n++;
    last.set(m.chat, m.text);
  }
  return n;
}

export function ledger({ databaseUrl, orgId, max, residents }) {
  const tasks = rows(databaseUrl, `select l.chat_id, t.id, t.number, t.created_at from channel.task_links l join core.tasks t on t.id = l.task_id where l.org_id = '${orgId}'`);
  const outbox = rows(databaseUrl, `select chat_id, sent_at is not null as sent, failed_at is not null as failed, attempts from channel.outbox where org_id = '${orgId}'`);
  const heard = new Set(rows(databaseUrl, `select event_id as id from channel.events where org_id = '${orgId}'`).map((e) => e.id));
  const missing = max.events.filter((e) => !heard.has(eventId(e.update)));
  const all = rows(databaseUrl, `select count(*)::int as n from core.tasks where org_id = '${orgId}'`)[0].n;
  const byChat = new Map();
  for (const t of tasks) byChat.set(Number(t.chat_id), [...(byChat.get(Number(t.chat_id)) ?? []), t]);

  const fate = (r) => {
    const own = byChat.get(r.chat) ?? [];
    if (own.length > 1) return 'дубль заявки';
    if (own.length === 1) {
      if (r.number === null) return 'заявка есть, житель номера не получил';
      return own[0].number === r.number ? 'заявка есть, номер у жителя' : 'житель получил чужой номер';
    }
    if (r.number !== null) return 'номер есть, заявки нет';
    if (max.events.some((e) => e.chat === r.chat && e.lost)) return 'потеряно: MAX перестал повторять';
    if (max.events.some((e) => e.chat === r.chat && e.acceptedAt === null)) return 'событие ещё не принято ботом';
    if (missing.some((e) => e.chat === r.chat)) return 'потеряно: MAX считает событие прочитанным, а в ядре его нет';
    return ['ждёт первого ответа', 'ждёт проверки заявки', 'ждёт номера'][r.stage];
  };
  const fates = residents.map((r) => ({ житель: r.i, судьба: fate(r) }));
  return {
    fates,
    summary: {
      жителей: residents.length, судьбы: count(fates.map((f) => f.судьба)), заявок: all, событий: { отправлено: max.events.length, вЯдре: heard.size, неДошло: missing.length },
      первыйОтвет: spread(residents.map((r) => r.firstReplyAt && r.firstReplyAt - r.startedAt)),
      номерПолучен: spread(residents.map((r) => r.numberAt && r.numberAt - r.startedAt)),
      отКнопкиДоНомера: spread(residents.map((r) => (r.numberAt && r.sentAt ? r.numberAt - r.sentAt : null))),
      повторыСобытий: max.events.reduce((n, e) => n + Math.max(0, e.attempts - 1), 0),
      повторныеСообщенияЖителю: repeats(max), нетерпеливыхПовторов: residents.reduce((n, r) => n + r.again, 0),
      очередь: { всего: outbox.length, отправлено: outbox.filter((o) => o.sent).length, снято: outbox.filter((o) => o.failed).length, сПовтором: outbox.filter((o) => o.attempts > 1).length },
      запросыБотаКMAX: max.calls,
    },
  };
}
