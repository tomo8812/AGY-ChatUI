import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

// Exercise the real entry point with WebKit's iPhone viewport. Native iOS
// glass, safe-area cutouts, and the system keyboard still need device testing.
test('iOS chat shell keeps reference spacing, contrast and controls at phone widths', async ({ page }, info) => {
  test.skip(info.project.name !== 'iphone-webkit', 'Requires a touch WebKit viewport');
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    await registerAndSeedAgy(app, 'ios_fidelity_actor');
    await page.goto(app.baseUrl);
    await page.getByLabel('ユーザー名').fill('ios_fidelity_actor');
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(page.getByRole('textbox', { name: 'メッセージ', exact: true })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-device-class', 'mobile-touch');
    for (const [width, height] of [[375,812], [390,844], [430,932]]) {
      await page.setViewportSize({ width, height });
      const metrics = await page.evaluate(() => {
        const scroll = document.querySelector<HTMLElement>('.messages-scroll')!;
        const rail = document.querySelector<HTMLElement>('.messages-rail')!;
        const menu = document.querySelector<HTMLElement>('.header-left > .circle-icon-btn')!;
        return {
          padding: getComputedStyle(scroll).paddingLeft,
          gap: getComputedStyle(rail).rowGap,
          canvas: getComputedStyle(document.documentElement).getPropertyValue('--ios-canvas').trim(),
          menuWidth: menu.getBoundingClientRect().width,
          menuHeight: menu.getBoundingClientRect().height,
        };
      });
      expect(metrics.padding).toBe('16px');
      expect(metrics.gap).toBe('28px');
      expect(['#fff', '#000']).toContain(metrics.canvas);
      expect(metrics.menuWidth).toBeGreaterThanOrEqual(44);
      expect(metrics.menuHeight).toBeGreaterThanOrEqual(44);
    }
    const menu = page.getByRole('button', { name: 'メニューを開く', exact: true });
    await menu.tap();
    await expect(page.getByRole('button', { name: '履歴を検索', exact: true })).toBeVisible();
    const feature = page.locator('.sidebar-dot-preview');
    await expect(feature).toBeVisible();
    await expect(feature).toContainText('Your dot');
    await expect(feature.getByText('Coming soon', { exact: true })).toBeVisible();
    await expect(feature.locator('button,a,input,[tabindex]')).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(feature.getByText('Coming soon', { exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath('dot-drawer-dark.png'), animations: 'disabled' });
  } finally {
    await app.cleanup();
  }
});

test('thread header exposes new chat and retains quota in overflow', async ({ page }, info) => {
  test.skip(info.project.name !== 'iphone-webkit', 'Requires a touch WebKit viewport');
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client, userId } = await registerAndSeedAgy(app, 'ios_header_actor');
    const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Header test' });
    expect(created.status).toBe(201);
    app.ctx.db.createMessage({ userId, chatId: created.data.chat.id, id: 'fixture', role: 'user',
      status: 'completed', contentText: 'こんにちは' });
    await page.goto(`${app.baseUrl}/?chatId=${created.data.chat.id}`);
    await page.getByLabel('ユーザー名').fill('ios_header_actor');
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    const header = page.locator('.chat-shell-header');
    await expect(header).toHaveAttribute('data-active-chat', 'true');
    const fresh = header.getByRole('button', { name: '新しいチャット', exact: true });
    await expect(fresh).toBeVisible();
    const tools = header.getByRole('button', { name: 'チャット操作', exact: true });
    await tools.tap();
    await header.getByTitle('利用枠を表示').tap();
    const quota = page.getByRole('dialog', { name: '利用枠とアカウント状態' });
    await expect(quota).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(quota).toHaveCount(0);
    await expect(tools).toBeFocused();
    await fresh.tap();
    await expect(header).toHaveAttribute('data-active-chat', 'false');
    await expect(page.getByRole('textbox', { name: 'メッセージ', exact: true })).toBeVisible();
  } finally {
    await app.cleanup();
  }
});
