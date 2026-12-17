import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

// A release may not pass this gate by rerunning an intermittent beta failure.
test.describe.configure({ retries: 0 });
const betaWebDist = process.env.AGY_TEST_PAIRED_BETA_WEB_DIST;

async function login(page: Page, username: string) {
  await page.getByLabel(/ユーザー名（英数字/).fill(username);
  await page.getByLabel(/^パスワード/).fill('password123');
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
  await expect(page.locator('.header-bar')).toBeVisible();
}

const composer = (page: Page) => page.getByRole('textbox', { name: 'メッセージ', exact: true });
const userMessage = (page: Page, text: string) =>
  page.locator('.msg-row.user').filter({ has: page.getByText(text, { exact: true }) });

async function openSidebar(page: Page) {
  const toggle = page.getByRole('button', { name: 'メニューを開く', exact: true });
  if (await toggle.isVisible() && !(await page.locator('.sidebar.open').isVisible())) await toggle.click();
}

async function logout(page: Page) {
  await openSidebar(page);
  await page.getByRole('button', { name: '設定を開く', exact: true }).click();
  const settings = page.getByRole('dialog', { name: '設定', exact: true });
  const account = settings.getByRole('button', { name: 'アカウント', exact: true });
  if (await account.isVisible()) {
    await account.click();
  } else {
    // Existing beta builds may still expose the previous profile/session route.
    const previous = settings.getByRole('button', { name: 'Webアカウントと端末', exact: true });
    if (await previous.isVisible()) await previous.click();
    await settings.getByText(/^Web セッション \(/).click();
  }
  await settings.getByRole('button', { name: 'ログアウト', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Antigravity Chat', exact: true })).toBeVisible();
}

async function sendAndWait(page: Page, body: string) {
  await composer(page).fill(body);
  await page.getByRole('button', { name: '送信', exact: true }).click();
  await expect(userMessage(page, body)).toHaveCount(1);
  await expect(page.locator('.assistant-markdown').filter({ hasText: body })).toBeVisible();
}

test('same-port beta reuses existing admin login, AGY profile, chat, attachments and live updates', async ({ page, context, browser }) => {
  test.skip(!betaWebDist, 'requires the actual compiled frontend-only dev bundle');
  test.setTimeout(90_000);
  const app = await createTestServer({
    pairedBetaWebDist: path.resolve(betaWebDist!),
    installDocRuntime: 'off',
  });
  const ordinaryContext = await browser.newContext();
  try {
    const admin = 'beta-actor-admin';
    const ordinary = 'beta-actor-ordinary';
    const { userId } = await registerAndSeedAgy(app, admin);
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
    const betaShell = await page.request.get(app.baseUrl + '/beta/');
    const asset = (await betaShell.text()).match(/(?:src|href)="(\/beta\/assets\/[^"]+)"/)?.[1];
    expect(asset).toBeTruthy();
    const forbiddenAsset = await ordinaryPage.request.get(app.baseUrl + asset);
    expect([401, 403]).toContain(forbiddenAsset.status());
    const original = 'Existing stable conversation';
    const followup = 'Follow-up sent from beta';
    const attachment = 'beta-shared-file.txt';
    const contents = 'written in beta, read in stable';
    await sendAndWait(page, original);
    await expect(page).toHaveURL(/\?chatId=/);
    const chatId = new URL(page.url()).searchParams.get('chatId');
    expect(chatId).toBeTruthy();
    const stableChatUrl = page.url();
    const inheritedDraft = 'Unsent draft composed in stable';
    await composer(page).fill(inheritedDraft);
    // Keep another stable page on the same conversation: the beta write must reach it
    // live through the normal server rather than only after a fresh reload.
    const stableObserver = await context.newPage();
    await stableObserver.goto(stableChatUrl);
    await expect(userMessage(stableObserver, original)).toHaveCount(1);

    await openSidebar(page);
    const enter = page.getByRole('link', { name: 'ベータ版を試す', exact: true });
    await expect(enter).toHaveAttribute('href', '/beta/?chatId=' + encodeURIComponent(chatId!));
    const requestPaths: string[] = [];
    page.on('request', req => requestPaths.push(new URL(req.url()).pathname));
    const bootstrap = page.waitForResponse(res => new URL(res.url()).pathname === '/api/auth/bootstrap');
    const socket = page.waitForEvent('websocket', {
      predicate: ws => new URL(ws.url()).pathname === '/api/ws',
    });
    await enter.click();
    await expect(page).toHaveURL(url => url.origin === app.baseUrl && url.pathname === '/beta/');
    const response = await bootstrap;
    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({ authenticated: true, user: { id: userId, username: admin, role: 'admin' } });
    await socket;
    await expect(page.getByRole('button', { name: 'ログイン', exact: true })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: /Antigravity に接続/ })).toHaveCount(0);
    await expect(composer(page)).toHaveValue(inheritedDraft);
    const agy = await page.request.get(app.baseUrl + '/api/agy/status');
    expect(await agy.json()).toMatchObject({
      profile: { authStatus: 'authenticated', accountLabel: admin + '@example.test' },
    });

    await expect(userMessage(page, original)).toHaveCount(1);
    expect(new URL(page.url()).searchParams.get('chatId')).toBe(chatId);
    await page.locator('.composer-box input[type=file]').setInputFiles({
      name: attachment, mimeType: 'text/plain', buffer: Buffer.from(contents),
    });
    await expect(page.getByRole('button', { name: attachment + ' を添付から除外', exact: true })).toBeVisible();
    await sendAndWait(page, followup);
    await expect(userMessage(stableObserver, followup).getByRole('button', { name: attachment, exact: true })).toBeVisible();
    const savedUserMessages = app.ctx.db.listMessages(userId, chatId!).filter(message => message.role === 'user');
    expect(savedUserMessages.map(message => [message.contentText, message.attachments.map(file => file.filename)]))
      .toEqual([[original, []], [followup, [attachment]]]);
    const fileId = savedUserMessages[1].attachments[0].artifactId;
    const normalFile = await stableObserver.request.get(app.baseUrl + '/api/files/' + fileId + '/content');
    expect(normalFile.status()).toBe(200);
    expect(await normalFile.text()).toBe(contents);
    expect(requestPaths).toContain('/api/chats/' + chatId + '/attachments');
    expect(requestPaths.some(url => url.startsWith('/beta/api'))).toBe(false);
    expect(fs.existsSync(path.join(app.dataRoot, 'paired-beta'))).toBe(false);

    const betaDraft = 'Unsent draft composed in beta';
    await composer(page).fill(betaDraft);
    await expect(page.getByRole('button', { name: '送信', exact: true })).toBeVisible();
    const leave = page.getByRole('link', { name: '通常版に戻る', exact: true });
    await expect(leave).toHaveAttribute('href', '/?chatId=' + encodeURIComponent(chatId!));
    await leave.click();
    await expect(page).toHaveURL(stableChatUrl);
    await expect(composer(page)).toHaveValue(betaDraft);
    await expect(userMessage(page, followup).getByRole('button', { name: attachment, exact: true })).toBeVisible();
    const session = await page.request.get(app.baseUrl + '/api/auth/me');
    expect(await session.json()).toMatchObject({ user: { id: userId, username: admin, role: 'admin' } });

    await openSidebar(page);
    await page.getByRole('link', { name: 'ベータ版を試す', exact: true }).click();
    await expect(page).toHaveURL(url => url.origin === app.baseUrl && url.pathname === '/beta/');
    await expect(userMessage(page, followup)).toHaveCount(1);
    await logout(page);
    await expect(page).toHaveURL(app.baseUrl + '/');
    for (const endpoint of ['/beta/', '/api/auth/me']) {
      expect([401, 403], endpoint).toContain((await page.request.get(app.baseUrl + endpoint)).status());
    }
    await stableObserver.close();
  } finally {
    await ordinaryContext.close();
    await app.cleanup();
  }
});

