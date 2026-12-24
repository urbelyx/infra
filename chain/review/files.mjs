// Общее для трёх частей проверки: переменные окружения и временный файл отчёта.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const need = (key, why = 'без неё проверка невозможна') => process.env[key] || (() => { throw new Error(`Не задано ${key}: ${why}`); })();

/** Запустить тесты и вернуть написанный ими отчёт. Отчёта нет — тесты даже не начались. */
export function takeReport(run) {
  const dir = mkdtempSync(join(tmpdir(), 'review-'));
  const out = join(dir, 'report.json');
  try {
    run(out);
    if (!existsSync(out)) throw new Error('Тесты не запустились: отчёта нет, причина выше');
    return readFileSync(out, 'utf8');
  } finally {
    rmSync(dir, { recursive: true });
  }
}
