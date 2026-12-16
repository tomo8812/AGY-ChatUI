import { expect, test, type Locator, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const username = 'qa_prompt_inspection';
const title = '本文を確認する会話';
const selectedText = '観測地点の緯度';
const prompt = `次の項目を確認してください。\n\n**${selectedText}**と時刻だけを記録します。`;
const answer = 'これは共有対象ではない別の回答です。';
const draft = '未送信なので共有しない下書きです。';
const menuName = 'メッセージ操作';
const shareName = 'メッセージを共有';

function activate(locator: Locator, touch: boolean) {
  return touch ? locator.tap() : locator.click();
}

async function openMenu(page: Page, bubble: Locator, touch: boolean, keyboard = false) {
  const menu = page.getByRole('menu', { name: menuName, exact: true });
  const body = bubble.locator('.user-text');
  if (touch) {
    await body.scrollIntoViewIfNeeded();
    const rect = (await body.boundingBox())!;
    await body.dispatchEvent('pointerdown', {
      pointerId: 61, pointerType: 'touch', isPrimary: true, buttons: 1, bubbles: true,
      clientX: rect.x + 8, clientY: rect.y + Math.min(12, rect.height / 2),
    });
    await expect(menu).toBeVisible();
    await body.dispatchEvent('pointerup', { pointerId: 61, pointerType: 'touch', bubbles: true });
  } else if (keyboard) {
    await bubble.press('Shift+F10');
  } else {
    await body.click({ button: 'right' });
  }
  await expect(menu).toBeVisible();
  return menu;
}

test('sent prompt selection and native share include only that message; remote deletion dismisses inspection', async ({ page, context, hasTouch }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { userId, client } = await registerAndSeedAgy(app, username);
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        async writeText(text: string) { sessionStorage.setItem('prompt-fragment', text); },
      } });
      Object.defineProperty(navigator, 'share', { configurable: true, value: async (data: ShareData) => {
        const logged = JSON.parse(sessionStorage.getItem('prompt-share-calls') ?? '[]');
        sessionStorage.setItem('prompt-share-calls', JSON.stringify([...logged, data]));
      } });
    });
    async function createChat(chatTitle: string) {
      const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: chatTitle });
      expect(created.status).toBe(201);
      return created.data.chat.id;
    }
    const chatId = await createChat(title);
    const keptId = await createChat('残す会話');
    const form = new FormData();
    form.append('files', new Blob(['添付ファイル内だけの秘密'], { type: 'text/plain' }), 'sent-private.txt');
    const uploaded = await client.request<{ attachments: NonNullable<Parameters<typeof app.ctx.db.createMessage>[0]['attachments']> }>(
      'POST', `/api/chats/${chatId}/attachments`, form);
    expect(uploaded.status).toBe(201);
    expect(uploaded.data.attachments).toHaveLength(1);
    const now = Date.now();
    app.ctx.db.createMessage({ id: 'inspection-subject', userId, chatId, role: 'user', contentText: prompt,
      status: 'completed', attachments: uploaded.data.attachments, createdAt: now - 2_000 });
    app.ctx.db.createMessage({ id: 'inspection-answer', userId, chatId, role: 'assistant', contentText: answer,
      status: 'completed', createdAt: now - 1_000 });
    app.ctx.db.createMessage({ id: 'inspection-other-prompt', userId, chatId, role: 'user',
      contentText: 'このメッセージも共有対象外です。', status: 'completed', createdAt: now });
    app.ctx.db.createMessage({ id: 'inspection-kept', userId, chatId: keptId, role: 'user',
      contentText: '削除しない別タブの会話です。', status: 'completed', createdAt: now });
    const url = (id: string) => new URL('/?chatId=' + id, app.baseUrl).href;
    await page.goto(url(chatId));
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    const scroller = page.locator('.messages-rail');
    await expect(scroller).toContainText(answer);
    await expect(page.locator('.header-connection-state')).toHaveCount(0);

    const composer = page.getByRole('textbox', { name: 'メッセージ', exact: true });
    await composer.fill(draft);
    await composer.blur();
    await page.locator('.composer-box input[type=file]').setInputFiles({
      name: 'draft-private.txt', mimeType: 'text/plain', buffer: Buffer.from('下書きの添付ファイル'),
    });
    const draftAttachment = page.getByRole('button', { name: 'draft-private.txt を添付から除外', exact: true });
    await expect(draftAttachment).toBeVisible();

    const external: string[] = [];
    const writes: string[] = [];
    const origin = new URL(app.baseUrl).origin;
    page.on('request', request => {
      const target = new URL(request.url());
      if (/^https?:$/.test(target.protocol) && target.origin !== origin) external.push(target.origin);
      if (target.pathname.startsWith('/api/chats/') && !['GET', 'HEAD', 'OPTIONS'].includes(request.method())) {
        writes.push(request.method() + ' ' + target.pathname);
      }
    });

    const bubble = scroller.locator('[data-transcript-message="inspection-subject"] .user-bubble');
    await expect(bubble.getByText('sent-private.txt', { exact: true })).toBeVisible();
    const shares = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('prompt-share-calls') ?? '[]'));
    const clipboard = () => page.evaluate(() => sessionStorage.getItem('prompt-fragment'));

    const menu = await openMenu(page, bubble, hasTouch, true);
    const choose = menu.getByRole('menuitem', { name: 'テキストを選択', exact: true });
    if (hasTouch) {
      await choose.tap();
    } else {
      await expect(menu.getByRole('menuitem', { name: 'コピーする', exact: true })).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await expect(menu.getByRole('menuitem', { name: '本文を下書きに追加', exact: true })).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await expect(choose).toBeFocused();
      await page.keyboard.press('Enter');
    }
    const selector = page.getByRole('dialog', { name: 'テキストを選択', exact: true });
    const selected = selector.getByRole('textbox', { name: 'メッセージの本文', exact: true });
    await expect(selected).toHaveValue(prompt);
    await expect(selected).toHaveJSProperty('readOnly', true);
    await expect(selector.getByLabel('回答の本文', { exact: true })).toHaveCount(0);
    expect(await shares()).toEqual([]);
    expect(await clipboard()).toBeNull();
    await selected.evaluate((field: HTMLTextAreaElement, text) => {
      const start = field.value.indexOf(text);
      field.focus({ preventScroll: true });
      field.setSelectionRange(start, start + text.length);
    }, selectedText);
    await activate(selector.getByRole('button', { name: '選択範囲をコピー', exact: true }), hasTouch);
    await expect.poll(clipboard).toBe(selectedText);
    await page.keyboard.press('Escape');
    await expect(selector).toHaveCount(0);
    await expect(bubble).toBeFocused();

    const selectShare = async () => {
      const actions = await openMenu(page, bubble, hasTouch);
      await activate(actions.getByRole('menuitem', { name: shareName, exact: true }), hasTouch);
      const dialog = page.getByRole('dialog', { name: shareName, exact: true });
      await expect(dialog.getByRole('textbox', { name: 'メッセージの本文', exact: true })).toHaveValue(prompt);
      return dialog;
    };
    const share = await selectShare();
    expect(await shares()).toEqual([]);
    await activate(share.getByRole('button', { name: '共有先を選ぶ', exact: true }), hasTouch);
    await expect.poll(shares).toEqual([{ text: prompt }]);
    await expect(share).toHaveCount(0);
    await expect(bubble).toBeFocused();
    await expect(composer).toHaveValue(draft);
    await expect(draftAttachment).toBeVisible();
    await expect(page).toHaveURL(url(chatId));
    expect(app.ctx.db.listMessages(userId, chatId).map(message => message.id))
      .toEqual(['inspection-subject', 'inspection-answer', 'inspection-other-prompt']);

    // Reopen but do not share. The authoritative deletion in another tab must
    // close the stale preview without sharing, copying, or leaking the draft.
    const stale = await selectShare();
    const mirror = await context.newPage();
    try {
      await mirror.goto(url(keptId));
      await expect(mirror.locator('.messages-rail')).toContainText('削除しない別タブの会話です。');
      await mirror.bringToFront();
      if (hasTouch) await mirror.getByRole('button', { name: 'メニューを開く', exact: true }).tap();
      const actions = mirror.getByRole('button', { name: `「${title}」の操作`, exact: true });
      if (hasTouch) await actions.tap(); else await actions.press('Enter');
      const remove = mirror.getByRole('dialog', { name: `「${title}」の操作`, exact: true })
        .getByRole('button', { name: `「${title}」を削除`, exact: true });
      const [response] = await Promise.all([
        mirror.waitForResponse(response => response.request().method() === 'DELETE' &&
          new URL(response.url()).pathname === `/api/chats/${chatId}`),
        mirror.waitForEvent('dialog').then(dialog => {
          expect(dialog.type()).toBe('confirm');
          expect(dialog.message()).toContain(title);
          return dialog.accept();
        }),
        activate(remove, hasTouch),
      ]);
      expect(response.ok()).toBe(true);
      await page.bringToFront();
      await expect(stale).toHaveCount(0);
      await expect(bubble).toHaveCount(0);
      await expect.poll(() => new URL(page.url()).searchParams.get('chatId')).not.toBe(chatId);
    } finally {
      await mirror.close();
    }
    expect(await shares()).toEqual([{ text: prompt }]);
    expect(await clipboard()).toBe(selectedText);
    expect(external).toEqual([]);
    expect(writes).toEqual([]);
    expect(app.ctx.db.getChat(userId, chatId)).toBeNull();
    expect(app.ctx.db.getChat(userId, keptId)).not.toBeNull();
  } finally {
    await app.cleanup();
  }
});
