// Выдуманный житель: пишет о беде, даёт телефон кнопкой, проверяет заявку и отправляет. Ведёт журнал своих шагов.
import { createHmac } from 'node:crypto';

export const CHAT_BASE = 880_000_000;
const USER_BASE = 990_000_000;

/** Телефон выдуманный: код 900 и номер жителя. */
const phoneOf = (i) => `+7900${String(1_000_000 + i)}`;

const DIALOGUE = [
  { on: /телефон/i, act: 'contact' },
  { on: /Проверьте заявку/, act: 'send' },
  { on: /Заявка №(\d+) зарегистрирована/, act: 'done' },
];

/**
 * text — первое сообщение. Обещание выполняется, когда житель получил номер; само по времени не сдаётся.
 * impatientMs — не дождавшись ответа, житель повторяет последнее действие, как делают живые люди. 0 — ждёт сколько угодно.
 */
export function startResident(max, token, i, text, impatientMs = 0) {
  const chat = CHAT_BASE + i;
  const user = { user_id: USER_BASE + i, name: `Проверка ${i}`, is_bot: false };
  const recipient = { chat_id: chat, chat_type: 'dialog' };
  const me = { i, chat, text, startedAt: Date.now(), firstReplyAt: null, sentAt: null, sendId: null, numberAt: null, number: null, stage: 0, again: 0, trouble: [] };
  let seen = 0;
  let n = 0;
  let nudge;

  /** Сделать шаг и повторять его, пока бот молчит. */
  function act(what) {
    clearInterval(nudge);
    what();
    if (impatientMs) nudge = setInterval(() => { me.again++; what(); }, impatientMs);
  }
  const message = (body, kind) => max.emit(chat, kind, {
    update_type: 'message_created', message: { recipient, sender: user, body: { mid: `m${i}-${++n}`, ...body } },
  });

  function contact() {
    const vcf = `BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Проверка\r\nTEL;TYPE=cell:${phoneOf(i)}\r\nEND:VCARD`;
    message({ attachments: [{ type: 'contact', payload: { vcf_info: vcf, hash: createHmac('sha256', token).update(vcf).digest('hex') } }] }, 'contact');
  }
  function press(m) {
    const b = m.buttons.find((x) => x.text === 'Отправить');
    if (!b) return me.trouble.push('нет кнопки «Отправить»');
    me.sentAt ??= Date.now();
    const id = `c${i}-${++n}`;
    me.sendId ??= id;
    max.emit(chat, 'send', { update_type: 'message_callback', callback: { callback_id: id, payload: b.payload, user }, message: { recipient } });
  }

  me.done = new Promise((resolve) => {
    max.onMessage(chat, () => {
      const inbox = max.inbox(chat);
      for (; seen < inbox.length; seen++) {
        const m = inbox[seen];
        me.firstReplyAt ??= m.at;
        const step = DIALOGUE[me.stage];
        const hit = step?.on.exec(m.text);
        if (!hit) continue;
        me.stage++;
        if (step.act === 'contact') act(contact);
        if (step.act === 'send') act(() => press(m));
        if (step.act === 'done') { clearInterval(nudge); me.number = Number(hit[1]); me.numberAt = m.at; resolve(me); }
      }
    });
  });
  act(() => message({ text }, 'text'));
  return me;
}
