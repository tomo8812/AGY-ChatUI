import { expect, test, type Locator, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const username = 'qa_active_chats';
const activeLabel = '進行中のチャット';

function activate(locator: Locator, hasTouch: boolean) {
  return hasTouch ? locator.tap() : locator.click();
}

async function openActiveChats(page: Page, hasTouch: boolean) {
  const sidebar = page.getByRole('complementary', { name: 'チャットのナビゲーション' });
  const entry = sidebar.getByRole('button', { name: activeLabel, exact: true });
  if (hasTouch) {
    const menu = page.getByRole('button', { name: 'メニューを開く', exact: true });
    if (await menu.isVisible()) await menu.tap();
    const explore = sidebar.getByRole('button', { name: '機能を探す', exact: true });
    await expect(explore).toBeVisible();
    if (await explore.getAttribute('aria-expanded') === 'false') {
      await expect(entry).toHaveCount(0);
      await explore.tap();
    }
  }
  await activate(entry, hasTouch);
  const dialog = page.getByRole('dialog', { name: activeLabel, exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

test('active chats lists an actual pending ACP permission and clears only after the native rejection', async ({ page, hasTouch }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client, userId } = await registerAndSeedAgy(app, username);
    const waitingTitle = '承認が必要な会話';
    const completedTitle = '完了した会話';
    const prompt = 'ファイルを作成する前に確認する [PERMISSION]';

    async function startChat(title: string, text: string) {
      const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title });
      expect(created.status).toBe(201);
      const chatId = created.data.chat.id;
      const sent = await client.request<{ run: { id: string } }>('POST', `/api/chats/${chatId}/messages`, { text });
      expect(sent.status).toBe(202);
      return { chatId, runId: sent.data.run.id };
    }

    const completed = await startChat(completedTitle, '完了する普通の質問');
    await expect.poll(() => app.ctx.db.getRun(userId, completed.runId)?.status).toBe('completed');
    const waiting = await startChat(waitingTitle, prompt);
    await expect.poll(() => app.ctx.db.getActiveRunForChat(userId, waiting.chatId)?.status).toBe('awaiting_permission');
    const [pending] = app.ctx.db.listPendingPermissionsForChat(userId, waiting.chatId);
    expect(pending.runId).toBe(waiting.runId);
    const permissionPath = `/api/chats/${waiting.chatId}/permissions/${pending.id}`;

    // Open the completed conversation first. The list must discover the other
    // chat from the owner's synchronized summaries, not the selected transcript.
    await page.goto(new URL('/?chatId=' + completed.chatId, app.baseUrl).href);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(page.locator('.messages-rail')).toContainText('完了する普通の質問');
    await expect(page.locator('.header-connection-state')).toHaveCount(0);

    const writes: string[] = [];
    page.on('request', request => {
      const url = new URL(request.url());
      const method = request.method();
      // The existing run.finished handler may refresh the quota cache;
      // this is independent of navigating or mutating a conversation.
      if (method === 'POST' && url.pathname === '/api/quota/refresh') return;
      if (url.pathname.startsWith('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
        writes.push(`${method} ${url.pathname}`);
      }
    });
    const messages = (chatId: string) => app.ctx.db.listMessages(userId, chatId).map(({ id }) => id);
    const before = { completed: messages(completed.chatId), waiting: messages(waiting.chatId) };

    const dialog = await openActiveChats(page, hasTouch);
    const awaiting = dialog.getByRole('region', { name: '確認待ち', exact: true });
    await expect(dialog.getByRole('listitem')).toHaveCount(1);
    await expect(dialog.getByRole('button', { name: completedTitle, exact: true })).toHaveCount(0);
    await activate(awaiting.getByRole('button', { name: waitingTitle, exact: true }), hasTouch);
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(new URL('/?chatId=' + waiting.chatId, app.baseUrl).href);
    await expect(page.locator('.messages-rail')).toContainText(prompt);
    const permission = page.getByRole('region', { name: 'ツール実行の承認待ち', exact: true });
    await expect(permission).toBeVisible();
    expect(writes).toEqual([]);
    expect(app.ctx.db.getPermission(userId, pending.id)?.status).toBe('pending');

    const responded = page.waitForResponse(response =>
      response.request().method() === 'POST' && new URL(response.url()).pathname === permissionPath);
    await activate(permission.getByRole('button', { name: '拒否', exact: true }), hasTouch);
    expect((await responded).ok()).toBe(true);
    await expect(permission).toHaveCount(0);
    await expect(page.locator('.messages-rail')).toContainText('操作が拒否されたため、ファイルは作成しませんでした。');

    const empty = await openActiveChats(page, hasTouch);
    await expect(empty.getByText('該当するチャットはありません。', { exact: true })).toBeVisible();
    await expect(empty.getByRole('listitem')).toHaveCount(0);
    expect(writes).toEqual(['POST ' + permissionPath]);
    expect(app.ctx.db.getPermission(userId, pending.id)).toMatchObject({ status: 'resolved', selectedOptionId: 'reject_once' });
    expect(app.ctx.db.getActiveRunForChat(userId, waiting.chatId)).toBeNull();
    expect(app.ctx.db.getRun(userId, waiting.runId)?.status).toBe('completed');
    expect(app.ctx.db.findArtifactByRelPath(userId, waiting.chatId, 'created-by-tool.md')).toBeFalsy();
    expect({ completed: messages(completed.chatId), waiting: messages(waiting.chatId) }).toEqual(before);
  } finally {
    await app.cleanup();
  }
});
