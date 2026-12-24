// Сквозные сценарии третьего ревью и дополнений владельца (24.12): авария после «устранена», старая карточка, повторы доставки,
// одновременная отмена, поломка внутри отключения. Те же правила по одному проверяют тесты ядра (chain/review).
import { setTimeout as sleep } from 'node:timers/promises';

const G = 'Третье ревью';
/** Фоновая проверка сигналов идёт раз в 5 секунд. */
const SWEEP_MS = 7000;

export function reviewScenes({ book, people, staff, town, call }) {
  const { area } = town.services;
  const s = town.staff;
  const scene = (name, want, play) => book.scene(G, name, want, play);
  const d = s.dispatcher.token;
  const find = (text) => staff.until('заявка из звонка', async () => (await call(d, 'GET', `/tasks?q=${encodeURIComponent(text)}`)).items[0]);
  const calledIn = async (item, what) => {
    await staff.pushCalls([item]);
    const t = await find(item.text);
    book.expect(t.id, what, { first: area.id });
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
    scene('устаревшая карточка аварии', 'без отметки об опасности и по старой отметке сигнал не снять', async (check) => {
      const t = await calledIn(staff.phoneCall('Садовая 2', 'ТЕЧЬ', 'пахнет газом, старая карточка'), 'звонок, старая карточка');
      const old = await alarm(t.id);
      for (const how of ['resolve', 'dismiss']) check(`${how} без отметки`, await staff.status(call(d, 'POST', `/signals/${old.id}/${how}`, {})), 400);
      await edit(t.id, `${t.description}. Теперь сильно пахнет газом и на втором этаже`);
      check('старая отметка', await staff.status(staff.endDanger(s.chief, old)), 409);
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
  ]);
}
