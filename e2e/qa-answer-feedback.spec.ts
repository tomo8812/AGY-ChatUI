import { expect, test, type Locator, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const username = 'qa_answer_feedback';
const messageId = 'feedback-reply';
type Rating = 'up' | 'down';
type FeedbackResponse = { feedback: Array<{ messageId: string; rating: Rating }> };

function reply(page: Page, method: string, pathname: string) {
  return page.waitForResponse(response => response.request().method() === method && new URL(response.url()).pathname === pathname);
}

test('answer feedback changes only after saving, survives reload, and can be removed', async ({ page, hasTouch }, info) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  let releaseFailed!: () => void;
  const rejectAfterCheck = new Promise<void>(resolve => { releaseFailed = resolve; });
  try {
    const { userId, client } = await registerAndSeedAgy(app, username);
    const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '評価の確認' });
    expect(created.status).toBe(201);
    const chatId = created.data.chat.id;
    const answer = '観測場所の詳細をまとめました。';
    app.ctx.db.createMessage({ id: messageId, userId, chatId, role: 'assistant',
      status: 'completed', contentText: answer });
    const listPath = '/api/chats/' + chatId + '/answer-feedback';
    const putPath = '/api/chats/' + chatId + '/messages/' + messageId + '/feedback';
    const stored = (rating: Rating | null) => ({ feedback: rating === null ? [] : [{ messageId, rating }] });
    const checkStored = async (rating: Rating | null) => {
      const result = await client.request<FeedbackResponse>('GET', listPath);
      expect(result.status).toBe(200);
      expect(result.data).toEqual(stored(rating));
    };

    await page.goto(new URL('/?chatId=' + chatId, app.baseUrl).href);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    const [initial] = await Promise.all([reply(page, 'GET', listPath),
      page.getByRole('button', { name: 'ログイン', exact: true }).click()]);
    expect(initial.status()).toBe(200);
    expect(await initial.json()).toEqual(stored(null));
    await expect(page.locator('.messages-rail')).toContainText(answer);

    const changes: Array<{ method: string; path: string; body: string | null }> = [];
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(request.method())) {
        changes.push({ method: request.method(), path, body: request.postData() });
      }
    });
    const acpTurns: unknown[] = [];
    const execute = app.ctx.acp.executeTurn.bind(app.ctx.acp);
    app.ctx.acp.executeTurn = (...args) => {
      acpTurns.push(args);
      return execute(...args);
    };
    const actions = page.getByRole('group', { name: '回答の操作', includeHidden: true });
    const up = actions.getByRole('button', { name: '高評価', exact: true, includeHidden: true });
    const down = actions.getByRole('button', { name: '低評価', exact: true, includeHidden: true });
    const press = (target: Locator) => hasTouch ? target.tap() : target.click();
    const dialog = page.getByRole('dialog', { name: '回答を評価', exact: true });
    const reasons = dialog.getByRole('combobox', { name: '評価の理由', exact: true });
    const comment = dialog.getByRole('textbox', { name: /^詳しい内容（任意）/ });
    const save = dialog.getByRole('button', { name: '評価を保存', exact: true });
    await expect(up).toHaveAttribute('aria-pressed', 'false');
    await expect(down).toHaveAttribute('aria-pressed', 'false');

    const [positive] = await Promise.all([reply(page, 'PUT', putPath), press(up)]);
    expect(positive.status()).toBe(200);
    await expect(up).toHaveAttribute('aria-pressed', 'true');
    await expect(down).toHaveAttribute('aria-pressed', 'false');
    await checkStored('up');

    await press(down);
    await expect(dialog).toBeVisible();
    await expect(reasons).toHaveValue('');
    await reasons.selectOption({ label: '不正確または不完全' });
    await comment.fill('取り消すため保存しないメモ');
    await press(dialog.getByRole('button', { name: '閉じる', exact: true }));
    await expect(dialog).toBeHidden();
    await expect(up).toHaveAttribute('aria-pressed', 'true');
    expect(changes.filter(change => change.path === putPath)).toHaveLength(1);
    await checkStored('up');

    await press(down);
    await expect(reasons).toHaveValue('');
    await expect(comment).toHaveValue('');
    await reasons.selectOption({ label: '不正確または不完全' });
    const reason = await reasons.inputValue();
    const note = '試験用の非公開評価メモ：案内に補足が必要です。';
    await comment.fill(note);
    let markFailedRequest!: () => void;
    const failedRequest = new Promise<void>(resolve => { markFailedRequest = resolve; });
    await page.route(url => url.pathname === putPath, async route => {
      markFailedRequest();
      await rejectAfterCheck;
      await route.fulfill({ status: 503, json: { error: 'TEMPORARY', message: '一時的なエラー' } });
    }, { times: 1 });
    const response503 = reply(page, 'PUT', putPath);
    await press(save);
    await failedRequest;
    await expect(up).toHaveAttribute('aria-pressed', 'true');
    await expect(down).toHaveAttribute('aria-pressed', 'false');
    releaseFailed();
    expect((await response503).status()).toBe(503);
    await expect(dialog.getByRole('alert')).toBeVisible();
    await expect(reasons).toHaveValue(reason);
    await expect(comment).toHaveValue(note);
    await checkStored('up');
    await page.screenshot({ path: info.outputPath('answer-feedback-retry.png'), animations: 'disabled' });

    const [negative] = await Promise.all([reply(page, 'PUT', putPath), press(save)]);
    expect(negative.status()).toBe(200);
    await expect(dialog).toBeHidden();
    await expect(up).toHaveAttribute('aria-pressed', 'false');
    await expect(down).toHaveAttribute('aria-pressed', 'true');
    await checkStored('down');
    await press(actions.getByRole('button', { name: '回答を共有', exact: true }));
    const share = page.getByRole('dialog', { name: '回答を共有', exact: true });
    await expect(share.getByLabel('回答の本文', { exact: true })).toHaveValue(answer);
    await press(share.getByRole('button', { name: '閉じる', exact: true }));
    await expect(share).toBeHidden();

    const [reloaded] = await Promise.all([reply(page, 'GET', listPath), page.reload()]);
    expect(reloaded.status()).toBe(200);
    expect(await reloaded.json()).toEqual(stored('down'));
    await expect(down).toHaveAttribute('aria-pressed', 'true');
    const [removed] = await Promise.all([reply(page, 'PUT', putPath), press(down)]);
    expect(removed.status()).toBe(200);
    await expect(dialog).toBeHidden();
    await expect(down).toHaveAttribute('aria-pressed', 'false');
    await expect(up).toHaveAttribute('aria-pressed', 'false');
    await checkStored(null);

    // Quota may refresh on application startup/reload. That is not a
    // conversation write, and must never carry the rating or feedback note.
    const feedbackWrites = changes.filter(change => change.path === putPath);
    expect(changes.filter(change => change.path.startsWith('/api/chats/'))).toEqual(feedbackWrites);
    expect(feedbackWrites.map(({ method }) => method)).toEqual(['PUT', 'PUT', 'PUT', 'PUT']);
    expect(feedbackWrites.map(({ body }) => JSON.parse(body ?? '{}').rating)).toEqual(['up', 'down', 'down', null]);
    for (const change of feedbackWrites.slice(1, 3)) {
      expect(JSON.parse(change.body ?? '{}')).toMatchObject({ reason, details: note });
    }
    expect(changes.some(({ path, body }) => path !== putPath && body?.includes(note))).toBe(false);
    expect(changes.some(({ body }) => body?.includes('取り消すため保存しないメモ'))).toBe(false);
    expect(acpTurns).toEqual([]);
    expect(app.ctx.db.listMessages(userId, chatId).map(({ id, contentText }) => ({ id, contentText })))
      .toEqual([{ id: messageId, contentText: answer }]);
  } finally {
    releaseFailed();
    await app.cleanup();
  }
});
