import { expect, test, type Locator, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

function drawerGeometry(main: Locator) {
  return main.evaluate(pane => {
    const bounds = (selector: string) => pane.querySelector(selector)!.getBoundingClientRect();
    const rect = pane.getBoundingClientRect();
    const dock = bounds('.composer-dock');
    const plus = bounds('button[aria-label="添付とスキル"]');
    const tools = bounds('.header-chat-tools-trigger');
    const menu = pane.querySelector('button[aria-label="メニューを開く"]')!;
    const menuStyle = getComputedStyle(menu);
    const shell = pane.closest('.app-shell')!;
    const root = document.documentElement;
    return {
      x: rect.x, y: rect.y, width: rect.width, height: rect.height, dockY: dock.y, dockBottom: dock.bottom,
      plus: { x: plus.x, right: plus.right, y: plus.y, height: plus.height },
      toolsLeft: tools.left, menuPainted: menu.getClientRects().length > 0 && menuStyle.visibility === 'visible' &&
        Number(menuStyle.opacity) > 0,
      scrollTop: pane.querySelector('.messages-scroll')!.scrollTop,
      overflow: [root.scrollWidth - root.clientWidth, shell.scrollWidth - shell.clientWidth],
      shellOverflowX: getComputedStyle(shell).overflowX,
      scrollLeft: [root.scrollLeft, shell.scrollLeft, window.scrollX],
    };
  });
}

const backdropHit = (page: Page, x: number, y: number) => page.evaluate(({ x, y }) =>
  Boolean(document.elementFromPoint(x, y)?.closest('.sidebar-backdrop-native')), { x, y });

const attemptHorizontalPan = (page: Page) => page.evaluate(() => {
  const shell = document.querySelector('.app-shell')!;
  shell.scrollLeft = 30;
  window.scrollTo({ left: 30, top: window.scrollY, behavior: 'instant' });
  return [document.documentElement.scrollLeft, shell.scrollLeft, window.scrollX];
});

function expectSameConversationViewport(current: Awaited<ReturnType<typeof drawerGeometry>>,
  before: Awaited<ReturnType<typeof drawerGeometry>>) {
  for (const key of ['width', 'height', 'y', 'dockY', 'dockBottom', 'scrollTop'] as const) {
    expect(current[key], key).toBeCloseTo(before[key], 0);
  }
  expect(current.overflow[0], 'document horizontal overflow').toBeLessThanOrEqual(1);
  // A shifted, clipped main contributes to scrollWidth in WebKit; it must
  // not move the shell. Closed geometry has neither clipping excess nor pan.
  if (current.x > 0.5) expect(current.shellOverflowX).toBe('clip');
  else expect(current.overflow[1], 'closed app shell overflow').toBeLessThanOrEqual(1);
  expect(current.scrollLeft, 'horizontal scroll positions').toEqual([0, 0, 0]);
}

test('iPhone history drawer leaves a usable conversation strip at reference widths', async ({ page }, info) => {
  test.skip(info.project.name !== 'iphone-webkit', 'Requires the iPhone touch layout');
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const username = 'qa_ios_drawer_geometry';
    const { client, userId } = await registerAndSeedAgy(app, username);
    const chatIds: string[] = [];
    const now = Date.now() - 60_000;
    for (let index = 0; index < 5; index++) {
      const number = index + 1;
      const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: `会話 ${number}` });
      expect(created.status).toBe(201);
      const id = created.data.chat.id;
      app.ctx.db.createMessage({ userId, chatId: id, id: `drawer-${number}`, role: 'assistant',
        contentText: `ドロワーを閉じても現在の会話 ${number} を保持する。` + (number === 5
          ? '\n\n' + Array.from({ length: 32 }, (_, line) => `スクロール位置を確認する合成段落 ${line + 1}。`).join('\n\n')
          : ''), status: 'completed' });
      app.ctx.db.updateChat(userId, id, { lastMessageAt: now + index * 1000 });
      chatIds.push(id);
    }
    expect((await client.request('POST', '/api/projects', { name: '配置確認プロジェクト' })).status).toBe(201);

    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await page.goto(new URL(`/?chatId=${chatIds[4]}`, app.baseUrl).href);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    const root = page.locator('html');
    const menu = page.getByRole('button', { name: 'メニューを開く', exact: true });
    const drawer = page.locator('#main-sidebar.sidebar-native-drawer');
    const backdrop = page.locator('.sidebar-backdrop-native');
    const recent = drawer.getByRole('region', { name: '最近のチャット', exact: true });
    const project = drawer.locator('.project-row-main').filter({ hasText: '配置確認プロジェクト' });
    const dot = drawer.locator('.sidebar-dot-preview');
    const message = page.locator('.messages-rail');
    const main = page.locator('main.main-pane');
    const reader = main.locator('.messages-scroll');
    const editor = main.getByRole('textbox', { name: 'メッセージ', exact: true, includeHidden: true });
    const close = drawer.getByRole('button', { name: 'サイドバーを閉じる', exact: true });
    const draft = 'ドロワーを開閉しても送信しない下書き';
    const chatWrites: string[] = [];
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (request.method() === 'POST' && /^\/api\/chats(?:\/|$)/.test(path)) chatWrites.push(path);
    });
    await expect(root).toHaveAttribute('data-device-class', 'mobile-touch');
    await expect(message).toContainText('現在の会話 5');
    await editor.fill(draft);
    await editor.blur();
    const editorNode = await editor.elementHandle();
    const expectDraft = async () => {
      await expect(editor).toHaveValue(draft);
      expect(await editor.evaluate((node, original) => node === original, editorNode)).toBe(true);
    };

    for (const [width, height, theme] of [
      [375, 812, 'light'], [390, 844, 'light'], [402, 874, 'light'], [430, 932, 'light'], [390, 844, 'dark'],
    ] as const) {
      await test.step(`${width}px / ${theme}`, async () => {
        await page.setViewportSize({ width, height });
        await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
        await expect(root).toHaveAttribute('data-theme', theme);
        await expect(root).not.toHaveAttribute('data-viewport-pinned', 'true');
        // The page computes --app-vh from VisualViewport asynchronously.
        // Wait for this resize before comparing open and closed geometry.
        await expect.poll(async () => (await drawerGeometry(main)).height).toBeCloseTo(height, 0);
        await reader.evaluate(el => { el.scrollTop = 137; });
        await expect.poll(() => reader.evaluate(el => el.scrollTop)).toBe(137);
        const before = await drawerGeometry(main);
        expect(before.x).toBeCloseTo(0, 0);
        expect(before.width).toBeCloseTo(width, 0);
        expect(before.menuPainted).toBe(true);
        expect(before.toolsLeft).toBeLessThan(width);
        expectSameConversationViewport(before, before);
        await menu.tap();
        await expect(drawer).toHaveClass(/\bopen\b/);
        await expect(backdrop).toHaveAttribute('data-open', 'true');
        await expect(drawer).not.toHaveAttribute('inert', '');
        await expect(main).toHaveAttribute('inert', '');
        await expect(drawer).toHaveCSS('background-color', theme === 'dark' ? 'rgb(0, 0, 0)' : 'rgb(255, 255, 255)');
        await expect(backdrop).toHaveCSS('background-color', 'rgba(255, 255, 255, 0.08)');

        const targetWidth = Math.min(310, width - 72);
        await expect.poll(async () => (await drawer.boundingBox())?.width).toBeCloseTo(targetWidth, 0);
        await expect.poll(async () => (await drawerGeometry(main)).x).toBeCloseTo(targetWidth, 0);
        const shifted = await drawerGeometry(main);
        expectSameConversationViewport(shifted, before);
        expect(await attemptHorizontalPan(page), 'drawer open: document and clipped shell cannot pan').toEqual([0, 0, 0]);
        expect(shifted.menuPainted).toBe(false);
        expect(shifted.plus.x - before.plus.x).toBeCloseTo(targetWidth, 0);
        expect(shifted.plus.right).toBeLessThanOrEqual(width + 0.5);
        expect(shifted.toolsLeft).toBeGreaterThanOrEqual(width);
        const closeBox = (await close.boundingBox())!;
        expect(closeBox.width).toBeGreaterThanOrEqual(44);
        expect(closeBox.height).toBeGreaterThanOrEqual(44);
        await expect(close).toBeVisible();
        await expectDraft();
        const bounds = (await drawer.boundingBox())!;
        expect(bounds.x).toBeCloseTo(0, 0);
        const right = bounds.x + bounds.width;
        expect(width - right).toBeGreaterThanOrEqual(71);
        // Real touch input in the middle of the visible strip, not over a
        // protruding button at the top or an arbitrary edge of the viewport.
        const point = { x: (right + width) / 2, y: height / 2 };
        expect(await backdropHit(page, point.x, point.y)).toBe(true);
        // The visible part of the moved main is inert, including the + that
        // would normally open attachments. The strip takes its touch.
        const exposedPlus = { x: (shifted.plus.x + shifted.plus.right) / 2, y: shifted.plus.y + shifted.plus.height / 2 };
        expect(await backdropHit(page, exposedPlus.x, exposedPlus.y)).toBe(true);

        await expect(recent.locator('.chat-item-main')).toHaveText(['会話 5', '会話 4', '会話 3', '会話 2']);
        await expect(recent.getByRole('button', { name: '会話 5', exact: true })).toHaveAttribute('aria-current', 'page');
        await expect(recent.getByRole('button', { name: '会話 2', exact: true })).toBeInViewport();
        await expect(project).toBeInViewport();
        expect(await drawer.locator('.sidebar-scroll').evaluate(el => el.scrollTop)).toBe(0);
        await expect(dot.getByText('Your dot', { exact: true })).toBeVisible();
        await expect(dot.getByText('Coming soon', { exact: true })).toBeVisible();
        await expect(dot.locator('button, a, input, [tabindex], [role=button], [role=link]')).toHaveCount(0);
        if (width === 390) {
          await page.screenshot({ path: info.outputPath(`drawer-${theme}.png`), animations: 'disabled', scale: 'css' });
        }

        if (width === 402) {
          // Native top-layer search must not move with the underneath shell.
          const search = drawer.getByRole('button', { name: '履歴を検索', exact: true });
          await search.tap();
          const dialog = page.getByRole('dialog', { name: 'チャット履歴を検索', exact: true });
          await expect(dialog).toBeVisible();
          await expect.poll(async () => (await drawerGeometry(main)).x).toBeCloseTo(0, 0);
          expect((await drawerGeometry(main)).scrollLeft).toEqual([0, 0, 0]);
          await page.keyboard.press('Escape');
          await expect(dialog).toHaveCount(0);
          await expect(search).toBeFocused();
          await expect.poll(async () => (await drawerGeometry(main)).x).toBeCloseTo(targetWidth, 0);
          expectSameConversationViewport(await drawerGeometry(main), before);
          await expectDraft();
          await close.tap();
        } else if (width === 375) await page.touchscreen.tap(exposedPlus.x, exposedPlus.y);
        else await page.touchscreen.tap(point.x, point.y);
        await expect(drawer).not.toHaveClass(/\bopen\b/);
        await expect(backdrop).toHaveAttribute('data-open', 'false');
        await expect(drawer).toHaveAttribute('inert', '');
        await expect(main).not.toHaveAttribute('inert', '');
        await expect.poll(async () => (await drawerGeometry(main)).x).toBeCloseTo(0, 0);
        const returned = await drawerGeometry(main);
        expectSameConversationViewport(returned, before);
        expect(await attemptHorizontalPan(page), 'drawer closed: document and shell cannot pan').toEqual([0, 0, 0]);
        expect(returned.menuPainted).toBe(true);
        expect(returned.toolsLeft).toBeCloseTo(before.toolsLeft, 0);
        await expectDraft();
        await expect(menu).toBeFocused();
        await expect(main.getByRole('group', { name: '添付とスキル', exact: true })).toHaveCount(0);
        await expect(message).toContainText('現在の会話 5');
        expect(new URL(page.url()).searchParams.get('chatId')).toBe(chatIds[4]);
      });
    }

    await expect(page.getByRole('textbox', { name: 'メッセージ', exact: true })).toBeEnabled();
    expect(chatWrites).toEqual([]);
    expect(app.ctx.db.listMessages(userId, chatIds[4]).map(item => item.role)).toEqual(['assistant']);
  } finally {
    await app.cleanup();
  }
});
