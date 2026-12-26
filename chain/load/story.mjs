// Житель, который пишет, пока ядро или база лежат: что он за это время увидел и что стало с каждым его сообщением потом.
import { need, startBot } from '../programs.mjs';
import { seed } from '../seed.mjs';
import { delivery, eventId, rows } from './ledger.mjs';
import { startCrowdMax } from './max-crowd.mjs';
import { between, DANGERS, isMemo, isOutageMemo, isSaved, troubles } from './measure.mjs';

const CHAT = 700;
const GAS = DANGERS[0];
/** Дольше стольких секунд житель не должен оставаться без ответа, когда ядро молчит: 30 бот убеждается, что это не заминка. */
const OUTAGE_MEMO_SEC = 45;
/** Ядро вернулось, бот всё это время работал: слова о газе у ядра не позже чем через столько секунд, а не когда MAX соберётся повторить. */
const CAUGHT_UP_SEC = 15;

/** Своя организация, свой бот, свой поддельный MAX. mode — polling или webhook. MEASURE_SPOIL — нарочная порча, см. max-crowd.mjs. */
export async function startWorld({ mode, i, name, prefix, port, core, call }) {
  const s = await seed({ call, serverDir: `${need('CHAIN_SRC')}/server`, databaseUrl: process.env.CLI_DATABASE_URL ?? need('APP_DATABASE_URL'), name, prefix });
  const token = `${prefix}-token`;
  const webhook = mode === 'webhook' ? { port: port + 2, url: `http://127.0.0.1:${port + 2}/webhook/max`, secret: 'down_secret_'.repeat(3) } : null;
  const max = startCrowdMax({ port: port + 1, token, latencyMs: 50, webhook, spoil: process.env.MEASURE_SPOIL });
  const said = [];
  const user = (n) => ({ user_id: CHAT + 100 + n, name: `Проверка ${n}`, is_bot: false });
  const recipient = (n) => ({ chat_id: CHAT + n, chat_type: 'dialog' });
  const w = { mode, s, max, said, bot: null };
  w.startBot = async () => { w.bot = await startBot({ max, maxPort: port + 1, maxToken: token, core, coreKey: s.botKey, webhook }); };
  /** Каждый житель пишет об одном и том же из своей квартиры. */
  w.write = (n) => {
    const e = max.emit(CHAT + n, 'text', { update_type: 'message_created', message: { recipient: recipient(n), sender: user(n), body: { mid: `d${i}-${n}`, text: `${GAS.say}, Выдуманная 15 кв ${n + 1}` } } });
    said.push({ n, chat: CHAT + n, at: e.createdAt, id: eventId(e.update) });
  };
  w.press = (n) => max.emit(CHAT + n, 'button', { update_type: 'message_callback', callback: { callback_id: `p${i}-${n}`, payload: 'new', user: user(n) }, message: { recipient: recipient(n) } });
  w.memos = (x) => max.inbox(x.chat).filter((m) => isMemo(m.text, GAS));
  /** Все сообщения в ядре, и у каждого жителя есть памятка. */
  w.settled = () => delivery({ databaseUrl: need('DATABASE_URL'), orgId: s.orgId, max }).пропали.length === 0 && said.every((x) => w.memos(x).length > 0);
  await w.startBot();
  return w;
}

const seconds = (ms) => (ms === null ? null : Math.round(ms / 100) / 10);
const tally = (list) => list.reduce((m, x) => ({ ...m, [x]: (m[x] ?? 0) + 1 }), {});
const seen = (max, from, to) => ({ сообщений: tally(max.sent.filter((m) => m.at >= from && m.at < to).map((m) => m.text.slice(0, 60))), ответовНаКнопку: tally(max.toasts.filter((t) => t.at >= from && t.at < to).map((t) => t.text)) });

/**
 * Итог по одному боту: from — когда отказало, back — когда вернулось. Время — в секундах после возвращения.
 * told — отказ длился достаточно, чтобы каждый написавший узнал о нём от бота. w.restart — бота посреди отказа перезапускали: что он держал
 * в памяти, принесёт снова MAX, а у него паузы повторов растут, поэтому срок с такого бота не спрашиваем.
 */
export function verdict(w, from, back, { told = true } = {}) {
  const databaseUrl = need('DATABASE_URL');
  const events = delivery({ databaseUrl, orgId: w.s.orgId, max: w.max });
  const heard = new Map(rows(databaseUrl, `select event_id as id, extract(epoch from received_at) * 1000 as at from channel.events where org_id = '${w.s.orgId}'`).map((e) => [e.id, Number(e.at)]));
  const tasks = tally(rows(databaseUrl, `select chat_id as chat from channel.task_links where org_id = '${w.s.orgId}'`).map((x) => x.chat));
  const people = w.said.map((x) => {
    const memos = w.memos(x);
    const outage = w.max.inbox(x.chat).filter((m) => isOutageMemo(m.text));
    return {
      написал: seconds(between(from, x.at)), вЯдре: seconds(between(back, heard.get(x.id))), памятка: seconds(between(back, memos[0]?.at)), ждалПамятку: seconds(between(x.at, memos[0]?.at)),
      обОтказе: outage.length, ждалОбОтказе: seconds(between(x.at, outage[0]?.at)),
      памяток: memos.length, заявок: tasks[x.chat] ?? 0, первоеСообщениеБота: w.max.inbox(x.chat)[0]?.text.slice(0, 60) ?? null,
    };
  });
  const alarms = rows(databaseUrl, `select 1 from core.signals where org_id = '${w.s.orgId}' and kind = 'emergency'`).length;
  const pressed = new Set(w.max.events.filter((e) => e.kind === 'button' && e.createdAt >= from && e.createdAt < back).map((e) => e.update.callback.callback_id));
  const lies = w.max.toasts.filter((t) => pressed.has(t.id) && t.at < back && isSaved(t.text));
  const why = [
    ...troubles(events).map((x) => `события ${x}`),
    ...[['без памятки', (p) => p.памяток === 0], ['памятка дважды', (p) => p.памяток > 1], ['заявок больше одной', (p) => p.заявок > 1],
      ['об отказе сказано дважды', (p) => p.обОтказе > 1],
      ...(w.restart ? [] : [[`слова дошли до ядра позже ${CAUGHT_UP_SEC} с после его подъёма`, (p) => p.вЯдре === null || p.вЯдре > CAUGHT_UP_SEC]]),
      ...(told ? [['об отказе не узнал вовремя', (p) => p.ждалОбОтказе === null || p.ждалОбОтказе > OUTAGE_MEMO_SEC]] : [])]
      .flatMap(([what, test]) => { const n = people.filter(test).length; return n ? [`${what}: ${n} из ${people.length}`] : []; }),
    ...(alarms ? [] : ['аварийного сигнала нет']),
    ...(lies.length ? [`кнопке ответили «${lies[0].text}», хотя нажатие не записано: ${lies.length}`] : []),
  ];
  return { способ: w.mode, покаЛежало: seen(w.max, from, back), события: events, жители: people, аварийныхСигналов: alarms, почему: why };
}

/** Напечатать итоги и упасть, если хоть что-то не сошлось. */
export function judge(reports) {
  process.stdout.write(`${JSON.stringify(reports, null, 1)}\n`);
  const bad = reports.filter((r) => r.почему.length).map((r) => `${r.имя ?? r.способ}: ${r.почему.join('; ')}`);
  if (bad.length) throw new Error(bad.join('\n'));
  process.stdout.write('Все сообщения дошли, у каждого жителя одна памятка, об отказе сказано честно и один раз: пройдено\n');
}
