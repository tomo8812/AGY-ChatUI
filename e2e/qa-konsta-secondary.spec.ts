import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

test('account signup and connection method retain native form semantics in the mobile theme and desktop baseline', async ({ page, isMobile }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    await page.goto(app.baseUrl);
    const submit = page.getByRole('button', { name: '管理者アカウントを作成して次へ' });
    const username = page.getByLabel(/^ユーザー名/);
    await expect(submit).toBeVisible();
    expect(await submit.evaluate(el => el.classList.contains('k-button'))).toBe(isMobile);
    expect(await username.evaluate(el => Boolean(el.closest('.k-list-input')))).toBe(isMobile);
    await expect(username).toHaveAttribute('autocomplete', 'username');
    await username.fill('secondary_actor');
    const pass = page.getByLabel(/^パスワード/);
    await expect(pass).toHaveAttribute('autocomplete', 'new-password');
    await pass.fill('password123');
    await submit.click();
    const method = page.getByRole('tab', { name: 'Gemini API Key' });
    await expect(method).toBeVisible();
    expect(await method.evaluate(el => el.classList.contains('k-button'))).toBe(isMobile);
    const requests: string[] = [];
    page.on('request', req => {
      if (req.method() === 'POST' && new URL(req.url()).pathname.startsWith('/api/agy/')) requests.push(req.url());
    });
    await method.click();
    await expect(method).toHaveAttribute('aria-selected', 'true');
    expect(await method.evaluate(el => el.classList.contains('k-segmented-strong-button-active'))).toBe(isMobile);
    expect(requests).toEqual([]);
  } finally { await app.cleanup(); }
});

test('quota card and track present the server percentage; expiry removes the actual meter', async ({ page, isMobile }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { userId } = await registerAndSeedAgy(app, 'secondary_quota');
    let expired = false;
    await page.route(/\/api\/quota(?:\/refresh)?$/, route => route.fulfill({ json: { quota: {
      userId, fetchedAt: Date.now(), status: 'ok', rawSummary: null, errorMessage: null,
      buckets: [{ model: 'Fixture group', windowLabel: '5時間', remainingPercent: 13, usedPercent: 87,
        remainingLabel: '13%', resetAt: expired ? new Date(Date.now() - 10000).toISOString() : null, status: 'ok' }],
    } } }));
    await page.goto(app.baseUrl);
    await page.getByLabel(/^ユーザー名/).fill('secondary_quota');
    await page.getByLabel(/^パスワード/).fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await page.getByTitle('アカウント別の利用枠を確認', { exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '利用枠とアカウント状態' });
    await expect(dialog).toContainText('13%');
    const meter = dialog.locator('.quota-bar-track');
    await expect(meter).toHaveCount(1);
    if (isMobile) {
      await expect(dialog.locator('.quota-group-card')).toHaveClass(/k-card/);
      await expect(meter).toHaveClass(/k-progressbar/);
      await expect(meter.locator('span').first()).toHaveJSProperty('tagName', 'SPAN');
      expect(await meter.locator('span').first().evaluate(el => (el as HTMLElement).style.transform)).toBe('translateX(-87%)');
    } else {
      await expect(meter.locator('.quota-bar-fill.low')).toHaveAttribute('style', /width: 13%/);
    }
    expired = true;
    await dialog.getByRole('button', { name: '利用枠を更新', exact: true }).click();
    await expect(dialog).toContainText('回復後未確認');
    await expect(meter).toHaveCount(0);
  } finally { await app.cleanup(); }
});
