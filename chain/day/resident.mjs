// Выдуманный житель: пишет, шлёт фото, делится номером, нажимает кнопки и ждёт ответов бота. Поверх load/max-crowd.mjs.
import { createHmac } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const CHATS = 770_000_000;

export function startCast({ max, token, photos }) {
  const cast = new Set();
  let people = 0;
  let n = 0;

  /** Новый житель со своим чатом. */
  function resident(name) {
    const i = ++people;
    const chat = CHATS + i;
    cast.add(chat);
    const phone = `+7900${String(2_000_000 + i)}`;
    const user = { user_id: chat + 100_000_000, name: `Проверка ${name}`, is_bot: false };
    const recipient = { chat_id: chat, chat_type: 'dialog' };
    let read = 0;
    const events = [];
    const post = (body) => { events.push(max.emit(chat, 'message', { update_type: 'message_created', message: { recipient, sender: user, body: { mid: `d${i}-${++n}`, ...body } } })); };

    const me = {
      name, chat, phone,
      say: (text, picture) => post({ text, ...(picture ? { attachments: [{ type: 'image', payload: { url: photos.url(picture) } }] } : {}) }),
      contact() {
        const vcf = `BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Проверка\r\nTEL;TYPE=cell:${phone}\r\nEND:VCARD`;
        post({ attachments: [{ type: 'contact', payload: { vcf_info: vcf, hash: createHmac('sha256', token).update(vcf).digest('hex') } }] });
      },
      press(m, label) {
        const b = m.buttons.find((x) => (label instanceof RegExp ? label.test(x.text) : x.text === label));
        if (!b) throw new Error(`Нет кнопки «${label}» под «${m.text.slice(0, 120)}»`);
        events.push(max.emit(chat, 'button', { update_type: 'message_callback', callback: { callback_id: `d${i}-${++n}`, payload: b.payload, user }, message: { recipient } }));
      },
      /** MAX прислал боту все прежние события этого жителя ещё раз, с теми же номерами. */
      repeatAll: () => events.slice().forEach((e) => max.emit(chat, e.kind, e.update)),
      /** То же, но только последнее событие. */
      repeatLast: () => { const e = events.at(-1); max.emit(chat, e.kind, e.update); },
      inbox: () => max.inbox(chat),
      /** Следующее сообщение бота, подходящее под образец. Прочитанное раньше не считается. */
      async hear(pattern, sec = 60) {
        for (const until = Date.now() + sec * 1000; Date.now() < until; await sleep(100)) {
          const all = max.inbox(chat);
          const k = all.findIndex((m, j) => j >= read && pattern.test(m.text));
          if (k >= 0) { read = k + 1; return all[k]; }
        }
        throw new Error(`${name}: бот не ответил ${pattern}. Последнее: ${max.inbox(chat).at(-1)?.text ?? 'ничего'}`);
      },
      /**
       * Подать заявку. answers — ответы на вопросы бота по образцу: строка уходит текстом, { press } нажимает кнопку.
       * Телефон, опасность и отправка — сами. sec — сколько ждать каждого ответа бота. Возвращает номер и все вопросы, которые задал бот.
       */
      async apply(text, { answers = [], picture, sec = 60 } = {}) {
        me.say(text, picture);
        const asked = [];
        const own = [...answers];
        for (let step = 0; step < 12; step++) {
          const m = await me.hear(/телефон для связи|Есть ли опасность|Проверьте заявку|Заявка №\d+ зарегистрирована|под №\d+, но мастера|Обращение №\d+ сохранил|Записал в заявку №\d+|\?|Напишите|Опишите|Выберите/, sec);
          asked.push(m.text.split('\n').at(-1));
          const done = /(?:Заявка|Обращение|записал под|Записал в заявку) №(\d+)/.exec(m.text);
          if (done) return { number: Number(done[1]), asked, last: m };
          const k = own.findIndex((a) => a.on.test(m.text));
          if (k >= 0) {
            const [a] = own.splice(k, 1);
            if (a.press) me.press(m, a.press); else me.say(a.say, a.picture);
          } else if (/телефон для связи/.test(m.text)) me.contact();
          else if (/Есть ли опасность/.test(m.text)) me.press(m, 'Нет');
          else if (/Проверьте заявку/.test(m.text)) me.press(m, 'Отправить');
          else throw new Error(`${name}: неожиданный вопрос бота «${m.text.slice(0, 200)}»`);
        }
        throw new Error(`${name}: разговор не закончился: ${asked.join(' | ')}`);
      },
    };
    return me;
  }
  return { cast, resident };
}
