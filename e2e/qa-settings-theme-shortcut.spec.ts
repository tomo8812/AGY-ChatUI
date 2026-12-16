import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

test('iPhone root Appearance changes only an acknowledged theme and returns to its trigger', async ({ page, isMobile }, info) => {
  test.skip(!isMobile, 'The standard desktop preference rail is tested separately.');
  const app = await createTestServer({ installDocRuntime: 'off' });
  const username = 'settings_theme_shortcut';
  let failPatch!: () => void;
  const rejectPatch = new Promise<void>(resolve => { failPatch = resolve; });
  try {
    const { client } = await registerAndSeedAgy(app, username);
    await client.request('PATCH', '/api/preferences', { theme: 'light' });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await page.goto(app.baseUrl);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await page.getByRole('button', { name: 'メニューを開く', exact: true }).tap();
    await page.getByRole('button', { name: '設定を開く', exact: true }).tap();

    const settings = page.getByRole('dialog', { name: '設定', exact: true });
    const nav = settings.getByRole('navigation', { name: '設定項目' });
    const light = nav.getByRole('button', { name: '外観: ライト', exact: true });
    const list = settings.getByRole('listbox', { name: '外観テーマの選択肢', exact: true });
    const darkOption = list.getByRole('option', { name: 'ダーク', exact: true });
    const rootHeading = settings.getByRole('heading', { name: '設定', exact: true });
    const deeper = settings.getByRole('button', { name: '設定一覧に戻る', exact: true });
    for (const [width, height] of [[375, 812], [430, 932], [390, 844]]) {
      await page.setViewportSize({ width, height });
      await expect(light).toBeVisible();
      expect((await light.boundingBox())?.height).toBeGreaterThanOrEqual(44);
      await light.tap();
      await expect(rootHeading).toBeVisible();
      await expect(deeper).toHaveCount(0);
      await expect(darkOption).toBeVisible();
      expect((await darkOption.boundingBox())?.height).toBeGreaterThanOrEqual(44);
      await expect(list.getByRole('option', { name: 'ライト' })).toHaveAttribute('aria-selected', 'true');
      await page.keyboard.press('Escape');
      await expect(list).toBeHidden();
      await expect(light).toBeFocused();
    }
    await light.tap();
    await page.screenshot({ path: info.outputPath('settings-root-appearance.png'), animations: 'disabled' });
    await page.route('**/api/preferences', async route => {
      await rejectPatch;
      await route.fulfill({ status: 503, json: { error: 'TEMPORARY', message: '設定を保存できませんでした。' } });
    }, { times: 1 });
    const pending = page.waitForRequest(req => req.method() === 'PATCH' && new URL(req.url()).pathname === '/api/preferences');
    await darkOption.tap();
    await pending;
    await expect(list).toBeHidden();
    await expect(light).toHaveAttribute('aria-busy', 'true');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    failPatch();
    await expect(settings.getByRole('alert')).toHaveText('設定を保存できませんでした。');
    await expect(light).toBeFocused();

    await light.tap();
    await darkOption.tap();
    const dark = nav.getByRole('button', { name: '外観: ダーク', exact: true });
    await expect(dark).toBeFocused();
    await expect(rootHeading).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(settings.getByRole('alert')).toBeHidden();

    await nav.getByRole('button', { name: '表示と通知', exact: true }).tap();
    await expect(settings.getByRole('button', { name: '外観テーマ: ダーク', exact: true })).toBeVisible();
    await expect(settings.getByRole('switch', { name: '応答が終了したら通知する' })).toBeVisible();
    await deeper.tap();
    await expect(nav.getByRole('button', { name: '表示と通知', exact: true })).toBeFocused();
    await dark.tap();
    await list.getByRole('option', { name: 'システム', exact: true }).tap();
    await expect(nav.getByRole('button', { name: '外観: システム', exact: true })).toBeFocused();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect((await client.request('GET', '/api/auth/bootstrap')).data).toMatchObject({ preferences: { theme: 'system' } });
  } finally {
    failPatch();
    await app.cleanup();
  }
});
