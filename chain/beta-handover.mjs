// Одна заявка, две службы по очереди: Аварийная убрала угрозу, оставшийся ремонт делает ЖЭУ (решение владельца 26.12, семь шагов).
// Одновременные работы двух служб по одному месту здесь не проверяются: в бете их нет.
import { setTimeout as sleep } from 'node:timers/promises';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xda, 0, 4, 0, 0, 1, 0xff, 0xd9]);
const LOCALIZED = 'Перекрыли стояк холодной воды в подвале, течь остановлена';

export async function handover({ call, core, check }, s) {
  const status = (p) => p.then(() => 200, (e) => e.status ?? Promise.reject(e));
  const post = (who, path, body = {}) => call(who.token, 'POST', path, body);
  const get = (who, path) => call(who.token, 'GET', path);
  const until = async (find) => {
    for (let i = 0; i < 60; i++) {
      const x = await find();
      if (x) return x;
      await sleep(500);
    }
    return null;
  };

  const service = await call(s.admin, 'POST', '/services', { title: 'Аварийная', deliveryMode: 'manual' });
  const boss = await s.person('Проверка Старший аварийной', 'em-chief', ['chief'], 'chief', service.id);
  const brigade = await s.person('Проверка Аварийный слесарь', 'em-worker', ['worker'], 'worker', service.id);

  const made = await post(s.dispatcher, '/tasks', {
    workTypeId: s.wt.id, serviceId: service.id, title: 'Прорвало стояк', description: 'Прорвало трубу, вода течёт на электрощиток',
    applicantPhone: '+79000000041', address: { text: 'ул. Передаточная, 7', premise: 'кв. 41' },
  });
  const url = `/tasks/${made.id}`;
  const card = (who = s.dispatcher) => get(who, url);
  const alarm = () => get(s.dispatcher, '/signals?scope=all').then((r) => r.items.find((x) => x.taskId === made.id && x.kind === 'emergency'));
  const found = await until(async () => { const x = await alarm(); return x?.recipients.length ? x : null; });
  check('передача, подготовка: опасность в заявке подняла тревогу', !!found);
  if (!found) return;
  await post(boss, `/signals/${found.id}/accept`);

  await post(boss, `${url}/assign`, { assigneeId: brigade.id });
  const started = await post(brigade, `${url}/start`);
  check('шаг 1: Аварийная бригада начала работу', started.status === 'in_progress' && started.assigneeId === brigade.id && !!started.startedAt, started.status);

  await post(brigade, `${url}/notes`, { text: LOCALIZED });
  const photo = await fetch(`${core}${url}/photos`, { method: 'POST', headers: { authorization: `Bearer ${brigade.token}`, 'content-type': 'image/jpeg' }, body: JPEG });
  const written = (await get(boss, `${url}/notes`)).items;
  check('шаг 2: бригада записала результат локализации и приложила фото', written.length === 1 && written[0].text === LOCALIZED && written[0].authorId === brigade.id && photo.ok, `${written.length}, фото ${photo.status}`);

  // Угрозу снимает человек с правом на это: запись бригады тревогу сама не заканчивает.
  await sleep(6000);
  const live = await alarm();
  check('шаг 2: запись бригады тревогу не сняла', !!live);
  const end = { dangersVersion: live.dangersVersion, dangers: live.dangers.map((d) => d.id), basis: 'Вода перекрыта, щиток сухой' };
  check('шаг 2: сама бригада угрозу не снимает', (await status(post(brigade, `/signals/${live.id}/resolve`, end))) === 403);
  await post(boss, `/signals/${live.id}/resolve`, end);
  check('шаг 2: начальник Аварийной отметил «Авария устранена», заявка осталась открытой', !(await alarm()) && (await card()).status === 'in_progress');

  const before = await card();
  const reason = 'Угроза снята, нужно заменить участок стояка';
  check('шаг 3: слесарь сам в другую службу не передаёт', (await status(post(brigade, `${url}/handovers`, { serviceId: s.area.id, reason }))) === 403);
  const asked = await post(boss, `${url}/handovers`, { serviceId: s.area.id, reason });
  const waiting = await card();
  check('шаг 3: Аварийная передала оставшийся ремонт, до ответа заявка у неё', asked.state === 'waiting' && waiting.serviceId === service.id && waiting.status === 'in_progress', `${asked.state}, ${waiting.status}`);
  check('шаг 3: ЖЭУ до согласия телефона и карточки не видит', (await status(card(s.chief))) === 404 && !/79000000041/.test(JSON.stringify(await get(s.chief, '/handovers'))));

  check('шаг 4: работник ЖЭУ за службу не соглашается', (await status(post(s.worker, `/handovers/${asked.id}/accept`))) !== 200);
  const accepted = await post(s.chief, `/handovers/${asked.id}/accept`);
  const moved = await card(s.chief);
  check('шаг 4: начальник ЖЭУ подтвердил получение, известно кто', accepted.state === 'accepted' && accepted.answeredByName === s.chief.name, accepted.state);
  check('шаг 4: это та же заявка: номер и срок прежние, исполнителя ещё нет', moved.serviceId === s.area.id && moved.number === made.number && moved.dueAt === made.dueAt && moved.assigneeId === null && moved.status === 'new', JSON.stringify([moved.number, moved.status]));

  const history = (await get(s.chief, `${url}/history`)).items;
  const of = (action) => history.find((h) => h.action === action);
  const notes = (await get(s.chief, `${url}/notes`)).items;
  const photos = (await get(s.chief, `${url}/photos`)).items;
  check('шаг 5: ЖЭУ видит, кто и когда начал в Аварийной', of('start')?.actorId === brigade.id && !!of('start').at, JSON.stringify(of('start')));
  check('шаг 5: запись и фото первой бригады на месте', notes.some((n) => n.text === LOCALIZED && n.authorId === brigade.id) && photos.length === 1, `${notes.length}, ${photos.length}`);
  check('шаг 5: в истории есть снятие угрозы, просьба с причиной и передача', !!of('emergency_resolved') && of('handover_request')?.reason === reason && !!of('transfer'), history.map((h) => h.action).join());
  check('шаг 5: прежняя бригада чужую теперь работу не сдаёт', (await status(post(brigade, `${url}/complete`, { note: 'Готово' }))) !== 200 && (await card()).status === 'new');
  check('шаг 5: начальник Аварийной заявкой больше не распоряжается', (await status(post(boss, `${url}/assign`, { assigneeId: brigade.id }))) !== 200);

  await post(s.chief, `${url}/assign`, { assigneeId: s.worker.id });
  await post(s.worker, `${url}/start`);
  const done = await post(s.worker, `${url}/complete`, { note: 'Заменил участок стояка, воду пустил' });
  check('шаг 6: ЖЭУ закончило ремонт', done.status === 'done' && done.assigneeId === s.worker.id, done.status);

  check('шаг 7: ни исполнитель, ни Аварийная, ни диспетчер работу не принимают',
    (await Promise.all([s.worker, boss, s.dispatcher].map((who) => status(post(who, `${url}/confirm`))))).every((c) => c === 403 || c === 404));
  const closed = await post(s.chief, `${url}/confirm`);
  const last = await get(s.dispatcher, `${url}/history`);
  const order = last.items.map((h) => h.action).filter((a) => ['start', 'emergency_resolved', 'handover_request', 'transfer', 'complete', 'confirm'].includes(a));
  check('шаг 7: начальник ЖЭУ принял, заявка закрыта', closed.status === 'closed', closed.status);
  check('итог: вся работа в одной истории по порядку', order.join() === 'start,emergency_resolved,handover_request,transfer,start,complete,confirm', order.join());
  await sleep(6000);
  const left = (await get(s.dispatcher, '/signals?scope=all')).items.filter((x) => x.taskId === made.id);
  check('итог: открытых сигналов и второй заявки нет', left.length === 0 && (await get(s.dispatcher, `/tasks?q=${encodeURIComponent('Передаточная')}&status=closed`)).items.length === 1, String(left.length));
  check('итог: срок за это время не сдвигался', (await card()).dueAt === before.dueAt);
}
