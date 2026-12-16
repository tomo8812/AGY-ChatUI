import { expect, test, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';
import { composerActions } from './helpers/chatShellActions.js';

const username = 'qa_escape_stop';
const messageField = (page: Page) => page.getByRole('textbox', { name: 'メッセージ', exact: true });
const stop = (page: Page) => page.getByRole('button', { name: '生成を停止', exact: true });

async function openChat(page: Page, baseUrl: string, chatId: string) {
  await page.goto(new URL('/?chatId=' + chatId, baseUrl).href);
  await page.getByLabel('ユーザー名').fill(username);
  await page.getByLabel('パスワード').fill('password123');
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
  await expect(messageField(page)).toBeEnabled();
}

function recordCancels(page: Page) {
  const paths: string[] = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && /^\/api\/chats\/[^/]+\/runs\/[^/]+\/cancel$/.test(path)) paths.push(path);
  });
  return paths;
}

test('focused Escape stops a running desktop turn once, without losing the partial answer or follow-up draft', async ({ page, hasTouch }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client, userId } = await registerAndSeedAgy(app, username);
    const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '途中の回答を残す' });
    expect(created.status).toBe(201);
    const chatId = created.data.chat.id;
    const field = messageField(page);
    const cancellations = recordCancels(page);
    await openChat(page, app.baseUrl, chatId);
    const prompt = '[ACCEPTANCE_CHAT_STREAM] 途中回答と次の下書きを保持';
    await field.fill(prompt);
    const send = page.getByRole('button', { name: '送信', exact: true });
    if (hasTouch) await send.tap(); else await send.click();
    const answer = page.locator('.assistant-markdown .md-body');
    await expect(answer).toContainText(/\S/);
    await expect(stop(page)).toBeEnabled();
    const run = app.ctx.db.getActiveRunForChat(userId, chatId)!;
    expect(run.status).toBe('running');
    const partial = (await answer.innerText()).trim();
    const draft = 'まだ送信していないフォローアップです。';
    await field.fill(draft);
    await expect(field).toBeFocused();
    await expect(page.getByRole('button', { name: 'フォローアップとして送信', exact: true })).toBeEnabled();

    if (hasTouch) {
      await expect(stop(page)).not.toHaveAttribute('aria-keyshortcuts', 'Escape');
      await field.press('Escape');
      expect(cancellations).toEqual([]);
      expect(app.ctx.db.getRun(userId, run.id)?.status).toBe('running');
      await stop(page).tap(); // The existing explicit mobile stop still works.
    } else {
      await expect(stop(page)).toHaveAttribute('aria-keyshortcuts', 'Escape');
      await field.dispatchEvent('compositionstart', { data: '' });
      await field.press('Escape');
      expect(cancellations).toEqual([]);
      await field.dispatchEvent('compositionend', { data: '確定' });

      await field.selectText();
      await field.press('Escape');
      expect(cancellations).toEqual([]);
      await field.press('End');

      await composerActions(page).click();
      const panel = page.getByRole('group', { name: '添付とスキル', exact: true });
      await expect(panel).toBeVisible();
      await expect(field).toBeFocused();
      await field.press('Escape');
      await expect(panel).toHaveCount(0);
      expect(cancellations).toEqual([]);

      await page.getByRole('button', { name: 'チャット操作', exact: true }).click();
      await page.getByRole('button', { name: 'このチャット内を検索', exact: true }).click();
      const search = page.getByRole('search', { name: 'このチャット内を検索', exact: true });
      await expect(search).toBeVisible();
      await field.focus();
      await field.press('Escape');
      await expect(search).toBeVisible();
      expect(cancellations).toEqual([]);
      await search.getByRole('textbox', { name: 'チャット内の検索語', exact: true }).press('Escape');
      await expect(search).toHaveCount(0);

      expect(app.ctx.db.getRun(userId, run.id)?.status).toBe('running');
      const target = `/api/chats/${chatId}/runs/${run.id}/cancel`;
      let release!: () => void;
      const paused = new Promise<void>(resolve => { release = resolve; });
      await page.route('**' + target, async route => { await paused; await route.continue(); });
      try {
        await field.focus();
        await field.press('End');
        await field.press('Escape');
        await expect.poll(() => cancellations).toEqual([target]);
        await expect(stop(page)).toBeDisabled();
        await field.press('Escape');
        expect(cancellations).toEqual([target]);
      } finally { release(); }
    }

    await expect.poll(() => app.ctx.db.getRun(userId, run.id)?.status).toBe('cancelled');
    await expect(page.getByText('（生成がキャンセルされました）', { exact: true })).toBeVisible();
    await expect(answer).toHaveText(partial);
    await expect(field).toHaveValue(draft);
    expect(cancellations).toEqual([`/api/chats/${chatId}/runs/${run.id}/cancel`]);
    expect(app.ctx.db.listMessages(userId, chatId).filter(message => message.role === 'user').map(message => message.contentText)).toEqual([prompt]);
  } finally { await app.cleanup(); }
});

