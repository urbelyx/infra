// Звонки СТЭК перестали поступать, а агент работает: что и через сколько увидит диспетчер, и доедут ли звонки потом.
// Агент, ядро с базой и панель настоящие, СТЭК поддельная. Время ускорено: каждую «минуту» отметки в базе становятся на минуту старше.
// Запуск — run-stek.sh.
import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { rows } from '../load/ledger.mjs';
import { main, need, startCore, step, up } from '../programs.mjs';
import { openScreen, startWeb } from '../screen.mjs';
import { api, seed } from '../seed.mjs';
import { startAgent } from './agent.mjs';
import { startRoad, startStek } from './fake.mjs';
import { SCENES } from './scenes.mjs';

const SRC = need('CHAIN_SRC');
const PORT = Number(process.env.STEK_PORT ?? 5600);
const databaseUrl = need('DATABASE_URL');
const core = `http://127.0.0.1:${PORT}`;
const call = api(core);
const road = startRoad({ port: PORT + 2, target: core });
/** Столько «минут» длится поломка и столько агенту даётся потом, чтобы всё догнать. Посреди поломки оператор правит прежний звонок. */
const BROKEN_MIN = 60;
const CORRECTED = 'Дописано оператором';
const REPAIRED_MIN = 10;

const sql = (text) => execFileSync('psql', [databaseUrl, '-qXc', text]);

/** Панель глазами диспетчера: один раз вошёл и держит список заявок открытым. */
async function openPanel(web, login) {
  const { page, close } = await openScreen(web, login);
  await page.getByText('Обновлено').waitFor();
  return {
    close,
    /** Строка о СТЭК над списком заявок. */
    async line() {
      await page.reload();
      await page.getByText('Обновлено').waitFor();
      return page.locator('.stek').first().innerText();
    },
  };
}

async function play(scene, i, s, panel) {
  // Каждый случай начинается с чистого листа: ядро этого агента ещё не знает, звонки новые.
  sql(`delete from integration.stream_state where org_id = '${s.orgId}'; delete from integration.connectors where org_id = '${s.orgId}'`);
  const stek = startStek((i + 1) * 10_000);
  const agent = await startAgent({ src: SRC, coreUrl: road.url, key: s.agentKey, stek });
  const world = { stek, agent, road, alive: true };
  const missing = () => {
    const got = new Set(rows(databaseUrl, `select external_id as id from integration.calls where org_id = '${s.orgId}'`).map((r) => r.id));
    return stek.ids.filter((id) => !got.has(id));
  };
  const corrected = () => rows(databaseUrl, `select 1 as ok from core.tasks where source_external_id = 'accounting:${stek.ids[0]}' and description like '%${CORRECTED}%'`).length > 0;
  const stale = async () => (await call(s.dispatcher.token, 'GET', '/integration/status')).items.some((x) => x.stale);
  const minute = async () => {
    sql(`update integration.stream_state set last_read_at = last_read_at - interval '1 minute' where org_id = '${s.orgId}';
      update integration.connectors set last_heartbeat_at = last_heartbeat_at - interval '1 minute' where org_id = '${s.orgId}'`);
    if (world.alive) await agent.minute();
  };

  stek.call();
  await minute();
  if (missing().length || await stale()) throw new Error(`${scene.name}: звонки не идут ещё до поломки`);
  scene.breaks(world);
  let seenAt = null;
  for (let m = 1; m <= BROKEN_MIN; m++) {
    if (m % 5 === 1) stek.call(scene.row);
    if (m === BROKEN_MIN / 2) stek.correct(CORRECTED);
    await minute();
    if (seenAt === null && await stale()) seenAt = m;
  }
  const waiting = missing().length;
  const line = await panel.line();
  stek.heal(); road.heal(); world.alive = true;
  for (let m = 1; m <= REPAIRED_MIN; m++) await minute();
  const lost = missing().length;
  const after = await panel.line();
  rmSync(agent.dir, { recursive: true, force: true });
  const why = [...scene.judge({ seenAt, waiting, lost, line, after }), ...(corrected() ? [] : ['исправление звонка не дошло'])];
  return { случай: scene.name, звонков: stek.ids.length, заЧасНеДошло: waiting, увиделЧерезМинут: seenAt, панель: line, потеряно: lost, исправлениеДошло: corrected(), панельПосле: after, почему: why };
}

async function all() {
  startCore(PORT);
  await up(`${core}/health`);
  const web = await startWeb(PORT + 1, core);
  const s = await seed({ call, serverDir: `${SRC}/server`, databaseUrl: need('APP_DATABASE_URL'), name: 'Проверка СТЭК', prefix: 'stek' });
  const panel = await openPanel(web, s.dispatcher.login);
  const report = [];
  try {
    for (const [i, scene] of SCENES.entries()) {
      const r = await play(scene, i, s, panel);
      report.push(r);
      step(`${r.почему.length ? 'НЕ ПРОШЛО' : 'ок'}: ${r.случай}
   панель: «${r.панель}», ${r.увиделЧерезМинут === null ? 'поломку не показала' : `показала поломку через ${r.увиделЧерезМинут} мин`}; за час не дошло ${r.заЧасНеДошло} из ${r.звонков}; после починки потеряно ${r.потеряно}, «${r.панельПосле}»${r.почему.map((p) => `\n   ${p}`).join('')}`);
    }
  } finally { await panel.close(); }
  if (process.env.STEK_REPORT) writeFileSync(`${process.env.STEK_REPORT}.json`, JSON.stringify(report, null, 1));
  const bad = report.filter((r) => r.почему.length);
  if (bad.length) throw new Error(`Не прошло: ${bad.map((r) => r.случай).join('; ')}`);
  process.stdout.write('Звонки СТЭК: пройдено\n');
}

await main(all, () => road.stop());
