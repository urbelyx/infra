// Чем чтение звонков СТЭК может сломаться при работающем агенте и что при этом должно быть.
const broken = (name, code) => Object.assign(new Error('проверка'), { name, code });
const CALLS = '/integration/calls';

/** Сколько минут назад по часам Сибая было время из строки панели («с 14:05», «со вчера 23:50»). */
function minutesAgo(line) {
  const [, h, m] = /(\d\d):(\d\d)$/.exec(line) ?? [];
  const local = new Date(Date.now() + 5 * 3_600_000);
  return h === undefined ? null : (local.getUTCHours() * 60 + local.getUTCMinutes() - Number(h) * 60 - Number(m) + 24 * 60) % (24 * 60);
}

/** Диспетчер узнаёт не позже чем через minutes, видит верное время остановки (час назад), а после починки доезжают все звонки. */
const noticed = (minutes) => ({ seenAt, lost, line, after }) => [
  ...(seenAt === null || seenAt > minutes ? [`диспетчер должен увидеть за ${minutes} мин`] : []),
  ...(/^Звонки из СТЭК не приходят со? /.test(line) ? [] : ['панель не говорит, что звонки не приходят']),
  ...(Math.abs((minutesAgo(line) ?? 0) - 60) <= 3 ? [] : [`звонки встали час назад, а панель называет другое время (${minutesAgo(line)} мин назад)`]),
  ...(lost ? ['звонки потеряны'] : []),
  ...(/на связи/.test(after) ? [] : ['после починки панель всё ещё показывает поломку']),
];
/** Поломка соседней части звонков не касается: они идут, как шли. */
const harmless = ({ seenAt, waiting, lost }) => [
  ...(waiting > 1 || lost ? ['звонки не должны были остановиться'] : []),
  ...(seenAt === null ? [] : ['диспетчеру показали поломку звонков, а они идут']),
];
/** Поломка, которую программа заметить не может: СТЭК отвечает, но отдаёт старое. Человеку видно время последнего звонка. */
const onlyHuman = ({ lost, line }) => [
  ...(/последний звонок (вчера )?\d\d:\d\d$/.test(line) ? [] : ['панель не показывает, когда был последний звонок']),
  ...(lost ? ['звонки потеряны'] : []),
];

export const SCENES = [
  { name: 'база СТЭК недоступна', breaks: (w) => w.stek.fail('all', w.agent.offline()), judge: noticed(17) },
  { name: 'агент остановлен', breaks: (w) => { w.alive = false; }, judge: noticed(17) },
  { name: 'запрос звонков падает, остальное читается', breaks: (w) => w.stek.fail('calls', broken('RequestError', 'EREQUEST')), judge: noticed(17) },
  { name: 'ядро отказывается принимать звонки (403)', breaks: (w) => w.road.refuse(CALLS, 403), judge: noticed(17) },
  { name: 'ядро отвергает пачку звонков (400)', breaks: (w) => w.road.refuse(CALLS, 400), judge: noticed(17) },
  { name: 'ядро падает на звонках (500)', breaks: (w) => w.road.refuse(CALLS, 500), judge: noticed(17) },
  { name: 'ядро падает на ночном снимке долгов (500), он первый в очереди', breaks: (w) => { w.agent.night(); w.road.refuse('/integration/debt-snapshots', 500); }, judge: harmless },
  { name: 'ночной запрос домов падает', breaks: (w) => { w.agent.night(); w.stek.fail('houses', broken('RequestError', 'EREQUEST')); }, judge: harmless },
  { name: 'часы агента перевели на 3 часа назад', breaks: (w) => w.agent.moveClock(-180), judge: harmless },
  { name: 'оператор не указал тему, адрес и время, а состояние новое', breaks: () => {}, row: { topic_code: null, address_text: ' ', received_at: null, state: 'на проверке' }, judge: harmless },
  { name: 'СТЭК отвечает, но новых звонков не отдаёт (старая копия базы)', breaks: (w) => w.stek.fail('calls', null), judge: onlyHuman },
];
