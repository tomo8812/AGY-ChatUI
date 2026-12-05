import { expect, test, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy, TestApiClient } from '../server/tests/helpers/test-harness.js';
import type { AgyLoginFlowState, QuotaBucket } from '../web/src/types.js';

const username = 'qa_account_controls';

async function signIn(page: Page, origin: string) {
  await page.goto(origin);
  await page.getByLabel('ユーザー名').fill(username);
  await page.getByLabel('パスワード').fill('password123');
  const login = page.getByRole('button', { name: 'ログイン', exact: true });
  await login.click();
  await expect(login).toHaveCount(0);
}

const newWindow = (model: string, remainingPercent: number, resetAt: string | null): QuotaBucket => ({
  model, windowLabel: '5時間', remainingPercent, usedPercent: 100 - remainingPercent,
  remainingLabel: `${remainingPercent}%`, resetAt, status: remainingPercent ? 'ok' : 'limited',
});

test('account usage never substitutes another model and labels known, stale, and expired readings', async ({ page }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { userId } = await registerAndSeedAgy(app, username, 'quota-scope@example.test');
    let fail = false;
    const group = newWindow('Provider account group', 13, null);
    let buckets = [group];
    await page.route(/\/api\/quota(?:\/refresh)?$/, route => {
      if (fail) return route.fulfill({ status: 503, json: { error: 'QUOTA_TEMPORARY', message: '取得先が応答しません' } });
      return route.fulfill({ status: 200, json: { quota: {
        userId, status: 'ok', fetchedAt: Date.now(), buckets, rawSummary: null, errorMessage: null,
      } } });
    });
    await signIn(page, app.baseUrl);
    await expect(page.locator('.effort-trigger-btn')).toContainText('Gemini 2.5 Pro');
    const trigger = page.getByTitle('アカウント別の利用枠を確認', { exact: true });
    await trigger.click();
    const detail = page.getByRole('dialog', { name: '利用枠とアカウント状態' });
    const refresh = detail.getByRole('button', { name: '利用枠を更新' });
    await expect(detail).toContainText('Provider account group');
    await expect(detail).toContainText('選択モデルの枠は未確認');
    await expect(detail).toContainText('13%');
    await expect(trigger).toHaveText('利用枠');

    const future = new Date(Date.now() + 60 * 60_000).toISOString();
    const shared = { ...newWindow('Gemini Models · 5h', 74, future), group: 'Gemini Models' };
    const argon = { ...newWindow('Gemini 4 Argon · 5h', 12, future), group: 'Gemini 4 Argon' };
    buckets = [group, argon, shared];
    await refresh.click();
    await expect(trigger).toHaveText('共有枠 74%');
    await expect(detail.locator('.quota-group-card').first()).toContainText('Gemini Models');
    await expect(detail.locator('.quota-group-card').first().getByText('共有枠', { exact: true })).toHaveCount(1);
    await expect(detail.locator('.quota-group-card').filter({ hasText: 'Gemini 4 Argon' }))
      .not.toContainText('共有枠');

    const weekly = { ...shared, model: 'Gemini Models · Weekly', windowLabel: 'Weekly' };
    buckets = [group, argon, shared, weekly];
    await refresh.click();
    await expect(detail.getByText('共有枠', { exact: true })).toHaveCount(1);
    await expect(trigger).toHaveText('利用枠');

    // The full human-readable model name is the same identity; other pools
    // must not carry an exact model indicator or affect its summary.
    buckets = [group, shared, newWindow('Gemini 2.5 Pro', 72, future)];
    await refresh.click();
    await expect(trigger).toContainText('72%');
    const selected = detail.locator('.quota-group-card').first();
    await expect(selected).toContainText('72%');
    await expect(selected).toContainText('回復');
    await expect(selected.locator('time')).toHaveAttribute('datetime', future);
    await expect(selected.getByText('選択中', { exact: true })).toHaveCount(1);
    await expect(detail).not.toContainText(/取得時刻:|選択中のモデル:/);

    fail = true;
    await refresh.click();
    await expect(detail.getByRole('alert')).toContainText('利用枠を更新できませんでした');
    await expect(detail).toContainText('前回の値');
    await expect(trigger).toHaveText('利用枠');

    fail = false;
    buckets = [newWindow('gemini-2.5-pro', 0, new Date(Date.now() - 60 * 60_000).toISOString())];
    await refresh.click();
    await expect(detail).toContainText('回復後未確認');
    await expect(detail.locator('.quota-pct')).not.toContainText('0%');
    await expect(detail.locator('.quota-bar-track')).toHaveCount(0);
    await expect(trigger).toHaveText('利用枠');
  } finally {
    await app.cleanup();
  }
});

