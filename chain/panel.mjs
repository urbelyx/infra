// Шаги в панели: настоящий браузер, вход логином и паролем, как у человека.
import assert from 'node:assert/strict';
import { PASSWORD } from './seed.mjs';

export async function panel({ chromium, web, shots }) {
  const browser = await chromium.launch();

  async function open(login) {
    const context = await browser.newContext({ locale: 'ru-RU', timezoneId: 'Asia/Yekaterinburg', viewport: { width: 1366, height: 900 } });
    const page = await context.newPage();
    await page.goto(web);
    await page.getByLabel('Логин').fill(login);
    await page.getByLabel('Пароль').fill(PASSWORD);
    await page.getByRole('button', { name: 'Войти' }).click();
    return page;
  }
  async function find(page, number) {
    await page.getByLabel('Поиск по всем заявкам').fill(`№${number}`);
    await page.getByText(/Поиск по всем заявкам: найдено 1\b/).waitFor();
    await page.locator('tbody tr').first().click();
    const card = page.getByLabel('Карточка заявки');
    await card.getByText(`№${number}`, { exact: true }).waitFor();
    return card;
  }

  return {
    async dispatcherSees(login, number, { service }) {
      const page = await open(login);
      const card = await find(page, number);
      await card.getByText('История').waitFor();
      await page.screenshot({ path: `${shots}/1-dispatcher.png` });
      const text = await card.innerText();
      assert.match(text, /MAX/, 'источник заявки — MAX');
      assert.match(text, /Выдуманная, 15, кв\. 7/, `адрес с квартирой: ${text.slice(0, 200)}`);
      assert.match(text, /\+79000000001/);
      assert.ok(text.includes(service), 'служба — участок дома');
      await page.context().close();
    },
    async chiefConfirms(login, number) {
      const page = await open(login);
      const card = await find(page, number);
      await card.getByRole('button', { name: 'Открыть фото 1' }).waitFor();
      await card.getByText(/Отчёт: Заменил прокладку и проверил/).first().waitFor();
      await page.screenshot({ path: `${shots}/2-chief.png` });
      await card.getByRole('button', { name: 'Подтвердить', exact: true }).click();
      await page.getByText('Подтверждено, заявка закрыта').waitFor();
      await page.screenshot({ path: `${shots}/3-closed.png` });
      await page.context().close();
    },
    close: () => browser.close(),
  };
}
