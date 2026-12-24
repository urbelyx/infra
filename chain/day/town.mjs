// Выдуманная организация для полного рабочего дня: четыре участка, аварийная, электрослужба, люди по ролям, дома, темы.
import { cli, seed } from '../seed.mjs';

const HOUR = 3_600_000;
const iso = (ms) => new Date(Date.now() + ms).toISOString();

/** Темы бота и звонков → наш вид работ. over — служба вида работ важнее участка дома. */
const WORKS = [
  { code: 'day_leak', title: 'Течь', topics: ['pipe_leak', 'ТЕЧЬ'], due: 240 },
  { code: 'day_heating', title: 'Нет отопления', topics: ['no_heating', 'ТЕПЛО'], due: 1440 },
  { code: 'day_water', title: 'Нет холодной воды', topics: ['no_water', 'ВОДА'], due: 240 },
  { code: 'day_light', title: 'Нет света', topics: ['no_electricity', 'electrical_fault', 'СВЕТ'], due: 240, service: 'power', over: true },
  { code: 'day_stairs', title: 'Свет в подъезде', topics: ['stairway_light', 'ПОДЪЕЗД'], due: 4320 },
  { code: 'day_sewer', title: 'Засор', topics: ['sewer_blockage', 'ЗАСОР'], due: 240 },
  { code: 'day_urgent', title: 'Прорыв', topics: ['ПРОРЫВ'], due: 60, service: 'emergency', over: true, universal: true },
  { code: 'day_fast', title: 'Срочная мелочь', topics: ['МИНУТА'], due: 1 },
  { code: 'day_tap', title: 'Замена крана', topics: ['КРАН'], due: 1440, service: 'plumbers', over: true, universal: true },
];

const houseItem = (street, number) => ({ externalId: `${street}-${number}`, address: { text: `ул. ${street}, ${number}`, street, number: String(number) }, active: true });
/** Три обращения по одному дому за час — уже «возможная авария», поэтому у каждого сценария свои дома. */
const STREETS = { Мирная: 12, Трудовая: 20, Степная: 8, Озёрная: 6, Луговая: 3, Садовая: 10, Лесная: 1, Дальняя: 2, Ничейная: 1 };

