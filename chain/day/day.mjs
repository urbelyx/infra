// Полный рабочий день выдуманного предприятия на настоящих программах: ядро с базой и бот. MAX, СТЭК и люди поддельные.
// Каждый сценарий сверяет ожидаемое с фактическим, в конце — общая сверка по базе и отчёт. Запуск — run-day.sh.
import { writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { delivery, rows } from '../load/ledger.mjs';
import { between, delays, troubles } from '../load/measure.mjs';
import { startCrowdMax } from '../load/max-crowd.mjs';
import { startMeter } from '../load/meter.mjs';
import { main, need, startBot, startCore, step, up } from '../programs.mjs';
import { api, seed } from '../seed.mjs';
import { reconcile, startBook } from './book.mjs';
import { fillHistory, NOT_HISTORY } from './history.mjs';
import { startPhotoHost } from './photo-host.mjs';
import { readScene } from './reads.mjs';
import { reportText } from './report.mjs';
import { startCast } from './resident.mjs';
import { dangerScenes } from './scenes-danger.mjs';
import { massScenes } from './scenes-mass.mjs';
import { residentScenes } from './scenes-residents.mjs';
import { reviewScenes } from './scenes-review.mjs';
import { staffScenes } from './scenes-staff.mjs';
import { LIMIT_MS, stopwatch } from './speed.mjs';
import { PICTURE, staffActions } from './staff.mjs';
import { blindSpots } from './spoil.mjs';
import { buildTown } from './town.mjs';

const num = (k, d) => Number(process.env[k] ?? d);
const MODE = process.env.DAY_MODE ?? 'polling';
const PORT = num('DAY_PORT', 4600);
const size = { accident: num('DAY_ACCIDENT', 50), outage: num('DAY_OUTAGE', 50), backlog: num('DAY_BACKLOG', 1000), crash: num('DAY_CRASH', 50), downSec: num('DAY_DOWN_SEC', 20) };
const TOKEN = 'day-token';
const SECRET = 'day_secret_'.repeat(4);
const core = `http://127.0.0.1:${PORT}`;
const meter = startMeter({ port: PORT + 4, target: core });
const speed = stopwatch(api(meter.url));
const { call } = speed;
const databaseUrl = need('DATABASE_URL');
const closing = [() => meter.stop()];

const tasksOf = (org) => rows(databaseUrl, `select id, number, title, description, service_id, status from core.tasks where org_id = '${org}' and ${NOT_HISTORY}`);

/** Соседняя организация с теми же домами: прогон не должен её задеть. */
const footprint = (org) => rows(databaseUrl, `select (select count(*)::int from core.tasks where org_id = '${org}') as tasks,
  (select count(*)::int from audit.journal where org_id = '${org}') as journal, (select count(*)::int from channel.events where org_id = '${org}') as events`)[0];

async function day() {
  let coreProcess = startCore(PORT);
  await up(`${core}/health`);
  const base = { call, serverDir: `${need('CHAIN_SRC')}/server`, databaseUrl: need('APP_DATABASE_URL') };
  const stamp = Date.now().toString(36);
  const town = await buildTown({ ...base, name: 'Прогон рабочего дня (проверка)', prefix: `day${stamp}` });
  const history = num('DAY_HISTORY', 0);
  if (history) step(`история предприятия: ${await fillHistory({ databaseUrl, town, tasks: history })}`);
  const neighbour = await seed({ ...base, name: 'Соседняя организация (проверка)', prefix: `near${stamp}` });
  await call(neighbour.dispatcher.token, 'POST', '/tasks', { workTypeId: neighbour.wt.id, title: 'Чужая заявка', address: { text: 'ул. Мирная, 1' } });
  const before = footprint(neighbour.orgId);

  const photos = startPhotoHost({ port: PORT + 3, dir: need('PHOTOS_DIR'), pictures: { leak: PICTURE } });
  const webhook = MODE === 'webhook' ? { port: PORT + 2, url: `http://127.0.0.1:${PORT + 2}/webhook/max`, secret: SECRET } : null;
  const max = startCrowdMax({ port: PORT + 1, token: TOKEN, latencyMs: num('LOAD_MAX_LATENCY_MS', 100), rps: num('LOAD_MAX_RPS', 30), webhook });
  closing.push(() => max.stop(), () => photos.stop());
  await startBot({ max, maxPort: PORT + 1, maxToken: TOKEN, core: meter.url, coreKey: town.botKey, webhook, env: photos.env });

  const { cast, resident } = startCast({ max, token: TOKEN, photos });
  const book = startBook();
  const staff = staffActions({ core: meter.url, call, town });
  const restart = async (downSec) => {
    await sleep(3000);
    coreProcess.kill('SIGKILL');
    await sleep(downSec * 1000);
    coreProcess = startCore(PORT);
    await up(`${core}/health`);
    return { downSec };
  };
  const stage = { book, people: { resident }, staff, town, call, size, restart };
  const from = Date.now();
  step(`рабочий день начался, способ получения событий: ${MODE}`);
  await Promise.all([residentScenes(stage), staffScenes(stage), dangerScenes(stage), reviewScenes(stage)]);
  const mass = massScenes(stage);
  await Promise.all([mass.accident(), mass.outage()]);
  await mass.backlog();
  await mass.crash();
  // Поздние повторы и новости жителям: выданное, но не подтверждённое сообщение ядро выдаёт снова через 2 минуты.
  // Тем временем обходим все экраны: на пустой базе медленный запрос не виден, поэтому только поверх истории.
  await Promise.all([sleep(num('DAY_SETTLE_SEC', 130) * 1000), history && readScene(book, { core, databaseUrl, town, contractFile: `${need('CHAIN_SRC')}/server/contract/openapi.json` })]);

  const routes = new Map(rows(databaseUrl, `select object_id as id, details from audit.journal where org_id = '${town.orgId}' and action = 'tasks.created' and created_at > now() - interval '2 days'`).map((r) => [r.id, r.details]));
  const services = new Map((await call(town.admin, 'GET', '/services')).items.map((x) => [x.id, x.title]));
  const tasks = tasksOf(town.orgId);
  const data = { book, tasks, routes, sent: max.sent, cast, services };
  const found = reconcile(data);
  // Проверка самой сверки: нарочно портим копию итога, сверка обязана это заметить.
  const blind = blindSpots(reconcile, data);
  const after = footprint(neighbour.orgId);
  const outbox = rows(databaseUrl, `select count(*) filter (where sent_at is not null)::int as sent, count(*) filter (where failed_at is not null)::int as failed,
    count(*) filter (where sent_at is null and failed_at is null)::int as waiting from channel.outbox where org_id = '${town.orgId}' and created_at > now() - interval '2 days'`)[0];
  const события = delivery({ databaseUrl, orgId: town.orgId, max });
  const replies = [...cast].map((chat) => {
    const first = max.events.find((e) => e.chat === chat);
    const m = max.sent.find((x) => x.chat === chat);
    return between(first?.createdAt, m?.at);
  });
  const report = {
    способ: MODE, минут: Math.round((Date.now() - from) / 6000) / 10, жителей: cast.size, заявок: tasks.length, ожидалось: book.expected.length,
    сверка: found, сверкаНеЗаметила: blind, соседняяОрганизация: JSON.stringify(before) === JSON.stringify(after) ? 'не изменилась' : { before, after },
    историяЗаявок: history, долгиеОтветы: speed.slowest(), ответыЯдра: meter.report(), первыйОтветЖителю: delays(replies), события, очередьСообщений: outbox, фотоОтдано: photos.given, запросыБотаКMAX: max.calls, сценарии: book.scenes,
  };
  const bad = [
    ...book.scenes.filter((x) => !x.ok).map((x) => x.name),
    ...['lost', 'extra', 'wrongRoute', 'strangers', 'repeated'].filter((k) => found[k].length).map((k) => `${k}: ${found[k].length}`),
    ...troubles(события).map((x) => `события ${x}`), ...(blind.length ? [`сверка не замечает: ${blind.join(', ')}`] : []), ...(report.соседняяОрганизация === 'не изменилась' ? [] : ['задета соседняя организация']), ...(outbox.waiting ? [`не отправлено сообщений: ${outbox.waiting}`] : []),
    ...(report.ответыЯдра.ошибокЯдра ? [`ошибок ядра: ${report.ответыЯдра.ошибокЯдра}`] : []),
    ...report.долгиеОтветы.filter((x) => x.худший > LIMIT_MS).map((x) => `ядро отвечало дольше ${LIMIT_MS / 1000} с: ${x.запрос}, ${x.худший} мс`),
  ];
  report.итог = bad.length ? 'НЕ ПРОЙДЕН' : 'ПРОЙДЕН';
  if (process.env.DAY_REPORT) {
    writeFileSync(`${process.env.DAY_REPORT}.json`, JSON.stringify(report, null, 1));
    writeFileSync(`${process.env.DAY_REPORT}.md`, reportText(report));
  }
  process.stdout.write(`\n${reportText(report)}\n`);
  if (bad.length) throw new Error(`Рабочий день не пройден: ${bad.join('; ')}`);
}

await main(day, () => closing.forEach((f) => f()));
