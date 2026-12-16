import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

test('the current conversation exports only visible message text on phone and desktop', async ({ page, hasTouch }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: {
        async writeText(text: string) { sessionStorage.setItem('qa-conversation-copy', text); },
      } });
      Object.defineProperty(navigator, 'share', { value: async (data: ShareData) => {
        sessionStorage.setItem('qa-conversation-share-input', JSON.stringify(data));
        if (sessionStorage.getItem('qa-conversation-share-abort') === 'true') {
          throw new DOMException('User dismissed the share sheet', 'AbortError');
        }
        sessionStorage.setItem('qa-conversation-share-completed', 'true');
      } });
    });
    const username = 'qa_conversation_export';
    const { userId, client } = await registerAndSeedAgy(app, username);
    const current = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '書き出す会話' });
    const other = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '別の会話' });
    const chatId = current.data.chat.id;
    const question = '見積もりを教えてください 🧾\n~~~\nこの文字もそのまま残してください。';
    const reply = '見積もりは税込みで三千円です。';
    const thought = '内部思考だけの識別子';
    const commentary = '内部経過だけの識別子';
    const otherText = '別の会話だけの識別子';
    const systemText = 'システム発言だけの識別子';
    const widgetText = '操作UIだけの識別子';
    const fencedCode = '\x60\x60\x60text\n<ui:stat label="これはコード例" value={9} />\n\x60\x60\x60';
    const now = Date.now();
    app.ctx.db.createMessage({ id: 'export-other', userId, chatId: other.data.chat.id, role: 'user',
      status: 'completed', contentText: otherText, createdAt: now - 3000 });
    app.ctx.db.createMessage({ id: 'export-system', userId, chatId, role: 'system',
      status: 'completed', contentText: systemText, createdAt: now - 2500 });
    app.ctx.db.createMessage({ id: 'export-question', userId, chatId, role: 'user',
      status: 'completed', contentText: question, createdAt: now - 2000 });
    const content = reply + '\n\n<ui:stat label="' + widgetText + '" value={3} />\n\n' + fencedCode;
    app.ctx.db.createMessage({ id: 'export-reply', userId, chatId, role: 'assistant',
      status: 'completed', thoughtsText: thought, contentText: commentary + content, createdAt: now - 1000 });
    app.ctx.db.updateMessage(userId, 'export-reply', { activity: [
      { kind: 'content', offset: 0 },
      { kind: 'thoughts', offset: 0 },
      { kind: 'content', offset: commentary.length },
      { kind: 'answer_end' },
    ] });

    await page.goto(new URL('/?chatId=' + chatId, app.baseUrl).href);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(page.locator('[data-rich-node-type="stat"]')).toContainText(widgetText);

    const writes: string[] = [];
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(request.method())) {
        writes.push(request.method() + ' ' + path);
      }
    });
    const tools = page.getByRole('button', { name: 'チャット操作', exact: true });
    if (hasTouch) await tools.tap(); else await tools.click();
    const exportName = '会話の本文を書き出す';
    await page.getByRole('button', { name: exportName, exact: true }).click();
    const dialog = page.getByRole('dialog', { name: exportName, exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('2件の発言', { exact: true })).toBeVisible();
    const field = dialog.getByRole('textbox', { name: '書き出す会話の本文' });
    await expect(field).not.toBeEditable();
    const preview = await field.inputValue();
    expect(preview).toContain('ユーザー\n' + question);
    expect(preview).toContain('回答\n' + reply);
    expect(preview.indexOf(question)).toBeLessThan(preview.indexOf(reply));
    expect(await page.evaluate(() => sessionStorage.getItem('qa-conversation-copy'))).toBeNull();

    await dialog.getByRole('button', { name: '全文をコピー', exact: true }).click();
    await expect(dialog.getByRole('status')).toHaveText('会話の本文をコピーしました。');
    const copied = await page.evaluate(() => sessionStorage.getItem('qa-conversation-copy'));
    expect(copied).toBe(preview);

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      dialog.getByRole('button', { name: 'Markdownで保存', exact: true }).click(),
    ]);
    expect(download.suggestedFilename()).toBe('会話.md');
    const file = await download.path();
    const markdown = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(file!));
    expect(markdown).toMatch(/^# 会話の本文\n/);
    expect(markdown).toContain('## ユーザー\n\n~~~~\n' + question + '\n~~~~');
    expect(markdown).toContain('## 回答\n\n~~~\n' + reply);
    expect(markdown).toContain(fencedCode + '\n~~~');
    for (const exported of [preview, markdown]) {
      expect(exported).toContain(fencedCode);
      expect(exported).toContain('［インタラクティブUI］');
      for (const excluded of [thought, commentary, widgetText, otherText, systemText]) {
        expect(exported).not.toContain(excluded);
      }
    }

    const [word] = await Promise.all([
      page.waitForEvent('download'),
      dialog.getByRole('button', { name: 'Wordで保存', exact: true }).click(),
    ]);
    expect(word.suggestedFilename()).toBe('会話.docx');
    const wordFile = await word.path();
    const parts = unzipSync(await readFile(wordFile!));
    expect(Object.keys(parts).sort()).toEqual(['[Content_Types].xml', '_rels/.rels', 'word/document.xml']);
    const document = strFromU8(parts['word/document.xml']!);
    expect(document).toContain(reply);
    expect(document).toContain(question.split('\n')[0]);
    expect(document).toContain('［インタラクティブUI］');
    expect(document).toContain('&lt;ui:stat label="これはコード例" value={9} /&gt;');
    for (const excluded of [thought, commentary, widgetText, otherText, systemText]) {
      expect(document).not.toContain(excluded);
    }

    const share = dialog.getByRole('button', { name: '共有先を選ぶ', exact: true });
    const shareInput = () => page.evaluate(() => sessionStorage.getItem('qa-conversation-share-input'));
    const shareCompleted = () => page.evaluate(() => sessionStorage.getItem('qa-conversation-share-completed'));
    expect(await shareInput()).toBeNull();
    await page.evaluate(() => sessionStorage.setItem('qa-conversation-share-abort', 'true'));
    await share.click();
    await expect.poll(shareInput).toBe(JSON.stringify({ text: preview }));
    expect(await shareCompleted()).toBeNull();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('status')).toBeEmpty();
    await page.evaluate(() => sessionStorage.removeItem('qa-conversation-share-abort'));
    await share.click();
    await expect.poll(shareCompleted).toBe('true');
    expect(await shareInput()).toBe(JSON.stringify({ text: preview }));
    expect(writes).toEqual([]);
  } finally {
    await app.cleanup();
  }
});
