// Сверка списка сценариев с итогом тестов. Пропущенный, упавший или исчезнувший тест — провал.

/** tests — [{ file, name, status }] из отчёта vitest. Возвращает список словами: что не так. Пусто — всё на месте. */
export function judge(scenarios, tests) {
  const wrong = [];
  for (const s of scenarios) {
    const found = tests.filter((t) => (s.tag ? t.name.includes(s.tag) : t.file === s.file && t.name.includes(s.title)));
    const bad = found.filter((t) => t.status !== 'passed');
    if (!found.length) wrong.push(`${s.id} ${s.what}: теста нет (${s.tag ?? `${s.file}, «${s.title}»`})`);
    else if (found.length < s.min) wrong.push(`${s.id} ${s.what}: случаев ${found.length}, нужно ${s.min}`);
    for (const t of bad) wrong.push(`${s.id} ${s.what}: ${t.status === 'failed' ? 'не прошёл' : 'пропущен'} — ${t.name}`);
  }
  const ids = scenarios.map((s) => s.id);
  for (const id of new Set(ids.filter((x, i) => ids.indexOf(x) !== i))) wrong.push(`${id}: номер в списке дважды`);
  // В файлах ревью пропусков быть не может вовсе: пропущенный сосед обычно значит, что нет базы.
  for (const t of tests) {
    if (t.status !== 'passed' && !wrong.some((w) => w.endsWith(t.name))) wrong.push(`${t.file}: ${t.status === 'failed' ? 'не прошёл' : 'пропущен'} — ${t.name}`);
  }
  return wrong;
}

/** Портим готовый итог и смотрим, заметит ли сверка. Возвращает поломки, которых она не увидела. */
export function blindSpots() {
  const list = [{ id: 'а', what: 'по названию', file: 'f', title: 'сигнал', min: 2 }, { id: 'б', what: 'по метке', tag: '[б]', min: 1 }];
  const good = [{ file: 'f', name: 'сигнал 1', status: 'passed' }, { file: 'f', name: 'сигнал 2', status: 'passed' }, { file: 'g', name: '[б] отмена', status: 'passed' }];
  const spoilt = {
    'тест исчез': good.slice(0, 2),
    'случаев меньше': good.slice(1),
    'тест пропущен': good.with(2, { ...good[2], status: 'skipped' }),
    'тест не прошёл': good.with(0, { ...good[0], status: 'failed' }),
    'пропущен сосед': [...good, { file: 'f', name: 'другой', status: 'pending' }],
    'тест в другом файле': good.with(0, { ...good[0], file: 'h' }),
  };
  return [...(judge(list, good).length ? ['ругается на исправное'] : []), ...Object.entries(spoilt).filter(([, t]) => !judge(list, t).length).map(([k]) => k)];
}
