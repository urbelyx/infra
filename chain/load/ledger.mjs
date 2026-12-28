// Сверка: что стало с каждым обращением. Сравнивает журнал поддельного MAX и жителей с базой ядра напрямую.
import { execFileSync } from 'node:child_process';
import { between, compareIds, spread } from './measure.mjs';

/** Запрос к базе от имени владельца проверочной базы; ответ — массив объектов. */
export function rows(databaseUrl, sql) {
  const out = execFileSync('psql', [databaseUrl, '-XAtc', `select coalesce(json_agg(q), '[]') from (${sql}) q`], { encoding: 'utf8', maxBuffer: 1 << 28 });
  return JSON.parse(out);
}

const count = (list) => list.reduce((m, x) => ({ ...m, [x]: (m[x] ?? 0) + 1 }), {});

/** Номер, под которым ядро помнит событие MAX: так его называет бот. */
export const eventId = (u) => (u.update_type === 'message_callback' ? `button:${u.callback.callback_id}` : `message:${u.message.body.mid}`);

/**
 * Каждое событие, которое отправили жители, против того, что записало ядро: по номерам. stray — подброшенное нарочно, сверка о нём не знает.
 * «history-…» — выдуманное прошлое предприятия (day/history.mjs), его никто сейчас не отправлял.
 */
export const delivery = ({ databaseUrl, orgId, max }) => compareIds(
  max.events.filter((e) => !e.stray).map((e) => eventId(e.update)),
  rows(databaseUrl, `select event_id as id from channel.events where org_id = '${orgId}' and event_id not like 'history-%'`).map((e) => e.id),
);

/** Сколько раз житель получил то, что уже получал, даже если между повторами было другое сообщение. */
function repeats(max) {
  const known = new Set();
  let n = 0;
  for (const m of max.sent) {
    const key = `${m.chat} ${m.text}`;
    if (known.has(key)) n++;
    known.add(key);
  }
  return n;
}

export function ledger({ databaseUrl, orgId, max, residents }) {
  const tasks = rows(databaseUrl, `select l.chat_id, t.id, t.number, t.created_at from channel.task_links l join core.tasks t on t.id = l.task_id where l.org_id = '${orgId}'`);
  const outbox = rows(databaseUrl, `select chat_id, sent_at is not null as sent, failed_at is not null as failed, attempts from channel.outbox where org_id = '${orgId}'`);
  const ids = delivery({ databaseUrl, orgId, max });
  const gone = new Set(ids.пропали);
  const missing = max.events.filter((e) => gone.has(eventId(e.update)));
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
      жителей: residents.length, судьбы: count(fates.map((f) => f.судьба)), заявок: all, событий: ids,
      первыйОтвет: spread(residents.map((r) => between(r.startedAt, r.firstReplyAt))),
      номерПолучен: spread(residents.map((r) => between(r.startedAt, r.numberAt))),
      отКнопкиДоНомера: spread(residents.map((r) => between(r.sentAt, r.numberAt))),
      повторыСобытий: max.events.reduce((n, e) => n + Math.max(0, e.attempts - 1), 0),
      повторныеСообщенияЖителю: repeats(max), нетерпеливыхПовторов: residents.reduce((n, r) => n + r.again, 0),
      очередь: { всего: outbox.length, отправлено: outbox.filter((o) => o.sent).length, снято: outbox.filter((o) => o.failed).length, сПовтором: outbox.filter((o) => o.attempts > 1).length },
      запросыБотаКMAX: max.calls,
    },
  };
}
