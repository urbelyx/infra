// После простоя агент присылает 497 звонков одного дома разом, а в другом доме в это время пахнет газом: через сколько эту тревогу
// видно диспетчеру и сколько ядро принимает саму пачку. Раньше тревога ждала конца пачки, больше минуты. Запуск — run-batch.sh.
import { setTimeout as sleep } from 'node:timers/promises';
import { buildTown } from '../day/town.mjs';
import { rows } from '../load/ledger.mjs';
import { main, need, startCore, step, up } from '../programs.mjs';
import { api } from '../seed.mjs';

const PORT = Number(process.env.STEK_PORT ?? 5650);
const core = `http://127.0.0.1:${PORT}`;
const call = api(core);
/** Больше 500 записей за раз договор не принимает. */
const CALLS = 497;
/** Тревога у диспетчера: тот же срок, что при наплыве жителей (load/danger.mjs). */
const ALARM_SEC = 15;
/** Столько агент ждёт ответа ядра (src/core/client.ts агента). Не дождался — пришлёт ту же пачку заново, и так без конца. */
const AGENT_WAITS_SEC = 60;
const HOUR = 3_600_000;
const since = (t) => (Date.now() - t) / 1000;

const callAt = (street, i) => ({
  externalId: `пачка-${i}`, receivedAt: new Date(Date.now() - 3 * HOUR * (1 - i / CALLS)).toISOString(), topicCode: 'ТЕПЛО', text: `нет отопления ${i}`,
  applicantPhone: '+79000000001', address: { text: `ул. ${street}, 3`, houseExternalId: `${street}-3`, premise: String(i + 1) }, state: 'transferred',
});

/** Диспетчер завёл заявку «Пахнет газом»: через сколько секунд её тревога у него в списке. */
async function alarm(town, place) {
  const t = Date.now();
  const token = town.dispatcher.token;
  await call(token, 'POST', '/tasks', { workTypeId: town.works.day_leak.id, serviceId: town.area.id, title: 'Течь', description: 'Пахнет газом', address: { text: place } });
  while (since(t) < 2 * AGENT_WAITS_SEC) {
    const { items } = await call(token, 'GET', '/signals?scope=all');
    if (items.some((s) => s.kind === 'emergency' && s.addressText === place)) return since(t);
    await sleep(200);
  }
  return Infinity;
}

await main(async () => {
  startCore(PORT);
  await up(`${core}/health`);
  const street = 'Большая';
  const town = await buildTown({ call, serverDir: `${need('CHAIN_SRC')}/server`, databaseUrl: need('APP_DATABASE_URL'), name: 'Пачка звонков', prefix: 'batch', more: { [street]: 5 } });
  const from = Date.now();
  let taken = null;
  const batch = call(town.agentKey, 'POST', '/integration/calls', { connector: 'accounting', readAt: new Date().toISOString(), items: Array.from({ length: CALLS }, (_, i) => callAt(street, i)) })
    .then((r) => { taken = since(from); return r; });
  await sleep(1000);
  const waited = [];
  // Пока пачка идёт, тревоги приходят не раз: одна могла бы удачно попасть между частями.
  while (taken === null) waited.push(await alarm(town, `ул. Газовая, ${waited.length + 1}`));
  const { created, rejected } = await batch;
  const kept = rows(need('DATABASE_URL'), `select 1 from core.tasks where source_external_id like 'accounting:пачка-%'`).length;
  const worst = Math.max(...waited);
  step(`пачка из ${CALLS} звонков одного дома принята за ${taken.toFixed(1)} с; тревог в других домах за это время ${waited.length}, дольше всех ждали ${worst.toFixed(1)} с`);
  const why = [
    ...(waited.length ? [] : ['ни одной тревоги, пока пачка шла']),
    ...(worst > ALARM_SEC ? [`тревога ждала ${worst.toFixed(1)} с, больше ${ALARM_SEC}`] : []),
    ...(taken > AGENT_WAITS_SEC ? [`пачка шла ${taken.toFixed(1)} с, а агент ждёт ${AGENT_WAITS_SEC}`] : []),
    ...(created === CALLS && kept === CALLS && !rejected.length ? [] : [`звонков ${CALLS}, принято ${created}, заявок ${kept}, отклонено ${rejected.length}`]),
  ];
  if (why.length) throw new Error(why.join('; '));
}, () => {});
