// Деньги жителя (долг, начисления, оплаты, квитанция) видит только директор — решение владельца 31.12.2026. Обе стороны:
// у директора суммы есть, у остальных ролей их нет ни в одном ответе на чтение, но «есть долг» и число месяцев остаются.
// Свои заявка, дом и житель: чужих данных роль и так не видит, это проверяет beta-access.mjs. Суммы выдуманные.
const SUMS = { debt: 7654.32, charged: 8765.43, paid: 6543.21, toPay: 7531.97 };
const seen = (text) => Object.entries(SUMS).filter(([, v]) => new RegExp(String(v).replace('.', '[.,]')).test(text.replace(/[\s\u00a0]/g, ''))).map(([k]) => k);
const day = (ago) => new Date(Date.now() - ago * 86400_000).toISOString().slice(0, 10);

export async function money({ call, check, push, request }, { account, house, reads, director, staff }) {
  const month = day(0).slice(0, 7);
  const snapshot = (cursor) => ({ cursor, fullEnd: true, period: month, complete: true });
  await push('debt-snapshots', [{ accountExternalId: 'a1', amount: String(SUMS.debt), overdueMonths: 4 }], snapshot('d1'));
  await push('receipt-snapshots', [{ accountExternalId: 'a1', charged: String(SUMS.charged), paid: String(SUMS.paid), toPay: String(SUMS.toPay) }], snapshot('r1'));
  await push('payments', [{ externalId: 'p1', accountExternalId: 'a1', paidOn: day(3), amount: String(SUMS.paid) }], { cursor: 'p1' });

  const cut = await call(director.token, 'POST', '/power/jobs', { kind: 'cutoff', accountId: account.id, noticeDeliveredOn: day(40), noticeMethod: 'hand' });
  const places = [`/accounts/${account.id}`, `/houses/${house.id}/card`, `/tasks/${cut.taskId ?? cut.id}`, `/tasks/${cut.taskId ?? cut.id}/history`, '/tasks?limit=100', '/journal?limit=100'];
  const list = reads.find((o) => o.operationId === 'listTasks');
  const read = (who, path) => request(who, list, {}, path);

  const full = (await Promise.all(places.slice(0, 3).map((p) => read(director, p)))).map((r) => seen(r.text));
  check('директор: видит долг, начисления, оплаты и квитанцию', full[0].length === 4 && full[1].includes('debt') && full[2].includes('debt'), JSON.stringify(full));

  for (const [title, who] of staff) {
    const found = [];
    for (const path of places) {
      const r = await read(who, path);
      if (seen(r.text).length) found.push(`${path}: ${seen(r.text)}`);
    }
    for (const o of reads) {
      const r = await request(who, o);
      if (seen(r.text).length) found.push(`${o.path}: ${seen(r.text)}`);
    }
    check(`${title}: сумм долга, начислений и оплат нет ни в одном ответе`, found.length === 0, found.join('; '));
  }
  for (const [title, who] of staff.filter(([, w]) => w.seesCard)) {
    const card = JSON.parse((await read(who, places[0])).text);
    check(`${title}: видит, что долг есть, и сколько месяцев`, card.debt?.amount === null && card.debt?.months === 4 && card.hidden?.length === 4, JSON.stringify([card.debt, card.hidden]));
  }
}
