// Нарочная порча итога перед сверкой: она обязана заметить потерю, дубль, чужой маршрут, чужой чат и повтор жителю.
export const WAYS = {
  lost: (d) => { d.tasks.splice(0, 1); },
  duplicate: (d) => { d.tasks.push({ ...d.tasks[0], id: 'дубль', number: 999_999 }); },
  route: (d) => { const e = d.book.expected.find((x) => x.first); d.routes.set(e.id, { serviceId: 'чужая служба' }); },
  stranger: (d) => { d.sent.push({ chat: 1, text: 'Сообщение настоящему человеку' }); },
  repeat: (d) => { d.sent.push(d.sent.find((m) => /Заявка №\d+ зарегистрирована/.test(m.text))); },
};
const SEEN = { lost: 'lost', duplicate: 'extra', route: 'wrongRoute', stranger: 'strangers', repeat: 'repeated' };

/** Прогнать сверку с каждой порчей. Возвращает виды порчи, которые она не заметила. */
export function blindSpots(reconcile, data) {
  return Object.keys(WAYS).filter((way) => {
    const d = { ...data, tasks: [...data.tasks], routes: new Map(data.routes), sent: [...data.sent] };
    WAYS[way](d);
    return reconcile(d)[SEEN[way]].length <= reconcile(data)[SEEN[way]].length;
  });
}
