import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

test('native answer follows status and chat scope changes without a source change', async ({ page }) => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const username = 'memo_answer';
    const { client, userId } = await registerAndSeedAgy(server, username);
    // Both chats intentionally contain an identical program, but distinct hosts.
    const source = '<col><button :action="Action([@ToAssistant(&quot;確認専用の本文&quot;, {scratch:&quot;送らない内部値&quot;})])">確認に進む</button></col>';
    async function seed(title: string, id: string, status: 'streaming' | 'completed') {
      const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title });
      expect(created.status).toBe(201);
      const chatId = created.data.chat.id, now = Date.now();
      server.ctx.db.createMessage({
        id, chatId, userId, clientMessageId: null, role: 'assistant', contentText: source,
        thoughtsText: '', toolCalls: [], attachments: [], artifactIds: [], status, runId: null,
        errorMessage: null, createdAt: now, updatedAt: now,
      });
      return chatId;
    }
    const first = await seed('Memo first', 'memo-first', 'streaming');
    const second = await seed('Memo second', 'memo-second', 'completed');
    await page.goto(server.baseUrl + '/?chatId=' + first);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(page.locator('.sync-badge.warn')).toHaveCount(0);
    const native = page.locator('[data-native-openui]');
    const action = native.getByRole('button', { name: '確認に進む' });
    const confirm = native.getByRole('button', { name: 'この本文を送信' });
    await expect(native.locator('[inert]')).toBeAttached();
    await expect(confirm).toHaveCount(0);
    // Real update path, same content: memo must not hide the status transition.
    const message = server.ctx.db.updateMessage(userId, 'memo-first', { status: 'completed' });
    server.ctx.hub.emitDurable({ userId, chatId: first, type: 'message.updated', payload: { message } });
    await expect(native.locator('[inert]')).toHaveCount(0);
    await action.click();
    await expect(confirm).toBeVisible();
    // Move to the other identical answer from the product history. Neither
    // pending confirmation nor the associated send scope may leak across chats.
    const open = page.getByRole('button', { name: 'メニューを開く' });
    if (await open.isVisible()) await open.click();
    await page.locator('.sidebar').getByRole('button', { name: 'Memo second', exact: true }).click();
    await expect(page).toHaveURL(new RegExp('chatId=' + second));
    await expect(action).toBeVisible();
    await expect(confirm).toHaveCount(0);
    await action.click();
    await expect(confirm).toBeVisible();
    const submitted = page.waitForResponse(res => new URL(res.url()).pathname === '/api/chats/' + second + '/messages' && res.request().method() === 'POST');
    await confirm.click();
    expect((await submitted).ok()).toBe(true);
    expect(server.ctx.db.listMessages(userId, first).filter(m => m.role === 'user')).toHaveLength(0);
    expect(server.ctx.db.listMessages(userId, second).filter(m => m.role === 'user').map(m => m.contentText)).toEqual(['確認専用の本文']);
  } finally { await server.cleanup(); }
});
