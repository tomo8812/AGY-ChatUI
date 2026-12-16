import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

test('a sent prompt can be added to the current draft without changing the thread or its attachments', async ({ page, isMobile }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const username = 'restore_prompt_qa';
    const { userId, client } = await registerAndSeedAgy(app, username);
    const { data } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '過去の依頼' });
    const chatId = data.chat.id;
    const original = '以前の依頼の本文です。';
    app.ctx.db.createMessage({ id: 'old-prompt', userId, chatId, role: 'user', status: 'completed', contentText: original });
    await page.goto(new URL('/?chatId=' + chatId, app.baseUrl).href);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();

    const bubble = page.locator('.user-bubble').filter({ hasText: original });
    const body = bubble.locator('.user-text');
    const editor = page.getByRole('textbox', { name: 'メッセージ', exact: true });
    const menu = page.getByRole('menu', { name: 'メッセージ操作' });
    const restore = menu.getByRole('menuitem', { name: '本文を下書きに追加' });
    const existing = 'まだ送っていない下書き。';
    await editor.fill(existing);
    await editor.blur();
    await page.locator('.composer-box input[type=file]').setInputFiles({
      name: 'pending.txt', mimeType: 'text/plain', buffer: Buffer.from('pending draft attachment'),
    });
    const attachment = page.getByRole('button', { name: 'pending.txt を添付から除外' });
    await expect(attachment).toBeVisible();

    const writes: string[] = [];
    page.on('request', request => {
      if (request.method() !== 'GET') writes.push(new URL(request.url()).pathname);
    });
    if (isMobile) {
      await body.scrollIntoViewIfNeeded();
      const rect = (await body.boundingBox())!;
      await body.dispatchEvent('pointerdown', {
        pointerId: 82, pointerType: 'touch', isPrimary: true, buttons: 1,
        clientX: rect.x + 8, clientY: rect.y + rect.height / 2, bubbles: true,
      });
      await expect(menu).toBeVisible();
      await body.dispatchEvent('pointerup', { pointerId: 82, pointerType: 'touch', bubbles: true });
      await restore.tap();
    } else {
      await body.click({ button: 'right' });
      await expect(menu.getByRole('menuitem', { name: 'コピーする' })).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await expect(restore).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(editor).toBeFocused();
    }
    const merged = existing + '\n\n' + original;
    await expect(menu).toHaveCount(0);
    await expect(editor).toHaveValue(merged);
    await expect(attachment).toBeVisible();
    await expect(page.getByText('本文を下書きに追加しました。まだ送信されていません。')).toBeVisible();
    await expect(body).toHaveText(original);
    expect(app.ctx.db.listMessages(userId, chatId).map(msg => [msg.id, msg.contentText])).toEqual([['old-prompt', original]]);
    expect(writes.filter(path => path.endsWith('/messages') || path.endsWith('/attachments'))).toEqual([]);
    await page.reload();
    await expect(editor).toHaveValue(merged);
    await expect(attachment).toBeVisible();
    if (!isMobile) {
      await bubble.getByRole('button', { name: '本文を下書きに追加' }).press('Enter');
      await expect(editor).toHaveValue(merged + '\n\n' + original);
    }
  } finally {
    await app.cleanup();
  }
});
