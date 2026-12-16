import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

test('iPhone drawer isolates keyboard focus and yields to search and settings dialogs', async ({ page }, info) => {
  test.skip(info.project.name !== 'iphone-webkit', 'Requires the iPhone touch layout');
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const username = 'qa_ios_drawer_focus';
    const { client, userId } = await registerAndSeedAgy(app, username);
    const labels = ['研究メモ', '次の予定'];
    const ids: string[] = [];
    for (const label of labels) {
      const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: label });
      expect(created.status).toBe(201);
      const id = created.data.chat.id;
      app.ctx.db.createMessage({ userId, chatId: id, id: `drawer-focus-${ids.length}`, role: 'assistant',
        contentText: label + 'の本文', status: 'completed' });
      ids.push(id);
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(() => {
      const visual = window.visualViewport!;
      const nativeHeight = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(visual), 'height')!.get!.bind(visual);
      let height: number | undefined;
      Object.defineProperty(visual, 'height', { get: () => height ?? nativeHeight() });
      window.addEventListener('qa-drawer-viewport-height', event => {
        height = (event as CustomEvent<number | undefined>).detail;
        visual.dispatchEvent(new Event('resize'));
      });
    });
    await page.goto(new URL(`/?chatId=${ids[0]}`, app.baseUrl).href);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    const panel = page.locator('main.main-pane');
    const rail = panel.locator('.messages-rail');
    const drawer = page.locator('#main-sidebar');
    const menu = page.getByRole('button', { name: 'メニューを開く', exact: true });
    const close = drawer.getByRole('button', { name: 'サイドバーを閉じる', exact: true });
    const settingsControl = drawer.getByRole('button', { name: '設定を開く', exact: true });
    const searchControl = drawer.getByRole('button', { name: '履歴を検索', exact: true });
    const root = page.locator('html');
    const mainX = () => panel.evaluate(node => node.getBoundingClientRect().x);
    const drawerEdge = () => drawer.evaluate(node => node.getBoundingClientRect().right);
    await expect(root).toHaveAttribute('data-device-class', 'mobile-touch');
    await expect(rail).toContainText(labels[0] + 'の本文');

    await test.step('keyboard opening, wrap in both directions, and Escape', async () => {
      await menu.focus();
      await page.keyboard.press('Enter');
      await expect(drawer).toHaveClass(/\bopen\b/);
      await expect(panel).toHaveAttribute('inert', '');
      await expect(close).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(settingsControl).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(close).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(drawer).not.toHaveClass(/\bopen\b/);
      await expect(panel).not.toHaveAttribute('inert', '');
      await expect(menu).toBeFocused();
    });

    await test.step('the exposed band still closes the drawer and leaves the conversation intact', async () => {
      await menu.tap();
      await expect(close).toBeFocused();
      const edge = (await drawer.boundingBox())!;
      const { width, height } = page.viewportSize()!;
      const x = (edge.x + edge.width + width) / 2;
      expect(x).toBeLessThan(width);
      await page.touchscreen.tap(x, height / 2);
      await expect(drawer).not.toHaveClass(/\bopen\b/);
      await expect(panel).not.toHaveAttribute('inert', '');
      await expect(menu).toBeFocused();
      await expect(rail).toContainText(labels[0] + 'の本文');
    });

    await test.step('Escape closes only the native search dialog, then the drawer', async () => {
      await menu.press('Enter');
      await searchControl.press('Enter');
      const searchDialog = page.getByRole('dialog', { name: 'チャット履歴を検索', exact: true });
      const searchField = searchDialog.getByRole('searchbox', { name: 'タイトルやメッセージを検索', exact: true });
      await expect(searchField).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(searchDialog).toHaveCount(0);
      await expect(drawer).toHaveClass(/\bopen\b/);
      await expect(panel).toHaveAttribute('inert', '');
      await expect(searchControl).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(drawer).not.toHaveClass(/\bopen\b/);
      await expect(menu).toBeFocused();
    });

    await test.step('a pinned keyboard viewport keeps the open drawer from shifting the conversation', async () => {
      const editor = panel.locator('form.composer-box textarea');
      const draft = 'キーボードを閉じても残る下書き';
      await editor.fill(draft);
      await editor.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(2, 6, 'backward'));
      const node = await editor.elementHandle();
      const selection = () => editor.evaluate((field: HTMLTextAreaElement) => [field.selectionStart, field.selectionEnd, field.selectionDirection]);
      const before = await selection();
      await expect(editor).toBeFocused();
      const full = await page.evaluate(() => window.visualViewport!.height);
      const changeHeight = (height?: number) => page.evaluate(next => {
        window.dispatchEvent(new CustomEvent('qa-drawer-viewport-height', { detail: next }));
      }, height);
      const dockBottom = () => panel.locator('.composer-dock').evaluate(el => el.getBoundingClientRect().bottom);
      await changeHeight(full - 300);
      await expect(root).toHaveAttribute('data-keyboard-open', 'true');
      await expect(root).toHaveAttribute('data-viewport-pinned', 'true');
      await expect.poll(dockBottom).toBeCloseTo(full - 300, 0);

      await menu.tap();
      await expect(drawer).toHaveClass(/\bopen\b/);
      await expect(panel).toHaveAttribute('inert', '');
      await expect(close).toBeFocused();
      await expect(root).toHaveAttribute('data-keyboard-open', 'true');
      await expect(root).toHaveAttribute('data-viewport-pinned', 'true');
      await expect.poll(mainX).toBeCloseTo(0, 0);
      await expect.poll(dockBottom).toBeCloseTo(full - 300, 0);
      await expect(editor).toHaveValue(draft);
      expect(await selection()).toEqual(before);

      await changeHeight();
      await expect(root).not.toHaveAttribute('data-keyboard-open', 'true');
      await expect(root).not.toHaveAttribute('data-viewport-pinned', 'true');
      const edge = await drawerEdge();
      await expect.poll(mainX).toBeCloseTo(edge, 0);
      await expect(close).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(menu).toBeFocused();
      await expect.poll(mainX).toBeCloseTo(0, 0);
      await expect(editor).toHaveValue(draft);
      expect(await selection()).toEqual(before);
      expect(await editor.evaluate((current, previous) => current === previous, node)).toBe(true);
      expect(app.ctx.db.listMessages(userId, ids[0]).map(message => message.id)).toEqual(['drawer-focus-0']);
      await editor.clear();
      await editor.blur();
    });

    await test.step('settings suspends the push, Escape restores the drawer, and history navigation still opens a real chat', async () => {
      await menu.press('Enter');
      const edge = await drawerEdge();
      await expect.poll(mainX).toBeCloseTo(edge, 0);
      await settingsControl.press('Enter');
      const settings = page.getByRole('dialog', { name: '設定', exact: true });
      await expect(settings).toBeVisible();
      await expect.poll(mainX).toBeCloseTo(0, 0);
      await expect.poll(() => settings.evaluate(node => node.contains(document.activeElement))).toBe(true);
      await page.keyboard.press('Escape');
      await expect(settings).toHaveCount(0);
      await expect(drawer).toHaveClass(/\bopen\b/);
      await expect(panel).toHaveAttribute('inert', '');
      await expect(settingsControl).toBeFocused();
      await expect.poll(mainX).toBeCloseTo(edge, 0);
      const { width, height } = page.viewportSize()!;
      expect(await page.evaluate(({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest('.sidebar-backdrop-native')),
        { x: (edge + width) / 2, y: height / 2 })).toBe(true);
      const row = drawer.getByRole('button', { name: labels[1], exact: true });
      await row.press('Enter');
      await expect(drawer).not.toHaveClass(/\bopen\b/);
      await expect(panel).not.toHaveAttribute('inert', '');
      await expect(rail).toContainText(labels[1] + 'の本文');
      expect(new URL(page.url()).searchParams.get('chatId')).toBe(ids[1]);
      await expect(menu).toBeFocused();
    });
  } finally {
    await app.cleanup();
  }
});
