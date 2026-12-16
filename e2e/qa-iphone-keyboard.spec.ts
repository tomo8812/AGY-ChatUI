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
    await setVisibleViewport(page, full - 60, 14);
    await expect(root).not.toHaveAttribute('data-keyboard-open', 'true');
    await expect.poll(async () => (await geometry(page)).top).toBeCloseTo(14, 0);
    await expect.poll(async () => (await geometry(page)).dockBottom).toBeCloseTo(full - 46, 0);
    await page.keyboard.insertText('最初の行');
    await setVisibleViewport(page, compact, top);
    await expect(root).toHaveAttribute('data-keyboard-open', 'true');
    await expect.poll(async () => (await geometry(page)).top).toBeCloseTo(top, 0);
    await expect.poll(async () => (await geometry(page)).dockBottom).toBeCloseTo(top + compact, 0);
    expect((await geometry(page)).sendBottom).toBeLessThanOrEqual(top + compact);
    // Kana candidate strip and caret panning can change height and origin
    // in the same physical keyboard session.
    for (const [height, offset] of [[380, 48], [420, 68]]) {
      await setVisibleViewport(page, height, offset);
      await expect.poll(async () => (await geometry(page)).dockBottom).toBeCloseTo(height + offset, 0);
      expect((await geometry(page)).sendBottom).toBeLessThanOrEqual(height + offset);
    }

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
    let sendBottom = (await geometry(page)).sendBottom!;
    const firstSendBottom = sendBottom;
    for (const [height, offset] of [[full - 210, 33], [full - 95, 10], [full - 38, 0], [full - 10, 0]]) {
      await setVisibleViewport(page, height, offset);
      await expect(root).toHaveAttribute('data-keyboard-open', 'true');
      await expect.poll(async () => (await geometry(page)).dockBottom).toBeCloseTo(height + offset, 0);
      const actual = (await geometry(page)).sendBottom!;
      // The last movement can be taken up by the bottom navigation.
      // The composer may settle, but it must never move backwards.
      expect(actual).toBeGreaterThanOrEqual(sendBottom);
      expect(actual).toBeLessThanOrEqual(height + offset);
      sendBottom = actual;
    }
    expect(sendBottom).toBeGreaterThan(firstSendBottom + 140);
    await setVisibleViewport(page, full, 0);
    await expect(root).not.toHaveAttribute('data-keyboard-open', 'true');
    expect(Math.abs((await geometry(page)).sendBottom! - sendBottom)).toBeLessThanOrEqual(4);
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

