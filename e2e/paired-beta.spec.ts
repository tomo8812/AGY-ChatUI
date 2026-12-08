import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const modulePath = process.env.AGY_TEST_PAIRED_BETA_MODULE;

async function login(page: Page, username: string) {
  await page.getByLabel(/ユーザー名（英数字/).fill(username);
  await page.getByLabel(/^パスワード/).fill('password123');
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
  await expect(page.locator('.header-bar')).toBeVisible();
}

test('same-origin beta switches existing admin without Web relogin, and rejects ordinary users', async ({ page, browser }) => {
  test.skip(!modulePath, 'requires actual compiled dev bundle');
  test.setTimeout(90_000);
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-beta-actor-'));
  const app = await createTestServer({
    pairedBetaModule: path.resolve(modulePath!),
    pairedBetaDataRoot: path.join(data, 'isolated-beta'),
    installDocRuntime: 'off',
  });
  const ordinaryContext = await browser.newContext();
  try {
    const admin = 'beta-actor-admin';
    const ordinary = 'beta-actor-ordinary';
    await registerAndSeedAgy(app, admin);
    await registerAndSeedAgy(app, ordinary);

    const visitor = await page.request.get(app.baseUrl + '/beta/');
    expect([401, 403]).toContain(visitor.status());

    const ordinaryPage = await ordinaryContext.newPage();
    await ordinaryPage.goto(app.baseUrl);
    await login(ordinaryPage, ordinary);
    await expect(ordinaryPage.getByRole('link', { name: 'ベータ版を試す', exact: true })).toHaveCount(0);
    const direct = await ordinaryPage.request.get(app.baseUrl + '/beta/');
    expect([401, 403]).toContain(direct.status());

    await page.goto(app.baseUrl);
    await login(page, admin);
    if ((page.viewportSize()?.width ?? 1280) < 700 && !(await page.locator('.sidebar.open').isVisible())) {
      await page.getByRole('button', { name: 'メニューを開く', exact: true }).click();
    }
    const enter = page.getByRole('link', { name: 'ベータ版を試す', exact: true });
    await expect(enter).toHaveAttribute('href', '/beta/');
    const bootstrap = page.waitForResponse(res => new URL(res.url()).pathname === '/beta/api/auth/bootstrap');
    await enter.click();
    await expect(page).toHaveURL(app.baseUrl + '/beta/');
    const response = await bootstrap;
    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({ authenticated: true, user: { username: admin, role: 'admin' } });
    await expect(page.getByRole('button', { name: 'ログイン', exact: true })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Antigravity に接続（ベータ版）', exact: true })).toBeVisible();
    await page.getByRole('link', { name: '通常版に戻る', exact: true }).click();
    await expect(page).toHaveURL(app.baseUrl + '/');
    await expect(page.locator('.header-bar')).toBeVisible();
    const session = await page.request.get(app.baseUrl + '/api/auth/me');
    expect(await session.json()).toMatchObject({ user: { username: admin, role: 'admin' } });
  } finally {
    await ordinaryContext.close();
    await app.cleanup();
    fs.rmSync(data, { recursive: true, force: true });
  }
});

test('stable service worker never puts admin beta content in its offline cache', async ({ browser, browserName }) => {
  test.skip(!modulePath || browserName !== 'chromium', 'requires compiled paired assets and Chromium service worker support');
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-beta-sw-'));
  const app = await createTestServer({
    pairedBetaModule: path.resolve(modulePath!),
    pairedBetaDataRoot: path.join(data, 'isolated-beta'),
    installDocRuntime: 'off',
  });
  const context = await browser.newContext({ serviceWorkers: 'allow' });
  try {
    const admin = 'beta-sw-admin';
    await registerAndSeedAgy(app, admin);
    const page = await context.newPage();
    await page.goto(app.baseUrl);
    await login(page, admin);
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
    await page.getByRole('link', { name: 'ベータ版を試す', exact: true }).click();
    await expect(page).toHaveURL(app.baseUrl + '/beta/');
    await expect(page.getByRole('link', { name: '通常版に戻る', exact: true })).toBeVisible();
    const entries = await page.evaluate(async () => {
      return await Promise.all((await caches.keys()).map(async name => {
        const cache = await caches.open(name);
        const requests = await cache.keys();
        return await Promise.all(requests.map(async request => {
          const url = new URL(request.url);
          const body = url.pathname === '/' ? (await (await cache.match(request))?.text() ?? '') : '';
          return [url.pathname, body.includes('/beta/assets/')];
        }));
      }));
    });
    expect(entries.flat().some(([url, betaRoot]) => String(url).startsWith('/beta') || Boolean(betaRoot))).toBe(false);
  } finally {
    await context.close();
    await app.cleanup();
    fs.rmSync(data, { recursive: true, force: true });
  }
});

test('a legacy service worker without the beta bypass policy cannot navigate from the switch link', async ({ browser, browserName }) => {
  test.skip(!modulePath || browserName !== 'chromium', 'requires compiled paired assets and Chromium service worker support');
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-beta-legacy-sw-'));
  const webDistDir = path.join(data, 'stable-web');
  fs.cpSync(path.join(import.meta.dirname, '../web/dist'), webDistDir, { recursive: true });
  // Model the old worker's controller with no beta-policy message handler.
  fs.writeFileSync(path.join(webDistDir, 'sw.js'), [
    "self.addEventListener('install', () => self.skipWaiting());",
    "self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));",
  ].join('\n'));
  const app = await createTestServer({
    webDistDir,
    pairedBetaModule: path.resolve(modulePath!),
    pairedBetaDataRoot: path.join(data, 'isolated-beta'),
    installDocRuntime: 'off',
  });
  const context = await browser.newContext({ serviceWorkers: 'allow' });
  try {
    const admin = 'beta-legacy-sw-admin';
    await registerAndSeedAgy(app, admin);
    const page = await context.newPage();
    await page.goto(app.baseUrl);
    await login(page, admin);
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
    const betaRequests: string[] = [];
    page.on('request', request => {
      if (new URL(request.url()).pathname.startsWith('/beta/')) betaRequests.push(request.url());
    });
    await page.getByRole('link', { name: 'ベータ版を試す', exact: true }).click();
    await expect(page.getByText('画面を更新してから、もう一度お試しください。')).toBeVisible();
    await expect(page).toHaveURL(app.baseUrl + '/');
    expect(betaRequests).toEqual([]);
  } finally {
    await context.close();
    await app.cleanup();
    fs.rmSync(data, { recursive: true, force: true });
  }
});
