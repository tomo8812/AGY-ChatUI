import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

test('answer interaction owns the viewport until the explicit latest command', async ({ page }) => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const username = 'reader_viewport';
    const { client, userId } = await registerAndSeedAgy(server, username);
    const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Reader viewport' });
    expect(created.status).toBe(201);
    const chatId = created.data.chat.id, now = Date.now();
    server.ctx.db.createMessage({
      id: 'reader-answer', chatId, userId, clientMessageId: null, role: 'assistant',
      contentText: Array.from({length: 80}, (_, i) => `Paragraph ${i+1}`).join('\n\n') + '\n\nReader control',
      thoughtsText: '', toolCalls: [], attachments: [], artifactIds: [], status: 'completed',
      runId: null, errorMessage: null, createdAt: now, updatedAt: now,
    });
    await page.goto(server.baseUrl + '/?chatId=' + chatId);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    const scroll = page.locator('.messages-scroll');
    const tail = page.getByText('Reader control', { exact: true });
    const latest = page.getByRole('button', { name: /最新へ/ });
    const dimensions = () => scroll.evaluate(node => ({ top: node.scrollTop, distance: node.scrollHeight - node.scrollTop - node.clientHeight }));
    await expect(tail).toBeVisible();
    await expect.poll(async () => (await dimensions()).distance).toBeLessThanOrEqual(24);
    const before = (await dimensions()).top;
    // Claim the same viewport before a layout resize. Expanding the live rail
    // models a late-rendered answer panel; the production ResizeObserver sees it.
    await tail.click();
    await scroll.locator('.messages-rail').evaluate(rail => {
      const block = document.createElement('div');
      block.dataset.readerTest = '';
      block.style.height = '400px';
      rail.append(block);
    });
    await expect(latest).toBeVisible();
    expect(Math.abs((await dimensions()).top - before)).toBeLessThanOrEqual(2);
    // Visiting the tail manually is not a release of ownership.
    await scroll.evaluate(node => { node.scrollTop = node.scrollHeight; });
    await expect(latest).toHaveCount(0);
    const manualTail = (await dimensions()).top;
    await scroll.locator('[data-reader-test]').evaluate(block => { (block as HTMLElement).style.height = '800px'; });
    await expect(latest).toBeVisible();
    expect(Math.abs((await dimensions()).top - manualTail)).toBeLessThanOrEqual(2);
    await latest.click();
    await expect.poll(async () => (await dimensions()).distance).toBeLessThanOrEqual(24);
    await expect(latest).toHaveCount(0);
    await scroll.locator('[data-reader-test]').evaluate(block => { (block as HTMLElement).style.height = '1200px'; });
    await expect.poll(async () => (await dimensions()).distance).toBeLessThanOrEqual(24);
    await expect(latest).toHaveCount(0);
  } finally { await server.cleanup(); }
});
