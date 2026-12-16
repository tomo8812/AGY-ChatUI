import { expect, test, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

test.skip(({ isMobile }) => isMobile, 'Desktop collapse is separate from the mobile drawer.');

const username = 'qa_desktop_drawer';
const secondUsername = 'qa_desktop_drawer_second';
const title = '夜景観測の準備';
const phrase = '星空の観察には双眼鏡が必要です。';
const toggleIn = (page: Page) => page.locator('.header-bar .desktop-sidebar-toggle');

async function seedChat(app: Awaited<ReturnType<typeof createTestServer>>, accountName: string, name: string) {
  const { userId, client } = await registerAndSeedAgy(app, accountName);
  const response = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: name });
  expect(response.status).toBe(201);
  const { id: chatId } = response.data.chat;
  app.ctx.db.createMessage({ id: 'geometry-qa-' + chatId, userId, chatId, role: 'assistant',
    status: 'completed', contentText: phrase });
  return chatId;
}

async function signIn(page: Page, origin: string, accountName: string, chatId?: string) {
  // Keep the same page/browser storage across account changes; only the
  // authenticated cookie changes, as when another account logs in.
  const response = await page.request.post(new URL('/api/auth/login', origin).href,
    { data: { username: accountName, password: 'password123' } });
  expect(response.ok()).toBe(true);
  const url = new URL('/', origin);
  if (chatId) url.searchParams.set('chatId', chatId);
  await page.goto(url.href);
  await expect(toggleIn(page)).toBeVisible();
}

async function expectNoSidebarWidth(page: Page) {
  const aside = page.locator('#main-sidebar');
  await expect(aside).toBeHidden();
  await expect(aside).toHaveCSS('display', 'none');
  await expect(toggleIn(page)).toHaveAttribute('aria-expanded', 'false');
  await expect.poll(() => page.locator('.main-pane').evaluate(node => {
    const { left, width } = node.getBoundingClientRect();
    return [Math.round(left), Math.round(width), node.ownerDocument.documentElement.clientWidth];
  })).toEqual([0, page.viewportSize()!.width, page.viewportSize()!.width]);
}

