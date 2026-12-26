// Подсчёт итогов замера. Правило одно: чего не было, то не «ноль» и не «минус», а пропажа, и о ней сказано отдельно.
// Сами эти правила проверяет measure-check.mjs: ему дают заведомо плохие случаи, и он обязан их заметить.

/** Сколько прошло от одного момента до другого, мс. Хотя бы одного не было — null: вычитать не из чего. */
export function between(from, to) {
  if (from === null || from === undefined || to === null || to === undefined) return null;
  if (!Number.isFinite(from) || !Number.isFinite(to)) throw new Error(`Замер неверен: момент времени не число (${from}, ${to})`);
  return to - from;
}

const seconds = (ms) => (ms === null ? null : Math.round(ms / 100) / 10);

/** Среднее, половина, 95 из 100 и худшее, в секундах. null — «не случилось»; отрицательное или не число — ошибка самого замера. */
export function spread(values) {
  const wrong = values.find((v) => v !== null && !(Number.isFinite(v) && v >= 0));
  if (wrong !== undefined || values.includes(undefined)) throw new Error(`Замер неверен: задержка ${wrong} мс`);
  const a = values.filter((v) => v !== null).sort((x, y) => x - y);
  const at = (p) => (a.length ? a[Math.floor((a.length - 1) * p)] : null);
  return { mean: seconds(a.length ? a.reduce((n, v) => n + v, 0) / a.length : null), median: seconds(at(0.5)), p95: seconds(at(0.95)), max: seconds(at(1)) };
}

/** То же и сколько раз не случилось совсем. */
export const delays = (values) => ({ ...spread(values), нет: values.filter((v) => v === null).length, всего: values.length });

const twice = (ids) => [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];

/** Сверка по номерам, а не по количеству: одна пропажа и одно лишнее вместе дают верное число. */
export function compareIds(sent, got) {
  const [s, g] = [new Set(sent), new Set(got)];
  return { отправлено: s.size, дошло: [...s].filter((id) => g.has(id)).length, пропали: [...s].filter((id) => !g.has(id)), дважды: twice(got), лишние: [...g].filter((id) => !s.has(id)) };
}

/** Что не так в сверке, словами; пустой список — всё сошлось. */
export const troubles = ({ пропали, дважды, лишние }) => [['не дошли', пропали], ['дошли дважды', дважды], ['никто не отправлял', лишние]]
  .filter(([, ids]) => ids.length).map(([what, ids]) => `${what}: ${ids.length} (${ids.slice(0, 5).join(', ')})`);

/** Опасности, о которых пишут выдуманные жители, и по каким словам узнать памятку именно о ней. */
export const DANGERS = [
  { say: 'Пахнет газом', memo: /пахнет газом[^]*104/ },
  { say: 'Искрит щиток, пахнет горелым', memo: /(искрение|пожар)[^]*112/ },
  { say: 'Хлещет кипяток из трубы', memo: /прорыв горячей воды[^]*112/ },
  { say: 'В подъезде дым', memo: /задымление[^]*112/ },
  { say: 'Человек застрял в лифте', memo: /застрял в лифте[^]*112/ },
];

/** Памятка — это совет с телефоном спасателей и просьбой не ждать бота, а не любое первое сообщение и не номер заявки, где встретилось «112». */
export const isMemo = (text, danger = null) => /(?<!\d)(112|10[34])(?!\d)/.test(text) && /Не ждите ответа бота/.test(text) && (!danger || danger.memo.test(text));

/** Памятка на случай, когда молчит само ядро: её шлёт бот, она одна о любой беде, с телефоном спасателей. Разбором обращения не считается. */
export const isOutageMemo = (text) => /^Программа сейчас не отвечает/.test(text) && /(?<!\d)112(?!\d)/.test(text);

/** Пока обращение не записано, сказать жителю «Получено» или «Принято» — неправда. */
export const isSaved = (toast) => /получено|принято/i.test(toast ?? '');

/** Панель играет звук из двух нот подряд: начала ближе полсекунды — один звук. */
function beeps(starts) {
  const all = [];
  for (const s of starts.toSorted((x, y) => x.at - y.at)) {
    const last = all.at(-1);
    if (last && s.at - last.at < 500) last.loud ||= s.loud;
    else all.push({ ...s });
  }
  return all;
}

/**
 * Какой звук к какому сигналу. answers — ответы ядра, которые получила панель: { at, ids }; sounds — { at, loud }.
 * Звук засчитан сигналу, только если панель запустила его после ответа, где этот сигнал появился впервые, и до следующего ответа.
 * Два сигнала в одном ответе законно делят один звук (вместе: 2). Два сигнала в разных ответах — нет: у второго звука не было.
 */
export function soundsFor(ids, answers, sounds) {
  const played = beeps(sounds.filter((s) => s.loud !== false));
  const list = answers.toSorted((x, y) => x.at - y.at);
  const first = new Map(ids.map((id) => [id, list.findIndex((a) => a.ids.includes(id))]));
  return new Map(ids.map((id) => {
    const k = first.get(id);
    if (k < 0) return [id, { ответ: null, звук: null, вместе: 0 }];
    const sound = played.find((s) => s.at >= list[k].at && s.at < (list[k + 1]?.at ?? Infinity));
    return [id, { ответ: list[k].at, звук: sound?.at ?? null, вместе: ids.filter((x) => first.get(x) === k).length }];
  }));
}
