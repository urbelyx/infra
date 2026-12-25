// Совместная проверка, часть вторая: работа и отчёт отключённого сотрудника, авария до слова человека (решения владельца 23.12).
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { need, step } from './programs.mjs';

export function reportChecks({ call, core, check, status }) {
  // Решение владельца 23.12: отключение сотрудника не закрывает и не теряет его работу.
  async function disabledWorker(s) {
    const w = await s.person('Проверка Уволенный', 'gone', ['worker'], 'worker');
    const make = async (n) => {
      const t = await call(s.dispatcher.token, 'POST', '/tasks', { workTypeId: s.wt.id, serviceId: s.area.id, title: 'Течь', address: { text: `ул. Другая, ${n}` } });
      await call(s.dispatcher.token, 'POST', `/tasks/${t.id}/assign`, { assigneeId: w.id });
      return t;
    };
    const t = await make(41);
    await call(w.token, 'POST', `/tasks/${t.id}/start`, {});
    await call(w.token, 'POST', `/tasks/${t.id}/notes`, { text: 'Перекрыл воду' });
    const active = (on) => call(s.admin, 'PATCH', `/people/${w.id}`, { active: on, reason: 'Проверка' });
    const open = async () => (await call(s.dispatcher.token, 'GET', '/signals?scope=all')).items.filter((x) => x.taskId === t.id && x.kind === 'needs_manual');
    const until = async (n) => { let r; for (let i = 0; i < 40; i++) { r = await open(); if (r.length === n) break; await new Promise((x) => setTimeout(x, 500)); } return r.length; };
    const history = async () => JSON.stringify((await call(s.chief.token, 'GET', `/tasks/${t.id}/history`)).items.map((x) => x.action ?? x.type));
    const was = await history();
    await active(false);
    check('67: диспетчер узнал о заявке отключённого', (await until(1)) === 1);
    const now = await call(s.chief.token, 'GET', `/tasks/${t.id}`);
    check('67: начатая заявка не закрыта и осталась за ним', now.status === 'in_progress' && now.assigneeId === w.id, now.status);
    check('67: запись о работе и история на месте', (await call(s.chief.token, 'GET', `/tasks/${t.id}/notes`)).items.length === 1 && (await history()).includes(was.slice(1, -1)));
    await active(true);
    check('67: включили снова — сигнал закрыт', (await until(0)) === 0);
    await new Promise((x) => setTimeout(x, 7000));
    check('67: второго сигнала нет', (await open()).length === 0);
    await active(false);
    await until(1);
    await new Promise((x) => setTimeout(x, 7000));
    check('67: снова отключили — ровно один сигнал', (await open()).length === 1);
    await call(s.dispatcher.token, 'POST', `/tasks/${t.id}/assign`, { assigneeId: s.worker.id });
    check('67: назначили другого — сигнал закрыт, запись прежнего сохранилась', (await until(0)) === 0 && (await call(s.chief.token, 'GET', `/tasks/${t.id}/notes`)).items.length === 1);
  }

  // Решение владельца 23.12: отчёт и «Выполнено» аварийный сигнал не снимают, это делает человек отдельным действием.
  // Работа сделана, сигнал ждёт; «Авария устранена» нажимаем уже в панели (panelButtons).
  async function emergencyHolds(s) {
    const t = await call(s.dispatcher.token, 'POST', '/tasks', { workTypeId: s.wt.id, serviceId: s.area.id, title: 'Течь', description: 'Пахнет газом', address: { text: 'ул. Другая, 51' } });
    const signal = async () => (await call(s.dispatcher.token, 'GET', '/signals?scope=all')).items.find((x) => x.taskId === t.id && x.kind === 'emergency');
    await call(s.dispatcher.token, 'POST', `/tasks/${t.id}/assign`, { assigneeId: s.worker.id });
    await call(s.worker.token, 'POST', `/tasks/${t.id}/start`, {});
    await call(s.worker.token, 'POST', `/tasks/${t.id}/complete`, { note: 'Кран заменил' });
    await new Promise((r) => setTimeout(r, 7000));
    check('58: работа выполнена, а сигнал о газе действует', !!(await signal()));
    const early = await call(s.chief.token, 'POST', `/tasks/${t.id}/confirm`, {}).then(() => null, (e) => e);
    check('58: принять работу при действующей аварии нельзя', early?.status === 409 && /emergency_active/.test(early.body), early?.message);
    const g = await signal();
    check('58: исполнитель аварию устранённой не отмечает', (await status(call(s.worker.token, 'POST', `/signals/${g.id}/resolve`, { dangersVersion: g.dangersVersion, dangers: g.dangers.map((x) => x.id), basis: 'Проверил на месте' }))) === 403);
    return { ...t, signal };
  }

  // Решение владельца 23.12: сотрудника отключили, пока отчёт отправлялся. Есть с договора 0.43.0; раньше — пропускаем.
  async function reportOfDisabled(s) {
    const { contract } = JSON.parse(readFileSync(`${need('CHAIN_SRC')}/server/contract/rights.json`, 'utf8'));
    if (Number(contract.split('.')[1]) < 43) return step(`пропущено: отчёт отключённого — договор ${contract}, нужен 0.43.0`);
    const w = await s.person('Проверка Отключённый', 'off', ['worker'], 'worker');
    const made = await call(s.dispatcher.token, 'POST', '/tasks', { workTypeId: s.wt.id, serviceId: s.area.id, title: 'Течь', description: 'Пахнет газом', address: { text: 'ул. Другая, 53' } });
    await call(s.dispatcher.token, 'POST', `/tasks/${made.id}/assign`, { assigneeId: w.id });
    const t = await call(w.token, 'POST', `/tasks/${made.id}/start`, {});
    const at = (min) => new Date(Date.now() - min * 60_000).toISOString();
    const photoIds = [randomUUID(), randomUUID()];
    const id = randomUUID();
    await call(w.token, 'POST', `/tasks/${t.id}/reports`, {
      id, text: 'Заменил кран', photoIds, performedAt: at(3), composedAt: at(2), sentAt: at(0),
      seen: { title: t.title, workTypeId: t.workTypeId, workTypeTitle: t.workTypeTitle, address: t.address, description: t.description },
    });
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xda, 0, 4, 0, 0, 1, 0xff, 0xd9]);
    const put = (n) => fetch(`${core}/task-reports/${id}/photos/${photoIds[n]}`, { method: 'PUT', headers: { authorization: `Bearer ${w.token}`, 'content-type': 'image/jpeg' }, body: jpeg }).then((r) => r.status);
    const first = await put(0);
    await call(s.admin, 'PATCH', `/people/${w.id}`, { active: false, reason: 'Проверка' });
    check('67: второе фото отключённого не принято, доступ не вернулся', first < 300 && (await put(1)) === 401, String(first));
    const view = (who) => call(who.token, 'GET', `/task-reports/${id}`);
    let r;
    for (let i = 0; i < 160; i++) { r = await view(s.chief); if (r.state === 'awaiting_review') break; await new Promise((x) => setTimeout(x, 500)); }
    check('67: неполный отчёт ждёт начальника, видно «1 из 2»', r.state === 'awaiting_review' && r.holdReason === 'author_off' && r.photosUploaded === 1 && r.photosExpected === 2 && !!r.authorOffAt, `${r.state} ${r.holdReason} ${r.photosUploaded}/${r.photosExpected}`);
    check('67: заявка сама не выполнена', (await call(s.chief.token, 'GET', `/tasks/${t.id}`)).status === 'in_progress');
    // Правило владельца: руководитель → заместитель → диспетчер. Пока начальник доступен, диспетчер проверку не назначает.
    const recheck = () => status(call(s.dispatcher.token, 'POST', `/task-reports/${id}/recheck`, { assigneeId: s.worker.id, note: 'Проверить кран' }));
    const allowed = async () => (await view(s.dispatcher)).allowed;
    check('67: начальник доступен — диспетчер не принимает и проверку не назначает', !(await allowed()).some((x) => ['recheck', 'accept'].includes(x)) && (await recheck()) === 403, (await allowed()).join());
    const away = await call(s.admin, 'POST', '/absences', { personId: s.chief.id, kind: 'sick', startsAt: at(1), endsAt: at(-60) });
    const list = await allowed();
    check('67: начальника и заместителя нет — диспетчер может назначить проверку, но не принять', list.includes('recheck') && !list.includes('accept') && (await status(call(s.dispatcher.token, 'POST', `/task-reports/${id}/accept`, {}))) === 403, list.join());
    check('67: диспетчер назначил повторную проверку', (await recheck()) === 200);
    await call(s.admin, 'DELETE', `/absences/${away.id}`);
    const after = await call(s.chief.token, 'GET', `/tasks/${t.id}`);
    check('67: повторная проверка у другого исполнителя, прежний отчёт сохранён', after.assigneeId === s.worker.id && after.status === 'assigned' && (await view(s.chief)).text === 'Заменил кран', after.status);
    check('67+58: сигнал о газе отчётом не снят', (await call(s.dispatcher.token, 'GET', '/signals?scope=all')).items.some((x) => x.taskId === t.id && x.kind === 'emergency'));
  }

  return { disabledWorker, emergencyHolds, reportOfDisabled };
}
