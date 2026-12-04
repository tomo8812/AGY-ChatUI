import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

test('[A06] a completed answer surfaces a failed output separately, opens its successful sibling, and restores the warning on reload', async ({ page }) => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  const originalIngest = server.ctx.artifactService.ingestWorkspaceFile.bind(server.ctx.artifactService);
  const privateMarker = '/fixture-internal/summary-ingest-error';
  server.ctx.artifactService.ingestWorkspaceFile = async (params) => {
    if (params.relPath === 'summary.md') throw new Error(privateMarker);
    return originalIngest(params);
  };
  try {
    const username = 'artifact-warning-user';
    const { client, userId } = await registerAndSeedAgy(server, username);
    const chat = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'File warning scenario' });
    expect(chat.status).toBe(201);
    const chatId = chat.data.chat.id;
    const url = new URL(server.baseUrl);
    url.searchParams.set('chatId', chatId);

    await page.goto(url.href);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    const ready = page.waitForResponse((res) =>
      new URL(res.url()).pathname === '/api/chats/' + chatId && res.request().method() === 'GET');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    expect((await ready).ok()).toBe(true);

    const command = '[ARTIFACT] Prepare the report and metrics';
    await page.getByRole('textbox', { name: 'メッセージ', exact: true }).fill(command);
    const send = page.waitForResponse((res) =>
      new URL(res.url()).pathname === '/api/chats/' + chatId + '/messages' && res.request().method() === 'POST');
    await page.getByRole('button', { name: '送信', exact: true }).click();
    const accepted = await send;
    expect(accepted.status()).toBe(202);
    const { run } = await accepted.json() as { run: { id: string } };

    const warning = page.getByRole('status', { name: '成果物の取り込みについて', exact: true });
    await expect(warning).toHaveCount(1);
    await expect(warning).toContainText('summary.md');
    await expect(warning).toContainText('再生成を依頼');
    await expect(page.getByText(privateMarker, { exact: false })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '回答をコピー', exact: true })).toBeVisible();
    expect(server.ctx.db.getRun(userId, run.id)).toMatchObject({ status: 'completed', stopReason: 'end_turn' });

    const assistant = server.ctx.db.listMessages(userId, chatId).find((m) => m.role === 'assistant');
    expect(assistant).toMatchObject({
      status: 'completed', errorMessage: null,
      artifactSyncWarnings: { paths: ['summary.md'], hasOtherFailures: false },
    });
    expect(server.ctx.db.findArtifactByRelPath(userId, chatId, 'summary.md')).toBeFalsy();

    await page.locator('.artifact-pill').filter({ hasText: 'metrics.csv' }).click();
    const viewer = page.getByRole('dialog', { name: 'metrics.csv', exact: true });
    await expect(viewer).toContainText('latency_ms');
    await viewer.getByRole('button', { name: '閉じる', exact: true }).click();
    await page.reload();
    await expect(page).toHaveURL(url.href);
    await expect(warning).toHaveCount(1);
    await expect(warning).toContainText('summary.md');
    await expect(page.locator('.artifact-pill').filter({ hasText: 'metrics.csv' })).toBeVisible();
  } finally {
    await server.cleanup();
  }
});
