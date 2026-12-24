// Контрольная смена (задание 0.3, P1d): звонок А пришёл дважды, житель Б написал один раз, но MAX прислал его события
// повторно, одно плановое отключение пришло дважды. Ждём ровно две задачи и один черновик. Рядом работает вторая
// организация с теми же внешними номерами, адресом и чатом. Программы настоящие: ядро с базой и бот. Запуск — run.sh.
import { startGateway } from './gateway.mjs';
import { startMax } from './max-stub.mjs';
import { main, need, startBot, startCore, step, up } from './programs.mjs';
import { api, seed } from './seed.mjs';
import { noDuty, overdueAndQuiet, replaceWorker } from './shift-extra.mjs';
import { closeByAdvice, isolated, lateRepeats, planned, residentB, totals, twoTasksOneDraft, visitWithReturn } from './shift-steps.mjs';

const PORT = { core: 3291, max: 3292, max2: 3293, gateway: 3294 };
const core = `http://127.0.0.1:${PORT.core}`;
const call = api(core);

async function organization(name, prefix) {
  const s = await seed({ call, serverDir: `${need('CHAIN_SRC')}/server`, databaseUrl: need('APP_DATABASE_URL'), name, prefix });
  const outage = await call(s.admin, 'POST', '/work-types', { code: 'planned_outage', title: 'Плановое отключение', dueMinutes: 1440, notification: true });
  const heating = await call(s.admin, 'POST', '/work-types', { code: 'no_heating', title: 'Нет отопления', dueMinutes: 1440 });
  s.topics = (outageType) => call(s.admin, 'PUT', '/integration/topic-codes', { items: [
    { connector: 'accounting', topicCode: 'ТЕЧЬ', workTypeId: s.wt.id },
    { connector: 'accounting', topicCode: 'ОТКЛ', workTypeId: outageType },
    { connector: 'messenger', topicCode: 'no_heating', workTypeId: heating.id },
  ] });
  await s.topics(outage.id);
  await call(s.admin, 'PUT', '/houses/services', { items: [{ houseId: s.house.id, serviceId: s.area.id }] });
  return s;
}

const max = startMax(PORT.max, 'shift-token');
const max2 = startMax(PORT.max2, 'shift-token-2');
const gateway = startGateway(PORT.gateway, core);

async function shift() {
  startCore(PORT.core);
  await up(`${core}/health`);
  const one = await organization('Проверка смены', 'shift');
  const two = await organization('Проверка второй организации', 'other');
  await startBot({ max, maxPort: PORT.max, maxToken: 'shift-token', core: `http://127.0.0.1:${PORT.gateway}`, coreKey: one.botKey });
  await startBot({ max: max2, maxPort: PORT.max2, maxToken: 'shift-token-2', core, coreKey: two.botKey });

  const a = await planned(call, one, 'первой');
  step('СТЭК: звонок А и отключение приняты дважды, вторая доставка ничего не создала');
  const b = await residentB(call, one, max, { mark: 'первой', gateway });
  step(`житель Б: заявка №${b.number}, ответ ядра терялся, MAX повторил все события, вторая заявка не появилась`);
  await twoTasksOneDraft(call, one, a, b);
  step('две задачи и один черновик оповещения, жителю об отключении не писали');

  const a2 = await planned(call, two, 'второй');
  const b2 = await residentB(call, two, max2, { mark: 'второй' });
  await twoTasksOneDraft(call, two, a2, b2);
  await isolated(call, one, two, { a, b, a2, b2 });
  step('вторая организация: те же внешние номера, адрес, чат и номера заявок, данные не смешались');

  await visitWithReturn(call, one, a);
  step('А: отчёт возвращён с причиной, работа сделана повторно, принял начальник службы');
  await closeByAdvice(call, one, max, b);
  step('Б: закрыта консультацией, житель узнал, хотя первая отправка не прошла');
  await lateRepeats(call, one, max, a);
  await totals(call, one, max, a, b);
  step('итог: закрыты два обращения, выезд один, консультация одна, возврат один, у Б нет текста А');

  const watch = await overdueAndQuiet(call, two);
  await noDuty(call, two);
  step('без дежурного: заявка ждёт диспетчера с пометкой, со сменой уходит дежурному');
  await replaceWorker(call, two, max2, b2);
  step('смена исполнителя: прежний заявку не видит и не закроет, житель лишних сообщений не получил');
  await watch.check();
  step('тихая история: просроченная обычная поднята к начальству, тихая не поднята и в очередь не попала');
  process.stdout.write('Контрольная смена пройдена\n');
}

await main(shift, () => { max.stop(); max2.stop(); gateway.stop(); });