test('logging out of the stable page closes an already open beta session', async ({ page, context }) => {
  test.skip(!betaWebDist, 'requires the actual compiled frontend-only dev bundle');
  const app = await createTestServer({
    pairedBetaWebDist: path.resolve(betaWebDist!),
    installDocRuntime: 'off',
  });
  const beta = await context.newPage();
  try {
    const admin = 'beta-other-tab-admin';
    await registerAndSeedAgy(app, admin);
    await page.goto(app.baseUrl);
    await login(page, admin);
    const ws = beta.waitForEvent('websocket', { predicate: socket => new URL(socket.url()).pathname === '/api/ws' });
    await beta.goto(app.baseUrl + '/beta/');
    await expect(composer(beta)).toBeVisible();
    const socket = await ws;
    const closed = socket.waitForEvent('close');
    await logout(page);
    await closed;
    await beta.bringToFront();
    await expect(composer(beta)).toBeHidden();
    await expect(beta.getByRole('heading', { name: /^(ベータ版|Antigravity Chat)$/ })).toBeVisible();
    const denied = await beta.request.get(app.baseUrl + '/beta/');
    expect([401, 403]).toContain(denied.status());
  } finally {
    await beta.close();
    await app.cleanup();
  }
});

test('an open beta tab does not keep the prior admin UI when another tab signs in as an ordinary user', async ({ page, context }) => {
  test.skip(!betaWebDist, 'requires the actual compiled frontend-only dev bundle');
  const app = await createTestServer({
    pairedBetaWebDist: path.resolve(betaWebDist!),
    installDocRuntime: 'off',
  });
  const earlierLoginPage = await context.newPage();
  try {
    const admin = 'beta-cookie-admin';
    const ordinary = 'beta-cookie-ordinary';
    await registerAndSeedAgy(app, admin);
    await registerAndSeedAgy(app, ordinary);
    // A tab that opened the sign-in screen before the admin logged in can
    // subsequently replace the browser's session without signing out first.
    await earlierLoginPage.goto(app.baseUrl);
    await expect(earlierLoginPage.getByRole('button', { name: 'ログイン', exact: true })).toBeVisible();
    await page.goto(app.baseUrl);
    await login(page, admin);
    await openSidebar(page);
    await page.getByRole('link', { name: 'ベータ版を試す', exact: true }).click();
    await expect(page).toHaveURL(app.baseUrl + '/beta/');
    await expect(page.getByRole('link', { name: '通常版に戻る', exact: true })).toBeVisible();

    await login(earlierLoginPage, ordinary);
    const session = await earlierLoginPage.request.get(app.baseUrl + '/api/auth/me');
    expect(await session.json()).toMatchObject({ user: { username: ordinary, role: 'user' } });
    await page.bringToFront();
    await expect(page).toHaveURL(app.baseUrl + '/');
    await expect(page.getByRole('link', { name: '通常版に戻る', exact: true })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'ベータ版を試す', exact: true })).toHaveCount(0);
    const denied = await page.request.get(app.baseUrl + '/beta/');
    expect([401, 403]).toContain(denied.status());
  } finally {
    await earlierLoginPage.close();
    await app.cleanup();
  }
});

