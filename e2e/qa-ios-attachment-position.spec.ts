import { expect, test, type Locator } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const voiceFixtureKey = 'qa-attachment-position:voice';
const sizes = [
  { width: 375, height: 667 },
  { width: 390, height: 844 },
  { width: 402, height: 874 },
  { width: 430, height: 932 },
  { width: 375, height: 420 },
];

function readOpenMenu(menu: Locator) {
  return menu.evaluate(card => {
    const box = (el: Element) => {
      const { top, right, bottom, left, width, height } = el.getBoundingClientRect();
      return { top, right, bottom, left, width, height };
    };
    const centerHits = (el: Element) => {
      const { left, top, width, height } = box(el);
      return el.contains(document.elementFromPoint(left + width / 2, top + height / 2));
    };
    const plus = card.parentElement!.querySelector('button[aria-label="添付とスキル"]')!;
    const title = document.querySelector('.welcome-empty[data-welcome-kind="chat"] > h2')!;
    const nav = document.querySelector('.ios-workspace-bar')!;
    const rows = Array.from(card.querySelectorAll(':scope > button'));
    return {
      menu: box(card), plus: box(plus), title: box(title), nav: box(nav), titleHit: centerHits(title), plusHit: centerHits(plus),
      navHits: Array.from(nav.querySelectorAll(':scope > button')).map(centerHits),
      rows: rows.map(el => ({ ...box(el), hit: centerHits(el) })),
      width: innerWidth, height: innerHeight,
      viewportOverflow: document.documentElement.scrollWidth - innerWidth,
      scroll: { content: card.scrollHeight, viewport: card.clientHeight, overflowY: getComputedStyle(card).overflowY },
    };
  });
}

