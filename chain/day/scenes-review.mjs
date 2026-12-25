// Сквозные сценарии третьего ревью и дополнений владельца (24.12): авария после «устранена», старая карточка, повторы доставки,
// смешанные слова, одновременная отмена, поломка внутри отключения, авария без начальника. Те же правила по одному проверяют
// тесты ядра (chain/review).
import { setTimeout as sleep } from 'node:timers/promises';

const G = 'Третье ревью';
/** Фоновая проверка сигналов идёт раз в 5 секунд. */
const SWEEP_MS = 7000;

export function reviewScenes({ book, people, staff, town, call }) {
  const { area, area4 } = town.services;
  const s = town.staff;
  const scene = (name, want, play) => book.scene(G, name, want, play);
  const d = s.dispatcher.token;
  /** Заявка из звонка; before — заявка из прежнего звонка с тем же текстом. */
  const find = (text, before) => staff.until('заявка из звонка', async () =>
    (await call(d, 'GET', `/tasks?q=${encodeURIComponent(text)}`)).items.find((x) => x.id !== before?.id));
  const calledIn = async (item, what, { service = area, before } = {}) => {
    await staff.pushCalls([item]);
    const t = await find(item.text, before);
    book.expect(t.id, what, { first: service.id });
    return staff.get(t.id);
  };
  const alarmOf = async (id) => staff.danger(await staff.get(id));
  const alarm = (id, what = 'авария') => staff.until(what, () => alarmOf(id));
  const edit = (id, description) => call(d, 'PATCH', `/tasks/${id}`, { description });

  /** Два дома отключены: жители и бот решают без диспетчера. */
  const outage = (async () => {
    const places = ['Садовая 7', 'Садовая 8'].map((h) => ({ houseId: town.houses[h] }));
    const o = await call(d, 'POST', '/outages', { resource: 'cold_water', kind: 'emergency', reason: 'Замена задвижки', source: { kind: 'dispatcher' },
      actualStartAt: new Date(Date.now() - 3_600_000).toISOString(), plannedEndAt: new Date(Date.now() + 3 * 3_600_000).toISOString(), places });
    await call(d, 'POST', `/outages/${o.id}/confirm`, {});
  })();
  outage.catch(() => {});

  return Promise.all([
    scene('аварию устранили, газом запахло снова', 'новый сигнал, работу не принять', async (check) => {
      const t = await calledIn(staff.phoneCall('Садовая 1', 'ТЕЧЬ', 'пахнет газом у плиты, снова'), 'звонок, газ снова');
      await staff.endDanger(s.chief, await alarm(t.id));
      await sleep(SWEEP_MS);
      check('сигнал закончен', await alarmOf(t.id), null);
      await edit(t.id, `${t.description}. Вечером опять пахнет газом`);
      await alarm(t.id, 'новый сигнал');
      await staff.act(s.chief, t.id, 'assign', { assigneeId: s.worker2.id });
      await staff.act(s.worker2, t.id, 'start');
      await staff.closeDanger(check, t.id, { worker: s.worker2, chief: s.chief });
      return `№${t.number}: сигнал поднимался дважды`;
    }),
    scene('устаревшая карточка аварии', 'без состава опасностей и по прежнему составу сигнал не снять', async (check) => {
      const t = await calledIn(staff.phoneCall('Садовая 2', 'ТЕЧЬ', 'пахнет газом, старая карточка'), 'звонок, старая карточка');
      const old = await alarm(t.id);
      for (const how of ['resolve', 'dismiss']) check(`${how} без состава`, await staff.status(call(d, 'POST', `/signals/${old.id}/${how}`, {})), 400);
      for (const how of ['resolve', 'dismiss']) check(`${how} без основания`, await staff.status(call(d, 'POST', `/signals/${old.id}/${how}`, { dangersVersion: old.dangersVersion })), 400);
      await edit(t.id, `${t.description}. Теперь сильно пахнет газом и на втором этаже`);
      check('прежний состав', await staff.status(staff.endDanger(s.chief, old)), 409);
      check('авария действует', Boolean(await alarmOf(t.id)));
      return `№${t.number} под сигналом`;
    }),
    scene('две опасности, устранили одну', 'вторая держит аварию, пока не устранят и её', async (check) => {
      const t = await calledIn(staff.phoneCall('Садовая 6', 'ТЕЧЬ', 'прорвало трубу, хлещет кипяток, пахнет газом'), 'звонок, две опасности');
      const both = await alarm(t.id);
      const kinds = (a) => (a?.dangers ?? []).map((x) => x.kind).toSorted();
      check('на карточке обе', kinds(both), ['burst', 'gas']);
      check('не выбрав опасность, не закончить', await staff.refusal(staff.endDanger(s.chief, both)), 'choose_dangers');
      await staff.endDanger(s.chief, both, ['gas']);
      await sleep(SWEEP_MS);
      const left = await alarmOf(t.id);
      check('осталась вторая', kinds(left), ['burst']);
      check('отменить заявку нельзя', await staff.refusal(staff.act(s.dispatcher, t.id, 'cancel', { reason: 'Дубль' })), 'emergency_active');
      await staff.endDanger(s.chief, left, ['burst']);
      await sleep(SWEEP_MS);
      check('после второй авария закончена', await alarmOf(t.id), null);
      return `№${t.number}: сняты по одной`;
    }),
    scene('две последние заявки аварии отменяют одновременно', 'одна отменена, вторая осталась', async (check) => {
      const all = [];
      for (let i = 0; i < 3; i++) all.push((await calledIn(staff.phoneCall('Садовая 3', 'ТЕЧЬ', `пахнет газом, отмена ${i}`), `звонок, отмена ${i}`)).id);
      await staff.until('одна авария на три заявки', async () => {
        const groups = new Set((await Promise.all(all.map((id) => staff.get(id)))).map((t) => t.emergencyGroup));
        return groups.size === 1 && !groups.has(null) && !groups.has(undefined);
      });
      const cancel = (id) => staff.status(staff.act(s.dispatcher, id, 'cancel', { reason: 'Дубль' }));
      const [spare, ...ids] = all;
      check('лишний дубль отменить можно', await cancel(spare), 200);
      const codes = await Promise.all(ids.map(cancel));
      check('ответы', codes.toSorted(), [200, 409]);
      const open = (await Promise.all(ids.map((id) => staff.get(id)))).filter((t) => t.status !== 'cancelled');
      check('открытых заявок', open.length, 1);
      await alarm(open[0]?.id ?? spare, 'авария у оставшейся заявки');
      return 'вторая отмена отклонена';
    }),
    scene('запись СТЭК прочитана снова, потом в неё дописали газ', 'повтор ничего не меняет, правка поднимает аварию один раз', async (check) => {
      const item = staff.phoneCall('Садовая 4', 'ТЕЧЬ', 'капает кран, запись СТЭК правили');
      const t = await calledIn(item, 'звонок, запись правили');
      await staff.pushCalls([item]);
      check('повтор опасности не добавил', (await staff.get(t.id)).hazard ?? null, null);
      const more = { ...item, text: `${item.text}, в подъезде пахнет газом` };
      await staff.pushCalls([more]);
      const a = await alarm(t.id, 'авария из правки');
      check('новые слова видны', /пахнет газом/.test((await staff.get(t.id)).description));
      await staff.endDanger(s.chief, a);
      await staff.pushCalls([more]);
      await sleep(SWEEP_MS);
      check('ещё одно чтение аварию не подняло', await alarmOf(t.id), null);
      return `№${t.number}: одна авария`;
    }),
    scene('MAX доставил сообщение о газе дважды, потом житель написал то же снова', 'повтор аварию не поднимает, новое сообщение поднимает', async (check) => {
      const p = people.resident('Повтор о газе');
      const r = await p.apply('Холодная батарея, Садовая 5 кв 41');
      const t = await staff.byNumber(r.number);
      book.expect(t.id, 'житель, повтор о газе', { first: area.id });
      p.say(`к заявке ${r.number} пахнет газом`);
      await staff.endDanger(s.chief, await alarm(t.id));
      p.repeatLast();
      await sleep(SWEEP_MS + 5000);
      check('повтор доставки аварию не поднял', await alarmOf(t.id), null);
      p.say(`к заявке ${r.number} пахнет газом`);
      await alarm(t.id, 'новый сигнал');
      return `№${t.number} снова под сигналом`;
    }),
    scene('житель пишет о газе смешанными словами', '«не пахнет» тревогу не поднимает и не снимает, «устранили, но снова пахнет» поднимает', async (check) => {
      const p = people.resident('Смешанные слова');
      const r = await p.apply('Холодная батарея, Садовая 9 кв 44');
      const t = await staff.byNumber(r.number);
      book.expect(t.id, 'житель, смешанные слова', { first: area.id });
      p.say(`к заявке ${r.number} газом не пахнет, батарея всё ещё холодная`);
      await staff.until('слова у заявки', async () => (await staff.talkOf(t.id)).length > 0);
      await sleep(SWEEP_MS);
      check('«не пахнет» — не авария', await alarmOf(t.id), null);
      p.say(`к заявке ${r.number} запах газа устранили, но сейчас снова пахнет`);
      const a = await alarm(t.id, 'авария из смешанных слов');
      p.say(`к заявке ${r.number} газом больше не пахнет`);
      await staff.until('все слова у заявки', async () => (await staff.talkOf(t.id)).length > 2);
      await sleep(SWEEP_MS);
      check('слова жителя аварию не закончили', (await alarmOf(t.id))?.id, a.id);
      return `№${t.number} ждёт решения человека`;
    }),
    scene('новый звонок с тем же текстом после «Авария устранена»', 'повтор записи не считается, новый звонок поднимает аварию снова', async (check) => {
      const first = staff.phoneCall('Садовая 10', 'ТЕЧЬ', 'пахнет газом, те же слова');
      const t = await calledIn(first, 'звонок, те же слова');
      await staff.endDanger(s.chief, await alarm(t.id));
      await staff.pushCalls([first]);
      await sleep(SWEEP_MS);
      check('повтор записи аварию не поднял', await alarmOf(t.id), null);
      const next = await calledIn({ ...staff.phoneCall('Садовая 10', 'ТЕЧЬ', first.text) }, 'второй звонок, те же слова', { before: t });
      const a = await alarm(next.id, 'авария по новому звонку');
      check('опасность в новой аварии', a.dangers.map((x) => x.kind), ['gas']);
      return `№${t.number} закончена, №${next.number} под сигналом`;
    }),
    scene('авария, когда начальник болеет, а заместителя нет', 'сигнал виден, его никто не принял, и он дошёл до директора', async (check) => {
      const now = Date.now();
      await call(s.hr.token, 'POST', '/absences', { personId: s.chief4.id, kind: 'sick', startsAt: new Date(now - 60_000).toISOString(), endsAt: new Date(now + 3_600_000).toISOString() });
      const t = await calledIn(staff.phoneCall('Лесная 1', 'ТЕЧЬ', 'пахнет газом, начальник болеет'), 'звонок, начальник болеет', { service: area4 });
      const asked = (a) => a.recipients.map((x) => x.personId);
      const first = asked(await staff.until('сигнал кому-то ушёл', async () => { const a = await alarmOf(t.id); return a?.recipients.length && a; }));
      check('сначала зовут диспетчера, а не больного начальника', [first.includes(s.dispatcher.id), first.includes(s.chief4.id)], [true, false]);
      await staff.until('сигнал у директора', async () => asked(await alarmOf(t.id)).includes(s.director.id), 180);
      check('директор видит аварию у себя', (await call(s.director.token, 'GET', '/signals')).items.some((x) => x.kind === 'emergency' && x.subjectId === t.id));
      check('больного начальника так и не звали', asked(await alarmOf(t.id)).includes(s.chief4.id), false);
      return `№${t.number} дошла до директора`;
    }),
    scene('поломка названа вместе с «Во всём доме»', 'бот заявку сам не закрыл, слова жителя сохранены', async (check) => {
      await outage;
      const p = people.resident('Фонтан в подвале');
      const r = await p.apply('Нет холодной воды, в подвале фонтан из трубы, Садовая 7 кв 42', { answers: [{ on: /во всём доме или только у вас/, press: 'Во всём доме' }] });
      const t = await staff.byNumber(r.number);
      book.expect(t.id, 'житель, фонтан при отключении');
      check('не закрыта', t.status === 'closed', false);
      check('слова на месте', /фонтан/.test(t.description));
      return `№${t.number}: ${t.status}`;
    }),
    scene('дописал о газе к обращению, закрытому отключением', 'обращение вернулось в работу с сигналом, номер прежний', async (check) => {
      await outage;
      const p = people.resident('Дописал к закрытому');
      const r = await p.apply('Нет холодной воды, Садовая 8 кв 43', { answers: [{ on: /во всём доме или только у вас/, press: 'Во всём доме' }] });
      const t = await staff.byNumber(r.number);
      book.expect(t.id, 'житель, дописал к закрытому');
      check('закрыта отключением', [t.status, t.resolution], ['closed', 'outage']);
      p.say(`к заявке ${r.number} в подъезде пахнет газом`);
      await staff.until('обращение снова в работе', async () => (await staff.get(t.id)).status !== 'closed');
      await alarm(t.id);
      return `№${t.number} снова в работе`;
    }),
    scene('дописал о своей поломке к обращению, закрытому отключением', 'та же жалоба ничего не открывает, поломка возвращает ту же заявку участку без сигнала', async (check) => {
      await outage;
      const p = people.resident('Своя поломка');
      const r = await p.apply('Нет холодной воды, Садовая 8 кв 45', { answers: [{ on: /во всём доме или только у вас/, press: 'Во всём доме' }] });
      const t = await staff.byNumber(r.number);
      book.expect(t.id, 'житель, своя поломка после закрытия');
      check('закрыта отключением', [t.status, t.resolution], ['closed', 'outage']);
      p.say('Холодной воды всё ещё нет');
      await p.hear(new RegExp(`Записал к обращению №${r.number}`));
      check('та же жалоба заявку не открыла', (await staff.get(t.id)).status, 'closed');
      p.say('Капает кран на кухне');
      await p.hear(new RegExp(`№${r.number}.* Вернул его в работу`));
      const now = await staff.get(t.id);
      check('обычная заявка своему участку', [now.status, now.serviceId, now.outage ?? null], ['new', area.id, null]);
      await sleep(SWEEP_MS);
      check('сигнала об аварии нет', await alarmOf(t.id), null);
      return `№${t.number} снова в работе`;
    }),
  ]);
}
