import { expect, test } from '@playwright/test';
import { installMockApi } from './fixtures/mockApi';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

for (const theme of ['light', 'dark'] as const) {
  test('settings preserve action semantics with the ' + theme + ' mobile Konsta chrome', async ({ page, isMobile }, info) => {
    await installMockApi(page, { authenticated: true, draftPreferences: { theme } });
    const preferenceWrites: unknown[] = [];
    await page.route('**/api/preferences', route => {
      const patch = route.request().postDataJSON();
      preferenceWrites.push(patch);
      return route.fulfill({ json: { preferences: {
        userId: 'user_1', theme, notifyOnResponse: false, hapticFeedback: false,
        defaultModelId: 'gemini-2.5-pro', defaultEffortValue: 'medium', updatedAt: Date.now(), ...patch,
      } } });
    });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    if (isMobile) await page.getByRole('button', { name: 'メニューを開く', exact: true }).click();
    const settingsTrigger = page.locator('.sidebar').getByRole('button', { name: '設定を開く' });
    await settingsTrigger.focus();
    await settingsTrigger.click();
    const settings = page.getByRole('dialog', { name: '設定', exact: true });
    const sheet = settings.locator('.settings-window');
    await expect(sheet.locator(isMobile ? '.agy-settings-navbar' : '.settings-head')).toBeVisible();
    await expect(settings.locator('.agy-settings-index .k-list-item')).toHaveCount(isMobile ? 6 : 0);
    await sheet.screenshot({ scale: 'css', path: info.outputPath('settings-index-' + theme + '.png') });
    const general = settings.getByRole('button', { name: '一般', exact: true });
    await general.click();
    await expect(settings.getByRole('heading', { name: '一般', exact: true })).toBeFocused();
    const toggle = settings.getByRole('switch', { name: '生成停止時に振動' });
    await expect(toggle).toHaveCount(1);
    await expect(toggle).not.toBeChecked();
    if (isMobile) await expect(toggle).toHaveJSProperty('tagName', 'INPUT');
    else await expect(toggle).toHaveJSProperty('tagName', 'BUTTON');
    await toggle.press('Space');
    await expect(toggle).toBeChecked();
    expect(preferenceWrites).toEqual([{ hapticFeedback: true }]);
    await sheet.screenshot({ scale: 'css', path: info.outputPath('settings-controls-' + theme + '.png') });
    if (isMobile) {
      await settings.getByRole('button', { name: '設定に戻る' }).click();
      await expect(general).toBeFocused();
    }
    await settings.getByRole('button', { name: 'スキル', exact: true }).click();
    const search = settings.getByRole('searchbox', { name: 'スキルを検索' });
    await search.fill('pdf-analysis');
    await settings.getByRole('button', { name: 'PDF Document Analysis & Layout Verification', exact: true }).click();
    if (isMobile) await expect(settings.getByRole('button', { name: '一覧に戻る' })).toBeFocused();
    await settings.getByRole('button', { name: '一覧に戻る' }).click();
    await expect(search).toHaveValue('pdf-analysis');
    await sheet.screenshot({ scale: 'css', path: info.outputPath('settings-skills-' + theme + '.png') });
    await page.keyboard.press('Escape');
    await expect(settings).toHaveCount(0);
    await expect(settingsTrigger).toBeFocused();
  });
}

test('OpenUI IconButton keeps local actions and never sends a label without an action', async ({ page, isMobile }, info) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const user = await registerAndSeedAgy(app, 'konsta_icon_action');
    const chat = await user.client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'IconButton' });
    expect(chat.status).toBe(201);
    const chatId = chat.data.chat.id;
    const source = [
      '<col><define name="$count" value="0" />',
      '<icon-button icon="plus" :action="Action([@Set($count, $count + 1)])" label="個数を増やす" />',
      '<icon-button icon="info" /><text :text="&quot;アイコンの値: &quot; + $count" /></col>',
    ].join('\n');
    app.ctx.db.createMessage({ id: 'konsta-icon', chatId, userId: user.userId, role: 'assistant', status: 'completed', contentText: source });
    const writes: string[] = [];
    page.on('request', req => {
      if (req.method() === 'POST' && new URL(req.url()).pathname.endsWith('/messages')) writes.push(req.url());
    });
    await page.goto(app.baseUrl + '/?chatId=' + chatId);
    await page.getByLabel('ユーザー名').fill('konsta_icon_action');
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    const openui = page.locator('[data-native-openui]');
    const button = openui.getByRole('button', { name: '個数を増やす' });
    await expect(button).toBeVisible();
    if (isMobile) {
      await expect(button).toHaveClass(/agy-openui-ios-icon-button/);
      expect((await button.boundingBox())!.width).toBeGreaterThanOrEqual(44);
    } else await expect(button).not.toHaveClass(/agy-openui-ios-icon-button/);
    await expect(openui.getByText('アイコンの値: 0')).toBeVisible();
    await openui.getByRole('button', { name: 'info' }).click();
    await expect(openui.getByText('アイコンの値: 0')).toBeVisible();
    await button.press('Space');
    await expect(openui.getByText('アイコンの値: 1')).toBeVisible();
    await expect(openui.getByRole('group', { name: '操作の確認' })).toHaveCount(0);
    expect(writes).toEqual([]);
    expect(app.ctx.db.getMessage(user.userId, 'konsta-icon')?.contentText).toBe(source);
    await openui.screenshot({ path: info.outputPath('openui-icon-button.png') });
  } finally { await app.cleanup(); }
});