test('the idle iPhone home attachment menu fits below the greeting and keeps every row reachable', async ({ page }, info) => {
  test.skip(info.project.name !== 'iphone-webkit', 'Uses iPhone WebKit touch and a short portrait viewport');
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    // The first mock user is the site owner; use the ordinary signed-in home.
    await registerAndSeedAgy(app, 'attachment_position_owner');
    const username = 'attachment_position_actor';
    const { userId } = await registerAndSeedAgy(app, username);
    let unexpectedFileChoosers = 0;
    const mutations: string[] = [];
    page.on('request', request => {
      const url = new URL(request.url());
      if (request.method() === 'POST' && /^\/api\/chats(?:\/|$)/.test(url.pathname)) mutations.push(url.pathname);
    });
    page.on('filechooser', () => { unexpectedFileChoosers++; });
    await page.addInitScript(key => {
      let permissionCalls = 0;
      Object.defineProperty(window, '__attachmentLayoutPermissionCalls', { get: () => permissionCalls });
      const voice = sessionStorage.getItem(key) === 'on';
      Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: voice ? {
        getUserMedia: () => {
          permissionCalls++;
          return Promise.reject(new Error('Synthetic capability never opens a microphone'));
        },
      } : undefined });
      if (voice) Object.defineProperty(window, 'MediaRecorder', { configurable: true, value: class {} });
    }, voiceFixtureKey);
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await page.goto(app.baseUrl);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).tap();

    const root = page.locator('html');
    const field = page.getByRole('textbox', { name: 'メッセージ', exact: true });
    const title = page.getByRole('heading', { name: '今日は何をしますか？', exact: true });
    const plus = page.getByRole('button', { name: '添付とスキル', exact: true });
    const menu = page.getByRole('group', { name: '添付とスキル', exact: true });
    const nav = page.getByRole('navigation', { name: 'モバイルナビゲーション', exact: true });

    for (const voice of [false, true]) {
      if (voice) {
        await page.evaluate(key => sessionStorage.setItem(key, 'on'), voiceFixtureKey);
        await page.reload();
      }
      await expect(field).toBeVisible();
      await expect(root).toHaveAttribute('data-device-class', 'mobile-touch');
      for (const { width, height } of sizes) {
        const label = `${width}×${height} ${voice ? 'with' : 'without'} the optional voice row`;
        await page.setViewportSize({ width, height });
        await expect(root).not.toHaveAttribute('data-viewport-pinned', 'true');
        await expect(root).not.toHaveAttribute('data-keyboard-open', 'true');
        await expect(field).toHaveValue('');
        await expect(field).not.toBeFocused();
        await expect(title).toBeVisible();
        await expect(nav).toBeVisible();
        await expect(plus).toHaveAttribute('aria-expanded', 'false');

        await plus.tap();
        await expect(menu).toBeVisible();
        await expect(plus).toHaveAttribute('aria-expanded', 'true');
        await expect(menu.getByRole('button', { name: '録音を添付', exact: true })).toHaveCount(voice ? 1 : 0);
        await expect(menu.getByRole('button')).toHaveCount(voice ? 6 : 5);
        // Extremely short viewports keep the legacy placement; they still
        // must provide a usable scroll surface and an unblocked trigger/nav.
        const lowered = height >= 650;
        if (lowered) {
          await expect.poll(async () => {
            const g = await readOpenMenu(menu);
            return g.plus.top - g.menu.bottom;
          }, { message: label }).toBeCloseTo(4, 0);
        }
        const g = await readOpenMenu(menu);
        if (lowered) expect(g.menu.top, label).toBeGreaterThanOrEqual(g.title.bottom + 7.5);
        expect(g.menu.bottom, label).toBeLessThan(g.plus.top);
        expect(g.menu.bottom, label).toBeLessThan(g.nav.top);
        expect(g.menu.left, label).toBeGreaterThanOrEqual(0);
        expect(g.menu.right, label).toBeLessThanOrEqual(g.width);
        expect(g.nav.bottom, label).toBeLessThanOrEqual(g.height + 0.5);
        expect(g.viewportOverflow, label).toBeLessThanOrEqual(1);
        expect(g.plusHit && g.navHits.every(Boolean), label).toBe(true);
        if (lowered) expect(g.titleHit, label).toBe(true);
        expect([g.plus, ...g.rows].every(row => row.width >= 44 && row.height >= 44), label).toBe(true);
        expect(g.rows[0].hit, label).toBe(true);

        if (width === 402 && voice) {
          await page.screenshot({ path: info.outputPath('home-attachment-menu.png'), animations: 'disabled', scale: 'css' });
        }
        // The open card must not eat the trigger's second touch.
        await plus.tap();
        await expect(menu).toHaveCount(0);
        await expect(plus).toHaveAttribute('aria-expanded', 'false');
        await plus.tap();
        await expect(menu).toBeVisible();
        // At the short-height fallback the old card may intersect the title;
        // a main-pane point beside the card exercises the same dismissal.
        if (lowered) await title.tap();
        else await page.touchscreen.tap(8, g.menu.top + 3);
        await expect(menu).toHaveCount(0);
        await expect(field).not.toBeFocused();
        if (width === 375) {
          await plus.tap();
          await expect(menu).toBeVisible();
          const shortest = await readOpenMenu(menu);
          expect(shortest.scroll.overflowY).toMatch(/^(auto|scroll)$/);
          expect(shortest.scroll.content).toBeGreaterThan(shortest.scroll.viewport);
          const scrolled = await menu.evaluate(card => {
            card.scrollBy(0, card.scrollHeight);
            return card.scrollTop;
          });
          expect(scrolled).toBeGreaterThan(0);
          const tail = menu.getByRole('button', { name: 'コンテキスト利用量（未計測）', exact: true });
          await expect(tail).toBeInViewport({ ratio: 1 });
          const bottom = await readOpenMenu(menu);
          const row = bottom.rows.at(-1)!;
          expect(row.top).toBeGreaterThanOrEqual(bottom.menu.top);
          expect(row.bottom).toBeLessThanOrEqual(bottom.menu.bottom);
          expect(row.hit && bottom.plusHit).toBe(true);
          if (lowered) expect(bottom.titleHit).toBe(true);
          await tail.tap();
          const context = page.getByRole('dialog', { name: 'コンテキスト利用量', exact: true });
          await expect(context).toBeVisible();
          await page.keyboard.press('Escape');
          await expect(context).toHaveCount(0);
          await expect(plus).toHaveAttribute('aria-expanded', 'false');
        }
      }
      const permissionCalls = await page.evaluate(() =>
        (window as Window & { __attachmentLayoutPermissionCalls?: number }).__attachmentLayoutPermissionCalls);
      expect(permissionCalls).toBe(0);
    }

    // WebKit's test handle intercepts the real button's picker path; no OS
    // file access or fixture file upload is needed for this layout check.
    await page.setViewportSize({ width: 390, height: 844 });
    await plus.tap();
    const chooserPromise = page.waitForEvent('filechooser');
    await menu.getByRole('button', { name: 'ファイルを添付', exact: true }).tap();
    const chooser = await chooserPromise;
    expect(chooser.isMultiple()).toBe(true);
    await chooser.setFiles([]);
    await expect(menu).toHaveCount(0);
    await expect(field).toHaveValue('');
    await expect(field).not.toBeFocused();
    expect(unexpectedFileChoosers).toBe(1);
    expect(mutations).toEqual([]);
    expect(app.ctx.db.listChats(userId)).toEqual([]);
  } finally {
    await app.cleanup();
  }
});
