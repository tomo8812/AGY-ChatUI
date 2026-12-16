import { devices, expect, test, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const surfaces = {
  header: '.chat-shell-header',
  menuGlass: '.chat-shell-header .header-left > .circle-icon-btn',
  rightCapsule: '.chat-shell-header .header-right',
  nav: '.ios-workspace-bar',
  dock: '.composer-dock',
  composer: 'form.composer-box',
  sheet: '.chat-shell-composer-action-list',
};
const controls = {
  menu: '.header-left button[aria-label="メニューを開く"]',
  add: '.composer-box button[aria-label="添付とスキル"]',
  projects: '.ios-workspace-bar button[aria-label="プロジェクトを開く"]',
  file: '.chat-shell-composer-action-list button[aria-label="ファイルを添付"]',
};
const lastLine = '時間帯の比較はここまでです。これが会話の最終行です。';

function measure(page: Page) {
  return page.evaluate(({ surfaces, controls, lastLine }) => {
    const box = (node: Element) => {
      const { x, y, width, height } = node.getBoundingClientRect();
      return [x, y, width, height];
    };
    // Computed colors may be rgba() or color(srgb … / alpha). Decode both
    // via the browser itself, without repainting the application DOM.
    const ctx = new OffscreenCanvas(1, 1).getContext('2d')!;
    const alpha = (color: string) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      return ctx.getImageData(0, 0, 1, 1).data[3];
    };
    const stages = Object.entries(surfaces).flatMap(([key, selector]) => {
      const node = document.querySelector(selector);
      if (!node) return [];
      const css = getComputedStyle(node);
      return [[key, {
        rect: box(node), alpha: alpha(css.backgroundColor), image: css.backgroundImage,
        blur: css.backdropFilter, opacity: css.opacity,
        forcedColorAdjust: css.forcedColorAdjust, ink: css.color,
      }]] as const;
    });
    const hitTests = Object.entries(controls).flatMap(([key, selector]) => {
      const node = document.querySelector(selector);
      if (!node) return [];
      const rect = node.getBoundingClientRect();
      return [[key, [0.25, 0.5, 0.75].map(ratio => {
        const hit = document.elementFromPoint(rect.left + rect.width * ratio, rect.top + rect.height / 2);
        return Boolean(hit && node.contains(hit));
      })]] as const;
    });
    const rail = document.querySelector<HTMLElement>('.messages-scroll')!;
    const last = [...rail.querySelectorAll('.msg-row.assistant:last-child .md-body p')].find(node => node.textContent === lastLine)!;
    const lastBottom = last.getBoundingClientRect().bottom;
    return {
      stages: Object.fromEntries(stages),
      hits: Object.fromEntries(hitTests),
      position: {
        rail: box(rail), end: box(last), scrollTop: rail.scrollTop,
        tailSpace: rail.scrollHeight - rail.clientHeight - rail.scrollTop,
        lastLineAboveDock: lastBottom <= document.querySelector('.composer-dock')!.getBoundingClientRect().top + 1,
      },
    };
  }, { surfaces, controls, lastLine });
}

type Measured = Awaited<ReturnType<typeof measure>>;
function sameGeometryAndHits(before: Measured, after: Measured) {
  expect(after.position).toEqual(before.position);
  expect(after.hits).toEqual(before.hits);
  for (const [key, stage] of Object.entries(before.stages)) {
    expect(after.stages[key].rect, key + ' geometry').toEqual(stage.rect);
  }
}

function expectOpaque(measured: Measured, keys: string[]) {
  for (const key of keys) {
    expect(measured.stages[key], key + ' should paint an opaque, unfiltered surface').toMatchObject({
      alpha: 255, image: 'none', blur: 'none', opacity: '1',
    });
  }
}

