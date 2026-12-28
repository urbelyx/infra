// Панель глазами сотрудника: настоящий браузер, вошёл один раз и держит её открытой.
import { createRequire } from 'node:module';
import { need, run, up } from './programs.mjs';
import { PASSWORD } from './seed.mjs';

/** Раздать собранную панель на порту; запросы к ядру она передаёт на core. */
export async function startWeb(port, core) {
  run('web', 'web', 'npx', ['vite', 'preview', '--port', String(port), '--strictPort', '--host', '127.0.0.1'], { CORE_URL: core });
  await up(`http://127.0.0.1:${port}`);
  return `http://127.0.0.1:${port}`;
}

/** Войти логином и паролем. init — что выполнить в странице до её загрузки. */
export async function openScreen(web, login, init = null) {
  const { chromium } = createRequire(`${need('CHAIN_SRC')}/web/package.json`)('@playwright/test');
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ locale: 'ru-RU', timezoneId: 'Asia/Yekaterinburg', viewport: { width: 1366, height: 900 } })).newPage();
  if (init) await page.addInitScript(init);
  await page.goto(web);
  await page.getByLabel('Логин').fill(login);
  await page.getByLabel('Пароль').fill(PASSWORD);
  await page.getByRole('button', { name: 'Войти' }).click();
  return { page, close: () => browser.close() };
}
