import {closeSettings} from './helpers/settingsNavigation.js';
import { expect, test, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const password = 'password123';

async function enterCredentials(page: Page, username: string, pass = password) {
  await page.getByLabel(/ユーザー名（英数字/).fill(username);
  await page.getByLabel(/^パスワード/).fill(pass);
}

function accountForm(page: Page) {
  return page.getByRole('heading', { name: 'Antigravity Chat', exact: true });
}

async function login(page: Page, username: string, pass = password) {
  await enterCredentials(page, username, pass);
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
}

async function openSettings(page: Page) {
  await expect(page.locator('.header-bar')).toBeVisible();
  if ((page.viewportSize()?.width ?? 1280) < 700 && !(await page.locator('.sidebar.open').isVisible())) {
    await page.getByRole('button', { name: 'メニューを開く', exact: true }).click();
  }
  await page.getByRole('button', { name: '設定を開く', exact: true }).click();
  const settings = page.getByRole('dialog', { name: '設定', exact: true });
  await expect(settings).toBeVisible();
  return settings;
}

async function logout(page: Page, allDevices: boolean) {
  const settings = await openSettings(page);
  await settings.getByRole('button', { name: 'アカウント', exact: true }).click();
  await settings.getByRole('button', {
    name: allDevices ? '全端末からログアウト' : 'ログアウト', exact: true,
  }).click();
  await expect(accountForm(page)).toBeVisible();
}

async function mockAgyConnect(page: Page, label: string, options: { rejectFirst?: boolean; scrolled?: boolean } = {}) {
  await expect(page.getByRole('heading', { name: 'Antigravity に接続', exact: true })).toBeVisible();
  const start = page.getByRole('button', { name: 'Google 認証リンクを発行', exact: true });
  const code = page.getByRole('textbox', { name: '認証コード', exact: true });
  const finish = page.getByRole('button', { name: '認証を完了する', exact: true });
  await start.click();
  await expect(code).toBeVisible();
  // The PTY and CLI handshake are real; provider identity is provided by the in-repo mock CLI.
  // Never navigate to the external Google link.
  if (options.rejectFirst) {
    await code.fill('invalid');
    await finish.click();
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page.locator('.header-bar')).toHaveCount(0);
    await start.click();
    await expect(code).toBeVisible();
  }
  await code.fill('user:' + label);
  if (options.scrolled) {
    await finish.scrollIntoViewIfNeeded();
    const scrolled = await page.evaluate(() => window.scrollY);
    expect(scrolled).toBeGreaterThan(0);
    // WebKit blurs the code field while focus moves to the button. Run the
    // viewport update before the click completes, like a keyboard transition.
    await finish.focus();
    const afterFocus = await page.evaluate(async () => {
      window.dispatchEvent(new Event('resize'));
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      return window.scrollY;
    });
    expect(afterFocus).toBeGreaterThan(0);
  }
  const codeResponse = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/agy/login/code' && response.request().method() === 'POST');
  await finish.click();
  const submitted = await codeResponse;
  expect(submitted.status()).toBe(200);
  expect(await submitted.json()).toMatchObject({ profile: { authStatus: 'authenticated' } });
  await expect(page.locator('.header-bar')).toBeVisible({ timeout: 15_000 });
}

async function status(page: Page, origin: string, endpoint: string) {
  return (await page.request.get(origin + endpoint)).status();
}

