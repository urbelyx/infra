// Сценарии жителей: обычные заявки, уточнения, непонятное, чужие дома, фото, повторы. Идут одновременно, как в жизни.
const G = 'Жители';

export function residentScenes({ book, people, staff, town }) {
  const { area, area2, power, dispatch } = town.services;
  const scene = (name, want, play) => book.scene(G, name, want, play);
  /** Заявка с номером у жителя: найти её у сотрудников и внести в книгу. */
  const accepted = async (check, r, what, service, reason = null) => {
    const t = await staff.byNumber(r.number);
    book.expect(t.id, what, { first: service.id, reason });
    check('служба', t.serviceName, service.title);
    check('пометка', t.attentionReason ?? null, reason);
    return t;
  };

  const plain = [
    ['течь', 'Течёт батарея в комнате, Мирная 1 кв 11', area, 'Течь'],
    ['отопление', 'Холодная батарея, Степная 1 кв 12', area2, 'Нет отопления'],
    ['свет: электрослужба важнее участка', 'Нет света в квартире, Мирная 2 кв 13', power, 'Нет света'],
    ['свет в подъезде', 'Не горит лампочка в подъезде, Мирная 2', area, 'Свет в подъезде'],
    ['засор', 'Засорилась канализация, Степная 2 кв 15', area2, 'Засор'],
  ].map(([name, text, service, title]) => scene(`обычная заявка: ${name}`, `одна заявка «${title}» в службе «${service.title}»`, async (check) => {
    const r = await people.resident(name).apply(text, { answers: [{ on: /Номер квартиры/, press: 'Подъезд, подвал, двор' }] });
    const t = await accepted(check, r, `житель, ${name}`, service);
    check('вид работ', t.title, title);
    return `№${t.number}, ${t.serviceName}`;
  }));

  return Promise.all([
    ...plain,
    scene('уточнение адреса', 'бот спросил адрес, заявка в участке дома', async (check) => {
      const r = await people.resident('Без адреса').apply('Холодная батарея', { answers: [{ on: /Напишите адрес/, say: 'Мирная 3 кв 21' }] });
      const t = await accepted(check, r, 'житель, уточнил адрес', area);
      check('квартира', t.address.premise, '21');
      return `№${t.number}, вопросов бота ${r.asked.length - 1}`;
    }),
    scene('уточнение описания', 'бот спросил, что случилось; в заявке слова жителя', async (check) => {
      const r = await people.resident('Без описания').apply('Мирная 3 кв 22', { answers: [{ on: /что случилось/, say: 'Засорилась раковина, слив не уходит' }] });
      const t = await accepted(check, r, 'житель, уточнил описание', area);
      check('слова жителя', /Засорилась раковина/.test(t.description));
      return `№${t.number}`;
    }),
    scene('дом с ошибкой', 'бот не нашёл дом и переспросил; заявка по верному адресу', async (check) => {
      const r = await people.resident('Ошибся домом').apply('Холодная батарея, Мирная 99 кв 1', { answers: [{ on: /Не нашёл такой дом|Напишите адрес/, say: 'Мирная 4 кв 23' }] });
      const t = await accepted(check, r, 'житель, исправил дом', area);
      return `№${t.number}, ${t.address.text}`;
    }),
    scene('непонятное обращение', 'заявка у диспетчера с пометкой «тема неизвестна»', async (check) => {
      const r = await people.resident('Непонятное').apply('Скрипит пол на кухне, сломалась половица, Мирная 5 кв 24', { answers: [{ on: /что случилось/, say: 'Сломалась половица' }] });
      return `№${(await accepted(check, r, 'житель, тема неизвестна', dispatch, 'unknown_topic')).number}`;
    }),
    scene('бессмысленный текст', 'заявки нет, бот переспросил', async () => {
      const p = people.resident('Бессмыслица');
      p.say('ыва олдж');
      return (await p.hear(/Не понял вас/)).text.slice(0, 60);
    }),
    scene('вопрос, а не неисправность', 'заявки нет, бот ответил', async () => {
      const p = people.resident('Вопрос');
      p.say('Подскажите, до скольки работает касса?');
      return (await p.hear(/./)).text.slice(0, 80);
    }),
    scene('дом другой организации', 'в участок не попала; житель получил контакты его организации', async (check) => {
      const p = people.resident('Чужой дом');
      const r = await p.apply('Засорилась канализация, Дальняя 1 кв 3');
      const t = await staff.byNumber(r.number);
      book.expect(t.id, 'житель чужого дома', { first: dispatch.id });
      check('контакты у жителя', p.inbox().some((m) => /0-00-02/.test(m.text)));
      check('не в участке', t.serviceId !== area.id);
      return `№${t.number}: ${t.status}, ${t.resolution ?? 'без решения'}`;
    }),
    scene('дом без участка', 'заявка у диспетчера с пометкой «участок не указан»', async (check) => {
      const r = await people.resident('Без участка').apply('Засорилась канализация, Ничейная 1 кв 5');
      return `№${(await accepted(check, r, 'житель, дом без участка', dispatch, 'no_area')).number}`;
    }),
    scene('фото вместе с текстом', 'фото приложено к заявке и открывается сотруднику', async (check) => {
      const r = await people.resident('С фото').apply('Течёт труба под раковиной, Мирная 5 кв 25', { picture: 'leak' });
      const t = await accepted(check, r, 'житель, с фото', area);
      check('фото у сотрудника', await staff.residentPhotos(t.id), 1);
      return `№${t.number}, фото 1`;
    }),
    scene('сначала фото, потом слова', 'одна заявка с фото', async (check) => {
      const p = people.resident('Только фото');
      const r = await p.apply(undefined, { picture: 'leak', answers: [{ on: /./, say: 'Засорилась канализация, Мирная 6 кв 26' }] });
      const t = await accepted(check, r, 'житель, сначала фото', area);
      check('фото у сотрудника', await staff.residentPhotos(t.id), 1);
      return `№${t.number}`;
    }),
    scene('пишет по частям', 'три сообщения подряд дали одну заявку', async (check) => {
      const p = people.resident('По частям');
      p.say('Здравствуйте');
      p.say('у нас холодная батарея');
      const r = await p.apply('Мирная 6 кв 27', { answers: [{ on: /Здравствуйте|Здесь можно/, say: 'Холодная батарея' }] });
      const t = await accepted(check, r, 'житель, по частям', area);
      check('слова на месте', /батаре/i.test(t.description));
      return `№${t.number}`;
    }),
    scene('повторы: MAX прислал всё ещё раз, житель дописал', 'второй заявки нет, дополнение в той же заявке', async (check) => {
      const p = people.resident('Повтор');
      const r = await p.apply('Холодная батарея, Мирная 7 кв 28');
      const t = await accepted(check, r, 'житель, повторы', area);
      p.repeatAll();
      p.say(`к заявке ${r.number} стояк тоже холодный`);
      const talk = await staff.until('дополнение в заявке', async () => (await staff.talkOf(t.id)).find((m) => /стояк тоже/.test(m.text ?? '')));
      check('дополнение', Boolean(talk));
      return `№${t.number}, дополнение дошло`;
    }),
    scene('плохие символы в тексте', 'заявка принята, приём остальных не остановился', async (check) => {
      const r = await people.resident('Плохие символы').apply('Холодная\u0000 батарея \ud83d, Мирная 7 кв 29');
      return `№${(await accepted(check, r, 'житель, плохие символы', area)).number}`;
    }),
  ]);
}
