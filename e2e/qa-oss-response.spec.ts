import { expect, test, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const username = 'qa_response_actions';
async function signIn(page: Page, url: string) {
  await page.goto(url);
  await page.getByLabel('ユーザー名').fill(username);
  await page.getByLabel('パスワード').fill('password123');
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
}

test('reply actions preview only the public answer and copy only selected text', async ({ page }, info) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'share', { value: async (data: ShareData) => {
        sessionStorage.setItem('shared', JSON.stringify(data));
      } });
      Object.defineProperty(navigator, 'clipboard', { value: {
        async writeText(text: string) { sessionStorage.setItem('copied', text); },
      } });
    });
    const { userId, client } = await registerAndSeedAgy(app, username);
    const { data } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '今週の予定' });
    const chatId = data.chat.id;
    app.ctx.db.createMessage({ id: 'qa-question', userId, chatId, role: 'user', status: 'completed',
      contentText: '今週の予定をまとめてください。', createdAt: Date.now() - 500 });
    app.ctx.db.createMessage({ id: 'qa-reply', userId, chatId, role: 'assistant', status: 'completed',
      thoughtsText: '確認メモ', contentText: '打ち合わせが3件あります。\n\n<ui:stat label="件数" value={3} />\n\n次は金曜日です。' });
    await signIn(page, new URL('/?chatId=' + chatId, app.baseUrl).href);
    const actions = page.getByRole('group', { name: '回答の操作' });
    await expect(actions.getByRole('button')).toHaveCount(5);
    await expect(page.locator('[data-rich-node-type="stat"]')).toContainText('件数');
    await page.screenshot({ path: info.outputPath('thread.png'), animations: 'disabled' });

    await actions.getByRole('button', { name: '回答を共有' }).click();
    const share = page.getByRole('dialog', { name: '回答を共有' });
    // Portal drag events must not reach the underlying composer; ordinary
    // text drops must retain their browser behavior even in the chat itself.
    const drops = await share.evaluate(dialog => {
      const drop = (target: Element, file: boolean) => {
        const dataTransfer = new DataTransfer();
        if (file) dataTransfer.items.add(new File(['sample'], 'never-upload.txt'));
        else dataTransfer.setData('text/plain', 'sample');
        return target.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }));
      };
      return [drop(dialog, true), drop(document.querySelector('.chat-view')!, false)];
    });
    expect(drops).toEqual([true, true]);
    const body = await share.getByLabel('回答の本文').inputValue();
    expect(body).toContain('打ち合わせ');
    expect(body).toContain('次は金曜日');
    expect(body).not.toMatch(/確認メモ|<ui:|今週の予定/);
    expect(await page.evaluate(() => sessionStorage.getItem('shared'))).toBeNull();
    await share.getByRole('button', { name: '共有先を選ぶ' }).click();
    await expect(share).toBeHidden();
    expect(await page.evaluate(() => sessionStorage.getItem('shared'))).toBe(JSON.stringify({ text: body }));
    await actions.getByRole('button', { name: 'その他の回答操作' }).click();
    await page.getByRole('button', { name: 'テキストを選択' }).click();
    const selected = page.getByLabel('回答の本文');
    const copy = page.getByRole('button', { name: '選択範囲をコピー' });
    await selected.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(1, 1));
    await copy.click();
    expect(await page.evaluate(() => sessionStorage.getItem('copied'))).toBeNull();
    await selected.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(0, 5));
    await copy.click();
    expect(await page.evaluate(() => sessionStorage.getItem('copied'))).toBe('打ち合わせ');
  } finally {
    await app.cleanup();
  }
});

test('desktop model header and composer share a single acknowledged selection', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Desktop only');
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    await registerAndSeedAgy(app, username);
    await signIn(page, app.baseUrl);
    const model = page.locator('.header-model-trigger');
    await expect(model).toContainText('Gemini 2.5 Pro');
    await model.click();
    const list = page.getByRole('dialog', { name: 'モデル選択' });
    await expect(list.getByRole('option', { name: 'Gemini 2.5 Pro' })).toHaveAttribute('aria-selected', 'true');
    const anchor = (await model.boundingBox())!;
    const panel = (await list.boundingBox())!;
    expect(Math.abs(panel.x - anchor.x)).toBeLessThan(16);
    expect(panel.y).toBeGreaterThanOrEqual(anchor.y + anchor.height);
    await page.keyboard.press('Escape');
    await expect(list).toBeHidden();
    await expect(model).toBeFocused();
    await model.click();
    await list.getByRole('option', { name: 'Gemini 2.5 Flash' }).click();
    await expect(model).toContainText('Gemini 2.5 Flash');
    await expect(page.locator('.effort-trigger-btn')).toContainText('Gemini 2.5 Flash');
    await expect(list).toBeHidden();
    await expect(model).toBeFocused();
  } finally {
    await app.cleanup();
  }
});

test('long phone drafts fill the visible viewport without replacing the textarea', async ({ page, isMobile }, info) => {
  test.skip(!isMobile, 'Phone only');
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    await registerAndSeedAgy(app, username);
    await signIn(page, app.baseUrl);
    const editor = page.getByRole('textbox', { name: 'メッセージ', exact: true });
    const expand = page.getByRole('button', { name: '入力欄を拡大' });
    const shrink = page.getByRole('button', { name: '入力欄を縮小' });
    const short = '👨‍👩‍👧'.repeat(180);
    const long = '日本語の長い文章です。\n'.repeat(65);
    for (const width of [375, 390, 430]) {
      await page.setViewportSize({ width, height: width === 375 ? 812 : width === 430 ? 932 : 844 });
      await editor.fill(short);
      await expect(expand).toHaveCount(0);
      await editor.fill(long);
      await expect(expand).toBeVisible();
      await editor.evaluate((field: HTMLTextAreaElement) => {
        field.dataset.keepMe = 'yes';
        field.setSelectionRange(2, 6);
      });
      const before = (await editor.boundingBox())!;
      const hit = (await expand.boundingBox())!;
      expect(Math.min(hit.height, hit.width)).toBeGreaterThanOrEqual(44);
      expect(hit.y).toBeLessThan(before.y + 10);
      await expand.tap();
      await expect(shrink).toBeVisible();
      await expect(editor).toBeFocused();
      await expect(editor).toHaveAttribute('data-keep-me', 'yes');
      await expect(editor).toHaveValue(long);
      expect(await editor.evaluate((field: HTMLTextAreaElement) => [field.selectionStart, field.selectionEnd])).toEqual([2, 6]);
      expect((await editor.boundingBox())!.height).toBeGreaterThan(before.height + 40);
      const fullscreen = page.locator('.composer-dock[data-phone-full-editor]');
      const screen = await fullscreen.boundingBox();
      expect(screen?.width).toBe(width);
      expect(screen?.height).toBe(page.viewportSize()!.height);
      await expect(page.locator('.chat-shell-header')).not.toBeVisible();
      const send = page.getByRole('button', { name: '送信', exact: true });
      await expect(send).toBeVisible();
      const sendRect = (await send.boundingBox())!;
      const sendInset = screen!.y + screen!.height - (sendRect.y + sendRect.height);
      expect(sendInset).toBeGreaterThanOrEqual(0);
      expect(sendInset).toBeLessThanOrEqual(30);
      if (width === 390) await page.screenshot({ path: info.outputPath('expanded.png'), animations: 'disabled' });
      await shrink.tap();
      await expect(expand).toBeVisible();
      await expect(editor).toHaveValue(long);
      expect((await editor.boundingBox())!.height).toBeLessThanOrEqual(before.height + 1);
    }
  } finally {
    await app.cleanup();
  }
});