test('[S01] bootstrap signup, mock agy failure/retry, credential retry, and current/all-device logout', async ({ page, browser }) => {
  const app = await createTestServer({ installDocRuntime: '0' });
  const otherDevice = await browser.newContext({
    viewport: page.viewportSize() ?? undefined, isMobile: (page.viewportSize()?.width ?? 1280) < 700, serviceWorkers: 'block',
  });
  try {
    const username = 'actor_bootstrap';
    await page.goto(app.baseUrl);
    await expect(page.getByText('最初の管理者アカウントを作成してください。')).toBeVisible();
    await enterCredentials(page, username);
    await page.getByLabel(/表示名/).fill('Bootstrap Actor');
    await page.getByRole('button', { name: '管理者アカウントを作成して次へ', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Antigravity に接続', exact: true })).toBeVisible();
    const registered = await page.request.get(app.baseUrl + '/api/auth/me');
    expect(registered.status()).toBe(200);
    expect(await registered.json()).toMatchObject({ user: { username, role: 'admin' } });

    await mockAgyConnect(page, 'bootstrap@example.test', { rejectFirst: true });
    await page.reload();
    await expect(page.locator('.header-bar')).toBeVisible();
    const second = await otherDevice.newPage();
    await second.goto(app.baseUrl);
    await login(second, username, 'intentional-wrong-password');
    await expect(second.getByRole('alert')).toContainText('ユーザー名またはパスワードが正しくありません');
    expect(await status(second, app.baseUrl, '/api/auth/me')).toBe(401);
    await login(second, username);
    await expect(second.locator('.header-bar')).toBeVisible();

    await logout(page, false);
    await page.reload();
    await expect(accountForm(page)).toBeVisible();
    expect(await status(page, app.baseUrl, '/api/auth/me')).toBe(401);
    await second.reload();
    await expect(second.locator('.header-bar')).toBeVisible();
    expect(await status(second, app.baseUrl, '/api/auth/me')).toBe(200);

    await login(page, username);
    await expect(page.locator('.header-bar')).toBeVisible();
    await logout(second, true);
    await page.reload();
    await expect(accountForm(page)).toBeVisible();
    expect(await status(page, app.baseUrl, '/api/auth/me')).toBe(401);
    expect(await status(second, app.baseUrl, '/api/auth/me')).toBe(401);
  } finally {
    await otherDevice.close();
    await app.cleanup();
  }
});

test('[S02] owner settings survive reload and account switches without changing another account', async ({ page }) => {
  const app = await createTestServer({ installDocRuntime: '0' });
  try {
    // The owner exists before the scenario; their actual login and all settings changes go through the product UI.
    await registerAndSeedAgy(app, 'actor_prefs', 'user:settings-owner');
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto(app.baseUrl);
    await login(page, 'actor_prefs');
    let settings = await openSettings(page);
    await settings.getByRole('button', { name: '一般', exact: true }).click();
    const choiceTrigger = (scope: ReturnType<typeof page.locator>, id: string) =>
      scope.locator(`.chat-choice:has(#${id}) [role="button"]`);
    // The SDK select must occupy the same row as the label, not a stacked form field.
    for (const id of ['settings-theme', 'agy-agent-mode']) {
      const geometry = await choiceTrigger(settings, id).evaluate((trigger, id) => {
        const row = trigger.closest('.preference')!;
        const label = row.querySelector(`label[for="${id}"]`)!;
        const a = label.getBoundingClientRect(), b = trigger.getBoundingClientRect();
        return { separation: b.left - a.right, centerDelta: Math.abs((a.top + a.bottom - b.top - b.bottom) / 2) };
      }, id);
      expect(geometry.separation).toBeGreaterThanOrEqual(0);
      expect(geometry.centerDelta).toBeLessThan(2);
    }
    const pickChoice = async (scope: ReturnType<typeof page.locator>, id: string, optionLabel: string) => {
      const trigger = choiceTrigger(scope, id);
      await trigger.click();
      await page.getByRole('option', { name: optionLabel, exact: true }).click();
      await expect(trigger).toContainText(optionLabel);
    };
    await pickChoice(settings, 'settings-theme', 'ダーク');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    const mode = choiceTrigger(settings, 'agy-agent-mode');
    await expect(mode).toContainText('Auto');
    // All options retain a single line even when the closed Select is much
    // narrower than its longest option; the popup may grow, but stays in view.
    await mode.click();
    const menu=settings.locator('.Select_MenuList');
    await expect(menu).toBeVisible();
    const widthProof=await menu.evaluate(el=>{
      const rect=el.getBoundingClientRect(),trigger=document.querySelector('#agy-agent-mode')!.getBoundingClientRect();
      const lines=Array.from(el.querySelectorAll('[role="option"]')).map(option=>{
        const walker=document.createTreeWalker(option,NodeFilter.SHOW_TEXT);
        const tops:number[]=[];let node;
        while((node=walker.nextNode()))if(node.textContent?.trim()){
          const range=document.createRange();range.selectNodeContents(node);
          for(const rect of range.getClientRects())tops.push(Math.round(rect.top));
        }
        return new Set(tops).size;
      });
      return {width:rect.width,trigger:trigger.width,left:rect.left,right:rect.right,viewport:window.innerWidth,lines};
    });
    expect(widthProof.width).toBeGreaterThan(widthProof.trigger);
    expect(widthProof.left).toBeGreaterThanOrEqual(0);
    expect(widthProof.right).toBeLessThanOrEqual(widthProof.viewport);
    expect(widthProof.lines).toEqual([1,1,1,1]);
    await menu.getByRole('option',{name:'Plan',exact:true}).click();
    await expect(mode).toContainText('Plan');
    const haptic = settings.getByRole('switch', { name: '生成停止時に振動', exact: true });
    await expect(haptic).toHaveAttribute('aria-checked', 'true');
    await haptic.click();
    await expect(haptic).toHaveAttribute('aria-checked', 'false');
    await closeSettings(settings);

    await page.reload();
    settings = await openSettings(page);
    await settings.getByRole('button', { name: '一般', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(choiceTrigger(settings, 'agy-agent-mode')).toContainText('Plan');
    await expect(settings.getByRole('switch', { name: '生成停止時に振動' })).toHaveAttribute('aria-checked', 'false');
    await closeSettings(settings);

    await logout(page, false);
    await page.getByRole('tab', { name: '新規アカウント登録', exact: true }).click();
    await enterCredentials(page, 'actor_second');
    await page.getByRole('button', { name: 'アカウントを作成して次へ', exact: true }).click();
    const viewport = page.viewportSize();
    if (!viewport) throw new Error('An explicit viewport is required for the scrolled authorization journey.');
    await page.setViewportSize({ width: viewport.width, height: 480 });
    await mockAgyConnect(page, 'prefs-second@example.test', { scrolled: true });
    await page.setViewportSize(viewport);
    settings = await openSettings(page);
    await settings.getByRole('button', { name: '一般', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(choiceTrigger(settings, 'settings-theme')).toContainText('システム');
    await expect(choiceTrigger(settings, 'agy-agent-mode')).toContainText('Auto');
    await expect(settings.getByRole('switch', { name: '生成停止時に振動' })).toHaveAttribute('aria-checked', 'true');
    await closeSettings(settings);

    await logout(page, false);
    await login(page, 'actor_prefs');
    settings = await openSettings(page);
    await settings.getByRole('button', { name: '一般', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(choiceTrigger(settings, 'agy-agent-mode')).toContainText('Plan');
  } finally {
    await app.cleanup();
  }
});

test('[S03] admin creates a local account with public signup disabled; duplicate is reported and member has no admin controls', async ({ page, browser }) => {
  const app = await createTestServer({ installDocRuntime: '0', allowPublicSignup: false });
  const memberContext = await browser.newContext({
    viewport: page.viewportSize() ?? undefined, isMobile: (page.viewportSize()?.width ?? 1280) < 700, serviceWorkers: 'block',
  });
  try {
    await registerAndSeedAgy(app, 'admin_actor', 'user:admin-actor');
    await page.goto(app.baseUrl);
    await expect(page.getByRole('tab', { name: '新規アカウント登録', exact: true })).toHaveCount(0);
    await login(page, 'admin_actor');
    const settings = await openSettings(page);
    await settings.getByRole('button', { name: 'アカウント', exact: true }).click();
    const username = 'member_actor';
    const create = async () => {
      await settings.getByRole('textbox', { name: '新規ユーザー名', exact: true }).fill(username);
      await settings.getByLabel('新規ユーザーのパスワード', { exact: true }).fill(password);
      await settings.getByRole('button', { name: '追加', exact: true }).click();
    };
    await create();
    await expect(settings.getByText('ユーザー "' + username + '" を作成しました', { exact: false })).toBeVisible();
    // Registering another account does not replace the admin's current Web session.
    expect(await (await page.request.get(app.baseUrl + '/api/auth/me')).json()).toMatchObject({
      user: { username: 'admin_actor', role: 'admin' },
    });
    await create();
    await expect(settings.getByRole('alert')).toContainText('そのユーザー名は既に使用されています。');

    const member = await memberContext.newPage();
    await member.goto(app.baseUrl);
    await expect(member.getByRole('tab', { name: '新規アカウント登録', exact: true })).toHaveCount(0);
    await login(member, username);
    await mockAgyConnect(member, 'member@example.test');
    const actual = await member.request.get(app.baseUrl + '/api/auth/me');
    expect(actual.status()).toBe(200);
    expect(await actual.json()).toMatchObject({ user: { username, role: 'user' } });
    const memberSettings = await openSettings(member);
    await expect(memberSettings.getByRole('button', { name: 'MCP', exact: true })).toHaveCount(0);
    await expect(memberSettings.getByRole('button', { name: 'スキル', exact: true })).toHaveCount(0);
    await memberSettings.getByRole('button', { name: 'アカウント', exact: true }).click();
    await expect(memberSettings.getByLabel('新規ユーザー名')).toHaveCount(0);
  } finally {
    await memberContext.close();
    await app.cleanup();
  }
});

test('[S04] switching to another web account with the same Antigravity account clears stale chatId and avoids chat-not-found error', async ({ page }) => {
  const app = await createTestServer({ installDocRuntime: '0' });
  try {
    const sharedAgyLabel = 'shared-paid@example.test';
    const userA = await registerAndSeedAgy(app, 'account_a', sharedAgyLabel);
    await registerAndSeedAgy(app, 'account_b', sharedAgyLabel);

    const createdA = await userA.client.request<{ chat: { id: string } }>('POST', '/api/chats', {
      title: 'User A Private Chat',
    });
    expect(createdA.status).toBe(201);
    const chatAId = createdA.data.chat.id;

    // 1. User A opens their chat (URL acquires ?chatId=chatAId) and logs out.
    await page.goto(`${app.baseUrl}/?chatId=${encodeURIComponent(chatAId)}`);
    await login(page, 'account_a');
    await expect(page.locator('.header-bar')).toBeVisible();
    await expect.poll(() => new URL(page.url()).searchParams.get('chatId')).toBe(chatAId);

    await logout(page, false);
    await expect.poll(() => new URL(page.url()).searchParams.get('chatId')).toBeNull();

    // 2. Even if User B opens a stale URL carrying User A's chatId, logging in
    //    must recover cleanly to a fresh chat with no "チャットが見つかりません" alert.
    await page.goto(`${app.baseUrl}/?chatId=${encodeURIComponent(chatAId)}`);
    await login(page, 'account_b');
    await expect(page.locator('.header-bar')).toBeVisible();
    await expect.poll(() => new URL(page.url()).searchParams.get('chatId')).toBeNull();
    await expect(page.locator('.chat-load-error')).toHaveCount(0);
    await expect(page.getByText('チャットが見つかりません')).toHaveCount(0);

    // 3. User B can send a prompt in a new chat using the same Antigravity account.
    const composer = page.getByLabel('メッセージ', { exact: true });
    await composer.fill('Hello from account B');
    await page.getByRole('button', { name: '送信', exact: true }).click();
    await expect(page.getByText('Hello from account B')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('.chat-load-error')).toHaveCount(0);
  } finally {
    await app.cleanup();
  }
});
