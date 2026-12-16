import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

test('browser sidebar and local chat permalink use the real authenticated conversation', async ({ page }, info) => {
  test.skip(info.project.name !== 'pc-chromium', 'This is the desktop shell; the native drawer has its own suite.');
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const userName = 'qa_web_oss';
    const { client, userId } = await registerAndSeedAgy(app, userName);
    const seeded = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '週末の研究計画' });
    expect(seeded.status).toBe(201);
    const chatId = seeded.data.chat.id;
    app.ctx.db.createMessage({
      userId, chatId, id: 'qa-oss-answer', role: 'assistant', status: 'completed',
      contentText: '研究計画を確認しました。',
    });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        writeText: async (payload: string) => { document.documentElement.dataset.testClipboard = payload; },
      } });
    });
    await page.goto(`${app.baseUrl}/?chatId=${encodeURIComponent(chatId)}&discard-this=1`);
    await page.getByLabel('ユーザー名').fill(userName);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();

    const aside = page.getByRole('complementary', { name: 'チャットのナビゲーション' });
    const main = page.locator('.messages-rail');
    await expect(main).toContainText('研究計画を確認しました。');
    const row = aside.getByRole('button', { name: '週末の研究計画', exact: true });
    await expect(row).toHaveAttribute('aria-current', 'page');
    await row.focus();
    await row.press('Shift+F10');
    const dialog = page.getByRole('dialog', { name: '「週末の研究計画」の操作' });
    const rename = dialog.getByRole('button', { name: '「週末の研究計画」の名前を変更' });
    await expect(rename).toBeFocused();
    await rename.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(aside.getByRole('button', { name: '「週末の研究計画」の操作' })).toBeFocused();

    const copy = page.getByRole('button', { name: 'チャットへのリンクをコピー' });
    await copy.click();
    const link = new URL('/', app.baseUrl);
    link.searchParams.set('chatId', chatId);
    await expect(page.locator('html')).toHaveAttribute('data-test-clipboard', link.href);
    await expect(page.locator('.web-thread-link').getByRole('status')).toHaveText('リンクをコピーしました');
    await page.screenshot({ path: info.outputPath('web-oss-thread.png'), animations: 'disabled' });

    const toolbar = page.locator('.header-bar');
    const collapse = toolbar.getByRole('button', { name: 'デスクトップのサイドバーを折りたたむ' });
    await collapse.click();
    await expect(row).toBeHidden();
    await page.reload();
    const expand = toolbar.getByRole('button', { name: 'デスクトップのサイドバーを展開' });
    await expect(expand).toBeVisible();
    await expand.press('Enter');
    await expect(row).toBeVisible();
    await expect(row).toHaveAttribute('aria-current', 'page');
    await expect(main).toContainText('研究計画を確認しました。');

    await aside.getByRole('button', { name: '新規チャット', exact: true }).click();
    await expect(page.getByRole('heading', { name: '今日は何をしますか？' })).toBeVisible();
    await expect(copy).toBeHidden();
    await expect(page.getByRole('textbox', { name: 'メッセージ', exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath('web-oss-home.png'), animations: 'disabled' });
  } finally { await app.cleanup(); }
});

test('the desktop header profile reuses Settings and quick theme applies only an acknowledged preference', async ({ page, isMobile }, info) => {
  test.skip(isMobile, 'Desktop only');
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const username = 'qa_web_profile';
    const { client } = await registerAndSeedAgy(app, username);
    await client.request('PATCH', '/api/preferences', { theme: 'system' });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await page.goto(app.baseUrl);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    const header = page.locator('.header-bar');
    const profile = header.getByRole('button', { name: 'アカウントメニュー' });
    const dark = header.getByRole('button', { name: 'ダークモードに切り替え' });
    await expect(dark).toBeEnabled();
    const reject = async (route: import('@playwright/test').Route) => {
      if (route.request().method() !== 'PATCH') return route.continue();
      await route.fulfill({ status: 503, json: { error: 'TEMPORARY', message: 'retry' } });
    };
    await page.route('**/api/preferences', reject);
    await dark.click();
    await expect(header.getByRole('alert')).toHaveText('外観を変更できませんでした。');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.unroute('**/api/preferences', reject);
    await dark.click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(header.getByRole('button', { name: 'ライトモードに切り替え' })).toBeVisible();
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    await profile.press('Enter');
    const menu = header.getByRole('group', { name: 'アカウント操作' });
    const settings = menu.getByRole('button', { name: '設定', exact: true });
    await expect(menu).toContainText(username);
    await expect(settings).toBeFocused();
    await page.screenshot({ path: info.outputPath('web-profile-menu.png'), animations: 'disabled' });
    await settings.press('Escape');
    await expect(menu).toBeHidden();
    await expect(profile).toBeFocused();
    await profile.click();
    await settings.click();
    const dialog = page.getByRole('dialog', { name: '設定', exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: '外観テーマ: ダーク' })).toBeVisible();
    await dialog.getByRole('button', { name: '外観テーマ: ダーク' }).click();
    await dialog.getByRole('option', { name: 'システム' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  } finally {
    await app.cleanup();
  }
});

test('home suggestions insert an editable draft but never send', async ({ page, isMobile }, info) => {
  test.skip(isMobile, 'Desktop home only');
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const username = 'qa_web_home_starters';
    const { userId } = await registerAndSeedAgy(app, username);
    await page.goto(app.baseUrl);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    const cards = page.getByRole('group', { name: '入力例' });
    const field = page.getByRole('textbox', { name: 'メッセージ', exact: true });
    await expect(cards.getByRole('button')).toHaveCount(4);
    await expect(page.locator('.header-model-trigger')).toContainText('Gemini 2.5 Pro');
    const cardRect = (await cards.boundingBox())!;
    const formRect = (await page.locator('.composer-box').boundingBox())!;
    expect(cardRect.y).toBeGreaterThan(formRect.y + formRect.height);
    expect(cardRect.y + cardRect.height).toBeLessThan(720);
    await page.screenshot({ path: info.outputPath('web-home-starters.png'), animations: 'disabled' });
    await field.fill('既存の下書き');
    await expect(cards).toBeHidden();
    await field.fill('');
    await cards.getByRole('button', { name: '地図で見る' }).press('Enter');
    await expect(field).toHaveValue(/回答内の操作できる地図/);
    await expect(field).toBeFocused();
    await expect(cards).toBeHidden();
    expect(app.ctx.db.listChats(userId)).toEqual([]);
  } finally {
    await app.cleanup();
  }
});