test('attachment commands stay visible and operable above a panned iPhone keyboard', async ({ page }, info) => {
  test.skip(info.project.name !== 'iphone-webkit', 'Uses iPhone touch events with modeled VisualViewport keyboard signals.');
  await installViewportSignal(page);
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
  await withChat(page, async (app, userId) => {
    const input = composer(page);
    const original = '日本語の下書きを保つ';
    await input.fill(original);
    await input.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(2, 6, 'backward'));
    const root = page.locator('html');
    const attach = page.getByRole('button', { name: '添付とスキル', exact: true });
    const panel = page.getByRole('group', { name: '添付とスキル', exact: true });
    const fixedViewport = { height: 310, top: 54 };
    await setVisibleViewport(page, fixedViewport.height, fixedViewport.top);
    await expect(root).toHaveAttribute('data-keyboard-open', 'true');
    await attach.tap();
    const frame = await panel.evaluate(node => {
      const box = node.getBoundingClientRect();
      const rows = [...node.querySelectorAll('button')].filter(row => row.getClientRects().length > 0).map(row => {
        const rect = row.getBoundingClientRect();
        return { height: rect.height, hit: row.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)) };
      });
      return { top: box.top, bottom: box.bottom, width: box.width, rows };
    });
    expect(frame.top).toBeGreaterThanOrEqual(fixedViewport.top);
    expect(frame.bottom).toBeLessThanOrEqual(fixedViewport.top + fixedViewport.height);
    expect(frame.width).toBe(278);
    expect(frame.rows).toHaveLength(3);
    expect(frame.rows.every(row => row.height >= 44 && row.hit)).toBe(true);
    const file = page.waitForEvent('filechooser');
    await panel.getByRole('button', { name: 'ファイルを添付', exact: true }).tap();
    await (await file).setFiles([]);
    await expect(panel).toHaveCount(0);
    await expect(input).toBeFocused();
    await expect(input).toHaveValue(original);
    expect(await input.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd, node.selectionDirection]))
      .toEqual([2, 6, 'backward']);
    expect(app.ctx.db.listChats(userId)).toHaveLength(0);
    await info.attach('attachment-with-keyboard-frame', { body: JSON.stringify(frame), contentType: 'application/json' });
    await page.screenshot({ path: info.outputPath('attachment-keyboard-return.png') });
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
          // WebKit truncates fractional scrollBy deltas. Round the target position
          // instead, keeping the same half-pixel assertion for the initial inset.
          const offset = el.getBoundingClientRect().bottom - scrollHost.getBoundingClientRect().bottom + 16;
          scrollHost.scrollTo(0, Math.round(scrollHost.scrollTop + offset));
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
      await expect(page.locator('.composer-dock')).toBeHidden();
      await expect(page.locator('.composer-box textarea')).toHaveValue('');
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
    // This test starts with history already laid out and a genuine departure
    // from the tail. Scrolling before initial tail-follow ran could read zero
    // and never create a reader position in the first place.
    await expect.poll(() => scroller.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop))
      .toBeLessThanOrEqual(3);
    await expect.poll(readY).toBeGreaterThan(160);
    await scroller.evaluate(el => el.scrollTo(0, el.scrollTop - 160));
    await expect(page.getByRole('button', { name: '最新へ', exact: true })).toBeVisible();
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

for (const sameFrame of [false, true]) test(
  'dismissing iPhone input during keyboard opening without a snap (' + (sameFrame ? 'resize and blur in one frame' : 'after visible movement') + ')',
  async ({ page }, info) => {
  test.skip(info.project.name !== 'iphone-webkit', 'iPhone visual viewport and touch');
  await installViewportSignal(page);
  await withChat(page, async () => {
    const full = await page.evaluate(() => window.innerHeight);
    const input = composer(page);
    const root = page.locator('html');
    // The browser chrome can change with no text input or keyboard.
    await setVisibleViewport(page, full - 56, 0);
    await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    await expect(root).not.toHaveAttribute('data-viewport-pinned', 'true');
    await setVisibleViewport(page, full, 0);
    await input.tap();
    await expect(input).toBeFocused();
    if (sameFrame) {
      await input.evaluate((el, height) => {
        const detail = { height, top: 14 };
        window.dispatchEvent(new CustomEvent('qa-visible-viewport', { detail }));
        (el as HTMLElement).blur();
      }, full - 88);
    } else {
      for (const [drop, offset] of [[26, 7], [88, 14]]) {
        await setVisibleViewport(page, full - drop, offset);
        await expect.poll(async () => (await geometry(page)).dockBottom).toBeCloseTo(full - drop + offset, 0);
        await expect(root).not.toHaveAttribute('data-keyboard-open', 'true');
      }
      await input.blur();
    }
    const frames = await page.evaluate(async () => {
      const dock = document.querySelector('.composer-dock')!;
      const positions: number[] = [];
      for (let i = 0; i < 7; i++) {
        await new Promise<void>(done => requestAnimationFrame(() => done()));
        positions.push(dock.getBoundingClientRect().bottom);
      }
      return positions;
    });
    await info.attach('first-seven-unfocused-frames', { body: JSON.stringify({ full, expected: full - 74, frames }), contentType: 'application/json' });
    expect(Math.max(...frames.map(y => Math.abs(y - (full - 74))))).toBeLessThanOrEqual(1);
    await expect(root).toHaveAttribute('data-viewport-pinned', 'true');
    await expect(root).not.toHaveAttribute('data-keyboard-open', 'true');
    for (const [drop, offset] of [[43, 10], [10, 0], [0, 0]]) {
      await setVisibleViewport(page, full - drop, offset);
      await expect.poll(async () => (await geometry(page)).dockBottom).toBeCloseTo(full - drop + offset, 0);
    }
    await expect(root).not.toHaveAttribute('data-viewport-pinned', 'true');
    await expect(root).not.toHaveAttribute('data-keyboard-open', 'true');
  });
});

