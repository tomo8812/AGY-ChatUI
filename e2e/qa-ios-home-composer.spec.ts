import { expect, test, type Page } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

async function setKeyboard(page: Page, amount?: number) {
  await page.evaluate(amount => window.dispatchEvent(new CustomEvent('home-composer-keyboard', { detail: amount })), amount);
}
async function geometry(page: Page) {
  return page.locator('.composer-box').evaluate(element => {
    const rect = (selector: string) => {
      const { x, top, bottom, width, height } = element.querySelector(selector)!.getBoundingClientRect();
      return { x, top, bottom, width, height };
    };
    return {
      form: element.getBoundingClientRect().toJSON() as DOMRect,
      field: rect('textarea'),
      attach: rect('.composer-toolbar-left button[aria-label="添付とスキル"]'),
      effort: rect('.effort-trigger-btn'),
      dockBottom: element.closest('.composer-dock')!.getBoundingClientRect().bottom,
      clips: element.scrollWidth > element.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth,
      background: getComputedStyle(element).backgroundColor,
    };
  });
}

test('iPhone empty home uses two composer rows; typing and the existing thread use the same editor', async ({ page, isMobile }, info) => {
  test.skip(!isMobile, 'iPhone touch grid only');
  const app = await createTestServer({ installDocRuntime: 'off' });
  const username = 'ios_home_composer_qa';
  try {
    const { client, userId } = await registerAndSeedAgy(app, username);
    const { data } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '既存の研究メモ' });
    app.ctx.db.createMessage({ id: 'qa-existing', userId, chatId: data.chat.id, role: 'user',
      status: 'completed', contentText: 'これは既存の会話です。' });
    await page.addInitScript(() => {
      const visual = window.visualViewport!;
      const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(visual), 'height')!;
      const readHeight = descriptor.get!.bind(visual);
      let contraction = 0;
      Object.defineProperty(visual, 'height', { get: () => readHeight() - contraction });
      window.addEventListener('home-composer-keyboard', event => {
        contraction = (event as CustomEvent<number | undefined>).detail ?? 0;
        visual.dispatchEvent(new Event('resize'));
      });
    });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await page.goto(app.baseUrl);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).tap();
    const field = page.getByRole('textbox', { name: 'メッセージ', exact: true });
    await expect(page.locator('.chat-view')).toHaveAttribute('data-desktop-surface', 'home');
    await expect(page.locator('.effort-trigger-btn')).toContainText('Gemini 2.5 Pro');
    const first = await field.elementHandle();
    await expect(page.getByRole('group', { name: '入力例' })).toHaveCount(0);
    for (const [width, height] of [[375, 812], [430, 932], [390, 844]]) {
      await page.setViewportSize({ width, height });
      const home = await geometry(page);
      expect(home.field.bottom).toBeLessThanOrEqual(home.attach.top);
      expect(Math.abs(home.attach.top + home.attach.height / 2 - home.effort.top - home.effort.height / 2)).toBeLessThan(3);
      expect(home.attach.x).toBeLessThan(home.effort.x);
      expect(home.attach.height).toBeGreaterThanOrEqual(44);
      expect(home.form.height).toBeGreaterThanOrEqual(82);
      expect(home.form.height).toBeLessThanOrEqual(108);
      expect(home.clips).toBe(false);
    }
    expect((await geometry(page)).background).toBe('rgb(242, 242, 242)');
    await page.screenshot({ path: info.outputPath('ios-home-light.png'), animations: 'disabled' });
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect((await geometry(page)).background).toBe('rgb(31, 31, 31)');
    await page.screenshot({ path: info.outputPath('ios-home-dark.png'), animations: 'disabled' });

    await field.tap();
    await setKeyboard(page, 335);
    await expect(page.locator('html')).toHaveAttribute('data-keyboard-open', 'true');
    await field.press('A');
    await field.press('Enter');
    await page.keyboard.insertText('日本語で続けます。');
    await expect(field).toHaveValue(/A\n日本語で続けます。/);
    await expect(field).toBeFocused();
    expect(await field.evaluate((input, old) => input === old, first)).toBe(true);
    const keyboardLayout = await geometry(page);
    expect(Math.abs(keyboardLayout.dockBottom - await page.evaluate(() => window.visualViewport!.height))).toBeLessThanOrEqual(2);
    expect(keyboardLayout.clips).toBe(false);
    await field.fill('');
    await field.blur();
    await setKeyboard(page);
    await expect(page.locator('html')).not.toHaveAttribute('data-viewport-pinned', 'true');
    expect((await geometry(page)).form.height).toBeGreaterThanOrEqual(82);

    await page.getByRole('button', { name: 'メニューを開く', exact: true }).tap();
    await page.getByRole('button', { name: '既存の研究メモ', exact: true }).tap();
    await expect(page.getByText('これは既存の会話です。', { exact: true })).toBeVisible();
    const thread = await geometry(page);
    expect(thread.form.height).toBeLessThan(63);
    expect(thread.field.top).toBeLessThan(thread.attach.bottom);
    expect(thread.field.bottom).toBeGreaterThan(thread.attach.top);
    expect(await field.evaluate((input, old) => input === old, first)).toBe(true);
  } finally {
    await app.cleanup();
  }
});