test('desktop Escape never interrupts a real ACP approval or a queued turn', async ({ page, hasTouch }) => {
  test.skip(hasTouch, 'Desktop-only shortcut safeguards');
  const app = await createTestServer({ installDocRuntime: 'off', maxConcurrentAcp: 1, maxAcpPerUser: 1 });
  try {
    const { client, userId } = await registerAndSeedAgy(app, username);
    const start = async (title: string, text: string) => {
      const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title });
      expect(created.status).toBe(201);
      const chatId = created.data.chat.id;
      const sent = await client.request<{ run: { id: string } }>('POST', `/api/chats/${chatId}/messages`, { text });
      expect(sent.status).toBe(202);
      return { chatId, runId: sent.data.run.id };
    };
    const waiting = await start('承認を待つ会話', '承認が必要です [PERMISSION]');
    await expect.poll(() => app.ctx.db.getRun(userId, waiting.runId)?.status).toBe('awaiting_permission');
    const queued = await start('順番を待つ会話', '前の承認が終わるまで実行しません。');
    expect(app.ctx.db.getRun(userId, queued.runId)?.status).toBe('queued');
    const cancellations = recordCancels(page);
    await openChat(page, app.baseUrl, waiting.chatId);
    const approval = page.getByRole('region', { name: 'ツール実行の承認待ち', exact: true });
    await expect(approval).toBeVisible();
    const field = messageField(page);
    await field.focus();
    await expect(field).toBeFocused();
    await expect(stop(page)).not.toHaveAttribute('aria-keyshortcuts', 'Escape');
    await field.press('Escape');
    await expect(approval).toBeVisible();
    expect(app.ctx.db.listPendingPermissionsForChat(userId, waiting.chatId)).toHaveLength(1);
    expect(cancellations).toEqual([]);

    const aside = page.getByRole('complementary', { name: 'チャットのナビゲーション' });
    await aside.locator('button.chat-item-main').filter({ has: page.getByText('順番を待つ会話', { exact: true }) }).click();
    const queueStop = page.getByRole('button', { name: '待機を取り消す', exact: true });
    await expect(queueStop).toBeVisible();
    await expect(queueStop).not.toHaveAttribute('aria-keyshortcuts', 'Escape');
    await field.focus();
    await expect(field).toBeFocused();
    expect(app.ctx.db.getRun(userId, queued.runId)?.status).toBe('queued');
    expect(app.ctx.db.getRun(userId, waiting.runId)?.status).toBe('awaiting_permission');
    await field.press('Escape');
    await expect(queueStop).toBeVisible();
    expect(app.ctx.db.getRun(userId, queued.runId)?.status).toBe('queued');
    expect(app.ctx.db.getRun(userId, waiting.runId)?.status).toBe('awaiting_permission');
    expect(cancellations).toEqual([]);
  } finally { await app.cleanup(); }
});
