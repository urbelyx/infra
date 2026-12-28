// Действия сотрудников теми же запросами, что шлют панель и приложение.
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

/** Настоящий снимок PNG 1×1: ядро пересохраняет фото, поэтому произвольные байты не подходят. */
export const PICTURE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

export function staffActions({ core, call, town }) {
  const d = town.dispatcher.token;
  const get = (id, who = town.dispatcher) => call(who.token, 'GET', `/tasks/${id}`);
  const status = (p) => p.then(() => 200, (e) => e.status ?? Promise.reject(e));
  /** Код отказа ядра; null — отказа не было. */
  const refusal = (p) => p.then(() => null, (e) => { if (!e.body) throw e; return JSON.parse(e.body).error?.code ?? JSON.parse(e.body).code ?? e.body; });
  const act = (who, id, action, body = {}) => call(who.token, 'POST', `/tasks/${id}/${action}`, body);

  /** Заявка по номеру, который назвал жителю бот. */
  async function byNumber(number) {
    const t = (await call(d, 'GET', `/tasks?q=${encodeURIComponent(`№${number}`)}`)).items.find((x) => x.number === number);
    if (!t) throw new Error(`Сотрудники не видят заявку №${number}, а житель её номер получил`);
    return get(t.id);
  }

  async function photo(who, id) {
    const r = await fetch(`${core}/tasks/${id}/photos`, { method: 'POST', headers: { authorization: `Bearer ${who.token}`, 'content-type': 'image/png', 'idempotency-key': randomUUID() }, body: PICTURE });
    if (!r.ok) throw new Error(`Фото отчёта: ${r.status} ${(await r.text()).slice(0, 200)}`);
  }

  /** Дождаться, пока условие станет верным: фоновые проверки ядра идут раз в несколько секунд. */
  async function until(what, fn, sec = 40) {
    for (const end = Date.now() + sec * 1000; Date.now() < end; await sleep(500)) {
      const v = await fn();
      if (v) return v;
    }
    throw new Error(`Не дождались за ${sec} с: ${what}`);
  }

  const signal = (taskId, kind, sec) => until(`сигнал ${kind}`, async () =>
    (await call(d, 'GET', '/signals?scope=all')).items.find((x) => x.kind === kind && (x.taskId === taskId || x.subjectId === taskId)), sec);

  /** Обычная работа целиком: назначить, начать, фото, отчёт, приёмка. */
  async function doWork(id, { chief, worker, note = 'Сделано', withPhoto = false }) {
    await act(chief, id, 'assign', { assigneeId: worker.id });
    await act(worker, id, 'start');
    if (withPhoto) await photo(worker, id);
    await act(worker, id, 'complete', { note });
    return act(chief, id, 'confirm');
  }

  /** Действующая авария по заявке; null — её нет. */
  const danger = async (task) => (await call(d, 'GET', '/signals?scope=all')).items.find((x) => x.kind === 'emergency' && [task.id, task.emergencyGroup].includes(x.subjectId)) ?? null;
  /** «Авария устранена», как в панели: с составом опасностей, который человек видел на карточке. */
  const endDanger = (who, alarm, kinds) => call(who.token, 'POST', `/signals/${alarm.id}/resolve`, {
    dangersVersion: alarm.dangersVersion, basis: 'Проверили на месте', ...(kinds && { dangers: alarm.dangers.filter((x) => kinds.includes(x.kind)).map((x) => x.id) }) });

  /** Сдал работу по аварии: заявка выполнена, сигнал горит, принять нельзя, пока человек не отметит «Авария устранена». */
  async function closeDanger(check, id, { worker, chief }) {
    await act(worker, id, 'complete', { note: 'Перекрыл и заменил' });
    await sleep(6000); // фоновая проверка сигналов идёт раз в 5 секунд
    const alarm = await danger(await get(id));
    check('после «Выполнено» авария действует', Boolean(alarm));
    check('принять при аварии нельзя', await refusal(act(chief, id, 'confirm')), 'emergency_active');
    check('исполнитель аварию не снимает', await status(endDanger(worker, alarm)), 403);
    await endDanger(chief, alarm);
    check('после «Авария устранена» работа принята', (await act(chief, id, 'confirm')).status, 'closed');
  }

  /** Отчёт из приложения: текст, список фото и сколько из них успело дойти. Возвращает номер отчёта. */
  async function report(who, taskId, { text, photos, uploaded }) {
    const t = await get(taskId, who);
    const at = (min) => new Date(Date.now() - min * 60_000).toISOString();
    const id = randomUUID();
    const photoIds = Array.from({ length: photos }, () => randomUUID());
    await call(who.token, 'POST', `/tasks/${taskId}/reports`, { id, text, photoIds, performedAt: at(3), composedAt: at(2), sentAt: at(0),
      seen: { title: t.title, workTypeId: t.workTypeId, workTypeTitle: t.workTypeTitle, address: t.address, description: t.description } });
    for (const p of photoIds.slice(0, uploaded)) {
      const code = await reportPhoto(who, id, p);
      if (code >= 300) throw new Error(`Фото отчёта: ${code}`);
    }
    return { id, next: photoIds[uploaded] };
  }
  const reportPhoto = (who, id, photoId) => fetch(`${core}/task-reports/${id}/photos/${photoId}`, { method: 'PUT', headers: { authorization: `Bearer ${who.token}`, 'content-type': 'image/png' }, body: PICTURE }).then((r) => r.status);

  /** Что житель дописал к заявке и что ему ответили. */
  const talkOf = async (id) => (await call(d, 'GET', `/tasks/${id}/resident-messages`)).items;

  /** Сколько снимков жителя приложено к заявке. */
  const residentPhotos = async (id) => (await talkOf(id)).reduce((k, m) => k + (m.photos?.length ?? 0), 0);

  let n = 0;
  /** Звонки учётной системы, как их присылает агент. Возвращает ответ ядра. */
  const pushCalls = (items) => call(town.agentKey, 'POST', '/integration/calls', { connector: 'accounting', readAt: new Date().toISOString(), items });
  const phoneCall = (house, topicCode, text, extra = {}) => {
    const [street, number] = house.split(' ');
    return { externalId: `day-${++n}`, receivedAt: new Date(Date.now() - 60_000).toISOString(), topicCode, text, applicantPhone: '+79000000001',
      address: { text: `ул. ${street}, ${number}`, houseExternalId: `${street}-${number}`, premise: String(n) }, state: 'transferred', ...extra };
  };
  return { get, act, status, refusal, danger, endDanger, closeDanger, report, reportPhoto, byNumber, photo, until, signal, doWork, talkOf, residentPhotos, pushCalls, phoneCall };
}
