#!/usr/bin/env node
// Нарочная порча замеров: звука нет, памятки нет, сообщение пропало, пришло дважды. Подсчёт обязан это показать.
// Идёт перед выпуском первым: если измеритель не видит пропажи, остальным числам верить нельзя.
import assert from 'node:assert/strict';
import { between, compareIds, DANGERS, delays, isMemo, isOutageMemo, isSaved, soundsFor, spread, troubles } from './measure.mjs';

const GAS = 'Если пахнет газом: не включайте свет, выйдите из помещения и позвоните 104 или 112. Не ждите ответа бота.';
const CASES = {
  'звука не было: пропажа, а не отрицательная задержка': () => {
    const got = soundsFor(['1'], [{ at: 1000, ids: ['1'] }], []);
    assert.equal(between(500, got.get('1').звук), null);
    assert.deepEqual(delays([between(500, got.get('1').звук)]), { mean: null, median: null, p95: null, max: null, нет: 1, всего: 1 });
  },
  'панель запустила звук без громкости: это не звук': () =>
    assert.equal(soundsFor(['1'], [{ at: 1000, ids: ['1'] }], [{ at: 1005, loud: false }]).get('1').звук, null),
  'два сигнала в разных ответах, звук один: второй без звука': () => {
    const got = soundsFor(['1', '2'], [{ at: 1000, ids: ['1'] }, { at: 11_000, ids: ['1', '2'] }], [{ at: 1005 }, { at: 1185 }]);
    assert.deepEqual([got.get('1').звук, got.get('2').звук], [1005, null]);
  },
  'первый сигнал без звука, второй со звуком: чужой звук первому не засчитан': () => {
    const got = soundsFor(['1', '2'], [{ at: 1000, ids: ['1'] }, { at: 11_000, ids: ['1', '2'] }], [{ at: 11_005 }]);
    assert.deepEqual([got.get('1').звук, got.get('2').звук], [null, 11_005]);
  },
  'два сигнала в одном ответе: один звук на двоих, и это видно': () => {
    const got = soundsFor(['1', '2'], [{ at: 1000, ids: ['1', '2'] }], [{ at: 1005 }]);
    assert.deepEqual([got.get('1'), got.get('2')], [{ ответ: 1000, звук: 1005, вместе: 2 }, { ответ: 1000, звук: 1005, вместе: 2 }]);
  },
  'сигнал в панель не пришёл': () => assert.deepEqual(soundsFor(['1'], [{ at: 1000, ids: [] }], [{ at: 1005 }]).get('1'), { ответ: null, звук: null, вместе: 0 }),
  'отрицательная или нечисловая задержка: замер неверен': () => {
    for (const bad of [-1000, NaN, undefined]) assert.throws(() => spread([1000, bad]), /Замер неверен/);
    assert.throws(() => between(NaN, 1), /Замер неверен/);
  },
  'сообщение пропало': () => assert.deepEqual(troubles(compareIds(['a', 'b'], ['a'])), ['не дошли: 1 (b)']),
  'сообщение дошло дважды': () => assert.deepEqual(troubles(compareIds(['a', 'b'], ['a', 'b', 'b'])), ['дошли дважды: 1 (b)']),
  'одно пропало, одно лишнее: количество верное, а сверка не сошлась': () =>
    assert.deepEqual(troubles(compareIds(['a', 'b'], ['a', 'c'])), ['не дошли: 1 (b)', 'никто не отправлял: 1 (c)']),
  'всё дошло': () => assert.deepEqual(troubles(compareIds(['a', 'b'], ['b', 'a'])), []),
  'первое сообщение бота не считается памяткой, если это не она': () => {
    for (const text of ['Принято', 'Поняла вас. Уточните, где это?', 'Заявка №112 зарегистрирована.', 'Заявка №50112 зарегистрирована. Не ждите ответа бота.', 'Программа сейчас не отвечает']) assert.equal(isMemo(text), false, text);
    assert.equal(isMemo(GAS, DANGERS[0]), true);
  },
  'памятка об отказе ядра и памятка об опасности не путаются': () => {
    const outage = 'Программа сейчас не отвечает, ваше сообщение пока никто не прочитал.\nЕсли пахнет газом, не ждите: 112, газ 104.';
    assert.deepEqual([isOutageMemo(outage), isMemo(outage), isOutageMemo(GAS), isOutageMemo('Программа сейчас не отвечает')], [true, false, false, false]);
  },
  'ложное «Принято» на кнопку заметно, честный ответ — нет': () =>
    assert.deepEqual(['Принято', 'Получено', 'Пока не сохранено, повторим сами', null].map(isSaved), [true, true, false, false]),
  'памятка о другой опасности не засчитана': () => assert.equal(isMemo(GAS, DANGERS[4]), false),
};

const blind = Object.entries(CASES).flatMap(([name, play]) => { try { play(); return []; } catch (e) { return [`${name}: ${e.message}`]; } });
if (blind.length) {
  process.stderr.write(`Измеритель не замечает: ${blind.join('\n')}\n`);
  process.exit(1);
}
process.stdout.write(`Измеритель заметил все ${Object.keys(CASES).length} случаев\n`);