test('iPhone browser chrome resizing visual and layout together does not leave the bottom navigation hidden after blur', async ({ page }, info) => {
  test.skip(info.project.name !== 'iphone-webkit', 'iPhone visual viewport and touch');
  await withChat(page, async () => {
    const root = page.locator('html');
    const input = composer(page);
    const navigation = page.locator('.ios-workspace-bar');
    const original = page.viewportSize()!;
    await expect(navigation).toBeVisible();
    await input.tap();
    await expect(input).toBeFocused();
    await page.setViewportSize({ width: original.width, height: original.height - 56 });
    await expect.poll(() => page.evaluate(() => ({
      layout: window.innerHeight, visual: Math.round(window.visualViewport!.height),
    }))).toEqual({ layout: original.height - 56, visual: original.height - 56 });
    // Let a focused frame observe the new matching measurements before blur.
    await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    await input.blur();
    await expect(root).not.toHaveAttribute('data-viewport-pinned', 'true');
    await expect(root).not.toHaveAttribute('data-keyboard-open', 'true');
    await expect(navigation).toBeVisible();
    await expect.poll(async () => (await geometry(page)).dockBottom).toBeCloseTo(original.height - 56, 0);
  });
});

test('a confirmed answer-local keyboard yields the dock without losing either editor or the selected file', async ({ page }, info) => {
  test.skip(info.project.name !== 'iphone-webkit', 'Portrait iPhone geometry; visual viewport/keyboard is emulated');
  await installViewportSignal(page);
  await withChat(page, async (app, userId, client) => {
    const made = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '回答だけを編集する' });
    expect(made.status).toBe(201);
    const chatId = made.data.chat.id;
    const other = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '移動先の確認' });
    expect(other.status).toBe(201);
    const otherId = other.data.chat.id;
    app.ctx.db.createMessage({ userId, chatId: otherId, id: 'other-visible-row', role: 'assistant',
      status: 'completed', contentText: 'こちらには回答のメモ欄がありません。' });
    const now = Date.now();
    for (let i = 0; i < 25; i++) {
      app.ctx.db.createMessage({ userId, chatId, id: 'memo-line-' + i, role: i === 9 ? 'assistant' : 'user', status: 'completed',
        contentText: i === 9 ? '<ui state={{note:""}}><ui:textarea bind="note" label="回答だけのメモ" /></ui>'
          : `資料 ${i}。読んでいた場所を閉じたあとにも確かめます。`, createdAt: now + i });
    }
    await page.goto(app.baseUrl + '/?chatId=' + chatId);
    const field = page.getByRole('textbox', { name: '回答だけのメモ', exact: true });
    const visibleComposer = composer(page);
    const draftDom = page.locator('.composer-box textarea');
    const dock = page.locator('.composer-dock');
    const root = page.locator('html');
    const scroller = page.locator('.messages-scroll');
    const before = app.ctx.db.listMessages(userId, chatId).length;
    await expect(field).toBeAttached();
    await visibleComposer.fill('グローバルな未送信メモ');
    await page.locator('.composer-box input[type=file]').setInputFiles({
      name: '送らない資料.txt', mimeType: 'text/plain', buffer: Buffer.from('編集の試験用です。'),
    });
    const chip = page.getByRole('button', { name: '送らない資料.txt を添付から除外', exact: true });
    await expect(chip).toBeVisible();
    await visibleComposer.blur();
    const full = await page.evaluate(() => window.innerHeight);
    await field.evaluate(el => {
      const rail = el.closest('.messages-scroll')!;
      rail.scrollBy(0, el.getBoundingClientRect().top - rail.getBoundingClientRect().top - 88);
    });
    await expect(field).toBeInViewport();
    await field.tap();
    await expect(field).toBeFocused();
    const anchor = await scroller.evaluate(el => el.scrollTop);
    const sameNodes = () => page.evaluate(() => {
      const w = window as Window & { qaDock?: Element | null; qaMemo?: Element | null };
      return w.qaDock === document.querySelector('.composer-box textarea')
        && w.qaMemo === document.querySelector('.rich-document textarea');
    });
    await page.evaluate(() => {
      const w = window as Window & { qaDock?: Element | null; qaMemo?: Element | null };
      w.qaDock = document.querySelector('.composer-box textarea');
      w.qaMemo = document.activeElement;
    });
    // A modest viewport change can simply be browser chrome. Don't hide
    // the global dock before the existing hook detects the keyboard.
    await setVisibleViewport(page, full - 70, 12);
    await expect(root).not.toHaveAttribute('data-keyboard-open', 'true');
    await expect(dock).toBeVisible();
    // A resize and tap-away can arrive in one frame before a session was
    // ever confirmed. This must not paint a hidden-dock frame.
    await field.evaluate((el, height) => {
      window.dispatchEvent(new CustomEvent('qa-visible-viewport', { detail: { height, top: 15 } }));
      (el as HTMLTextAreaElement).blur();
    }, full - 150);
    await expect(root).not.toHaveAttribute('data-keyboard-open', 'true');
    await expect(dock).toBeVisible();
    await setVisibleViewport(page, full, 0);
    await expect(root).not.toHaveAttribute('data-viewport-pinned', 'true');
    await field.tap();
    await expect(field).toBeFocused();
    await setVisibleViewport(page, 418, 55);
    await expect(root).toHaveAttribute('data-keyboard-open', 'true');
    const confirmed = await dock.evaluate(el => ({
      display: getComputedStyle(el).display, rects: el.getClientRects().length,
      renderedHeight: el.getBoundingClientRect().height,
    }));
    await info.attach('confirmed-answer-keyboard-dock', { body: JSON.stringify(confirmed), contentType: 'application/json' });
    await expect(dock).toBeHidden();
    expect(confirmed.rects).toBe(0);
    await page.screenshot({ path: info.outputPath('confirmed-inline-keyboard.png'), scale: 'css' });
    await expect(visibleComposer).toHaveCount(0);
    await expect(page.getByRole('button', { name: '送信', exact: true })).toHaveCount(0);
    await expect(draftDom).toHaveValue('グローバルな未送信メモ');
    await expect(field).toBeFocused();
    await expect.poll(() => scroller.evaluate(el => el.scrollTop)).toBeCloseTo(anchor, 0);

    await page.keyboard.insertText('今日のメモ');
    await field.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(1, 3));
    await setVisibleViewport(page, 394, 62);
    await expect(field).toBeFocused();
    await expect(field).toHaveValue('今日のメモ');
    await expect.poll(() => field.evaluate(el => [(el as HTMLTextAreaElement).selectionStart,
      (el as HTMLTextAreaElement).selectionEnd])).toEqual([1, 3]);
    await expect(dock).toBeHidden();
    // Capture the actual rendered dock on successive frames after blur.
    // No frame in the confirmed session can briefly bring it back.
    const observer = await page.evaluateHandle(() => {
      const dock = document.querySelector('.composer-dock')!;
      const root = document.documentElement;
      const frames: Array<{ keyboard: boolean; dockRects: number }> = [];
      let id = 0;
      const sample = () => {
        frames.push({ keyboard: root.dataset.keyboardOpen === 'true', dockRects: dock.getClientRects().length });
        id = requestAnimationFrame(sample);
      };
      id = requestAnimationFrame(sample);
      return () => { cancelAnimationFrame(id); return frames; };
    });
    // Focusout before restoration must not insert the full dock during the
    // still-contracted keyboard dismissal frames.
    await field.blur();
    await setVisibleViewport(page, full - 54, 8);
    await expect(root).toHaveAttribute('data-keyboard-open', 'true');
    await expect(dock).toBeHidden();
    await setVisibleViewport(page, full, 0);
    await expect(root).not.toHaveAttribute('data-keyboard-open', 'true');
    await expect(dock).toBeVisible();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
    const frames = await observer.evaluate(stop => stop());
    await observer.dispose();
    await info.attach('inline-keyboard-dock-release-frames', {
      body: JSON.stringify(frames), contentType: 'application/json',
    });
    expect(frames.filter(f => f.keyboard).length).toBeGreaterThanOrEqual(2);
    expect(frames.every(f => f.dockRects === (f.keyboard ? 0 : 1))).toBe(true);
    await expect(visibleComposer).toHaveValue('グローバルな未送信メモ');
    await expect(chip).toBeVisible();
    await expect(field).toHaveValue('今日のメモ');
    expect(await sameNodes()).toBe(true);
    await expect.poll(() => scroller.evaluate(el => el.scrollTop)).toBeCloseTo(anchor, 0);
    expect(app.ctx.db.listMessages(userId, chatId)).toHaveLength(before);

    // Real drawer/route navigation while the visible viewport is still
    // contracted: only the source rail has an owner marker, never the new one.
    await field.tap();
    await setVisibleViewport(page, 418, 55);
    await expect(dock).toBeHidden();
    await expect(field).toHaveAttribute('data-inline-answer-keyboard', 'true');
    await page.getByRole('button', { name: 'メニューを開く', exact: true }).tap();
    await page.locator('#main-sidebar').getByRole('button', { name: '移動先の確認', exact: true }).tap();
    await expect(page.getByText('こちらには回答のメモ欄がありません。', { exact: true })).toBeVisible();
    await expect(root).toHaveAttribute('data-keyboard-open', 'true');
    await expect(field).toHaveCount(0);
    await expect(dock).toBeVisible();
    await expect(visibleComposer).toHaveValue('');
    expect(app.ctx.db.listMessages(userId, chatId)).toHaveLength(before);
    expect(app.ctx.db.listMessages(userId, otherId)).toHaveLength(1);
    await setVisibleViewport(page, full, 0);
    await expect(root).not.toHaveAttribute('data-keyboard-open', 'true');
    await page.getByRole('button', { name: 'メニューを開く', exact: true }).tap();
    await page.locator('#main-sidebar').getByRole('button', { name: '回答だけを編集する', exact: true }).tap();
    await expect(visibleComposer).toHaveValue('グローバルな未送信メモ');
    await expect(chip).toBeVisible();
    // Explicit chat navigation remounts the rich renderer. View-local answer
    // edits are guarded above, across keyboard close while the same node is
    // mounted; this navigation check is for durable chat drafts/attachments.
    await expect(field).toBeAttached();
    expect(app.ctx.db.listMessages(userId, chatId)).toHaveLength(before);
  });
});

