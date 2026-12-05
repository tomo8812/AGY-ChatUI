import { expect, test, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy, type TestApiClient } from '../server/tests/helpers/test-harness.js';

const composer = (page: Page) => page.getByRole('textbox', { name: 'メッセージ', exact: true });
type TestApp = Awaited<ReturnType<typeof createTestServer>>;

async function withChat(page: Page, action: (app: TestApp, userId: string, client: TestApiClient) => Promise<void>) {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { userId, client } = await registerAndSeedAgy(app, 'keyboard_actor');
    await page.goto(app.baseUrl);
    await page.getByLabel('ユーザー名').fill('keyboard_actor');
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(composer(page)).toBeVisible();
    await action(app, userId, client);
  } finally { await app.cleanup(); }
}

/**
 * WebKit emulates iPhone input and renders the real application but cannot open
 * the OS keyboard. Vary only the VisualViewport readings/events to model iOS
 * reporting a keyboard shrink and caret pan while layout viewport stays full.
 */
async function installViewportSignal(page: Page) {
  await page.addInitScript(() => {
    const visual = window.visualViewport!;
    const prototype = Object.getPrototypeOf(visual);
    const nativeHeight = Object.getOwnPropertyDescriptor(prototype, 'height')!.get!.bind(visual);
    const nativeTop = Object.getOwnPropertyDescriptor(prototype, 'offsetTop')!.get!.bind(visual);
    let height: number | undefined;
    let top: number | undefined;
    Object.defineProperties(visual, {
      // Until the emulated keyboard opens, use WebKit's current metrics. A
      // value captured before viewport meta loads can have desktop geometry.
      height: { get: () => height ?? nativeHeight() },
      offsetTop: { get: () => top ?? nativeTop() },
    });
    window.addEventListener('qa-visible-viewport', (event) => {
      const next = (event as CustomEvent<{ height: number; top: number }>).detail;
      const moved = top !== next.top;
      height = next.height;
      top = next.top;
      visual.dispatchEvent(new Event('resize'));
      if (moved) visual.dispatchEvent(new Event('scroll'));
    });
  });
}

async function setVisibleViewport(page: Page, height: number, top: number) {
  await page.evaluate(({ height, top }) => window.dispatchEvent(new CustomEvent('qa-visible-viewport', {
    detail: { height, top },
  })), { height, top });
}

async function geometry(page: Page) {
  return page.evaluate(() => {
    const shell = document.querySelector('.app-shell')!.getBoundingClientRect();
    const dock = document.querySelector('.composer-dock')!.getBoundingClientRect();
    const send = document.querySelector('.composer-box [aria-label="送信"]')?.getBoundingClientRect();
    return { top: shell.top, dockBottom: dock.bottom, sendBottom: send?.bottom ?? null };
  });
}

test('iPhone composer follows the panned keyboard viewport, keeps Return as newline, and waits for viewport recovery on blur', async ({ page }, info) => {
  test.skip(info.project.name !== 'iphone-webkit', 'Requires mobile WebKit touch events and geometry');
  await installViewportSignal(page);
  await withChat(page, async (app, userId) => {
    const input = composer(page);
    const root = page.locator('html');
    const full = await page.evaluate(() => window.innerHeight);
    const compact = 420;
    const top = 68;

    await input.tap();
    await expect(input).toBeFocused();
    await expect(root).not.toHaveAttribute('data-keyboard-open', 'true');
    await expect.poll(async () => (await geometry(page)).dockBottom).toBeCloseTo(full, 0);
    await page.keyboard.insertText('最初の行');
    await setVisibleViewport(page, compact, top);
    await expect(root).toHaveAttribute('data-keyboard-open', 'true');
    await expect.poll(async () => (await geometry(page)).top).toBeCloseTo(top, 0);
    await expect.poll(async () => (await geometry(page)).dockBottom).toBeCloseTo(top + compact, 0);
    expect((await geometry(page)).sendBottom).toBeLessThanOrEqual(top + compact);

    await input.press('Enter');
    await page.keyboard.insertText('次の行');
    await expect(input).toHaveValue('最初の行\n次の行');
    expect(app.ctx.db.listChats(userId)).toHaveLength(0);

    // OS dismissal isn't available. Separate focus loss from the measured
    // viewport reopening rather than pretending they happen simultaneously.
    await input.blur();
    await page.waitForTimeout(100);
    await expect(root).toHaveAttribute('data-keyboard-open', 'true');
    await expect.poll(async () => (await geometry(page)).dockBottom).toBeCloseTo(top + compact, 0);
    await setVisibleViewport(page, full, 0);
    await expect(root).not.toHaveAttribute('data-keyboard-open', 'true');
    await expect.poll(async () => (await geometry(page)).dockBottom).toBeCloseTo(full, 0);
    await expect(input).toHaveValue('最初の行\n次の行');

    await input.tap();
    await expect(input).toBeFocused();
    await setVisibleViewport(page, compact, top);
    await expect(root).toHaveAttribute('data-keyboard-open', 'true');
    await page.getByRole('button', { name: '送信', exact: true }).tap();
    await expect(input).not.toBeFocused();
    await expect.poll(() => app.ctx.db.listChats(userId).flatMap(chat =>
      app.ctx.db.listMessages(userId, chat.id).filter(message => message.role === 'user').map(message => message.contentText)
    )).toEqual(['最初の行\n次の行']);
    await setVisibleViewport(page, full, 0);
    await expect(root).not.toHaveAttribute('data-keyboard-open', 'true');
    await expect.poll(async () => (await geometry(page)).dockBottom).toBeCloseTo(full, 0);
  });
});

