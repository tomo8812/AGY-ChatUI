import { expect, test, type Locator } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const viewports = [{ width: 1280, height: 720 }, { width: 1366, height: 768 }, { width: 1440, height: 900 }];

async function expectTwoRows(form: Locator, label: string) {
  const geometry = await form.evaluate(el => {
    const rect = (selector: string) => {
      const { left, right, top, bottom, width, height } = el.querySelector(selector)!.getBoundingClientRect();
      return { left, right, top, bottom, width, height, centerY: top + height / 2 };
    };
    const { left, right, top, bottom } = el.getBoundingClientRect();
    return {
      form: { left, right, top, bottom },
      field: rect(':scope > textarea'), toolbar: rect(':scope > .composer-toolbar'),
      add: rect('.composer-toolbar-left button[aria-label="添付とスキル"]'),
      model: rect('.composer-toolbar-right .effort-trigger-btn'), send: rect('.composer-toolbar-right .send-btn'),
      screen: { width: innerWidth, height: innerHeight },
      overflow: Math.max(el.scrollWidth - el.clientWidth, document.documentElement.scrollWidth - innerWidth),
    };
  });
  const { field, toolbar, add, model, send } = geometry;
  expect(field.width, label).toBeGreaterThanOrEqual(toolbar.width - 2);
  expect(field.bottom, label).toBeLessThanOrEqual(toolbar.top + 1);
  expect(add.left, label).toBeCloseTo(toolbar.left, 0);
  expect(add.right, label).toBeLessThan(model.left);
  expect(model.right, label).toBeLessThanOrEqual(send.left);
  expect(send.right, label).toBeCloseTo(toolbar.right, 0);
  expect(Math.abs(add.centerY - model.centerY), label).toBeLessThan(2);
  expect(Math.abs(add.centerY - send.centerY), label).toBeLessThan(2);
  for (const control of [add, send]) {
    expect(control.width, label).toBeGreaterThanOrEqual(44);
    expect(control.height, label).toBeGreaterThanOrEqual(44);
  }
  expect(geometry.form.left, label).toBeGreaterThanOrEqual(0);
  expect(geometry.form.right, label).toBeLessThanOrEqual(geometry.screen.width);
  expect(geometry.form.bottom, label).toBeLessThanOrEqual(geometry.screen.height);
  expect(geometry.overflow, label).toBeLessThanOrEqual(1);
  return geometry;
}

test('desktop composer stays in two rows in Home and existing conversations at three viewport sizes', async ({ page, isMobile }, info) => {
  test.skip(isMobile, 'Desktop composer only');
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const username = 'qa_web_composer_layout';
    const { client, userId } = await registerAndSeedAgy(app, username);
    const seeded = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '実験ノート' });
    expect(seeded.status).toBe(201);
    const chatId = seeded.data.chat.id;
    app.ctx.db.createMessage({ userId, chatId, id: 'qa-layout-answer', role: 'assistant', status: 'completed',
      contentText: '既存の回答を確認します。' });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await page.goto(app.baseUrl);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();

    const form = page.locator('form.composer-box');
    const field = form.getByRole('textbox', { name: 'メッセージ', exact: true });
    const model = form.locator('.effort-trigger-btn');
    const send = form.getByRole('button', { name: '送信', exact: true });
    const view = page.locator('.chat-view');
    const suggestions = page.getByRole('group', { name: '入力例', exact: true });
    await expect(page.locator('html')).toHaveAttribute('data-layout-mode', 'desktop');
    await expect(model).toContainText('Gemini 2.5 Pro');
    const initialField = await field.elementHandle();
    const initialForm = await form.elementHandle();

    for (const surface of ['home', 'thread'] as const) {
      if (surface === 'thread') {
        await page.getByRole('complementary', { name: 'チャットのナビゲーション' }).getByRole('button', { name: '実験ノート', exact: true }).click();
        await expect(page.getByText('既存の回答を確認します。', { exact: true })).toBeVisible();
        await expect(suggestions).toHaveCount(0);
      } else {
        await expect(page.getByRole('heading', { name: '今日は何をしますか？' })).toBeVisible();
      }
      await expect(view).toHaveAttribute('data-desktop-surface', surface);
      for (const { width, height } of viewports) {
        await page.setViewportSize({ width, height });
        const size = `${surface} ${width}x${height}`;
        await expect(send).toBeDisabled();
        const idle = await expectTwoRows(form, `${size} empty`);
        if (surface === 'home') {
          await expect(suggestions.getByRole('button')).toHaveCount(4);
          const cards = (await suggestions.boundingBox())!;
          expect(cards.y).toBeGreaterThan(idle.form.bottom);
        }
        if (width === 1280) await page.screenshot({ path: info.outputPath(`web-composer-${surface}.png`), animations: 'disabled' });
        await field.fill('入力中の本文');
        await expect(send).toBeEnabled();
        await expectTwoRows(form, `${size} single-line`);
        await field.press('End');
        await field.press('Shift+Enter');
        await page.keyboard.insertText('日本語の2行目');
        await expect(field).toHaveValue('入力中の本文\n日本語の2行目');
        await expect(field).toBeFocused();
        const multiLine = await expectTwoRows(form, `${size} multiline`);
        expect(multiLine.field.height).toBeGreaterThan(idle.field.height);
        expect(await field.evaluate((node, original) => node === original, initialField)).toBe(true);
        expect(await form.evaluate((node, original) => node === original, initialForm)).toBe(true);
        await field.fill('');
      }
    }

    // Shift+Enter and draft clearing must never create a message; the form
    // still sends exactly once through the established thread on plain Enter.
    const draft = '次の手順を確認します。';
    expect(app.ctx.db.listChats(userId).map(chat => chat.id)).toEqual([chatId]);
    expect(app.ctx.db.listMessages(userId, chatId).map(message => message.id)).toEqual(['qa-layout-answer']);
    await field.fill(draft);
    await field.press('Enter');
    await expect.poll(() => app.ctx.db.listMessages(userId, chatId)
      .filter(message => message.role === 'user').map(message => message.contentText)).toEqual([draft]);
    await expect(field).toHaveValue('');
  } finally { await app.cleanup(); }
});