test('expanded draft follows keyboard pan and keeps edit and send inside the visible viewport', async ({ page }, info) => {
  test.skip(info.project.name !== 'iphone-webkit', 'Requires mobile WebKit');
  await installViewportSignal(page);
  await withChat(page, async (app, userId) => {
    const input = composer(page);
    const earlier = '日本語の長い下書きです。\n'.repeat(24);
    await input.fill(earlier);
    await page.getByRole('button', { name: '入力欄を拡大' }).tap();
    await expect(page.locator('.composer-dock')).toHaveAttribute('data-phone-full-editor', 'true');
    for (const [height, top] of [[420, 60], [260, 46], [375, 24]]) {
      await setVisibleViewport(page, height, top);
      await expect.poll(async () => (await geometry(page)).dockBottom).toBeCloseTo(height + top, 0);
      expect((await geometry(page)).sendBottom).toBeLessThanOrEqual(height + top);
      await expect(input).toBeFocused();
    }
    await input.fill('短くした');
    await expect(page.getByRole('button', { name: '入力欄を縮小' })).toBeVisible();
    await input.press('Enter');
    await page.keyboard.insertText('二行目');
    await expect(input).toHaveValue('短くした\n二行目');
    await input.press('Escape');
    await expect(page.locator('.composer-dock')).not.toHaveAttribute('data-phone-full-editor', 'true');
    await expect(input).toHaveValue('短くした\n二行目');
    expect(app.ctx.db.listChats(userId)).toHaveLength(0);
  });
});