test('a large iPhone in landscape still inserts a newline and does not submit on Return', async ({ page }, info) => {
  test.skip(info.project.name !== 'iphone-webkit', 'Requires mobile WebKit touch context');
  await page.setViewportSize({ width: 932, height: 430 });
  await withChat(page, async (app, userId) => {
    const input = composer(page);
    const root = page.locator('html');
    await expect(root).toHaveAttribute('data-device-class', 'mobile-touch');
    expect(await page.evaluate(() => window.innerWidth)).toBeGreaterThan(860);
    await input.tap();
    await page.keyboard.insertText('横向き');
    await input.press('Enter');
    await page.keyboard.insertText('改行');
    await expect(input).toHaveValue('横向き\n改行');
    expect(app.ctx.db.listChats(userId)).toHaveLength(0);
  });
});

test('reading older chat content stays put when the iPhone composer gets focus and the keyboard moves', async ({ page }, info) => {
  test.skip(info.project.name !== 'iphone-webkit', 'Requires mobile WebKit touch events and geometry');
  await installViewportSignal(page);
  await withChat(page, async (app, userId, client) => {
    const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'History before typing' });
    expect(created.status).toBe(201);
    const chatId = created.data.chat.id;
    const now = Date.now();
    // Prepare existing history; scroll, focus and viewport behavior below use WebKit.
    for (let index = 0; index < 18; index++) {
      app.ctx.db.createMessage({
        id: `history-${index}`, userId, chatId, clientMessageId: null, runId: null,
        role: 'user', status: 'completed',
        contentText: [`以前のメッセージ ${index + 1}`, '以前の話を読んでいます。', 'もう一段前まで読み返します。'].join('\n'),
        thoughtsText: '', artifactIds: [], attachments: [], toolCalls: [],
        errorMessage: null, createdAt: now + index, updatedAt: now + index,
      });
    }
    await page.goto(`${app.baseUrl}/?chatId=${chatId}`);
    await expect(page.locator('.msg-row.user')).toHaveCount(18);
    const scroller = page.locator('.messages-scroll');
    const distanceToBottom = () => scroller.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight);
    await expect.poll(distanceToBottom).toBeLessThanOrEqual(4);
    const readingOffset = await scroller.evaluate(el => new Promise<number>((resolve) => {
      el.addEventListener('scroll', () => requestAnimationFrame(() => resolve(el.scrollTop)), { once: true });
      el.scrollBy(0, -120);
    }));
    expect(readingOffset).toBeGreaterThan(0);
    expect(await distanceToBottom()).toBeGreaterThanOrEqual(119);
    const oldScrollTop = () => scroller.evaluate(el => el.scrollTop);

    const full = await page.evaluate(() => window.innerHeight);
    const input = composer(page);
    await input.tap();
    await expect(input).toBeFocused();
    await expect.poll(oldScrollTop).toBeCloseTo(readingOffset, 0);
    await setVisibleViewport(page, 420, 68);
    await expect(page.locator('html')).toHaveAttribute('data-keyboard-open', 'true');
    await expect.poll(oldScrollTop).toBeCloseTo(readingOffset, 0);
    await expect.poll(distanceToBottom).toBeGreaterThan(120);
    await input.blur();
    await setVisibleViewport(page, full, 0);
    await expect(page.locator('html')).not.toHaveAttribute('data-keyboard-open', 'true');
    await expect.poll(oldScrollTop).toBeCloseTo(readingOffset, 0);
    expect(await distanceToBottom()).toBeGreaterThanOrEqual(119);
  });
});

