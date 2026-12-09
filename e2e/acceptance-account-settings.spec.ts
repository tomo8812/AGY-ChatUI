import { expect, test, type Locator, type Page } from '@playwright/test';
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

async function openSettingsPane(settings: Locator, name: string) {
  const back = settings.getByRole('button', { name: '設定一覧に戻る', exact: true });
  if (await back.isVisible()) await back.click();
  await settings.getByRole('button', { name, exact: true }).click();
  await expect(settings.getByRole('region', { name, exact: true })).toBeVisible();
}

async function closeSettings(settings: Locator) {
  const back = settings.getByRole('button', { name: '設定一覧に戻る', exact: true });
  if (await back.isVisible()) await back.click();
  await settings.getByRole('button', { name: '閉じる', exact: true }).click();
  await expect(settings).toBeHidden();
}

async function setTheme(settings: Locator, theme: 'ダーク' | 'ライト') {
  await openSettingsPane(settings, '表示と通知');
  await settings.getByRole('button', { name: /^外観テーマ:/ }).click();
  await settings.getByRole('option', { name: theme, exact: true }).click();
  await expect(settings.getByRole('button', { name: '外観テーマ: ' + theme, exact: true })).toBeVisible();
}

async function logout(page: Page, allDevices: boolean) {
  const settings = await openSettings(page);
  await openSettingsPane(settings, 'Webアカウントと端末');
  await settings.getByText(/^Web セッション \(/).click();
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
    await setTheme(settings, 'ダーク');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    await openSettingsPane(settings, 'Antigravity 連携');
    const mode = settings.getByLabel('Antigravity エージェントモード', { exact: true });
    await expect(mode).toHaveValue('auto');
    await mode.selectOption('plan');
    await expect(mode).toHaveValue('plan');
    await openSettingsPane(settings, '表示と通知');
    const haptic = settings.getByRole('switch', { name: '生成停止時に振動でフィードバックする', exact: true });
    await expect(haptic).toHaveAttribute('aria-checked', 'true');
    await haptic.click();
    await expect(haptic).toHaveAttribute('aria-checked', 'false');
    await closeSettings(settings);

    await page.reload();
    settings = await openSettings(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await openSettingsPane(settings, 'Antigravity 連携');
    await expect(settings.getByLabel('Antigravity エージェントモード', { exact: true })).toHaveValue('plan');
    await openSettingsPane(settings, '表示と通知');
    await expect(settings.getByRole('switch', { name: '生成停止時に振動でフィードバックする' })).toHaveAttribute('aria-checked', 'false');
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
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await openSettingsPane(settings, '表示と通知');
    await expect(settings.getByRole('button', { name: '外観テーマ: システム', exact: true })).toBeVisible();
    await openSettingsPane(settings, 'Antigravity 連携');
    await expect(settings.getByLabel('Antigravity エージェントモード', { exact: true })).toHaveValue('auto');
    await openSettingsPane(settings, '表示と通知');
    await expect(settings.getByRole('switch', { name: '生成停止時に振動でフィードバックする' })).toHaveAttribute('aria-checked', 'true');
    await closeSettings(settings);

    await logout(page, false);
    await login(page, 'actor_prefs');
    settings = await openSettings(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await openSettingsPane(settings, 'Antigravity 連携');
    await expect(settings.getByLabel('Antigravity エージェントモード', { exact: true })).toHaveValue('plan');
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
    await openSettingsPane(settings, 'Webアカウントと端末');
    await settings.getByText('ユーザー追加（管理者機能）', { exact: true }).click();
    const username = 'member_actor';
    const create = async (name = username) => {
      await settings.getByRole('textbox', { name: '新規ユーザー名', exact: true }).fill(name);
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
    const account = settings.getByRole('region', { name: 'Webアカウントと端末', exact: true });
    await expect(account.getByRole('alert')).toContainText('そのユーザー名は既に使用されています。');
    await openSettingsPane(settings, '表示と通知');
    await expect(settings.getByRole('alert')).toHaveCount(0);
    await openSettingsPane(settings, 'Antigravity 連携');
    await expect(settings.getByRole('alert')).toHaveCount(0);
    await openSettingsPane(settings, 'Webアカウントと端末');
    await expect(account.getByRole('alert')).toContainText('そのユーザー名は既に使用されています。');
    await create('member_retry');
    await expect(account.getByRole('alert')).toHaveCount(0);
    await expect(account.getByText('ユーザー "member_retry" を作成しました', { exact: false })).toBeVisible();

    const member = await memberContext.newPage();
    await member.goto(app.baseUrl);
    await expect(member.getByRole('tab', { name: '新規アカウント登録', exact: true })).toHaveCount(0);
    await login(member, username);
    await mockAgyConnect(member, 'member@example.test');
    const actual = await member.request.get(app.baseUrl + '/api/auth/me');
    expect(actual.status()).toBe(200);
    expect(await actual.json()).toMatchObject({ user: { username, role: 'user' } });
    const memberSettings = await openSettings(member);
    await openSettingsPane(memberSettings, 'Webアカウントと端末');
    await expect(memberSettings.getByText('ユーザー追加（管理者機能）', { exact: true })).toHaveCount(0);
    await openSettingsPane(memberSettings, 'Antigravity 連携');
    await expect(memberSettings.getByRole('button', { name: 'MCP 設定を開く', exact: true })).toHaveCount(0);
  } finally {
    await memberContext.close();
    await app.cleanup();
  }
});