test('a slow Antigravity URL request cannot be issued twice while its link is pending', async ({ page }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const api = new TestApiClient(app.baseUrl);
    const created = await api.request<{ user: { id: string } }>('POST', '/api/auth/register', {
      username, displayName: 'Web account', password: 'password123',
    });
    expect(created.status).toBe(201);
    const userId = created.data.user.id;
    const profile = app.ctx.db.getAgyProfile(userId)!;
    const expectation = (status: AgyLoginFlowState['status']): AgyLoginFlowState => ({
      userId, status, authUrl: null, outputLines: [], error: null, startedAt: Date.now(), updatedAt: Date.now(),
    });
    let starts = 0;
    await page.route('**/api/agy/login/start', route => {
      starts += 1;
      return route.fulfill({ json: { profile: { ...profile, authStatus: 'pending_login' }, loginFlow: expectation('awaiting_url') } });
    });
    await page.route('**/api/agy/login/cancel', route =>
      route.fulfill({ json: { profile, loginFlow: expectation('cancelled') } }));
    await signIn(page, app.baseUrl);
    const start = page.getByRole('button', { name: 'Google 認証リンクを発行' });
    await start.click();
    await expect(page.getByRole('status').filter({ hasText: 'Google 認証リンクを準備しています' })).toBeVisible();
    await expect(start).toHaveCount(0);
    await expect(page.getByRole('tab', { name: 'Gemini API Key' })).toBeDisabled();
    expect(starts).toBe(1);
    await page.getByRole('button', { name: '認証をキャンセル' }).click();
    await expect(start).toBeVisible();
    await start.click();
    await expect(page.getByRole('status').filter({ hasText: 'Google 認証リンクを準備しています' })).toBeVisible();
    expect(starts).toBe(2);
  } finally {
    await app.cleanup();
  }
});

test('an unconfirmed all-device logout leaves settings visible and says it did not confirm revocation', async ({ page }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    await registerAndSeedAgy(app, username, 'connected-provider@example.test');
    await signIn(page, app.baseUrl);
    await expect(page.locator('.header-bar')).toBeVisible();
    if ((page.viewportSize()?.width ?? 1280) < 700) {
      await page.getByRole('button', { name: 'メニューを開く' }).click();
    }
    await page.getByRole('button', { name: '設定を開く' }).click();
    const settings = page.getByRole('dialog', { name: '設定', exact: true });
    await expect(settings.getByRole('region', { name: '表示と通知', exact: true })).toBeVisible();
    await expect(settings.getByRole('region', { name: 'Antigravity 連携', exact: true })).toBeVisible();
    await expect(settings.getByRole('region', { name: '診断・バージョン', exact: true })).toBeVisible();
    const account = settings.getByRole('region', { name: 'Webアカウントと端末', exact: true });
    await account.getByText(`Web セッション (${username})`, { exact: true }).click();
    await expect(account).toContainText('この端末だけ');
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let fail = true;
    await page.route('**/api/auth/logout-all', async route => {
      if (!fail) return route.continue();
      await gate;
      return route.fulfill({ status: 503, json: { error: 'TEMPORARY', message: 'サーバーが応答しません' } });
    });
    const logout = account.getByRole('button', { name: '全端末からログアウト', exact: true });
    await logout.click();
    try {
      await expect(account.getByRole('status')).toContainText('全端末のログアウトを確認');
      await expect(logout).toBeDisabled();
    } finally {
      release();
    }
    await expect(account.getByRole('alert')).toContainText('全端末のログアウトを確認できませんでした');
    await expect(settings).toBeVisible();
    expect((await page.request.get(app.baseUrl + '/api/auth/me')).status()).toBe(200);
    fail = false;
    await logout.click();
    await expect(page.getByRole('button', { name: 'ログイン', exact: true })).toBeVisible();
    expect((await page.request.get(app.baseUrl + '/api/auth/me')).status()).toBe(401);
  } finally {
    await app.cleanup();
  }
});

test('model picker labels a new-chat default and keeps the acknowledged choice on a rejected update', async ({ page }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    await registerAndSeedAgy(app, username);
    await signIn(page, app.baseUrl);
    const model = page.locator('.effort-trigger-btn');
    await expect(model).toContainText('Gemini 2.5 Pro');
    await model.click();
    const effort = page.getByRole('dialog', { name: '推論レベル (Effort)' });
    await expect(effort).toContainText('新規チャットの既定');
    await effort.locator('.effort-level-switch-btn').click();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/preferences', async route => {
      if (route.request().method() !== 'PATCH') return route.continue();
      await gate;
      return route.fulfill({ status: 503, json: { error: 'TEMPORARY', message: 'モデル変更を確認できません' } });
    });
    await page.getByRole('option', { name: 'Gemini 2.5 Flash' }).click();
    try {
      await expect(effort.getByRole('status')).toContainText('モデルを確認中');
      await expect(model).toContainText('Gemini 2.5 Pro');
      await expect(effort.getByRole('slider')).toBeDisabled();
    } finally {
      release();
    }
    await expect(effort.getByRole('status')).toHaveCount(0);
    await expect(model).toContainText('Gemini 2.5 Pro');
    await page.keyboard.press('Escape');
    await expect(effort).toBeHidden();
    await expect(page.getByText('モデル変更を確認できません', { exact: true })).toBeVisible();
  } finally {
    await app.cleanup();
  }
});