for (const position of ['history', 'tail'] as const) {
  test(`an input inside an interactive answer remains visible as the iPhone viewport contracts (${position})`, async ({ page }, info) => {
    test.skip(info.project.name !== 'iphone-webkit', 'Requires mobile WebKit touch events and geometry');
    await installViewportSignal(page);
    await withChat(page, async (app, userId, client) => {
      const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Interactive answer before typing' });
      expect(created.status).toBe(201);
      const chatId = created.data.chat.id;
      const now = Date.now();
      const history = (id: string, contentText: string, createdAt: number, role: 'assistant' | 'user' = 'user') =>
        app.ctx.db.createMessage({
          id, userId, chatId, clientMessageId: null, runId: null, role, status: 'completed',
          contentText, thoughtsText: '', artifactIds: [], attachments: [], toolCalls: [],
          errorMessage: null, createdAt, updatedAt: createdAt,
        });
      const longEntry = '操作前の履歴です。\nこの履歴は入力欄の位置を検証するための初期状態です。\n読んでいた場所も確認します。';
      for (let index = 0; index < 10; index++) history('before-input-' + index, longEntry, now + index);
      history('answer-with-input', [
        '<ui state={{ draft: "" }}>',
        '<ui:textarea bind="draft" label="回答内メモ" />',
        '</ui>',
      ].join('\n'), now + 10, 'assistant');
      const afterCount = position === 'history' ? 10 : 3;
      for (let index = 0; index < afterCount; index++) history('after-input-' + index, longEntry, now + 11 + index);
      await page.goto(`${app.baseUrl}/?chatId=${chatId}`);
      const field = page.getByRole('textbox', { name: '回答内メモ', exact: true });
      const root = page.locator('html');
      await expect(field).toHaveValue('');
      const full = await page.evaluate(() => window.innerHeight);
      const fieldBounds = () => field.evaluate(el => {
        const scrollHost = el.closest('.messages-scroll')!;
        const field = el.getBoundingClientRect(), rail = scrollHost.getBoundingClientRect();
        return {
          inside: field.top >= rail.top - 1 && field.bottom <= rail.bottom + 1,
          belowRail: rail.bottom - field.bottom,
          aboveRail: field.top - rail.top,
          viewportBottom: window.visualViewport!.offsetTop + window.visualViewport!.height,
          bottom: field.bottom,
        };
      });
      if (position === 'history') {
        // Bring the field just above the bottom composer, leaving later history.
        await field.evaluate(el => {
          const scrollHost = el.closest('.messages-scroll')!;
          scrollHost.scrollBy(0, el.getBoundingClientRect().bottom - scrollHost.getBoundingClientRect().bottom + 16);
        });
        await expect.poll(async () => (await fieldBounds()).belowRail).toBeCloseTo(16, 0);
      } else {
        // Reproduce the reader scrolling to the bottom of the same chat.
        await page.locator('.messages-scroll').evaluate(el => el.scrollTo(0, el.scrollHeight));
        await expect.poll(() => page.locator('.messages-scroll').evaluate(el =>
          el.scrollHeight - el.scrollTop - el.clientHeight,
        )).toBeLessThanOrEqual(4);
        await expect.poll(fieldBounds).toMatchObject({ inside: true });
      }

      await field.tap();
      await expect(field).toBeFocused();
      await expect.poll(fieldBounds).toMatchObject({ inside: true });
      await setVisibleViewport(page, 404, 64);
      await expect(root).toHaveAttribute('data-keyboard-open', 'true');
      await expect.poll(fieldBounds).toMatchObject({ inside: true });
      const bounds = await fieldBounds();
      expect(bounds.bottom).toBeLessThanOrEqual(bounds.viewportBottom);
      await expect(field).toBeFocused();
      await page.keyboard.insertText('入力中');
      await field.press('Enter');
      await page.keyboard.insertText('次の行');
      await expect(field).toHaveValue('入力中\n次の行');
      await expect(composer(page)).toHaveValue('');
      expect(app.ctx.db.listMessages(userId, chatId)).toHaveLength(11 + afterCount);

      await field.blur();
      await setVisibleViewport(page, full, 0);
      await expect(root).not.toHaveAttribute('data-keyboard-open', 'true');
      await expect(field).toHaveValue('入力中\n次の行');
    });
  });
}