test('desktop collapse gives the transcript all width, keeps header navigation and restores focus', async ({ page }, info) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const chatId = await seedChat(app, username, title);
    await signIn(page, app.baseUrl, username, chatId);
    const aside = page.locator('#main-sidebar');
    const header = page.locator('.header-bar');
    const toggle = toggleIn(page);
    const searchControl = header.getByRole('button', { name: 'チャットを検索', exact: true });
    const newControl = header.getByRole('button', { name: '新規チャット', exact: true });
    const history = page.getByRole('dialog', { name: 'チャット履歴を検索', exact: true });
    const query = history.getByRole('searchbox', { name: 'タイトルやメッセージを検索' });
    const composer = page.getByRole('textbox', { name: 'メッセージ', exact: true });
    await expect(page.locator('.messages-rail')).toContainText(phrase);
    await expect(toggle).toHaveAccessibleName('デスクトップのサイドバーを折りたたむ');
    await expect(toggle).toHaveAttribute('aria-controls', 'main-sidebar');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(aside.getByRole('button', { name: title, exact: true })).toHaveAttribute('aria-current', 'page');
    await expect.poll(() => aside.evaluate(node => node.getBoundingClientRect().width)).toBeGreaterThan(200);
    await expect(searchControl).toBeHidden();
    await expect(newControl).toBeHidden();

    const originalToggle = await toggle.elementHandle();
    await toggle.press('Space');
    await expectNoSidebarWidth(page);
    await expect(toggle).toHaveAccessibleName('デスクトップのサイドバーを展開');
    await expect(toggle).toBeFocused();
    expect(await toggle.evaluate((node, original) => node === original, originalToggle)).toBe(true);
    await expect(page.locator('.messages-rail')).toContainText(phrase);
    await expect(page.getByRole('complementary', { name: 'チャットのナビゲーション' })).toHaveCount(0);
    await expect(searchControl).toBeVisible();
    await expect(newControl).toBeVisible();
    // Exercise actual sequential focus movement, not programmatic focus
    // on a preselected visible element.
    const visited = new Set<string | null>();
    for (let n = 0; n < 12; n++) {
      await page.keyboard.press('Tab');
      const focus = await page.evaluate(() => ({
        hiddenSidebar: Boolean(document.activeElement?.closest('#main-sidebar')),
        name: document.activeElement?.getAttribute('aria-label') ?? null,
      }));
      expect(focus.hiddenSidebar).toBe(false);
      visited.add(focus.name);
    }
    expect(visited.has('新規チャット')).toBe(true);
    expect(visited.has('チャットを検索')).toBe(true);
    await page.screenshot({ path: info.outputPath('desktop-sidebar-hidden.png'), animations: 'disabled' });

    await searchControl.click();
    await expect(query).toBeFocused();
    await query.fill('双眼鏡');
    await expect(history.getByRole('button', { name: new RegExp(title) }).locator('mark')).toHaveText('双眼鏡');
    await history.getByRole('button', { name: '検索を閉じる', exact: true }).click();
    await expect(history).toBeHidden();
    await expect(searchControl).toBeFocused();

    const draft = '選択範囲を保持する下書き';
    await composer.fill(draft);
    await composer.evaluate((input: HTMLTextAreaElement) => input.setSelectionRange(2, 7, 'backward'));
    for (const shortcut of ['Control+k', 'Meta+k']) {
      await composer.press(shortcut);
      await expect(query).toBeFocused();
      await query.press('Escape');
      await expect(history).toBeHidden();
      await expect(composer).toBeFocused();
      await expect(composer).toHaveValue(draft);
      expect(await composer.evaluate((input: HTMLTextAreaElement) => [
        input.selectionStart, input.selectionEnd, input.selectionDirection,
      ])).toEqual([2, 7, 'backward']);
    }

    const profile = header.getByRole('button', { name: 'アカウントメニュー', exact: true });
    await profile.press('Enter');
    await header.getByRole('group', { name: 'アカウント操作' }).getByRole('button', { name: '設定', exact: true }).click();
    const settings = page.getByRole('dialog', { name: '設定', exact: true });
    await expect(settings).toBeVisible();
    await page.keyboard.press('Control+k');
    await expect(history).toHaveCount(0);
    await settings.getByRole('button', { name: '閉じる', exact: true }).click();
    await expect(settings).toBeHidden();
    await expect(profile).toBeFocused();

    const outgoing: string[] = [];
    page.on('request', request => {
      const { pathname } = new URL(request.url());
      if (request.method() === 'POST' && /^\/api\/chats(?:$|\/[^/]+\/messages$)/.test(pathname)) outgoing.push(pathname);
    });
    await newControl.press('Enter');
    await expect.poll(() => new URL(page.url()).searchParams.get('chatId')).toBeNull();
    await expect(composer).toBeVisible();
    await expectNoSidebarWidth(page);
    expect(outgoing).toEqual([]);

    await toggle.press('Enter');
    await expect(aside).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(toggle).toBeFocused();
    expect(await toggle.evaluate((node, original) => node === original, originalToggle)).toBe(true);
    await expect(aside.getByRole('button', { name: title, exact: true })).toBeVisible();
  } finally {
    await app.cleanup();
  }
});

test('desktop collapse survives reload but is scoped to the signed-in owner', async ({ page }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    await seedChat(app, username, title);
    const secondTitle = '別の利用者の履歴';
    await seedChat(app, secondUsername, secondTitle);
    const toggle = toggleIn(page);
    const aside = page.locator('#main-sidebar');
    await signIn(page, app.baseUrl, username);
    await expect(aside.getByRole('button', { name: title, exact: true })).toBeVisible();
    await toggle.press('Enter');
    await expectNoSidebarWidth(page);
    await page.reload();
    await expectNoSidebarWidth(page);

    await signIn(page, app.baseUrl, secondUsername);
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(aside.getByRole('button', { name: secondTitle, exact: true })).toBeVisible();
    await expect(aside.getByText(title, { exact: true })).toHaveCount(0);

    await signIn(page, app.baseUrl, username);
    await expectNoSidebarWidth(page);
    await toggle.press('Enter');
    await expect(aside.getByRole('button', { name: title, exact: true })).toBeVisible();
    await expect(aside.getByText(secondTitle, { exact: true })).toHaveCount(0);
  } finally {
    await app.cleanup();
  }
});
