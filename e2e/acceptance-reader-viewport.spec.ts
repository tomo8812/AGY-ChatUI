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
    const chromeGeometry = () => page.evaluate(() => ({
      scroll: document.querySelector('.messages-scroll')!.getBoundingClientRect().height,
      dock: document.querySelector('.composer-dock')!.getBoundingClientRect().height,
    }));
    const initialChrome = await chromeGeometry();
    const mobile = await page.evaluate(() => document.documentElement.dataset.layoutMode === 'mobile');
    if (mobile) {
      const layout = await page.locator('.chat-view').evaluate(view => {
        const bounds = view.getBoundingClientRect();
        const transcript = view.querySelector('.messages-scroll')!.getBoundingClientRect();
        const rail = view.querySelector('.messages-rail')!.getBoundingClientRect();
        const dock = view.querySelector('.composer-dock')!;
        const composer = dock.querySelector('.composer-box')!.getBoundingClientRect();
        return { viewportBottom:Math.abs(transcript.bottom-bounds.bottom),
          composerOverlaps: transcript.bottom > composer.bottom,
          tailVisible: rail.bottom <= composer.top,
          dockBackground:getComputedStyle(dock).backgroundColor,
          reserved:Math.abs(parseFloat(getComputedStyle(view.querySelector('.messages-scroll')!).scrollPaddingBottom)-dock.getBoundingClientRect().height) };
      });
      expect(layout.viewportBottom).toBeLessThanOrEqual(1);
      expect(layout.composerOverlaps).toBe(true);
      expect(layout.tailVisible).toBe(true);
      expect(layout.dockBackground).toBe('rgba(0, 0, 0, 0)');
      expect(layout.reserved).toBeLessThanOrEqual(1);
    }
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
    await expect(latest).toHaveCSS('position', 'absolute');
    expect(await chromeGeometry()).toEqual(initialChrome);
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
    if (mobile) {
      const viewport = page.viewportSize()!;
      const input = page.getByRole('textbox', {name:'メッセージ',exact:true});
      // The body-level SDK add menu must remain above the overlapping
      // composer, including when opening it changes the compact form height.
      await page.getByRole('button',{name:'追加',exact:true}).click();
      const pluginItem = page.locator('#composer-add-menu').getByRole('menuitem',{name:'プラグイン',exact:true});
      await expect(pluginItem).toBeVisible();
      await pluginItem.click({trial:true});
      await pluginItem.press('Escape');
      const draft = 'まだ送らない\n'.repeat(12);
      await input.fill(draft);
      await expect(input).toHaveValue(draft);
      const reserveError = () => page.locator('.chat-view').evaluate(view => {
        const transcript = view.querySelector('.messages-scroll')!;
        const dock = view.querySelector('.composer-dock')!;
        return Math.abs(parseFloat(getComputedStyle(transcript).scrollPaddingBottom) - dock.getBoundingClientRect().height);
      });
      await expect.poll(reserveError).toBeLessThanOrEqual(1);
      expect((await chromeGeometry()).dock).toBeGreaterThan(initialChrome.dock);
      await expect.poll(async () => (await dimensions()).distance).toBeLessThanOrEqual(24);

      // A contracted viewport keeps all real composer controls reachable.
      await page.setViewportSize({width:viewport.width,height:480});
      await expect(page.locator('html')).toHaveAttribute('data-keyboard-open','true');
      await expect.poll(reserveError).toBeLessThanOrEqual(1);
      await expect(input).toBeVisible();
      await page.getByRole('button',{name:'送信',exact:true}).click({trial:true});
      await page.locator('.composer-box input[type=file]').setInputFiles({
        name:'reader-test.txt',mimeType:'text/plain',buffer:Buffer.from('reader attachment'),
      });
      const remove = page.getByRole('button',{name:'reader-test.txt を添付から除外',exact:true});
      await expect(remove).toBeVisible();
      await remove.click();
      await expect(remove).toHaveCount(0);
      await expect(input).toHaveValue(draft);
      await page.setViewportSize(viewport);
      await expect(page.locator('html')).not.toHaveAttribute('data-keyboard-open','true');
      await input.fill('');
      await expect.poll(reserveError).toBeLessThanOrEqual(1);
      await expect.poll(async () => (await dimensions()).distance).toBeLessThanOrEqual(24);
    }
  } finally { await server.cleanup(); }
});