/** more — ещё улицы первого участка, до 50 домов на каждой: { Улица: домов }. */
export async function buildTown({ call, serverDir, databaseUrl, name, prefix, more = {} }) {
  const streets = { ...STREETS, ...more };
  const s = await seed({ call, serverDir, databaseUrl, name, prefix });
  const post = (path, body) => call(s.admin, 'POST', path, body);
  const area2 = await post('/services', { title: 'ЖЭУ-вторая', deliveryMode: 'via_master' });
  const area3 = await post('/services', { title: 'ЖЭУ-третья', deliveryMode: 'via_master' });
  const area4 = await post('/services', { title: 'ЖЭУ-четвёртая', deliveryMode: 'via_master' });
  const emergency = await post('/services', { title: 'Аварийная', deliveryMode: 'on_duty' });
  const power = await post('/services', { title: 'Электрослужба', deliveryMode: 'via_master' });
  const plumbers = await post('/services', { title: 'Сантехники', deliveryMode: 'on_duty' });
  const dispatch = (await call(s.admin, 'GET', '/services')).items.find((x) => x.isDefault);
  const services = { area: s.area, area2, area3, area4, emergency, power, plumbers, dispatch };

  let n = 0;
  const hire = async (title, roles, service, position) => s.person(title, `p${++n}`, roles, position, service?.id).catch((e) => { throw new Error(`${title}: ${e.message}`); });
  const staff = {
    dispatcher: s.dispatcher, chief: s.chief, worker: s.worker,
    worker2: await hire('Проверка Второй', ['worker'], s.area, 'worker'),
    deputy: await hire('Проверка Заместитель', ['worker'], area2, 'worker'),
    chief2: await hire('Проверка Начальник-2', ['chief'], area2, 'chief'),
    worker3: await hire('Проверка Третий', ['worker'], area2, 'worker'),
    chief3: await hire('Проверка Начальник-3', ['chief'], area3, 'chief'),
    deputy3: await hire('Проверка Заместитель-3', ['worker'], area3, 'worker'),
    worker4: await hire('Проверка Четвёртый', ['worker'], area3, 'worker'),
    leaver1: await hire('Проверка Уволенный-1', ['worker'], area3, 'worker'),
    leaver2: await hire('Проверка Уволенный-2', ['worker'], area3, 'worker'),
    leaver3: await hire('Проверка Уволенный-3', ['worker'], area3, 'worker'),
    chief4: await hire('Проверка Начальник-4', ['chief'], area4, 'chief'),
    duty: await hire('Проверка Дежурный', ['worker'], emergency, 'worker'),
    emergencyChief: await hire('Проверка Начальник-аварийной', ['chief'], emergency, 'chief'),
    electrician: await hire('Проверка Электрик', ['worker'], power, 'worker'),
    powerChief: await hire('Проверка Начальник-электро', ['chief'], power, 'chief'),
    plumber1: await hire('Проверка Сантехник-1', ['worker'], plumbers, 'worker'),
    plumber2: await hire('Проверка Сантехник-2', ['worker'], plumbers, 'worker'),
    plumbersChief: await hire('Проверка Начальник-сантехников', ['chief'], plumbers, 'chief'),
    director: await hire('Проверка Директор', ['director']),
    hr: await hire('Проверка Кадры', ['personnel']),
  };
  const shift = (service, who) => post(`/services/${service.id}/duty`, { personId: who.id, startsAt: iso(-HOUR), endsAt: iso(8 * HOUR) });
  await shift(emergency, staff.duty);
  await shift(plumbers, staff.plumber1);
  await shift(plumbers, staff.plumber2);
  // Раздача предложениями включена только в этой выдуманной организации: иначе отказ исполнителя не проверить.
  await call(s.admin, 'PATCH', '/settings', { taskOffers: true });
  // Рабочее время круглосуточно: иначе ночью сигналы об отчётах ждут утра, и итог прогона зависел бы от часа запуска.
  const { signalRules } = await call(s.admin, 'GET', '/settings');
  // Ступени аварии те же, но через минуту, а не через 5 и 10: иначе подъёма до директора прогон не дождётся.
  const steps = signalRules.emergency.steps.map((x) => ({ ...x, afterMinutes: Math.min(x.afterMinutes, 1) }));
  await call(s.admin, 'PATCH', '/settings', { signalRules: { ...signalRules, workHours: { ...signalRules.workHours, mode: 'always' }, emergency: { ...signalRules.emergency, steps } } });

  const works = {};
  for (const w of WORKS) {
    works[w.code] = await post('/work-types', { code: w.code, title: w.title, dueMinutes: w.due, ...(w.service ? { serviceId: services[w.service].id } : {}), overHouse: Boolean(w.over), universal: Boolean(w.universal) });
  }
  const topics = WORKS.flatMap((w) => w.topics.map((topicCode) => ({ connector: /^[a-z_]+$/.test(topicCode) ? 'messenger' : 'accounting', topicCode, workTypeId: works[w.code].id })));
  await call(s.admin, 'PUT', '/integration/topic-codes', { items: topics });
  await call(s.admin, 'PUT', '/integration/route-codes', { items: [{ connector: 'accounting', routedTo: 'АВАРИЙНАЯ', serviceId: emergency.id, priority: true }] });

  const items = Object.entries(streets).flatMap(([street, k]) => Array.from({ length: k }, (_, i) => houseItem(street, i + 1)));
  await call(s.agentKey, 'POST', '/integration/houses', { connector: 'accounting', readAt: new Date().toISOString(), items });
  const houses = {};
  for (const street of Object.keys(streets)) {
    for (const h of (await call(s.admin, 'GET', `/houses?q=${encodeURIComponent(street)}&limit=50`)).items) houses[h.addressText.replace('ул. ', '').replace(', ', ' ')] = h.id;
  }
  const areaOf = { Мирная: s.area, Степная: area2, Луговая: area3, Лесная: area4, Озёрная: s.area, Садовая: s.area, Трудовая: s.area, Дальняя: s.area, ...Object.fromEntries(Object.keys(more).map((x) => [x, s.area])) };
  await call(s.admin, 'PUT', '/houses/services', { items: Object.entries(houses).filter(([k]) => areaOf[k.split(' ')[0]]).map(([k, houseId]) => ({ houseId, serviceId: areaOf[k.split(' ')[0]].id })) });

  // Дом другой организации: решение диспетчера. Обычные заявки таких домов — диспетчеру (в действующей установке это пока выключено).
  const partner = await post('/partners', { title: 'УК «Соседи» (проверка)', kinds: ['management'], phone: '0-00-02' });
  await call(s.admin, 'PATCH', `/partners/${partner.id}`, { contactChecked: true });
  await call(s.dispatcher.token, 'POST', `/houses/${houses['Дальняя 1']}/owner`, { kind: 'partner', partnerId: partner.id, basis: 'Проверка' });
  const sections = [...Object.keys(streets), 'Выдуманная'].flatMap((x) => ['--section', `ул. ${x}`]);
  cli(serverDir, databaseUrl, 'houses-merge', 'scope', s.orgId, ...sections, '--foreign-to-dispatcher', 'on');

  for (const kind of ['outage_register', 'outage_confirm', 'outage_close']) {
    await call(staff.hr.token, 'POST', '/delegations', { personId: s.dispatcher.id, kind, serviceId: null, reason: 'Проверка' });
  }
  return { ...s, services, staff, works, houses, partner };
}
