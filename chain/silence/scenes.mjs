// Случаи, когда бот не слышит жителей. breaks — поломка, heals — починка. shown — должен ли это увидеть диспетчер.
// kept — дойдут ли после починки сообщения, написанные во время поломки. Не дойдут они, только если MAX отдал их кому-то другому.
// interrupted: false — разговор, который шёл в саму минуту поломки, может остаться без номера.
const FOREIGN = 'http://127.0.0.1:1/chuzhoy';
const FOREVER = 86_400_000;

export const SCENES = [
  { name: 'Всё в порядке, MAX отдаёт события опросом', mode: 'polling', shown: false, kept: true, breaks: () => {}, heals: () => {} },
  { name: 'Бот остановлен, опрос', mode: 'polling', shown: true, kept: true, breaks: (w) => w.stopBot(), heals: (w) => w.startBot() },
  { name: 'MAX недоступен', mode: 'polling', shown: true, kept: true, breaks: (w) => w.max.down(FOREVER), heals: (w) => w.max.down(0) },
  { name: 'MAX не принимает токен бота', mode: 'polling', shown: true, kept: true, breaks: (w) => w.max.revoke(true), heals: (w) => w.max.revoke(false) },
  {
    name: 'Опрос, а бота подписали на чужой адрес', mode: 'polling', shown: true, kept: false,
    breaks: (w) => w.max.hooks.set(FOREIGN, ''), heals: (w) => w.max.hooks.clear(),
  },
  { name: 'Бот остановлен, вебхук', mode: 'webhook', shown: true, kept: true, breaks: (w) => w.stopBot(), heals: (w) => w.startBot() },
  // Справка MAX: 8 часов без ответа — и бот отписан. Подписку он должен вернуть сам за минуту, без людей; пишут жители уже после этого.
  // Что MAX делает с нажатиями в эту минуту, справка не говорит; поддельный их не хранит.
  {
    name: 'MAX отписал бота', mode: 'webhook', shown: false, kept: true, interrupted: false, writeAfterSec: 75,
    breaks: (w) => w.max.hooks.clear(), heals: () => {},
  },
  { name: 'Внешний адрес бота не отвечает', mode: 'webhook', shown: true, kept: true, breaks: (w) => w.door.set('shut'), heals: (w) => w.door.set('open') },
  {
    name: 'По внешнему адресу бота отвечает другая программа', mode: 'webhook', shown: true, kept: false,
    breaks: (w) => w.door.set('stranger'), heals: (w) => w.door.set('open'),
  },
];
