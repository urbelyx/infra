// Сценарии ревью в приложении: тесты android без телефона (запросы к ядру, очередь без сети, экраны через Robolectric).
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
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

export function play() {
  const android = join(need('CHAIN_SRC'), 'android', 'android');
  if (!process.env.ANDROID_HOME && !process.env.ANDROID_SDK_ROOT && !existsSync(join(android, 'local.properties'))) {
    throw new Error('Нужен Android SDK (ANDROID_HOME): тесты приложения были бы пропущены');
  }
  const modules = Map.groupBy(new Set(scenarios.map((s) => s.file)), (f) => f.slice(0, f.lastIndexOf('/')));
  const results = (m) => join(android, m, 'build/test-results/testDebugUnitTest');
  for (const m of modules.keys()) rmSync(results(m), { recursive: true, force: true });
  const args = [...modules].flatMap(([m, files]) => [`:${m.replaceAll('/', ':')}:testDebugUnitTest`, ...files.flatMap((f) => ['--tests', `*.${f.split('/').at(-1)}`])]);
  const run = spawnSync('./gradlew', ['--no-daemon', '--no-build-cache', '--continue', '--console=plain', ...args], { cwd: android, stdio: 'inherit' });
  const tests = [...modules.keys()].flatMap((m) => (existsSync(results(m)) ? readdirSync(results(m)) : [])
    .filter((f) => f.endsWith('.xml')).flatMap((f) => readCases(readFileSync(join(results(m), f), 'utf8'), m)));
  return { code: run.status, tests };
}
