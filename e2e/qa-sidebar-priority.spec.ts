import { sidebarAction } from './helpers/sidebarActions.js';
import { expect, test, type Locator } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

test('recent chats are easy to reach without pushing Projects out of view, and only the current chat is marked', async ({ page, hasTouch }, info) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client, userId } = await registerAndSeedAgy(app, 'qa_sidebar_priority');
    const created: string[] = [];
    const now = Date.now() - 100_000;
    for (let i = 0; i < 9; i++) {
      const response = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: `会話 ${i + 1}` });
      expect(response.status).toBe(201);
      const id = response.data.chat.id;
      app.ctx.db.createMessage({ id: `priority-${i}`, userId, chatId: id, role: 'assistant',
        contentText: `会話 ${i + 1} の内容`, status: 'completed' });
      app.ctx.db.updateChat(userId, id, { lastMessageAt: now + i * 1_000 });
      created.push(id);
    }
    for (let i = 0; i < 12; i++) {
      const project = await client.request('POST', '/api/projects', { name: `プロジェクト ${i + 1}` });
      expect(project.status).toBe(201);
    }

    if (hasTouch) await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(`${app.baseUrl}/?chatId=${created[8]}`);
    await page.getByLabel('ユーザー名').fill('qa_sidebar_priority');
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(page.locator('.messages-rail')).toContainText('会話 9 の内容');

    const sidebar = page.locator('#main-sidebar');
    const menu = page.getByRole('button', { name: 'メニューを開く', exact: true });
    const act = (locator: Locator) => hasTouch ? locator.tap() : locator.click();
    if (hasTouch) await menu.tap();
    const recent = sidebar.getByRole('region', { name: '最近のチャット', exact: true });
    const row = (n: number) => sidebar.getByRole('button', { name: `会話 ${n}`, exact: true });
    await expect(recent.locator('.chat-item-main')).toHaveText(['会話 9', '会話 8', '会話 7', '会話 6']);
    await expect(sidebar.locator('.chat-item-main')).toHaveCount(9);
    const projectEntry = sidebar.locator('.project-row-main').first();
    await expect(row(8)).toBeInViewport();
    await expect(projectEntry).toBeInViewport();
    expect(await sidebar.locator('.sidebar-scroll').evaluate(element => element.scrollTop)).toBe(0);
    expect((await row(6).boundingBox())!.y).toBeLessThan((await projectEntry.boundingBox())!.y);
    await expect(row(9)).toHaveAttribute('aria-current', 'page');
    await expect(row(8)).not.toHaveAttribute('aria-current', /.+/);
    await page.screenshot({ path: info.outputPath('sidebar-recent-first.png'), animations: 'disabled' });

    await act(row(8));
    await expect(page.locator('.messages-rail')).toContainText('会話 8 の内容');
    if (hasTouch) await menu.tap();
    await expect(row(8)).toHaveAttribute('aria-current', 'page');
    await expect(sidebar.locator('.chat-item-main[aria-current="page"]')).toHaveCount(1);
    await expect(row(9)).not.toHaveAttribute('aria-current', /.+/);

    const editingRow = recent.locator('.chat-item').filter({ has: page.getByRole('button', { name: '会話 8', exact: true }) });
    if (!hasTouch) {
      // The modal takes focus and the pointer can leave the row. Compare with
      // the pre-click button, not a zero rectangle measured after it disappears.
      await editingRow.hover();
      const more = editingRow.locator('button[data-sidebar-action="more"]');
      const origin = await more.boundingBox();
      expect(origin).not.toBeNull();
      await more.click();
      const panel = page.locator('dialog[open] .mobile-row-menu');
      await expect(panel).toBeVisible();
      await page.mouse.move(page.viewportSize()!.width - 20, 20);
      await expect.poll(async () => {
        const rect = await panel.boundingBox();
        return Boolean(rect && rect.y >= origin!.y + origin!.height
          && rect.y <= origin!.y + origin!.height + 9
          && Math.abs(rect.x - origin!.x) <= 1);
      }).toBe(true);
      await page.keyboard.press('Escape');
      await expect(panel).not.toBeVisible();
    }
    const rename = await sidebarAction(page, editingRow, '会話 8', 'rename');
    await act(rename);
    const editor = sidebar.getByRole('textbox', { name: '新しいチャット名', exact: true });
    await editor.fill('名前を更新した会話');
    await editor.press('Enter');
    await expect(sidebar.getByRole('button', { name: '名前を更新した会話', exact: true })).toHaveAttribute('aria-current', 'page');
    expect(app.ctx.db.getChat(userId, created[7])?.title).toBe('名前を更新した会話');
    await expect(page.locator('.messages-rail')).toContainText('会話 8 の内容');
  } finally { await app.cleanup(); }
});

