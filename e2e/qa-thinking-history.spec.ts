import { expect, test, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

async function scenario(page: Page, args: { longHistory?: boolean; toolOnly?: boolean } = {}) {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const account = await registerAndSeedAgy(app, 'thinking_history');
    const { data } = await account.client.request<{chat:{id:string}}>('POST', '/api/chats', { title: '思考と作業の履歴' });
    const chatId = data.chat.id;
    if (args.longHistory) {
      app.ctx.db.createMessage({
        id: 'history-user', userId: account.userId, chatId, role: 'user',
        status: 'completed', createdAt: Date.now() - 50,
        contentText: Array.from({length: 32}, (_, i) => '手順を確認してください ' + (i + 1)).join('\n'),
      });
      app.ctx.db.createMessage({
        id: 'history-assistant', userId: account.userId, chatId, role: 'assistant',
        status: 'completed', contentText: '手順の確認が終わりました。',
        thoughtsText: Array.from({length: 30}, (_, i) => '確認メモ ' + (i + 1)).join('\n\n'),
      });
    }
    if (args.toolOnly) {
      app.ctx.db.createMessage({
        id: 'tool-only-assistant', userId: account.userId, chatId, role: 'assistant',
        status: 'completed', contentText: '項目を読み取りました。',
        thoughtsText: '',
        toolCalls: [{ toolCallId: 'read-1', status: 'completed', kind: 'read', title: '設定を確認' }],
        activity: [{ kind: 'tool', toolCallId: 'read-1' }, { kind: 'content', offset: 0 }],
      });
    }
    await page.goto(app.baseUrl + '/?chatId=' + chatId);
    await page.getByLabel('ユーザー名').fill('thinking_history');
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(page.getByRole('textbox', { name: 'メッセージ', exact: true })).toBeVisible();
    return app;
  } catch (e) {
    await app.cleanup();
    throw e;
  }
}

test('shows a native thought during generation without opening the work history', async ({ page }) => {
  const app = await scenario(page);
  try {
    await page.getByRole('textbox', { name: 'メッセージ' }).fill('この手順を確認してください。[SLEEP_MS:7500]');
    await page.getByRole('button', { name: '送信', exact: true }).click();
    const panel = page.locator('.messages-scroll .message-activity');
    const summary = panel.locator(':scope > summary.activity-summary').first();
    const thought = /でリクエストを確認しています/;
    await expect(summary).toContainText('作業中');
    await expect(panel).not.toHaveAttribute('open', '');
    await expect(page.locator('.activity-current-preview').getByText(thought)).toBeVisible({timeout: 3000});
    await summary.click();
    await expect(panel.locator('.activity-timeline').getByText(thought)).toBeVisible();
    await expect(page.locator('.activity-current-preview')).toBeHidden();
    await summary.click();
    await expect(page.locator('.activity-current-preview').getByText(thought)).toBeVisible();
    await page.getByRole('button', { name: '生成を停止' }).click();
    await expect(page.getByText('（生成がキャンセルされました）')).toBeVisible();
    await expect(page.locator('.activity-current-preview')).toBeHidden();
    await summary.click();
    await expect(panel.locator('.activity-timeline').getByText(thought)).toBeVisible();
  } finally { await app.cleanup(); }
});

test('opening a long work history near the tail keeps the clicked summary anchored', async ({ page }, info) => {
  const app = await scenario(page, { longHistory: true });
  try {
    const rail = page.locator('.messages-scroll');
    const panel = rail.locator('.message-activity');
    const summary = panel.locator(':scope > summary.activity-summary');
    await expect(summary).toBeInViewport();
    await expect.poll(() => rail.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(3);
    const sampleKey = 'data-qa-activity-frames';
    await summary.evaluate((el, key) => {
      el.addEventListener('click', () => {
        const tops = [el.getBoundingClientRect().top];
        const sample = () => {
          tops.push(el.getBoundingClientRect().top);
          if (tops.length < 9) requestAnimationFrame(sample);
          else el.setAttribute(key, JSON.stringify(tops));
        };
        requestAnimationFrame(sample);
      }, { capture: true, once: true });
    }, sampleKey);
    if (info.project.name === 'iphone-webkit') await summary.tap();
    else await summary.click();
    await expect(panel).toHaveAttribute('open', '');
    await expect(summary).toHaveAttribute(sampleKey, /^\[/);
    const [top, ...positions] = JSON.parse((await summary.getAttribute(sampleKey))!) as number[];
    expect(Math.max(...positions.map(y => Math.abs(y - top)))).toBeLessThan(3);
    await expect(panel.getByText('確認メモ 1', {exact:true})).toBeInViewport();
    await expect(page.getByRole('button', { name: '最新へ' })).toBeVisible();
    await summary.click();
    await expect(panel).not.toHaveAttribute('open', '');
    await expect(summary).toBeInViewport();
    if (info.project.name === 'pc-chromium') {
      await summary.focus();
      await page.keyboard.press('Enter');
      await expect(panel).toHaveAttribute('open', '');
      await expect(summary).toBeFocused();
      await expect(panel.getByText('確認メモ 1', { exact: true })).toBeInViewport();
    } else await summary.tap();
    await page.getByRole('button', { name: '最新へ' }).click();
    await expect.poll(() => rail.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(3);
  } finally { await app.cleanup(); }
});

test('completed work with a tool and no native thoughts does not invent thoughts', async ({ page }) => {
  const app = await scenario(page, { toolOnly: true });
  try {
    const panel = page.locator('.messages-scroll .message-activity');
    await panel.locator(':scope > summary.activity-summary').click();
    await expect(panel.getByText('読み取り 1件')).toBeVisible();
    await expect(page.getByText('項目を読み取りました。')).toBeVisible();
    await expect(panel.locator('.activity-thoughts')).toHaveCount(0);
    await expect(page.locator('.activity-current-preview')).toHaveCount(0);
  } finally { await app.cleanup(); }
});
