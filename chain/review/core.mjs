// Сценарии ревью в ядре: тесты server на настоящей базе. Без DATABASE_URL они пропускаются, поэтому сразу отказ.
import { need } from './files.mjs';
import { SCENARIOS } from './scenarios.mjs';
import { playVitest } from './vitest.mjs';

export const scenarios = SCENARIOS;

export function play() {
  need('DATABASE_URL', 'тесты ядра были бы пропущены');
  return playVitest('server', scenarios, ['--no-file-parallelism']);
}