test('a chat becoming recent in another tab does not move the active title editor', async ({ page, hasTouch }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client, userId } = await registerAndSeedAgy(app, 'qa_sidebar_edit_order');
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const response = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: `連絡事項 ${i + 1}` });
      expect(response.status).toBe(201);
      const id = response.data.chat.id;
      app.ctx.db.createMessage({ id: `edit-order-${i}`, userId, chatId: id, role: 'assistant', contentText: '作業前の連絡', status: 'completed' });
      app.ctx.db.updateChat(userId, id, { lastMessageAt: Date.now() - 10_000 + i });
      ids.push(id);
    }
    await page.goto(`${app.baseUrl}/?chatId=${ids[1]}`);
    await page.getByLabel('ユーザー名').fill('qa_sidebar_edit_order');
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    if (hasTouch) await page.getByRole('button', { name: 'メニューを開く', exact: true }).tap();
    const recent = page.getByRole('region', { name: '最近のチャット', exact: true });
    await expect(recent.locator('.chat-item-main')).toHaveText(['連絡事項 5','連絡事項 4','連絡事項 3','連絡事項 2']);
    const editingRow = recent.locator('.chat-item').filter({ has: page.getByRole('button', { name: '連絡事項 2', exact: true }) });
    const rename = await sidebarAction(page, editingRow, '連絡事項 2', 'rename');
    if (hasTouch) await rename.tap(); else await rename.click();
    const editor = recent.getByRole('textbox', { name: '新しいチャット名', exact: true });
    await editor.fill('見直し中の連絡事項');
    const editingNode = await editor.elementHandle();
    const posted = await client.request('POST', `/api/chats/${ids[0]}/messages`, { text: '別端末からの連絡 [SLEEP_MS:5000]' });
    expect(posted.status).toBe(202);
    // A visible title receipt confirms that the sidebar has applied the
    // other client's changes; it must still keep this editing node.
    const changed = await client.request('PATCH', `/api/chats/${ids[0]}`, { title: '別端末からの連絡事項' });
    expect(changed.status).toBe(200);
    await expect(page.getByRole('button', { name: '別端末からの連絡事項', exact: true })).toBeAttached();
    await expect(editor).toBeFocused();
    await expect(editor).toHaveValue('見直し中の連絡事項');
    expect(await editor.evaluate((node, original) => node === original, editingNode)).toBe(true);
    const handled = await editor.evaluate(node => node.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter', isComposing: true, bubbles: true, cancelable: true,
    })));
    expect(handled).toBe(true);
    await expect(editor).toBeFocused();
    expect(app.ctx.db.getChat(userId, ids[1])?.title).toBe('連絡事項 2');
    await editor.press('Enter');
    await expect(recent.getByRole('button', { name: '別端末からの連絡事項', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '見直し中の連絡事項', exact: true })).toHaveAttribute('aria-current', 'page');
    expect(app.ctx.db.getChat(userId, ids[1])?.title).toBe('見直し中の連絡事項');
  } finally { await app.cleanup(); }
});