test('reconnecting while the iPhone keyboard is open keeps unsent text, attachment and reading position', async ({ page }, info) => {
  test.skip(info.project.name !== 'iphone-webkit', 'Requires iPhone WebKit viewport and touch');
  await installViewportSignal(page);
  let socket: import('@playwright/test').WebSocketRoute | undefined;
  let connected = 0;
  await page.routeWebSocket(url => url.pathname === '/api/ws', route => {
    socket = route;
    connected++;
    route.connectToServer();
  });
  await withChat(page, async (app, userId, client) => {
    const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '確認事項のやり取り' });
    expect(created.status).toBe(201);
    const chatId = created.data.chat.id;
    const marker = '接続復帰後に確認を進めます。';
    for (let i = 0; i < 14; ++i) {
      app.ctx.db.createMessage({
        id: 'reconnect-history-' + i, userId, chatId, role: 'user',
        contentText: `確認事項 ${i + 1}\n前回の構成と照合しています。\n日程はまだ変更しません。`,
        status: 'completed', createdAt: Date.now() + i,
      });
    }
    await page.goto(app.baseUrl + '/?chatId=' + chatId);
    await expect(page.locator('.msg-row.user')).toHaveCount(14);
    const sync = page.locator('.header-bar .sync-badge');
    await expect(sync).toHaveCount(0);
    await expect.poll(() => connected).toBeGreaterThanOrEqual(2);
    const input = composer(page);
    const scroller = page.locator('.messages-scroll');
    const readY = () => scroller.evaluate(el => el.scrollTop);
    await scroller.evaluate(el => el.scrollTo(0, Math.max(0, el.scrollTop - 160)));
    const anchor = await readY();
    await input.tap();
    await page.keyboard.insertText(marker);
    await setVisibleViewport(page, 420, 68);
    await expect(page.locator('html')).toHaveAttribute('data-keyboard-open', 'true');
    await page.locator('.composer-box input[type=file]').setInputFiles({
      name: '確認メモ.txt', mimeType: 'text/plain', buffer: Buffer.from('接続後に送る確認メモ'),
    });
    const chip = page.getByRole('button', { name: '確認メモ.txt を添付から除外', exact: true });
    await expect(chip).toBeVisible();
    const before = connected;
    // Drop only real-time transport, not the browser or the request endpoint.
    await socket!.close({ code: 1001, reason: 'simulated client reachability change' });
    await expect(sync).toBeVisible();
    await expect(input).toHaveValue(marker);
    await expect(chip).toBeVisible();
    expect(app.ctx.db.listMessages(userId, chatId).filter(m => m.contentText === marker)).toHaveLength(0);
    await expect.poll(() => connected).toBeGreaterThan(before);
    await expect(sync).toHaveCount(0);
    await expect(input).toHaveValue(marker);
    await expect(chip).toBeVisible();
    await expect.poll(readY).toBeCloseTo(anchor, 0);
    expect((await geometry(page)).sendBottom).toBeLessThanOrEqual(488);
    await page.getByRole('button', { name: '送信', exact: true }).tap();
    await expect.poll(() => app.ctx.db.listMessages(userId, chatId).filter(m => m.contentText === marker).map(m => m.attachments.map(a => a.filename))).toEqual([['確認メモ.txt']]);
  });
});

