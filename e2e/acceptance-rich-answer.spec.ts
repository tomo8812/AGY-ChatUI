import { expect, test } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createTestServer, seedAuthenticatedMockProfile, TestApiClient } from '../server/tests/helpers/test-harness.js';

test('[R01] renders streamed ACP declarations, requires confirmation for effects, and reopens the saved answer', async ({ page }) => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const client = new TestApiClient(server.baseUrl);
    const username = 'r01_acceptance';
    const password = 'password123';
    const title = 'Proposal acceptance';
    const registration = await client.request<{ user: { id: string } }>('POST', '/api/auth/register', { username, displayName: 'Acceptance User', password });
    expect(registration.status).toBe(201);
    const userId = registration.data.user.id;
    seedAuthenticatedMockProfile(server.ctx, userId);
    const creation = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title });
    expect(creation.status).toBe(201);
    const chatId = creation.data.chat.id;
    const chat = server.ctx.db.getChat(userId, chatId)!;

    const messagePath = '/api/chats/' + chatId + '/messages';
    const artifactPath = '/api/chats/' + chatId + '/artifacts';
    const writes: string[] = [];
    page.on('request', (req) => {
      const pathname = new URL(req.url()).pathname;
      if (req.method() === 'POST' && (pathname === messagePath || pathname === artifactPath)) writes.push(pathname);
    });

    const chatUrl = new URL(server.baseUrl);
    chatUrl.searchParams.set('chatId', chatId);
    await page.goto(chatUrl.href);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill(password);
    const loaded = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/chats/' + chatId && res.request().method() === 'GET');
    await page.getByRole('button', { name: 'ログイン' }).click();
    await expect(page.locator('.header-bar')).toBeVisible();
    await expect(page).toHaveURL(chatUrl.href);
    expect((await loaded).ok()).toBe(true);

    await page.getByPlaceholder(/Antigravity に聞く/).fill('[ACCEPTANCE_RICH_STREAM]');
    await page.getByRole('button', { name: '送信', exact: true }).click();
    const rich = page.locator('[data-rich-inline="true"]');
    await expect(page.getByText('Review the proposed note.', { exact: true })).toBeVisible();
    await expect(page.locator('[data-rich-pending="true"]')).toBeVisible();
    await expect(rich).toHaveCount(0);

    await fs.writeFile(path.join(chat.workspaceDir, '.r01-continue'), '');
    const proposal = rich.getByLabel('Proposal', { exact: true });
    await expect(proposal).toHaveValue('Initial proposal');
    await expect(page.getByText('End of proposal.', { exact: true })).toHaveCount(0);
    await expect(page.getByText('<ui:button label="Escaped example" />', { exact: true })).toBeVisible();
    await expect(page.locator('pre code').filter({ hasText: '<ui:button label="Fenced example" />' })).toBeVisible();
    await expect(rich).toHaveCount(1);
    await expect(page.getByRole('button', { name: /Escaped example|Fenced example/ })).toHaveCount(0);

    await fs.writeFile(path.join(chat.workspaceDir, '.r01-finish'), '');
    await expect(page.getByText('End of proposal.', { exact: true })).toBeVisible();
    const messages = () => server.ctx.db.listMessages(userId, chatId);
    await expect.poll(() => messages().find((m) => m.role === 'assistant')?.status).toBe('completed');
    const answer = messages().find((m) => m.role === 'assistant')!;
    expect(answer.contentText).toContain('<ui state=');
    expect(answer.contentText).toContain('End of proposal.');
    const corrected = 'Proposal revised locally';
    await proposal.fill(corrected);
    await expect(proposal).toHaveValue(corrected);

    async function decide(button: string, accept: boolean, expected: string) {
      const confirmation = page.waitForEvent('dialog');
      const click = rich.getByRole('button', { name: button, exact: true }).click();
      const dialog = await confirmation;
      const shown = dialog.message();
      if (accept) await dialog.accept();
      else await dialog.dismiss();
      await click;
      expect(shown).toContain(expected);
    }
    await decide('Send proposal', false, corrected);
    await decide('Save proposal', false, 'proposal.md');
    expect(writes).toEqual([messagePath]);
    expect(messages().filter((m) => m.role === 'user')).toHaveLength(1);
    expect(server.ctx.db.listArtifactsForChat(userId, chatId)).toHaveLength(0);

    const sent = page.waitForResponse((res) => new URL(res.url()).pathname === messagePath && res.request().method() === 'POST');
    await decide('Send proposal', true, corrected);
    expect((await sent).ok()).toBe(true);
    await expect.poll(() => messages().filter((m) => m.role === 'user').map((m) => m.contentText)).toEqual(['[ACCEPTANCE_RICH_STREAM]', corrected]);
    expect(writes).toEqual([messagePath, messagePath]);

    await page.reload();
    await expect(page.locator('.header-bar')).toBeVisible();
    await expect(page.getByText('Review the proposed note.', { exact: true })).toBeVisible();
    await expect(proposal).toHaveValue('Initial proposal');
    expect(messages().find((m) => m.id === answer.id)?.contentText).toBe(answer.contentText);
    expect(writes).toEqual([messagePath, messagePath]);
    await proposal.fill(corrected);
    const saved = page.waitForResponse((res) => new URL(res.url()).pathname === artifactPath && res.request().method() === 'POST');
    await decide('Save proposal', true, 'proposal.md');
    expect((await saved).status()).toBe(201);
    const artifacts = server.ctx.db.listArtifactsForChat(userId, chatId);
    expect(artifacts.map((a) => a.filename)).toEqual(['proposal.md']);
    const readback = await client.request<string>('GET', '/api/files/' + artifacts[0].id + '/content');
    expect(readback.status).toBe(200);
    expect(readback.data).toBe(corrected);
    expect(writes).toEqual([messagePath, messagePath, artifactPath]);

  } finally {
    await server.cleanup();
  }
});
