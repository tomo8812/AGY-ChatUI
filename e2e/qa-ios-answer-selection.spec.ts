import { expect, test, type Locator, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const username = 'qa_answer_selection';
const chosen = '星空観測の受付番号';
const first = '# 観測会の案内\n\n出発前に **位置と時刻** を確認してください。\n\n'
  + Array.from({ length: 32 }, (_, i) => `第${i + 1}段落。受付の前に身支度を整え、説明をよくお読みください。`).join('\n\n');
const last = `受付で「${chosen}」を係員にお伝えください。\n\n- 集合場所は正門です。\n- 帰路は足元にご注意ください。\n\n\`\`\`txt\n終了地点\n\`\`\``;
const expectedText = first + '\n\n［インタラクティブUI］\n\n' + last;
const collapseBlankLines = (text: string) => text.replace(/\n{3,}/g, '\n\n');

function activate(locator: Locator, touch: boolean) {
  return touch ? locator.tap() : locator.click();
}

async function pinReadingPosition(trigger: Locator) {
  await trigger.scrollIntoViewIfNeeded();
  await expect(trigger).toBeInViewport();
}

async function cardGeometry(dialog: Locator) {
  return dialog.locator('.modal-card').evaluate(card => {
    const rect = card.getBoundingClientRect();
    const visible = window.visualViewport;
    return {
      x: rect.x, y: rect.y, width: rect.width, height: rect.height,
      viewportX: visible?.offsetLeft ?? 0, viewportY: visible?.offsetTop ?? 0,
      viewportWidth: visible?.width ?? innerWidth, viewportHeight: visible?.height ?? innerHeight,
    };
  });
}

async function setSelection(field: Locator, needle: string, collapsed = false) {
  await field.evaluate((area: HTMLTextAreaElement, { needle, collapsed }) => {
    const start = area.value.indexOf(needle);
    if (start < 0) throw new Error('The guide did not contain the expected copy target');
    area.focus({ preventScroll: true });
    area.setSelectionRange(start, start + (collapsed ? 0 : needle.length));
  }, { needle, collapsed });
}

async function signIn(page: Page, url: string) {
  await page.goto(url);
  await page.getByLabel('ユーザー名').fill(username);
  await page.getByLabel('パスワード').fill('password123');
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
}

test('only iPhone response selection fills the viewport; copying and dismissal preserve the transcript', async ({ page, hasTouch }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: {
        async writeText(value: string) { sessionStorage.setItem('selection-clipboard', value); },
      } });
      Object.defineProperty(navigator, 'share', { value: async () => {
        sessionStorage.setItem('selection-used-share', 'yes');
      } });
    });
    const { userId, client } = await registerAndSeedAgy(app, username);
    const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '観測会' });
    expect(created.status).toBe(201);
    const chatId = created.data.chat.id;
    const now = Date.now();
    const progress = '非公開の途中報告です。\n';
    const answer = first + '\n\n<ui:stat label="非公開のウィジェット識別子" value={3} />\n\n' + last;
    const toolId = 'fixture-tool';
    app.ctx.db.createMessage({ id: 'selection-user', userId, chatId, role: 'user', status: 'completed',
      contentText: 'ユーザーの元の質問です。', createdAt: now - 2_000 });
    app.ctx.db.createMessage({ id: 'selection-answer', userId, chatId, role: 'assistant', status: 'completed',
      contentText: progress + answer, thoughtsText: '非公開の思考です。', createdAt: now - 1_000,
      toolCalls: [{ toolCallId: toolId, title: '非公開のツール出力', status: 'completed' }],
      sessionMessages: [{ messageId: 'selection-session', contentText: '非公開のセッション出力', done: true, updatedAt: now }],
    });
    app.ctx.db.updateMessage(userId, 'selection-answer', { activity: [
      { kind: 'thoughts', offset: 0 }, { kind: 'content', offset: 0 },
      { kind: 'tool', toolCallId: toolId }, { kind: 'content', offset: progress.length }, { kind: 'answer_end' },
    ] });
    app.ctx.db.createMessage({ id: 'selection-following', userId, chatId, role: 'assistant', status: 'completed',
      contentText: Array.from({ length: 24 }, (_, i) => `別の回答の第${i + 1}段落です。`).join('\n\n'), createdAt: now });
    await signIn(page, new URL('/?chatId=' + chatId, app.baseUrl).href);

    const scroller = page.locator('.messages-scroll');
    const actions = page.locator('[data-transcript-message="selection-answer"]')
      .getByRole('group', { name: '回答の操作', exact: true });
    const more = actions.getByRole('button', { name: 'その他の回答操作', exact: true });
    const shareTrigger = actions.getByRole('button', { name: '回答を共有', exact: true });
    await expect(more).toBeVisible();
    const scrollTop = () => scroller.evaluate(el => el.scrollTop);
    const stored = (key: string) => page.evaluate(name => sessionStorage.getItem(name), key);
    const viewports = hasTouch ? [[375, 812], [390, 844], [430, 932]] : [[1280, 720]];

    for (const [width, height] of viewports) {
      await page.setViewportSize({ width, height });
      await pinReadingPosition(more);
      const before = await scrollTop();
      expect(before).toBeGreaterThan(100);
      expect(await scroller.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeGreaterThan(100);
      await page.evaluate(() => sessionStorage.removeItem('selection-clipboard'));
      await activate(more, hasTouch);
      await activate(page.getByRole('dialog', { name: '回答の操作', exact: true })
        .getByRole('button', { name: 'テキストを選択', exact: true }), hasTouch);

      const selector = page.getByRole('dialog', { name: 'テキストを選択', exact: true });
      const field = selector.getByRole('textbox', { name: '回答の本文', exact: true });
      const copy = selector.getByRole('button', { name: '選択範囲をコピー', exact: true });
      await expect(field).toHaveJSProperty('readOnly', true);
      await expect(copy).toBeInViewport();
      expect(collapseBlankLines(await field.inputValue())).toBe(expectedText);
      const card = await cardGeometry(selector);
      if (hasTouch) {
        await expect(selector.getByRole('heading', { name: 'テキストを選択', exact: true })).toBeFocused();
        await expect(selector.getByRole('button', { name: '選択を完了して閉じる', exact: true })).toHaveText('完了');
        expect(await field.evaluate((area: HTMLTextAreaElement) => area.selectionStart === area.selectionEnd)).toBe(true);
        expect(Math.abs(card.x - card.viewportX)).toBeLessThanOrEqual(2);
        expect(Math.abs(card.y - card.viewportY)).toBeLessThanOrEqual(2);
        expect(Math.abs(card.width - width)).toBeLessThanOrEqual(2);
        expect(Math.abs(card.height - height)).toBeLessThanOrEqual(2);
        expect(Math.abs(card.height - card.viewportHeight)).toBeLessThanOrEqual(2);
      } else {
        await expect(field).toBeFocused();
        expect(await field.evaluate((area: HTMLTextAreaElement) =>
          area.selectionStart === 0 && area.selectionEnd === area.value.length)).toBe(true);
        expect(card.width).toBeLessThan(card.viewportWidth * 0.6);
        expect(card.height).toBeLessThan(card.viewportHeight * 0.8);
      }
      // The selection field scrolls separately from the conversation underneath.
      expect(await field.evaluate(area => { area.scrollTop = 500; return area.scrollTop; })).toBeGreaterThan(100);
      expect(Math.abs(await scrollTop() - before)).toBeLessThanOrEqual(2);
      await setSelection(field, chosen, true);
      await activate(copy, hasTouch);
      await expect(selector.getByText('コピーする範囲を選択してください。', { exact: true })).toBeVisible();
      expect(await stored('selection-clipboard')).toBeNull();
      await setSelection(field, chosen);
      await activate(copy, hasTouch);
      await expect.poll(() => stored('selection-clipboard')).toBe(chosen);

      await page.keyboard.press('Escape');
      await expect(selector).toBeHidden();
      await expect(more).toBeFocused();
      await expect.poll(async () => Math.abs(await scrollTop() - before)).toBeLessThanOrEqual(2);

      await activate(shareTrigger, hasTouch);
      const share = page.getByRole('dialog', { name: '回答を共有', exact: true });
      const shareField = share.getByRole('textbox', { name: '回答の本文', exact: true });
      expect(collapseBlankLines(await shareField.inputValue())).toBe(expectedText);
      const shareCard = await cardGeometry(share);
      expect(shareCard.height).toBeLessThan(shareCard.viewportHeight * 0.8);
      if (!hasTouch) expect(shareCard.width).toBeLessThan(shareCard.viewportWidth * 0.6);
      if (hasTouch) expect(shareCard.y - shareCard.viewportY).toBeGreaterThan(60);
      await activate(share.getByRole('button', { name: '閉じる', exact: true }), hasTouch);
      await expect(share).toBeHidden();
      expect(await stored('selection-used-share')).toBeNull();
    }
    expect(app.ctx.db.listMessages(userId, chatId).map(message => message.id))
      .toEqual(['selection-user', 'selection-answer', 'selection-following']);
  } finally {
    await app.cleanup();
  }
});