test('an empty iPhone thread expands on focus without a software keyboard', async ({ page, isMobile }, info) => {
  test.skip(!isMobile, 'iPhone WebKit with a fixed viewport models focus with an external keyboard');
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const username = 'ios_thread_focus_qa';
    const { client, userId } = await registerAndSeedAgy(app, username);
    const result = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '既存の会話' });
    expect(result.status).toBe(201);
    const chatId = result.data.chat.id;
    app.ctx.db.createMessage({ id: 'qa-focus-message', userId, chatId, role: 'user', status: 'completed', contentText: '保存した会話の本文。' });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await page.goto(new URL('/?chatId=' + chatId, app.baseUrl).href);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).tap();
    await expect(page.getByText('保存した会話の本文。', { exact: true })).toBeVisible();
    await expect(page.locator('.chat-view')).toHaveAttribute('data-desktop-surface', 'thread');
    const field = page.getByRole('textbox', { name: 'メッセージ', exact: true });
    const outside = page.getByRole('button', { name: 'メニューを開く', exact: true });
    const root = page.locator('html');
    await expect(page.locator('.effort-trigger-btn')).toBeVisible();
    await expect(root).toHaveAttribute('data-device-class', 'mobile-touch');
    await expect(root).toHaveAttribute('data-theme', 'light');
    const original = await field.elementHandle();
    const sameField = () => field.evaluate((node, first) => node === first, original);
    const range = () => field.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd, node.selectionDirection]);
    const viewport = () => page.evaluate(() => ({
      layoutHeight: innerHeight, visualHeight: visualViewport?.height, offsetTop: visualViewport?.offsetTop,
    }));
    const rows = async () => {
      const { field, attach, effort, clips } = await geometry(page);
      if (clips) return 'overflow';
      if (field.bottom <= Math.min(attach.top, effort.top) + 1 && attach.x < effort.x) return 'two rows';
      if (field.bottom > Math.max(attach.top, effort.top) && field.top < Math.min(attach.bottom, effort.bottom) &&
          attach.x < field.x && field.x < effort.x) return 'one row';
      return 'unrecognized layout';
    };
    const writes: string[] = [];
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (request.method() === 'POST' && /^\/api\/chats\/[^/]+\/(messages|attachments)$/.test(path)) writes.push(path);
    });

    // No shim contracts the viewport. The transition must be driven by the
    // DOM focus event, rather than by VisualViewport keyboard detection.
    const compactMeasurements: Array<Record<string, number>> = [];
    for (const [width, height] of [[375, 812], [390, 844], [402, 874], [430, 932]]) {
      await test.step(`iPhone ${width}×${height}`, async () => {
        await page.setViewportSize({ width, height });
        await outside.focus();
        await expect.poll(rows).toBe('one row');
        const checkRestingGeometry = async () => {
          const { form, field, attach, effort } = await geometry(page);
          expect(Math.abs(form.left - 34)).toBeLessThanOrEqual(1);
          expect(Math.abs(width - form.right - 34)).toBeLessThanOrEqual(1);
          expect(attach.width).toBeGreaterThanOrEqual(44);
          expect(attach.height).toBeGreaterThanOrEqual(44);
          expect(field.width).toBeGreaterThanOrEqual(74);
          expect(effort.x).toBeGreaterThanOrEqual(form.left);
          expect(effort.x + effort.width).toBeLessThanOrEqual(form.right + 1);
          expect(effort.top).toBeGreaterThanOrEqual(form.top);
          expect(effort.bottom).toBeLessThanOrEqual(form.bottom + 1);
          const hits = await page.locator('form.composer-box').evaluate(form => ['button[aria-label="添付とスキル"]', '.effort-trigger-btn'].map(selector => {
            const control = form.querySelector(selector)!;
            const rect = control.getBoundingClientRect();
            return [rect.left + 4, rect.left + rect.width / 2, rect.right - 4].every(x =>
              control.contains(document.elementFromPoint(x, rect.top + rect.height / 2)));
          }));
          expect(hits).toEqual([true, true]);
          return { width, height, formWidth: form.width, left: form.left, right: width - form.right, fieldWidth: field.width };
        };
        const resting = await checkRestingGeometry();
        const before = await viewport();
        await expect(field).toHaveValue('');
        const selection = await range();

        const stackedOnFirstFrame = await field.evaluate((node: HTMLTextAreaElement) => {
          node.focus({ preventScroll: true });
          return new Promise<boolean>(resolve => requestAnimationFrame(() => {
            const leading = node.form?.querySelector('.composer-toolbar-left button[aria-label="添付とスキル"]');
            resolve(Boolean(leading && node.getBoundingClientRect().bottom <= leading.getBoundingClientRect().top + 1));
          }));
        });
        await expect(field).toBeFocused();
        expect(stackedOnFirstFrame).toBe(true);
        await expect.poll(rows).toBe('two rows');
        const focusedWidth = (await geometry(page)).form.width;
        expect(focusedWidth).toBeGreaterThan(resting.formWidth + 2);
        expect(await viewport()).toEqual(before);
        await expect(root).not.toHaveAttribute('data-keyboard-open', 'true');
        await expect(root).not.toHaveAttribute('data-viewport-pinned', 'true');
        await expect(field).toHaveValue('');
        expect(await range()).toEqual(selection);
        expect(await sameField()).toBe(true);
        if (width === 390) await page.screenshot({ path: info.outputPath('thread-390-focused.png'), animations: 'disabled', scale: 'css' });

        await outside.focus();
        await expect(outside).toBeFocused();
        await expect.poll(rows).toBe('one row');
        const blurred = await checkRestingGeometry();
        expect(blurred.formWidth).toBeCloseTo(resting.formWidth, 0);
        compactMeasurements.push({ ...resting, focusedWidth, blurredWidth: blurred.formWidth });
        expect(await viewport()).toEqual(before);
        expect(await sameField()).toBe(true);
        if (width === 390) await page.screenshot({ path: info.outputPath('thread-390-resting.png'), animations: 'disabled', scale: 'css' });
      });
    }
    await writeFile(info.outputPath('thread-compact-geometry.json'), JSON.stringify(compactMeasurements, null, 2));

    // The existing attachment picker cancels without touching the live draft
    // or selection even in the focused, uncontracted presentation.
    await field.focus();
    await page.keyboard.insertText('入力と選択位置を残す。');
    await field.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(2, 6, 'backward'));
    const selection = await range();
    await page.getByRole('button', { name: '添付とスキル', exact: true }).tap();
    const actions = page.getByRole('group', { name: '添付とスキル', exact: true });
    await expect(actions).toBeVisible();
    const chooser = page.waitForEvent('filechooser');
    await actions.getByRole('button', { name: 'ファイルを添付', exact: true }).tap();
    await (await chooser).setFiles([]);
    await expect(actions).toHaveCount(0);
    await expect(field).toHaveValue('入力と選択位置を残す。');
    await expect(field).toBeFocused();
    expect(await range()).toEqual(selection);
    expect(await sameField()).toBe(true);
    expect(writes).toEqual([]);
    expect(app.ctx.db.listMessages(userId, chatId).map(message => message.id)).toEqual(['qa-focus-message']);
  } finally { await app.cleanup(); }
});