test('stable service worker never puts admin beta content in its offline cache', async ({ browser, browserName }) => {
  test.skip(!betaWebDist || browserName !== 'chromium', 'requires compiled paired assets and Chromium service worker support');
  const app = await createTestServer({
    pairedBetaWebDist: path.resolve(betaWebDist!),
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
  }
});

test('a legacy service worker blocks the switch link and cannot cache a direct beta visit under the stable shell key', async ({ browser, browserName }) => {
  test.skip(!betaWebDist || browserName !== 'chromium', 'requires compiled paired assets and Chromium service worker support');
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-beta-legacy-sw-'));
  const webDistDir = path.join(data, 'stable-web');
  fs.cpSync(path.join(import.meta.dirname, '../web/dist'), webDistDir, { recursive: true });
  // Model v1.12.3's network-first navigation and / cache key, with no
  // beta-policy handler. Awaiting Cache.put here makes the check deterministic.
  fs.writeFileSync(path.join(webDistDir, 'sw.js'), [
    "self.addEventListener('install', () => self.skipWaiting());",
    "self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));",
    "self.addEventListener('fetch', event => {",
    "  if (event.request.mode !== 'navigate') return;",
    "  event.respondWith((async () => {",
    "    const response = await fetch(new Request(event.request, { cache: 'no-store' }));",
    "    if (response.ok && response.type === 'basic') {",
    "      const cache = await caches.open('legacy-stable-shell');",
    "      await cache.put('/', response.clone()).catch(() => {});",
    "    }",
    "    return response;",
    "  })());",
    "});",
  ].join('\n'));
  const app = await createTestServer({
    webDistDir,
    pairedBetaWebDist: path.resolve(betaWebDist!),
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

    await page.reload();
    await expect(page.locator('.header-bar')).toBeVisible();
    const cachedShell = () => page.evaluate(async () =>
      await (await (await caches.open('legacy-stable-shell')).match('/'))?.text());
    const stable = await cachedShell();
    expect(stable).toContain('id="root"');
    expect(stable).not.toContain('/beta/assets/');
    const direct = await page.goto(app.baseUrl + '/beta/');
    expect(direct?.status()).toBe(200);
    expect(direct?.headers().vary).toBe('*');
    await expect(page.getByRole('link', { name: '通常版に戻る', exact: true })).toBeVisible();
    expect(await cachedShell()).toBe(stable);
  } finally {
    await context.close();
    await app.cleanup();
    fs.rmSync(data, { recursive: true, force: true });
  }
});

test('the same desktop chat visibly changes when switching to the packaged beta UI', async ({ page, isMobile }) => {
  test.skip(!betaWebDist || isMobile, 'requires the actual compiled beta and desktop pointer presentation');
  const app = await createTestServer({ pairedBetaWebDist: path.resolve(betaWebDist!), installDocRuntime: 'off' });
  try {
    const { client, userId } = await registerAndSeedAgy(app, 'blueprint-beta-pc');
    const res = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '同じチャットのUI比較' });
    const chatId = res.data.chat.id;
    app.ctx.db.createMessage({
      id: 'shared-beta-slider-preview', chatId, userId, role: 'assistant', status: 'completed',
      contentText: '<ui state={{"amount":50}}><ui:slider id="amount" bind="amount" label="予算" min={0} max={100} step={1} unit="万円" /></ui>',
    });
    await page.context().addCookies(client.cookieHeader.split('; ').map(cookie => {
      const i = cookie.indexOf('=');
      return { url: app.baseUrl, name: cookie.slice(0, i), value: cookie.slice(i + 1) };
    }));
    await page.goto(app.baseUrl + '/?chatId=' + chatId);
    const rail = page.locator('[data-rich-node-id="amount"] .rich-range-rail');
    await expect(rail).toBeVisible();
    const stable = await rail.evaluate(element => element.getBoundingClientRect().height);
    await page.getByRole('link', { name: 'ベータ版を試す' }).click();
    await expect(page).toHaveURL(app.baseUrl + '/beta/?chatId=' + chatId);
    await expect(rail).toBeVisible();
    const beta = await rail.evaluate(element => element.getBoundingClientRect().height);
    expect(beta).toBeGreaterThan(stable);
    await page.getByRole('link', { name: '通常版に戻る' }).click();
    await expect(page).toHaveURL(app.baseUrl + '/?chatId=' + chatId);
    await expect(rail).toBeVisible();
    expect(await rail.evaluate(element => element.getBoundingClientRect().height)).toBe(stable);
  } finally {
    await app.cleanup();
  }
});
