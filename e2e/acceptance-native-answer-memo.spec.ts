import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

test('native answer follows status and chat scope changes without a source change', async ({ page }) => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const username = 'memo_answer';
    const { client, userId } = await registerAndSeedAgy(server, username);
    // Both chats intentionally contain an identical program, but distinct hosts.
    const nativeSource = '<col><button :action="Action([@ToAssistant(&quot;直接送信の本文&quot;, {scratch:&quot;送らない内部値&quot;})])">送信する</button><button>ラベルを送信</button><icon-button icon="send" label="アイコンで送信" :action="Action([@ToAssistant(&quot;アイコンの本文&quot;)])" /><pressable :action="Action([@ToAssistant(&quot;タイルの本文&quot;)])"><text>タイルで送信</text></pressable></col>';
    const legacySource='<ui:button label="旧形式で送信" onClick={{ type: "submit_to_chat", textExpr: ' + JSON.stringify('"旧形式の本文"') + ' }} />';
    const source=nativeSource+'\n\n'+legacySource;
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
    const action = native.getByRole('button', { name: '送信する' });
    const confirm = native.getByRole('group', { name: '操作の確認' });
    await expect(native.locator('[inert]')).toBeAttached();
    await expect(confirm).toHaveCount(0);
    // Real update path, same content: memo must not hide the status transition.
    const message = server.ctx.db.updateMessage(userId, 'memo-first', { status: 'completed' });
    server.ctx.hub.emitDurable({ userId, chatId: first, type: 'message.updated', payload: { message } });
    await expect(native.locator('[inert]')).toHaveCount(0);
    expect(server.ctx.db.listMessages(userId, first).filter(m => m.role === 'user')).toHaveLength(0);
    const firstSubmit=page.waitForResponse(res => new URL(res.url()).pathname === '/api/chats/' + first + '/messages' && res.request().method() === 'POST');
    await action.click();
    expect((await firstSubmit).ok()).toBe(true);
    await expect(confirm).toHaveCount(0);
    // Move to the other identical answer from the product history. The
    // effective send host must change with the active chat, even if source is equal.
    const open = page.getByRole('button', { name: 'メニューを開く' });
    if (await open.isVisible()) await open.click();
    await page.locator('.sidebar').getByRole('button', { name: 'Memo second', exact: true }).click();
    await expect(page).toHaveURL(new RegExp('chatId=' + second));
    await expect(action).toBeVisible();
    await expect(confirm).toHaveCount(0);
    expect(server.ctx.db.listMessages(userId, second).filter(m => m.role === 'user')).toHaveLength(0);
    const submitted = page.waitForResponse(res => new URL(res.url()).pathname === '/api/chats/' + second + '/messages' && res.request().method() === 'POST');
    await action.press('Enter');
    expect((await submitted).ok()).toBe(true);
    await expect(confirm).toHaveCount(0);
    expect(server.ctx.db.listMessages(userId, first).filter(m => m.role === 'user').map(m => m.contentText)).toEqual(['直接送信の本文']);
    const accepted=['直接送信の本文'];
    for (const [buttonName,body] of [
      ['ラベルを送信','ラベルを送信'],['アイコンで送信','アイコンの本文'],['タイルで送信','タイルの本文'],['旧形式で送信','旧形式の本文']
    ]) {
      const response=page.waitForResponse(res=>new URL(res.url()).pathname==='/api/chats/'+second+'/messages'&&res.request().method()==='POST');
      await page.locator('.assistant-markdown').getByRole('button',{name:buttonName,exact:true}).click();
      expect((await response).ok()).toBe(true);
      await expect(confirm).toHaveCount(0);
      accepted.push(body);
      expect(server.ctx.db.listMessages(userId,second).filter(m=>m.role==='user').map(m=>m.contentText)).toEqual(accepted);
    }
  } finally { await server.cleanup(); }
});