test('the iPhone home greeting yields to editing and restores without changing project names or sending', async ({ page, isMobile }, info) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const username = 'ios_home_greeting_qa';
    const { client, userId } = await registerAndSeedAgy(app, username);
    const projectName = '観測プロジェクト（テスト）';
    expect((await client.request('POST', '/api/projects', { name: projectName })).status).toBe(201);
    if (isMobile) await page.setViewportSize({ width: 402, height: 874 });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await page.goto(app.baseUrl);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    const login = page.getByRole('button', { name: 'ログイン', exact: true });
    if (isMobile) await login.tap(); else await login.click();
    const field = page.getByRole('textbox', { name: 'メッセージ', exact: true });
    const greeting = page.getByRole('heading', { name: '今日は何をしますか？', exact: true });
    const attach = page.getByRole('button', { name: '添付とスキル', exact: true });
    const actions = page.getByRole('group', { name: '添付とスキル', exact: true });
    await expect(greeting).toBeVisible();
    await expect(field).toHaveValue('');
    const first = await field.elementHandle();
    const sameField = () => field.evaluate((node, original) => node === original, first);
    const sends: string[] = [];
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (request.method() === 'POST' && /^\/api\/chats\/[^/]+\/messages$/.test(path)) sends.push(path);
    });

    if (!isMobile) {
      await field.fill('PCの未送信下書き');
      await expect(field).toBeFocused();
      await expect(greeting).toBeVisible();
      expect(await sameField()).toBe(true);
      await field.clear();
      await expect(greeting).toBeVisible();
      expect(sends).toEqual([]);
      expect(app.ctx.db.listChats(userId)).toEqual([]);
      return;
    }

    await attach.tap();
    await expect(actions).toBeVisible();
    await attach.tap();
    await expect(actions).toHaveCount(0);
    await expect(greeting).toBeVisible();

    await field.focus();
    await field.dispatchEvent('compositionstart', { data: '' });
    await field.fill('に');
    await expect(greeting).toBeHidden();
    await field.press('Enter');
    // Synthetic composition does not suppress WebKit's native newline.
    await expect(field).toHaveValue(/^に\n?$/);
    await expect(field).toBeFocused();
    expect(await sameField()).toBe(true);
    await field.dispatchEvent('compositionend', { data: 'に' });
    await field.clear();
    await expect(greeting).toBeVisible();

    const longDraft = Array.from({ length: 22 }, () => '観測記録を下書きしています。').join('\n');
    await field.fill(longDraft);
    await expect(field).toHaveValue(longDraft);
    await expect(greeting).toBeHidden();
    await page.getByRole('button', { name: '入力欄を拡大', exact: true }).tap();
    await expect(page.getByRole('button', { name: '入力欄を縮小', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '入力欄を縮小', exact: true }).tap();
    await expect(field).toHaveValue(longDraft);
    await expect(greeting).toBeHidden();
    expect(await sameField()).toBe(true);
    await field.clear();
    await expect(greeting).toBeVisible();

    await field.fill('添付付きの下書き');
    await expect(greeting).toBeHidden();
    await page.screenshot({ path: info.outputPath('home-greeting-typing-light.png'), animations: 'disabled', scale: 'css' });
    await page.locator('.composer-box input[type=file]').setInputFiles({
      name: 'qa-note.txt', mimeType: 'text/plain', buffer: Buffer.from('合成データ'),
    });
    const remove = page.getByRole('button', { name: 'qa-note.txt を添付から除外', exact: true });
    await expect(remove).toBeVisible();
    await expect(field).toHaveValue('添付付きの下書き');
    expect(await sameField()).toBe(true);
    await field.clear();
    await expect(remove).toBeVisible();
    await expect(greeting).toBeVisible();
    await remove.tap();
    await expect(greeting).toBeVisible();

    await page.getByRole('button', { name: 'プロジェクトを開く', exact: true }).tap();
    const catalog = page.getByRole('dialog', { name: 'プロジェクト', exact: true });
    await catalog.getByRole('button', { name: `${projectName}で新規チャット`, exact: true }).tap();
    const project = page.getByRole('heading', { name: projectName, exact: true });
    await expect(project).toBeVisible();
    await field.fill('このプロジェクトの未送信下書き');
    await expect(project).toBeVisible();
    await expect(greeting).toHaveCount(0);
    await field.clear();
    await expect(project).toBeVisible();
    expect(sends).toEqual([]);
    for (const chat of app.ctx.db.listChats(userId)) expect(app.ctx.db.listMessages(userId, chat.id)).toEqual([]);
  } finally { await app.cleanup(); }
});
