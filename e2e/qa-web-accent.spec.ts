import { expect, test, type Locator, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const presets = [
  ['neutral', '既定'], ['green', 'グリーン'], ['blue', 'ブルー'], ['orange', 'オレンジ'],
  ['pink', 'ピンク'], ['violet', 'バイオレット'], ['cyan', 'シアン'],
] as const;
const body = [
  '[検証用の案内リンク](https://example.invalid/guide)',
  '',
  '<ui><ui:badge id="accent-semantic" tone="warning" label="意味色の確認" /></ui>',
].join('\n');
const draft = '色を変えても送信しない下書き';
const field = (page: Page) => page.getByRole('textbox', { name: 'メッセージ', exact: true });
const send = (page: Page) => page.getByRole('button', { name: '送信', exact: true });
const settings = (page: Page) => page.getByRole('dialog', { name: '設定', exact: true });
const choices = (page: Page) => settings(page).getByRole('group', { name: 'アクセントカラー', exact: true });
const radio = (page: Page, name: string) => choices(page).getByRole('radio', { name, exact: true });
const rgb = (value: string) => {
  const srgb = /^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)$/.exec(value);
  if (srgb) return srgb.slice(1, 4).map(Number);
  const mixed = /^rgb\(\s*([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)\s*\)$/.exec(value);
  if (mixed) return mixed.slice(1, 4).map(v => Number(v) / 255);
  throw new Error('Expected an opaque sRGB color: ' + value);
};
const luma = (value: string) => rgb(value)
  .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  .reduce((total, v, i) => total + v * [0.2126, 0.7152, 0.0722][i], 0);
const ratio = (a: string, b: string) => (Math.max(luma(a), luma(b)) + .05) / (Math.min(luma(a), luma(b)) + .05);

function colors(locator: Locator) {
  return locator.evaluate(node => {
    const style = getComputedStyle(node);
    let background = style.backgroundColor;
    for (let ancestor = node.parentElement; background === 'rgba(0, 0, 0, 0)' && ancestor; ancestor = ancestor.parentElement) {
      background = getComputedStyle(ancestor).backgroundColor;
    }
    return { foreground: style.color, background, outline: style.outlineColor,
      outlineWidth: parseFloat(style.outlineWidth), focusVisible: node.matches(':focus-visible') };
  });
}

async function login(page: Page, username: string) {
  await page.getByLabel('ユーザー名').fill(username);
  await page.getByLabel('パスワード').fill('password123');
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
  await expect(field(page)).toBeVisible();
}

async function openAppearance(page: Page, phone: boolean) {
  if (phone) await page.getByRole('button', { name: 'メニューを開く', exact: true }).tap();
  const trigger = page.getByRole('button', { name: '設定を開く', exact: true });
  if (phone) await trigger.tap(); else await trigger.click();
  const display = settings(page).getByRole('button', { name: '表示と通知', exact: true });
  if (phone) await display.tap(); else await display.click();
  await expect(settings(page).getByRole('region', { name: '表示と通知', exact: true })).toBeVisible();
}

const closeSettings = (page: Page) => settings(page).getByRole('button', { name: '閉じる', exact: true }).click();

test('Web accent uses accessible live colors, private browser storage, and leaves mobile and runtime colors unchanged', async ({ page, isMobile }, info) => {
  test.setTimeout(90_000);
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const username = 'qa_web_accent_member';
    const other = 'qa_web_accent_other';
    const { client, userId } = await registerAndSeedAgy(app, username);
    const { userId: secondOwner } = await registerAndSeedAgy(app, other);
    const storageKey = 'agy:web-accent:' + encodeURIComponent(userId);
    const secondKey = 'agy:web-accent:' + encodeURIComponent(secondOwner);
    const seed = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'アクセント確認' });
    expect(seed.status).toBe(201);
    const chatId = seed.data.chat.id;
    app.ctx.db.createMessage({ userId, chatId, id: 'accent-qa-answer', role: 'assistant', status: 'completed', contentText: body });
    const chatUrl = new URL('/?chatId=' + chatId, app.baseUrl).href;
    const origin = new URL(app.baseUrl).origin;
    const external: string[] = [];
    const mutations: string[] = [];
    const context = page.context();
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === origin || ['blob:', 'data:'].includes(url.protocol)) return route.continue();
      external.push(url.origin); return route.abort();
    });
    await context.routeWebSocket('**/*', socket => {
      if (new URL(socket.url()).host === new URL(app.baseUrl).host) socket.connectToServer();
      else { external.push(new URL(socket.url()).origin); socket.close(); }
    });
    context.on('request', request => {
      const url = new URL(request.url());
      // The signed-in shell can load quota on bootstrap and query push
      // subscription status (POST used to avoid the endpoint in a URL).
      // Neither read is an accent persistence or execution action.
      if (request.method() === 'POST' && (url.pathname === '/api/notifications/status' ||
          (url.pathname === '/api/quota/refresh' && request.postDataJSON()?.auto === true))) return;
      if (url.origin === origin && !['GET', 'HEAD', 'OPTIONS'].includes(request.method())) {
        mutations.push(request.method() + ' ' + url.pathname);
      }
    });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await page.goto(chatUrl);
    await login(page, username);
    const html = page.locator('html');
    const link = page.getByRole('link', { name: '検証用の案内リンク', exact: true });
    const badge = page.locator('.rich-status.rich-tone-warning').getByText('意味色の確認', { exact: true });
    await expect(link).toBeVisible();
    await expect(badge).toBeVisible();
    await field(page).fill(draft);
    await field(page).blur();
    await expect(send(page)).toBeEnabled();
    await expect(html).toHaveAttribute('data-theme', 'light');

    if (isMobile) {
      const start = mutations.length;
      const before = { send: await colors(send(page)), link: await colors(link), badge: await colors(badge) };
      await page.evaluate(key => {
        localStorage.setItem(key, 'orange');
        // Model a preference already written by the same owner in a desktop tab.
        dispatchEvent(new StorageEvent('storage', { key, newValue: 'orange', storageArea: localStorage }));
      }, storageKey);
      await expect(html).toHaveAttribute('data-web-accent', 'orange');
      expect(await colors(send(page))).toEqual(before.send);
      expect(await colors(link)).toEqual(before.link);
      expect(await colors(badge)).toEqual(before.badge);
      await openAppearance(page, true);
      await expect(choices(page)).toHaveCount(0);
      await expect(settings(page).getByText('アクセントカラー', { exact: true })).toHaveCount(0);
      expect(mutations.slice(start)).toEqual([]);
      expect(external).toEqual([]);
      expect(app.ctx.db.listMessages(userId, chatId).map(m => m.id)).toEqual(['accent-qa-answer']);
      return;
    }

    const selected = page.locator('#main-sidebar .chat-item.active');
    const selectedTitle = selected.getByRole('button', { name: 'アクセント確認', exact: true });
    const newChat = page.locator('#main-sidebar .sidebar-new-chat-top');
    await expect(selectedTitle).toBeVisible();
    const forTab = await context.newPage();
    try {
      await forTab.goto(chatUrl);
      await expect(forTab.getByRole('link', { name: '検証用の案内リンク', exact: true })).toBeVisible();
      for (const theme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: theme });
        await expect(html).toHaveAttribute('data-theme', theme);
        const unchanged = await colors(badge);
        const start = mutations.length;
        await openAppearance(page, false);
        await expect(choices(page).getByRole('radio')).toHaveCount(7);
        await expect(radio(page, theme === 'light' ? '既定' : 'シアン')).toBeChecked();
        const swatchColors = new Set<string>();
        let neutralSelected = '';
        for (const [id, name] of presets) {
          const swatch = choices(page).locator(`[data-web-accent-choice="${id}"] .settings-web-accent-swatch`);
          swatchColors.add((await colors(swatch)).background);
          await radio(page, name).click();
          await expect(radio(page, name)).toBeChecked();
          if (id === 'neutral') {
            await expect(html).not.toHaveAttribute('data-web-accent');
            neutralSelected = (await colors(selected)).background;
          } else await expect(html).toHaveAttribute('data-web-accent', id);
        }
        expect(swatchColors.size).toBe(7);
        await expect(forTab.locator('html')).toHaveAttribute('data-web-accent', 'cyan');
        const accent = theme === 'light' ? 'ブルー' : 'バイオレット';
        await radio(page, accent).click();
        const accentId = theme === 'light' ? 'blue' : 'violet';
        await expect(forTab.locator('html')).toHaveAttribute('data-web-accent', accentId);
        const expectedFill = (await colors(choices(page).locator(`[data-web-accent-choice="${accentId}"] .settings-web-accent-swatch`))).background;
        await page.screenshot({ path: info.outputPath(`web-accent-settings-${theme}.png`), animations: 'disabled' });
        await closeSettings(page);
        await page.mouse.move(1, 1);
        const browserColors = {
          send: await colors(send(page)), link: await colors(link), selected: await colors(selectedTitle),
          selectedRow: await colors(selected), newChat: await colors(newChat),
        };
        expect(rgb(browserColors.send.background)).toEqual(rgb(expectedFill));
        expect(rgb(browserColors.link.foreground)).toEqual(rgb(expectedFill));
        expect(rgb(browserColors.newChat.foreground)).toEqual(rgb(expectedFill));
        expect(browserColors.selectedRow.background).not.toBe(neutralSelected);
        expect(browserColors.selected.background).toBe(browserColors.selectedRow.background);
        for (const surface of [browserColors.send, browserColors.link, browserColors.selected]) {
          expect(ratio(surface.foreground, surface.background), theme).toBeGreaterThanOrEqual(4.5);
        }
        await page.keyboard.press('Tab');
        await selectedTitle.focus();
        const focus = await colors(selectedTitle);
        expect(focus.focusVisible).toBe(true);
        expect(focus.outlineWidth).toBeGreaterThanOrEqual(2);
        expect(rgb(focus.outline)).toEqual(rgb(expectedFill));
        expect(ratio(focus.outline, focus.background)).toBeGreaterThanOrEqual(3);
        expect(await colors(badge)).toEqual(unchanged);
        await expect(field(page)).toHaveValue(draft);
        expect(mutations.slice(start)).toEqual([]);
        await page.screenshot({ path: info.outputPath(`web-accent-thread-${theme}.png`), animations: 'disabled' });

        if (theme === 'light') {
          // The next iteration starts with the same persisted selection as an actual second tab.
          await openAppearance(page, false);
          await radio(page, 'シアン').click();
          await closeSettings(page);
        }
      }
    } finally {
      await forTab.close();
    }

    const persistenceStart = mutations.length;
    await page.reload();
    await expect(html).toHaveAttribute('data-web-accent', 'violet');
    await expect(html).toHaveAttribute('data-theme', 'dark');
    await openAppearance(page, false);
    await expect(radio(page, 'バイオレット')).toBeChecked();
    await page.evaluate(key => {
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function (storageKey, value) {
        if (storageKey === key) throw new DOMException('Synthetic quota limit', 'QuotaExceededError');
        return write.call(this, storageKey, value);
      };
    }, storageKey);
    await radio(page, 'オレンジ').click();
    await expect(settings(page).getByRole('alert')).toContainText('このブラウザーにアクセントカラーを保存できませんでした。');
    await expect(radio(page, 'バイオレット')).toBeChecked();
    await expect(radio(page, 'オレンジ')).not.toBeChecked();
    await expect(html).toHaveAttribute('data-web-accent', 'violet');
    await expect(html).toHaveAttribute('data-theme', 'dark');
    expect(await page.evaluate(key => localStorage.getItem(key), storageKey)).toBe('violet');
    await closeSettings(page);
    expect(mutations.slice(persistenceStart)).toEqual([]);

    // A deliberate local mock generation is only for sampling the real Stop
    // control. The accent change itself must not send/stop anything.
    await field(page).fill('[ACCEPTANCE_CHAT_STREAM] アクセントの停止色を検証');
    await send(page).click();
    const stop = page.getByRole('button', { name: '生成を停止', exact: true });
    await expect(stop).toBeEnabled();
    // The newly replaced Send target sits under the pointer; measure the
    // same non-hover stop state on either side of the settings interaction.
    await page.mouse.move(1, 1);
    const stopAccent = await colors(stop);
    const runtimeStart = mutations.length;
    await openAppearance(page, false);
    await radio(page, '既定').click();
    await expect(html).not.toHaveAttribute('data-web-accent');
    await closeSettings(page);
    await page.mouse.move(1, 1);
    expect(await colors(stop)).toEqual(stopAccent);
    expect(mutations.slice(runtimeStart)).toEqual([]);
    await stop.click();
    await expect.poll(() => app.ctx.db.listMessages(userId, chatId).at(-1)?.status).toBe('cancelled');

    // Reload uninstalls the local quota fixture. Leave a selection for this
    // owner, then verify sign-out removes it from the DOM and owner B cannot
    // pick up A's persisted value in the very same browser origin.
    await page.reload();
    await openAppearance(page, false);
    await radio(page, 'バイオレット').click();
    await closeSettings(page);
    await page.getByRole('button', { name: 'アカウントメニュー', exact: true }).click();
    await page.getByRole('button', { name: 'この端末からログアウト', exact: true }).click();
    await expect(page.getByLabel('ユーザー名')).toBeVisible();
    await expect(html).not.toHaveAttribute('data-web-accent');
    expect(await page.evaluate(key => localStorage.getItem(key), storageKey)).toBe('violet');
    await login(page, other);
    await expect(html).not.toHaveAttribute('data-web-accent');
    await openAppearance(page, false);
    await expect(radio(page, '既定')).toBeChecked();
    expect(await page.evaluate(key => localStorage.getItem(key), secondKey)).toBeNull();
    expect(external).toEqual([]);
  } finally {
    await app.cleanup();
  }
});
