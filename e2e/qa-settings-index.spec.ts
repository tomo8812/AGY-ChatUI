import { expect, test } from '@playwright/test';
import { createTestServer, seedAuthenticatedMockProfile, TestApiClient } from '../server/tests/helpers/test-harness.js';

test('settings index shows real account and preference state and routes back to the opener on iPhone', async ({ page, isMobile }, info) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  const username = 'settings_index_actor';
  try {
    const client = new TestApiClient(app.baseUrl);
    const account = await client.request<{ user: { id: string } }>('POST', '/api/auth/register', {
      username, displayName: '青木 みのり', password: 'password123',
    });
    expect(account.status).toBe(201);
    seedAuthenticatedMockProfile(app.ctx, account.data.user.id, 'AGYテストアカウント');
    await client.request('PATCH', '/api/preferences', { theme: 'light', notifyOnResponse: false });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(app.baseUrl);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    if (isMobile) await page.getByRole('button', { name: 'メニューを開く', exact: true }).click();
    await page.getByRole('button', { name: '設定を開く', exact: true }).click();

    const settings = page.getByRole('dialog', { name: '設定', exact: true });
    const nav = settings.getByRole('navigation', { name: '設定項目' });
    const profile = settings.getByRole('region', { name: 'プロフィール' });
    const about = nav.getByRole('button', { name: '診断・バージョン', exact: true });
    const display = nav.getByRole('button', { name: '表示と通知', exact: true });
    const back = settings.getByRole('button', { name: '設定一覧に戻る', exact: true });

    if (isMobile) {
      await expect(profile.getByRole('heading', { name: '青木 みのり' })).toBeVisible();
      await expect(profile).toContainText(username);
      await expect(profile.getByRole('button')).toHaveCount(0);
      await expect(nav.getByRole('button', { name: 'Antigravity 連携', exact: true })).toHaveAccessibleDescription('認証済み');
      await expect(display).toHaveAccessibleDescription('外観 ライト · 応答通知 オフ');
      await expect(about).toHaveAccessibleDescription(/^v[0-9]/);
      const close = (await settings.getByRole('button', { name: '閉じる', exact: true }).boundingBox())!;
      expect(close.x).toBeGreaterThan((page.viewportSize()?.width ?? 390) / 2);
      const sessions = nav.getByRole('button', { name: 'Webアカウントと端末', exact: true });
      for (const [width, height] of [[375, 812], [430, 932], [390, 844]]) {
        await page.setViewportSize({ width, height });
        const row = await sessions.boundingBox();
        expect(row?.height).toBeLessThanOrEqual(56); // no wrapped Japanese label
        expect(row?.height).toBeGreaterThanOrEqual(44);
      }
      await page.screenshot({ path: info.outputPath('settings-light.png'), animations: 'disabled' });
      await about.tap();
      const aboutPane = settings.getByRole('region', { name: '診断・バージョン', exact: true });
      await expect(aboutPane).toBeVisible();
      await aboutPane.getByText('バージョン情報', { exact: true }).tap();
      await expect(aboutPane.getByText(/Build ID:|開発ビルド/)).toBeVisible();
      await back.tap();
      await expect(about).toBeFocused();
      await display.tap();
    } else {
      await expect(profile).toBeHidden();
      await expect(nav.getByRole('button')).toHaveCount(4);
      await expect(display).toHaveAttribute('aria-current', 'page');
      await expect(about).not.toHaveAttribute('aria-describedby');
      await expect(back).toHaveCount(0);
    }

    const theme = settings.getByRole('button', { name: '外観テーマ: ライト', exact: true });
    await theme.click();
    await settings.getByRole('option', { name: 'ダーク', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    if (isMobile) {
      await back.tap();
      await expect(display).toBeFocused();
      await expect(display).toHaveAccessibleDescription('外観 ダーク · 応答通知 オフ');
      await page.screenshot({ path: info.outputPath('settings-dark.png'), animations: 'disabled' });
    } else {
      await about.click();
      await expect(about).toHaveAttribute('aria-current', 'page');
      await expect(settings.getByRole('region', { name: '診断・バージョン' })).toBeVisible();
      await expect(profile).toBeHidden();
    }
  } finally {
    await app.cleanup();
  }
});
