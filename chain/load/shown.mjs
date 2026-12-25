// Сколько проходит от появления аварийного сигнала в ядре до того, как открытая панель покажет его строкой и числом и запустит звук.
// «Запустила звук» — браузер воспроизвёл не тишину. Слышал ли его человек, отсюда не узнать: колонки и громкость проверяют на месте.
// Сигналы появляются в случайные моменты: панель обновляется по часам, и ровный промежуток показал бы не задержку, а совпадение часов.
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { main, need, startCore, step, up } from '../programs.mjs';
import { openScreen, startWeb } from '../screen.mjs';
import { api, seed } from '../seed.mjs';
import { between, delays, soundsFor } from './measure.mjs';

const num = (k, d) => Number(process.env[k] ?? d);
const PORT = num('LOAD_PORT', 4950);
const N = num('SHOWN_N', 40);
const STREET = 'Тревожная';
/** Нарочная порча, чтобы проверить сам замер: «звука-нет» или «звук-через-раз» — браузер не даёт панели звук. */
const SPOIL = process.env.MEASURE_SPOIL ?? '';
const core = `http://127.0.0.1:${PORT}`;
const closing = [];

/** В странице: когда улица с домом появилась на экране, как менялось число у раздела, какие сигналы пришли из ядра и когда зазвучал звук. */
const watch = `(() => {
  const g = globalThis; g.seen = {}; g.badge = []; g.answers = []; g.sounds = [];
  const look = () => {
    for (const m of (document.body?.innerText ?? '').matchAll(/${STREET}, (\\d+)/g)) g.seen[m[1]] ??= Date.now();
    const n = Number(document.querySelector('a[href="#/signals"] em')?.textContent ?? 0);
    if ((g.badge.at(-1)?.n ?? 0) !== n) g.badge.push({ n, at: Date.now() });
  };
  new MutationObserver(look).observe(document, { subtree: true, childList: true, characterData: true });
  const ask = g.fetch;
  g.fetch = async (...a) => {
    const r = await ask(...a);
    const url = new URL(a[0]?.url ?? a[0], location.href);
    if (r.ok && url.pathname.endsWith('/signals') && url.searchParams.get('scope') === 'mine') {
      const { items } = await r.clone().json();
      const fire = items.filter((s) => s.kind === 'emergency');
      g.answers.push({ at: Date.now(), open: items.filter((s) => s.state === 'open').length, ids: fire.flatMap((s) => /${STREET}, (\\d+)/.exec(JSON.stringify(s))?.[1] ?? []) });
    }
    return r;
  };
  const spoil = '${SPOIL}';
  if (spoil) {
    const state = Object.getOwnPropertyDescriptor(BaseAudioContext.prototype, 'state').get;
    let asked = 0;
    Object.defineProperty(AudioContext.prototype, 'state', { get() { return spoil === 'звука-нет' || ++asked % 2 ? 'suspended' : state.call(this); } });
  }
  // Всё, что идёт в колонки, слушаем: запущенный генератор ещё не звук, если громкость ноль или браузер звук не дал.
  const ears = new WeakMap();
  const join = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (to, ...rest) {
    if (to instanceof AudioDestinationNode) {
      const ear = ears.get(this.context) ?? this.context.createAnalyser();
      ears.set(this.context, ear);
      join.call(this, ear);
    }
    return join.call(this, to, ...rest);
  };
  const start = OscillatorNode.prototype.start;
  OscillatorNode.prototype.start = function (...a) {
    const s = { at: Date.now(), loud: false };
    g.sounds.push(s);
    const wave = new Float32Array(2048);
    const id = setInterval(() => { const ear = ears.get(this.context); if (!ear) return; ear.getFloatTimeDomainData(wave); if (wave.some((x) => Math.abs(x) > 0.01)) s.loud = true; }, 20);
    setTimeout(() => clearInterval(id), 600);
    return start.apply(this, a);
  };
})()`;

const what = (page) => page.evaluate('({ seen, badge, answers, sounds })');

