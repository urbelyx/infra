// Сценарии ревью в приложении: тесты android без телефона (запросы к ядру, очередь без сети, экраны через Robolectric).
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { need } from './files.mjs';
import { APP } from './scenarios-ui.mjs';

export const scenarios = APP;

/** Отчёт JUnit: <testcase name classname/> или с <failure>, <error>, <skipped> внутри. */
export function readCases(xml, module) {
  return [...xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)].map(([, attrs, body = '']) => {
    const of = (k) => new RegExp(`\\b${k}="([^"]*)"`).exec(attrs)?.[1] ?? '';
    return { file: `${module}/${of('classname').split('.').at(-1)}`, name: of('name'), status: /<(?:failure|error)\b/.test(body) ? 'failed' : /<skipped\b/.test(body) ? 'skipped' : 'passed' };
  });
}

const MIRROR = fileURLToPath(new URL('./mirror.gradle', import.meta.url));
/** Хранилище библиотек отказало или не ответило: к приложению это не относится, можно попробовать ещё раз. */
const NOT_DOWNLOADED = /Could not (?:resolve|GET|HEAD|download)|Too Many Requests|Read timed out/;

/** Причины провала сборки её же словами: без них в отчёте видно только «теста нет». */
export const reasons = (output) => [...output.matchAll(/\* What went wrong:\n([\s\S]*?)\n\n\* Try:/g)].map((m) => m[1].split('\n').slice(0, 14).join('\n'));

export async function play() {
  const android = join(need('CHAIN_SRC'), 'android', 'android');
  if (!process.env.ANDROID_HOME && !process.env.ANDROID_SDK_ROOT && !existsSync(join(android, 'local.properties'))) {
    throw new Error('Нужен Android SDK (ANDROID_HOME): тесты приложения были бы пропущены');
  }
  const modules = Map.groupBy(new Set(scenarios.map((s) => s.file)), (f) => f.slice(0, f.lastIndexOf('/')));
  const results = (m) => join(android, m, 'build/test-results/testDebugUnitTest');
  for (const m of modules.keys()) rmSync(results(m), { recursive: true, force: true });
  const args = [...modules].flatMap(([m, files]) => [`:${m.replaceAll('/', ':')}:testDebugUnitTest`, ...files.flatMap((f) => ['--tests', `*.${f.split('/').at(-1)}`])]);
  const gradle = () => {
    const r = spawnSync('./gradlew', ['--no-daemon', '--no-build-cache', '--continue', '--console=plain', '-I', MIRROR, ...args], { cwd: android, encoding: 'utf8', maxBuffer: 1 << 28 });
    const output = `${r.stdout ?? ''}${r.stderr ?? ''}${r.error?.message ?? ''}`;
    process.stdout.write(output);
    return { code: r.status, output };
  };
  let run = gradle();
  for (let left = 2; left > 0 && run.code !== 0 && NOT_DOWNLOADED.test(run.output); left--) {
    process.stdout.write('\nБиблиотеки для тестов не скачались, повтор через полминуты\n');
    await sleep(30_000);
    run = gradle();
  }
  const tests = [...modules.keys()].flatMap((m) => (existsSync(results(m)) ? readdirSync(results(m)) : [])
    .filter((f) => f.endsWith('.xml')).flatMap((f) => readCases(readFileSync(join(results(m), f), 'utf8'), m)));
  return { code: run.code, tests, why: reasons(run.output) };
}
