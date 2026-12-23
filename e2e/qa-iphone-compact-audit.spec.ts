import { expect, test, type Locator, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const input = (page: Page) => page.getByRole('textbox', { name: 'メッセージ', exact: true });
const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const longName = 'Gemini Antigravity Extremely Long Experimental Model with Additional Capacity Limits';
const filenames = Array.from({ length: 4 }, (_, i) =>
  `${i + 1}-非常に長い資料名を持つ添付ファイル-00000000000000000000.txt`);

async function addViewportDouble(page: Page) {
  await page.addInitScript(() => {
    const viewport = window.visualViewport!;
    const prototype = Object.getPrototypeOf(viewport);
    const readHeight = Object.getOwnPropertyDescriptor(prototype, 'height')!.get!.bind(viewport);
    const readTop = Object.getOwnPropertyDescriptor(prototype, 'offsetTop')!.get!.bind(viewport);
    let metrics: { height: number; top: number } | undefined;
    Object.defineProperties(viewport, {
      height: { get: () => metrics?.height ?? readHeight() },
      offsetTop: { get: () => metrics?.top ?? readTop() },
    });
    window.addEventListener('qa-compact-keyboard', (event) => {
      metrics = (event as CustomEvent<typeof metrics>).detail;
      viewport.dispatchEvent(new Event('resize'));
      viewport.dispatchEvent(new Event('scroll'));
    });
  });
}
async function setKeyboard(page: Page, height: number, top: number) {
  await page.evaluate((detail) => window.dispatchEvent(new CustomEvent('qa-compact-keyboard', { detail })), { height, top });
}
async function testHit(control: Locator) {
  await expect(control).toBeVisible();
  return control.evaluate((node) => {
    const r = node.getBoundingClientRect();
    const hit = (x: number, y: number) => node.contains(document.elementFromPoint(x, y));
    return { width: r.width, height: r.height, top: r.top, bottom: r.bottom, y: r.top + r.height / 2,
      left: r.left, right: r.right, hit: hit(r.left + 3, r.top + r.height / 2) && hit(r.right - 3, r.top + r.height / 2) };
  });
}
async function expectEffortReadable(page: Page) {
  const trigger = page.locator('.effort-trigger-btn');
  const level = trigger.locator('.effort-trigger-level');
  await expect(level).toHaveText('中');
  await expect(trigger).toHaveAccessibleName(new RegExp(longName + '.*思考レベル 中'));
  await expect.poll(() => level.evaluate((node) => {
    const r = node.getBoundingClientRect();
    const button = node.closest('button')!;
    const parent = button.getBoundingClientRect();
    const y = (r.top + r.bottom) / 2;
    const touches = [r.left + 1, r.right - 1].every(x => button.contains(document.elementFromPoint(x, y)));
    return node.scrollWidth <= node.clientWidth + 1 && r.width > 0 &&
      r.left >= parent.left && r.right <= parent.right && touches;
  })).toBe(true);
}
async function inflateModelLabels(page: Page) {
  await page.route((url) => url.pathname === '/api/agy/options' || /^\/api\/chats(?:\/[^/]+)?$/.test(url.pathname), async (route) => {
    const server = await route.fetch();
    const contentType = server.headers()['content-type'] ?? '';
    if (!server.ok() || !contentType.includes('application/json')) return route.fulfill({ response: server });
    const data = await server.json();
    const options = data.sessionOptions;
    if (options?.configOptions) {
      for (const option of options.configOptions) {
        if (option.id !== options.modelOptionId && option.category !== 'model') continue;
        for (const item of option.options ?? []) item.name = longName;
      }
    }
    await route.fulfill({ response: server, json: data });
  });
}

for (const [width, height] of [[375, 812], [390, 844], [430, 932]]) {
  test(`compact iPhone input at ${width}px stays operable with IME, long model and four files`, async ({ page }, info) => {
    test.skip(info.project.name !== 'iphone-webkit', 'Mobile WebKit geometry and touch');
    await page.setViewportSize({ width, height });
    await addViewportDouble(page);
    await inflateModelLabels(page);
    const app = await createTestServer({ installDocRuntime: 'off' });
    try {
      const { userId, client } = await registerAndSeedAgy(app, 'iphone_compact_actor');
      const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Compact audit' });
      expect(created.status).toBe(201);
      const chatId = created.data.chat.id;
      await page.goto(`${app.baseUrl}/?chatId=${chatId}`);
      await page.getByLabel('ユーザー名').fill('iphone_compact_actor');
      await page.getByLabel('パスワード').fill('password123');
      await btn(page, 'ログイン').click();
      await expect(input(page)).toBeVisible();
      const fullHeight = await page.evaluate(() => window.innerHeight);
      await input(page).focus();
      await expect(page.locator('.effort-trigger-label')).toHaveText(longName);
      await expectEffortReadable(page);
      await page.locator('.composer-box input[type=file]').setInputFiles(filenames.map((name, index) => ({
        name, mimeType: 'text/plain', buffer: Buffer.from(`Attachment number ${index}`),
      })));
      await expect(page.locator('.composer-box .att-chip.staged-item')).toHaveCount(4);
      const strip = page.locator('.composer-box > .att-chip-row.staged');
      await expect.poll(() => strip.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeGreaterThan(30);
      await input(page).tap();
      await setKeyboard(page, 350, 63);
      await expect(page.locator('html')).toHaveAttribute('data-keyboard-open', 'true');
      await page.keyboard.insertText('変換中の日本語');
      expect(await input(page).evaluate((el) => el.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter', isComposing: true, bubbles: true, cancelable: true,
      })))).toBe(true);
      await expect(input(page)).toHaveValue('変換中の日本語');
      await input(page).press('Enter');
      await page.keyboard.insertText('次の行');
      await expect(input(page)).toHaveValue('変換中の日本語\n次の行');
      expect(app.ctx.db.listMessages(userId, chatId)).toHaveLength(0);
      const attachBox = await testHit(btn(page, '追加'));
      const sendBox = await testHit(btn(page, '送信'));
      const pickerBox = await testHit(page.locator('.effort-trigger-btn'));
      expect(pickerBox.left - attachBox.right).toBeGreaterThanOrEqual(0);
      expect(pickerBox.left - attachBox.right).toBeLessThan(8);
      expect(Math.abs(pickerBox.y - attachBox.y)).toBeLessThan(2);
      console.log('COMPACT', JSON.stringify({ width, attachBox, sendBox }));
      expect(Math.abs(attachBox.y - sendBox.y)).toBeLessThan(2);
      expect(sendBox.right).toBeLessThanOrEqual(width);
      expect(sendBox.bottom).toBeLessThanOrEqual(413);
      expect(attachBox.hit).toBe(true);
      expect(sendBox.hit).toBe(true);
      const last = btn(page, `${filenames.at(-1)} を添付から除外`);
      await last.scrollIntoViewIfNeeded();
      await expect.poll(async () => (await testHit(last)).hit).toBe(true);
      await last.tap({ position: { x: 3, y: 22 } });
      await expect(last).toHaveCount(0);
      await expect(page.locator('.composer-box .att-chip.staged-item')).toHaveCount(3);
      await expect(input(page)).toHaveValue('変換中の日本語\n次の行');

      // Hold the first ACP response after its first chunk while the live composer
      // shows an independently clickable Stop and follow-up Send on the same row.
      await input(page).fill('[ACCEPTANCE_CHAT_STREAM] First answer stays active');
      await btn(page, '送信').tap();
      await setKeyboard(page, fullHeight, 0);
      await expect(page.locator('.assistant-markdown .stream-cursor')).toBeVisible();
      await input(page).tap();
      await setKeyboard(page, 350, 63);
      await expect(page.locator('html')).toHaveAttribute('data-keyboard-open', 'true');
      await input(page).fill('Distinct follow-up');
      const stop = btn(page, '生成を停止');
      const follow = btn(page, 'フォローアップとして送信');
      const [stopBox, followBox] = await Promise.all([testHit(stop), testHit(follow)]);
      const model = await page.locator('.effort-trigger-label').evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return { width: rect.width, natural: el.scrollWidth };
      });
      await expectEffortReadable(page);
      expect(model.natural).toBeGreaterThan(model.width);
      console.log('ACTIVE', JSON.stringify({ width, stopBox, followBox, model }));
      expect(Math.abs(stopBox.y - followBox.y)).toBeLessThan(2);
      expect(stopBox.right).toBeLessThanOrEqual(followBox.left);
      expect(followBox.right).toBeLessThanOrEqual(width);
      expect(followBox.bottom).toBeLessThanOrEqual(413);
      expect(stopBox.hit).toBe(true);
      expect(followBox.hit).toBe(true);
      if (width === 430) {
        const queued = page.waitForResponse((response) => response.request().method() === 'POST' &&
          new URL(response.url()).pathname === `/api/chats/${chatId}/messages`);
        await follow.tap({ position: { x: 3, y: 22 } });
        expect((await queued).status()).toBe(202);
        await expect.poll(() => app.ctx.db.listMessages(userId, chatId).filter((m) => m.role === 'user').length).toBe(2);
        expect(app.ctx.db.listMessages(userId, chatId).find((m) => m.role === 'assistant')?.status).toBe('streaming');
      }
      const cancelled = page.waitForRequest((req) => req.method() === 'POST' && /\/runs\/[^/]+\/cancel$/.test(new URL(req.url()).pathname));
      await stop.tap({ position: { x: 3, y: 22 } });
      await cancelled;
      await expect.poll(() => app.ctx.db.listMessages(userId, chatId).find((m) => m.role === 'assistant')?.status).toBe('cancelled');
      if (width !== 430) {
        await expect(input(page)).toHaveValue('Distinct follow-up');
        expect(app.ctx.db.listMessages(userId, chatId).filter((m) => m.role === 'user')).toHaveLength(1);
        await btn(page, '送信').tap({ position: { x: 3, y: 22 } });
      } else {
        await expect.poll(() => app.ctx.db.listMessages(userId, chatId).filter((m) => m.role === 'assistant').at(-1)?.status).toBe('completed');
      }
      await expect.poll(() => app.ctx.db.listMessages(userId, chatId).filter((m) => m.role === 'user').map((m) => m.contentText))
        .toEqual(['[ACCEPTANCE_CHAT_STREAM] First answer stays active', 'Distinct follow-up']);
      expect(app.ctx.db.listMessages(userId, chatId).find((m) => m.role === 'user')?.attachments.map((file) => file.filename))
        .toEqual(filenames.slice(0, 3));
    } finally {
      await app.cleanup();
    }
  });
}