test('typing in a previous answer stays anchored during a new stream and returns to the latest on request', async ({ page, isMobile }) => {
  if (isMobile) await installViewportSignal(page);
  await withChat(page, async (app, userId, client) => {
    const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '回答内メモと同時の応答' });
    expect(created.status).toBe(201);
    const chatId = created.data.chat.id;
    const start = Date.now();
    for (let i = 0; i < 10; ++i) {
      app.ctx.db.createMessage({userId,chatId,id:'older-' + i,role:'user',status:'completed',createdAt:start + i,
        contentText:'準備メモ ' + i + '\n途中まで読んだ会話です。'});
    }
    app.ctx.db.createMessage({userId,chatId,id:'editable-inline-answer',role:'assistant',status:'completed',createdAt:start + 10,
      contentText:'<ui state={{notes:""}}><ui:textarea bind="notes" label="回答内の確認メモ" /></ui>'});
    app.ctx.db.createMessage({userId,chatId,id:'independent-current-stream',role:'assistant',status:'streaming',createdAt:start + 11,
      contentText:'作業結果を追記しています。'});
    await page.goto(app.baseUrl + '/?chatId=' + chatId);
    const field = page.getByRole('textbox', { name: '回答内の確認メモ', exact: true });
    const scroller = page.locator('.messages-scroll');
    await expect(field).toBeVisible();
    const full = await page.evaluate(() => window.innerHeight);
    const distance = () => scroller.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight);
    // The actor starts by reading the latest response, rather than relying on
    // route-loading or browser scroll anchoring to choose a starting position.
    await scroller.evaluate(el => el.scrollTo(0, el.scrollHeight));
    await expect.poll(distance).toBeLessThan(4);
    if (isMobile) {
      await field.tap();
      await setVisibleViewport(page, 408, 57);
      await expect(page.locator('html')).toHaveAttribute('data-keyboard-open', 'true');
    } else await field.click();
    const contained = () => field.evaluate(el => {
      const rail = el.closest('.messages-scroll')!.getBoundingClientRect();
      const rect = el.getBoundingClientRect();
      return rect.top >= rail.top - 1 && rect.bottom <= rail.bottom + 1;
    });
    await expect.poll(contained).toBe(true);
    await page.keyboard.insertText('動作確認');
    await field.press('Enter');
    await page.keyboard.insertText('メモを保持');
    await field.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(1, 3));
    const selection = () => field.evaluate(el => [(el as HTMLTextAreaElement).selectionStart, (el as HTMLTextAreaElement).selectionEnd]);
    const fieldY = async () => (await field.boundingBox())!.y;
    const anchoredField = await fieldY();
    const y = () => scroller.evaluate(el => el.scrollTop);
    const anchored = await y();
    const tail = '配信中の追加行。\n\n' + Array.from({length:15}, (_,i) => '比較表の確認項目 ' + (i+1)).join('\n\n');
    const update = (contentText: string, status: 'streaming' | 'completed') => {
      const message = app.ctx.db.updateMessage(userId, 'independent-current-stream', { contentText, status });
      app.ctx.hub.emitDurable({ userId, chatId, type:'message.updated', payload:{message} });
    };
    update(tail, 'streaming');
    await expect(page.getByText('比較表の確認項目 15', { exact: true })).toBeAttached();
    await expect(field).toBeFocused();
    await expect(field).toHaveValue('動作確認\nメモを保持');
    await expect.poll(contained).toBe(true);
    await expect.poll(y).toBeCloseTo(anchored, 0);
    await expect.poll(fieldY).toBeCloseTo(anchoredField, 0);
    await expect.poll(selection).toEqual([1, 3]);
    await expect.poll(distance).toBeGreaterThan(120);
    const latest = page.getByRole('button', { name: '最新へ', exact: true });
    if (isMobile) {
      await expect(page.locator('.composer-jump-latest')).toHaveCSS('visibility', 'hidden');
      await expect(latest).toBeHidden();
      await field.blur();
      await setVisibleViewport(page, full, 0);
      await expect(page.locator('html')).not.toHaveAttribute('data-keyboard-open', 'true');
    }
    await expect(latest).toBeVisible();
    if (isMobile) await latest.tap();
    else await latest.click();
    await expect.poll(distance).toBeLessThan(4);
    update(tail + '\n\n確認は完了しました。', 'completed');
    await expect(page.getByText('確認は完了しました。', { exact: true })).toBeInViewport();
    await expect(composer(page)).toHaveValue('');
    await expect(field).toHaveValue('動作確認\nメモを保持');
    expect(app.ctx.db.listMessages(userId, chatId)).toHaveLength(12);
  });
});