test('iPhone chat chrome responds to reduced transparency without moving the transcript or losing touch targets', async ({ browser }, info) => {
  test.skip(info.project.name !== 'pc-chromium', 'Chromium CDP supplies the real CSS preference in a mobile touch context');
  const app = await createTestServer({ installDocRuntime: 'off' });
  const { hasTouch, isMobile, userAgent } = devices['iPhone 13'];
  const viewport = { width: 390, height: 844 };
  const context = await browser.newContext({
    viewport, screen: viewport, hasTouch, isMobile, userAgent, deviceScaleFactor: 1, serviceWorkers: 'block',
  });
  try {
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    const media = async (theme: 'light' | 'dark', transparency: 'reduce' | 'no-preference', forcedColors: 'none' | 'active' = 'none') => {
      const features = [
        { name: 'prefers-color-scheme', value: theme },
        { name: 'prefers-reduced-transparency', value: transparency },
        { name: 'forced-colors', value: forcedColors },
        { name: 'prefers-reduced-motion', value: 'reduce' },
      ];
      await cdp.send('Emulation.setEmulatedMedia', { features });
      await expect.poll(() => page.evaluate(features =>
        features.map(({ name, value }) => matchMedia('(' + name + ': ' + value + ')').matches), features),
      ).toEqual([true, true, true, true]);
      // Legacy button fills have a short CSS transition. Inspect the final
      // paint after the transition, while testing layout and hit testing live.
      await page.evaluate(selectors => {
        const elements = [...document.querySelectorAll(selectors)];
        for (const element of elements) getComputedStyle(element).backgroundColor;
        return Promise.allSettled(elements.flatMap(element => element.getAnimations())
          .filter(animation => animation instanceof CSSTransition).map(animation => animation.finished));
      }, Object.values(surfaces).join(','));
    };
    const username = 'qa_reduced_transparency';
    const { userId, client } = await registerAndSeedAgy(app, username);
    const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '週ごとの作業メモ' });
    expect(created.status).toBe(201);
    const chatId = created.data.chat.id;
    for (let i = 0; i < 12; i += 1) {
      app.ctx.db.createMessage({ userId, chatId, id: 'transparency-history-' + i, role: 'user', status: 'completed',
        contentText: '過去の読み返し用メモ ' + (i + 1) + '\n日程と所要時間をあとで確認します。', createdAt: 20_000 + i });
    }
    app.ctx.db.createMessage({ userId, chatId, id: 'transparency-last', role: 'assistant', status: 'completed', createdAt: 20_020,
      contentText: ['今週の作業は3つの時間帯に分けます。', '朝は資料を見比べ、夕方に結論を共有します。', lastLine].join('\n\n') });
    const writes: string[] = [];
    page.on('request', request => {
      const { pathname } = new URL(request.url());
      if (request.method() !== 'GET' && /^\/api\/chats(?:\/|$)/.test(pathname)) writes.push(pathname);
    });
    await page.goto(app.baseUrl + '/?chatId=' + chatId);
    // Prove both sides of the preference are supported before UI assertions.
    await media('light', 'reduce');
    await media('light', 'no-preference');
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).tap();
    const root = page.locator('html');
    const rail = page.locator('.messages-scroll');
    const add = page.getByRole('button', { name: '添付とスキル', exact: true });
    const sheet = page.getByRole('group', { name: '添付とスキル', exact: true });
    await expect(root).toHaveAttribute('data-layout-mode', 'mobile');
    await expect(root).toHaveAttribute('data-device-class', 'mobile-touch');
    await expect(page.locator('.main-pane')).toHaveAttribute('data-transcript-header', 'floating');
    await expect(page.getByText(lastLine, { exact: true })).toBeAttached();
    expect(await page.evaluate(() => [innerWidth, innerHeight, matchMedia('(pointer: coarse)').matches])).toEqual([390, 844, true]);

    for (const theme of ['light', 'dark'] as const) {
      await test.step(theme + ': the resting chat becomes opaque, and can be restored', async () => {
        await media(theme, 'no-preference');
        await expect(root).toHaveAttribute('data-theme', theme);
        await rail.evaluate(node => node.scrollTo(0, node.scrollHeight));
        await expect.poll(() => rail.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeLessThanOrEqual(2);
        const normal = await measure(page);
        expect(normal.position.lastLineAboveDock).toBe(true);
        expect(normal.hits).toEqual({ menu: [true, true, true], add: [true, true, true], projects: [true, true, true] });
        for (const key of ['menuGlass', 'rightCapsule', 'nav']) {
          expect(normal.stages[key].alpha, key).toBeLessThan(255);
          expect(normal.stages[key].blur, key).toContain('blur(');
        }
        expect(normal.stages.header.image).toContain('linear-gradient(');
        expect(normal.stages.dock.image).toContain('linear-gradient(');
        expect(normal.stages.composer.alpha).toBeLessThan(255);
        await media(theme, 'reduce');
        const opaque = await measure(page);
        expectOpaque(opaque, ['header', 'menuGlass', 'rightCapsule', 'nav', 'dock', 'composer']);
        sameGeometryAndHits(normal, opaque);
        await media(theme, 'no-preference');
        expect(await measure(page)).toEqual(normal);
      });

      await test.step(theme + ': attachment sheet retains its geometry and reading position', async () => {
        await rail.evaluate(node => node.scrollBy(0, -340));
        await expect.poll(() => rail.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeGreaterThan(300);
        await add.tap();
        await expect(sheet).toBeVisible();
        const normal = await measure(page);
        expect(normal.hits.file).toEqual([true, true, true]);
        expect(normal.stages.sheet.alpha).toBeLessThan(255);
        expect(normal.stages.sheet.blur).toContain('blur(');
        await media(theme, 'reduce');
        const opaque = await measure(page);
        expectOpaque(opaque, ['sheet']);
        sameGeometryAndHits(normal, opaque);
        await media(theme, 'no-preference');
        expect(await measure(page)).toEqual(normal);
        await page.keyboard.press('Escape');
        await expect(sheet).toHaveCount(0);
      });
    }

    await test.step('forced colors continue to own the essential text colors', async () => {
      await media('light', 'no-preference', 'active');
      await expect(root).toHaveAttribute('data-theme', 'light');
      const forced = await measure(page);
      await media('light', 'reduce', 'active');
      const forcedOpaque = await measure(page);
      for (const key of ['menuGlass', 'rightCapsule', 'nav', 'composer']) {
        expect(forcedOpaque.stages[key].forcedColorAdjust).toBe('auto');
        expect(forcedOpaque.stages[key].ink).toBe(forced.stages[key].ink);
      }
      sameGeometryAndHits(forced, forcedOpaque);
    });
    expect(writes).toEqual([]);
  } finally {
    await context.close();
    await app.cleanup();
  }
});
