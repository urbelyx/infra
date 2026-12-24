// Прошлое предприятия: закрытые заявки за два года в той же выдуманной организации. На пустой базе медленный запрос не виден.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const FILES = ['./history.sql', './history-accounts.sql'].map((f) => fileURLToPath(new URL(f, import.meta.url)));

/** Заявки из истории узнаются по внешнему номеру: в сверку дня они не входят. */
export const NOT_HISTORY = "coalesce(source_external_id, '') not like 'history-%'";

export function fillHistory({ databaseUrl, town, tasks }) {
  const { area, dispatcher, staff } = town;
  const vars = { org: town.orgId, n: tasks, area: area.id, dispatcher: dispatcher.id, chief: staff.chief.id, worker: staff.worker.id, worker2: staff.worker2.id };
  const run = (file) => execFileSync('psql', [databaseUrl, '-XqAt', ...Object.entries(vars).flatMap(([k, v]) => ['-v', `${k}=${v}`]), '-f', file], { encoding: 'utf8' }).trim();
  return FILES.map(run).join(', ');
}