async function shown() {
  startCore(PORT);
  await up(`${core}/health`);
  const call = api(core);
  const s = await seed({ call, serverDir: `${need('CHAIN_SRC')}/server`, databaseUrl: need('APP_DATABASE_URL') });
  const web = await startWeb(PORT + 1, core);
  const open = async () => { const x = await openScreen(web, s.dispatcher.login, watch); closing.push(() => void x.close()); return x.page; };
  const list = await open();
  await list.getByTitle('Сигналы', { exact: true }).click();
  await list.getByRole('heading', { name: 'Сигналы' }).waitFor();
  await sleep(3700);
  const other = await open(); // тот же диспетчер работает в другом разделе: видит только число и слышит звук
  await other.getByTitle('Заявки', { exact: true }).click();
  await sleep(12_000);
  const made = [];
  for (let i = 1; i <= N; i++) {
    made.push({ house: String(i), at: Date.now() });
    await call(s.dispatcher.token, 'POST', '/tasks', { workTypeId: s.wt.id, serviceId: s.area.id, title: 'Течь', description: 'Пахнет газом', address: { text: `ул. ${STREET}, ${i}` } });
    await sleep(3000 + Math.random() * 9000);
  }
  await sleep(25_000);
  const { Client } = createRequire(`${need('CHAIN_SRC')}/server/package.json`)('pg');
  const db = new Client({ connectionString: need('DATABASE_URL') });
  await db.connect();
  const { rows } = await db.query(`select substring(t.address->>'text' from '${STREET}, (\\d+)') as house, extract(epoch from s.opened_at)::float8 * 1000 as at
    from core.signals s join core.tasks t on t.id = s.task_id where s.kind = 'emergency' order by s.opened_at`);
  await db.end();
  // Время сигнала в базе — начало обхода, который его завёл: сам сигнал виден чуть позже, и задержка панели выходит не меньше настоящей.
  const inCore = new Map();
  for (const r of rows) if (!inCore.has(r.house)) inCore.set(r.house, r.at);

  const [here, there] = [await what(list), await what(other)];
  const ids = made.map((m) => m.house);
  const [soundHere, soundThere] = [here, there].map((x) => soundsFor(ids, x.answers, x.sounds));
  /** Число у раздела — верное, когда совпало с числом открытых в ответе, где этот сигнал появился. */
  const badgeAt = (house) => {
    const a = there.answers.find((x) => x.ids.includes(house));
    return a ? there.badge.find((b) => b.at >= a.at - 5 && b.n === a.open)?.at ?? null : null;
  };
  const list_ = made.map(({ house, at }) => {
    const born = inCore.get(house) ?? null;
    return {
      дом: house, отЗаявки: between(at, here.seen[house]), строка: between(born, here.seen[house]), число: between(born, badgeAt(house)),
      звук: between(born, soundThere.get(house).звук), звукНаЭкранеСигналов: between(born, soundHere.get(house).звук), одинЗвукНа: soundThere.get(house).вместе,
    };
  });
  const of = (k) => delays(list_.map((r) => r[k]));
  const report = {
    сигналов: N, отЗаявкиДоСтроки: of('отЗаявки'), отСигналаДоСтрокиВСписке: of('строка'), отСигналаДоЧислаВМеню: of('число'),
    отСигналаДоЗапускаЗвука: of('звук'), тоЖеНаЭкранеСигналов: of('звукНаЭкранеСигналов'), сигналовСОбщимЗвуком: list_.filter((r) => r.одинЗвукНа > 1).length,
  };
  process.stdout.write(`${JSON.stringify(report, null, 1)}\n`);
  if (process.env.SHOWN_REPORT) writeFileSync(`${process.env.SHOWN_REPORT}.json`, JSON.stringify({ report, list: list_ }, null, 1));
  const bad = Object.entries(report).filter(([, v]) => v.нет).map(([k, v]) => `${k}: не было ${v.нет} из ${v.всего}`);
  if (bad.length) throw new Error(bad.join('; '));
  step('каждый сигнал показан и озвучен: пройдено');
}

await main(shown, () => closing.forEach((f) => f()));
