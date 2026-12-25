// Подтверждённые сценарии независимых ревью в панели, приложении и боте. Ядро решает само, а здесь проверяется, что человек это видит:
// отказ показан, карточка обновилась, решение не ушло второй раз молча. Тесты живут в web, android и bot, здесь только список.
const panel = (id, what, spec, title) => ({ id, what, file: `${spec}.spec.ts`, title, min: 1 });
const app = (id, what, file, title) => ({ id, what, file, title, min: 1 });
const bot = (id, what, min) => ({ id, what, tag: `[${id}]`, min });

export const PANEL = [
  panel('П1-1', 'Обращение с опасностью или своей поломкой в списке отключения: пропущено и объяснено', 'outages', 'обращения: неподходящие пропущены с пояснением'),
  panel('П1-1а', 'То же из карточки заявки', 'outages', 'заявка: ядро не связало — видно почему'),
  panel('П1-4', 'Работник видит только свои заявки, чужих данных жителя нет', 'worker', 'работник видит только свои заявки'),
  panel('П2-2', 'Житель дописал, пока диспетчер писал причину: сначала прочитать', 'outages', 'обращения: житель дописал, пока писали причину'),
  panel('П2-5', 'Отчёт отключённого неполный; диспетчер назначает проверку, но не принимает', 'reports', 'отчёт отключённого: видно, что неполный'),
  panel('П2-5а', 'Отчёт отключённого принимает начальник', 'reports', 'отчёт отключённого: начальник принимает'),
  panel('П2-C', 'Отчёт изменился: ошибка видна, решение само не повторяется', 'reports', 'отчёт успели изменить'),
  panel('П3-A', '«Авария устранена» по старой карточке: отказ, решение заново по свежей', 'signals', 'авария устранена: сначала вопрос; [5-C1] состав опасностей изменился'),
  panel('П3-D3', 'Несколько опасностей: отмечают закончившиеся, сигнал об остальных остаётся', 'signals', 'несколько опасностей: отметить закончившиеся'),
  panel('П5-1', 'Неразобранное сообщение: прочитать и завести заявку словами жителя', 'unparsed', 'диспетчер читает сообщение, заводит заявку его словами'),
  panel('П5-2', 'Связь пропала между заявкой и сообщением: второй заявки нет', 'unparsed', 'повтор второй заявки не создаёт'),
  panel('П5-3', 'Сообщение уже закрыл другой: диспетчер об этом знает', 'unparsed', 'сообщение уже закрыл другой'),
  panel('П5-4', 'Разбор встал: видно, сколько сообщений ждёт и с какого времени', 'unparsed', 'разбор встал: видно'),
];

export const APP = [
  app('М1-4', 'До принятия видно только то, что положено', 'core/network/CoreOffersTest', 'listShowsOnlyWhatIsKnownBeforeAccepting'),
  app('М1-4а', 'Заявку передали: данных жителя в телефоне не осталось, отчёт цел', 'core/offline/OfflineReportTest', 'reassignedTaskKeepsReportButLosesResidentData'),
  app('М1-6', 'Ответ на старое предложение: номер предложения уходит, отказ словами ядра', 'core/network/CoreOffersTest', 'anAnswerToAChangedOfferIsRefusedInCoreWords'),
  app('М2-B', 'Решение, ждавшее сеть, уходит с версией карточки, которую видел человек', 'core/network/CoreStaffTest', 'offlineDecisionGoesOnlyForTheReportThePersonSaw'),
  app('М2-5', 'Отчёт отключённого: причина и число полученных фото', 'core/network/TaskReportsApiTest', 'readsReportOfDisabledAuthorAndOlderAnswerWithoutIt'),
  app('М2-5а', 'То же на экране начальника', 'feature/work/ReportScreenTest', 'chiefSeesThatTheAuthorIsDisabledAndPhotosAreMissing'),
  app('М2-5б', 'Кнопки по отчёту только те, что разрешило ядро', 'feature/work/ReportScreenTest', 'buttonsComeOnlyFromTheServer'),
  app('М3-A', 'С «Авария устранена» уходит состав опасностей, который видел человек', 'core/network/SignalsApiTest', 'emergencyEndsWithTheDangerThePersonSaw'),
  app('М3-Aа', 'Состав опасностей изменился: вопрос «устранена?» снят, решать заново', 'feature/work/SignalScreenTest', 'changedDangersTakeTheQuestionAway'),
  app('М3-D3', 'Несколько опасностей заканчиваются по одной', 'feature/work/SignalScreenTest', 'severalDangersEndOneByOne'),
  app('М5-1', 'Неразобранное сообщение: сигнал говорит, где его прочитать', 'feature/work/SignalScreenTest', 'unreadResidentMessageSaysWhereToReadIt'),
];

export const BOT = [
  bot('5-H1', 'У ядра нет базы, а оно отвечает: бот не проходит мимо сообщений жителей', 3),
];
