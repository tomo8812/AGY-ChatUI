import { expect, test, type Locator, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const username = 'qa_archive_chats';
const sidebar = (page: Page) => page.locator('#main-sidebar');
const row = (page: Page, title: string) => sidebar(page).locator('.chat-item-main').filter({ hasText: title });
const archiveLabel = 'アーカイブ済みのチャット';

async function openThread(page: Page, url: string) {
  await page.goto(url);
  const login = page.getByRole('button', { name: 'ログイン', exact: true });
  const composer = page.getByRole('textbox', { name: 'メッセージ', exact: true });
  await expect(login.or(composer)).toBeVisible();
  if (await login.isVisible()) {
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await login.click();
  }
  await expect(composer).toBeVisible();
  await expect(page.locator('.header-connection-state')).toHaveCount(0);
}

async function showHistory(page: Page, hasTouch: boolean) {
  if (hasTouch && !(await sidebar(page).getAttribute('class'))?.split(' ').includes('open')) {
    await page.getByRole('button', { name: 'メニューを開く', exact: true }).tap();
  }
  await expect(sidebar(page).getByRole('button', { name: '履歴を検索', exact: true })).toBeVisible();
}

function press(locator: Locator, hasTouch: boolean) {
  return hasTouch ? locator.tap() : locator.click();
}

async function archiveRow(page: Page, title: string, hasTouch: boolean) {
  // Compact history has a visible overflow button; no synthetic long-press needed.
  await press(sidebar(page).getByRole('button', { name: `「${title}」の操作`, exact: true }), hasTouch);
  const actions = page.getByRole('dialog', { name: `「${title}」の操作`, exact: true });
  await press(actions.getByRole('button', { name: `「${title}」をアーカイブ`, exact: true }), hasTouch);
  await expect(actions).toBeHidden();
  await expect(sidebar(page).getByText('チャットをアーカイブしました。', { exact: true })).toBeVisible();
}

test('archive hides ordinary history without closing the chat; body search and restoration work across tabs', async ({ page, context, hasTouch }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { userId, client } = await registerAndSeedAgy(app, username);
    const title = '旅の下調べ';
    const otherTitle = '残すチャット';
    const phrase = '星空観測の予約番号';
    const current = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title });
    const other = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: otherTitle });
    expect(current.status).toBe(201);
    expect(other.status).toBe(201);
    const chatId = current.data.chat.id;
    app.ctx.db.createMessage({ id: 'archive-search-message', userId, chatId, role: 'user',
      status: 'completed', contentText: '現地では' + phrase + 'が必要です。' });
    app.ctx.db.createMessage({ id: 'archive-unaffected-message', userId, chatId: other.data.chat.id,
      role: 'user', status: 'completed', contentText: 'アーカイブの対象外です。' });
    const url = new URL('/?chatId=' + chatId, app.baseUrl).href;
    await openThread(page, url);

    const mirror = await context.newPage();
    try {
      await openThread(mirror, url);
      await expect(mirror.locator('.messages-rail')).toContainText(phrase);
      await showHistory(mirror, hasTouch);
      await expect(row(mirror, title)).toBeVisible();

      await page.bringToFront();
      await showHistory(page, hasTouch);
      await expect(row(page, title)).toHaveAttribute('aria-current', 'page');
      await archiveRow(page, title, hasTouch);
      for (const tab of [page, mirror]) {
        await expect(row(tab, title)).toHaveCount(0);
        await expect(row(tab, otherTitle)).toBeVisible();
        await expect(tab.locator('.messages-rail')).toContainText(phrase);
        await expect(tab).toHaveURL(url);
      }

      await press(sidebar(page).getByRole('button', { name: '履歴を検索', exact: true }), hasTouch);
      const search = page.getByRole('dialog', { name: 'チャット履歴を検索', exact: true });
      await search.getByRole('searchbox', { name: 'タイトルやメッセージを検索' }).fill(phrase);
      const found = search.getByRole('button', { name: new RegExp(title) });
      await expect(found.locator('mark')).toHaveText(phrase);
      await press(found, hasTouch);
      await expect(search).toBeHidden();
      await expect(page.locator('.messages-rail')).toContainText(phrase);

      await showHistory(page, hasTouch);
      await expect(row(page, title)).toHaveCount(0);
      if (hasTouch) await sidebar(page).getByRole('button', { name: '機能を探す', exact: true }).tap();
      await press(sidebar(page).getByRole('button', { name: archiveLabel, exact: true }), hasTouch);
      const archived = page.getByRole('dialog', { name: archiveLabel, exact: true });
      await expect(archived.getByRole('button', { name: title, exact: true })).toBeVisible();
      await press(archived.getByRole('button', { name: `「${title}」を履歴に戻す`, exact: true }), hasTouch);
      await expect(archived.getByRole('status')).toHaveText('チャットを履歴に戻しました。');
      await expect(archived.getByText('アーカイブ済みのチャットはありません。', { exact: true })).toBeVisible();
      await press(archived.getByRole('button', { name: '閉じる', exact: true }), hasTouch);
      await expect(archived).toBeHidden();
      for (const tab of [page, mirror]) {
        await expect(row(tab, title)).toBeVisible();
        await expect(row(tab, title)).toHaveAttribute('aria-current', 'page');
      }
      expect(app.ctx.db.getChat(userId, chatId)?.archivedAt).toBeNull();
    } finally {
      await mirror.close();
    }
  } finally {
    await app.cleanup();
  }
});

test('an archived chat awaiting native approval stays in the ordinary history until that work settles', async ({ page, hasTouch }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { userId, client } = await registerAndSeedAgy(app, username);
    const title = '承認を待っている会話';
    const { data } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title });
    const chatId = data.chat.id;
    await openThread(page, new URL('/?chatId=' + chatId, app.baseUrl).href);
    await page.getByRole('textbox', { name: 'メッセージ', exact: true }).fill('アーカイブしても操作を待つ [PERMISSION]');
    await press(page.getByRole('button', { name: '送信', exact: true }), hasTouch);
    const permission = page.getByRole('region', { name: 'ツール実行の承認待ち' });
    await expect(permission).toBeVisible();
    const run = app.ctx.db.getActiveRunForChat(userId, chatId)!;
    expect(run.status).toBe('awaiting_permission');

    await showHistory(page, hasTouch);
    await archiveRow(page, title, hasTouch);
    await expect(row(page, title)).toBeVisible();
    await expect(row(page, title)).toContainText('アーカイブ済み・操作待ち');
    expect(app.ctx.db.getRun(userId, run.id)?.status).toBe('awaiting_permission');
    if (hasTouch) await sidebar(page).getByRole('button', { name: 'サイドバーを閉じる', exact: true }).tap();
    await expect(permission).toBeVisible();
    await press(permission.getByRole('button', { name: '拒否', exact: true }), hasTouch);
    await expect(permission).toHaveCount(0);
    await showHistory(page, hasTouch);
    await expect(row(page, title)).toHaveCount(0);
    expect(app.ctx.db.getChat(userId, chatId)?.archivedAt).toEqual(expect.any(Number));
    expect(app.ctx.db.getActiveRunForChat(userId, chatId)).toBeNull();
  } finally {
    await app.cleanup();
  }
});
