import { expect, test, type Locator } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const answer = [
  'root = Col([card, timeline, table, chart, drawing])',
  'card = Card([Title("操作の内訳", "md"), Row([Icon("check"), Text("**準備済み**"), Link("確認資料", "https://example.invalid/source")], 2)], "soft", 2, 3)',
  'timeline = List([ListItem("第一工程", "本文を確認", "09:10"), ListItem("第二工程", "次の本文を確認", "09:30", [Caption("工程の注釈")])], "number", true)',
  'table = Table(["区分", "数値", "備考", "担当", "確認"], [["**基準**", 12345.126, Caption("状態の説明"), "長い担当者ラベル", "初回確認"], ["比較", "−$4.5k", "n/a", "確認係", "完了"]])',
  'chart = Chart("bar", [{label:"第一工程", score:12}, {label:"第二工程", score:18}], "label", ["score"], "number", false, 200)',
  'drawing = Svg([Rect(0,0,70,30,"info")], "0 0 100 40", "構成図")',
].join('\n');

// Konsta's stock Card chooses its own iOS light/dark surface. Gate on the
// rendered theme actually changing, not a hand-picked recreation of its ink.
async function cardAppearance(card: Locator) {
  return card.evaluate(el => { const style=getComputedStyle(el); return [style.backgroundColor,style.color,style.borderColor].join(' / '); });
}

test('OpenUI visual views use real mobile Konsta chrome but keep table, link, list, chart and drawing contracts', async ({ page }, info) => {
  test.setTimeout(110_000);
  const mobile = info.project.name === 'iphone-webkit';
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const username = 'openui_konsta_visuals';
    const user = await registerAndSeedAgy(server, username);
    const response = await user.client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '表示検証' });
    const chatId = response.data.chat.id;
    server.ctx.db.createMessage({ id: 'visuals', userId: user.userId, chatId, role: 'assistant', status: 'completed', contentText: answer });
    const outside: string[] = [];
    const exceptions: string[] = [];
    page.on('pageerror', (error) => exceptions.push(error.message));
    const testOrigin = new URL(server.baseUrl).origin;
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin === testOrigin || ['data:', 'blob:'].includes(url.protocol)) return route.continue();
      outside.push(url.href);
      return route.abort();
    });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await page.goto(server.baseUrl + '/?chatId=' + chatId);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    const surface = page.locator('[data-native-openui] .agy-openui-surface');
    await expect(surface.getByRole('heading', { name: '操作の内訳' })).toBeVisible({ timeout: 60000 });
    const list = surface.locator(mobile?'[data-pwa-view=List]':'ol');
    await expect(list.getByRole('listitem')).toHaveCount(2);
    await expect(list.getByText('09:10', { exact: true })).toBeVisible();
    await expect(list.getByText('次の本文を確認', { exact: true })).toBeVisible();
    await expect(list.getByText('工程の注釈', { exact: true })).toBeVisible();
    const table = surface.getByRole('table');
    await expect(table.getByRole('columnheader')).toHaveCount(5);
    await expect(table.getByRole('cell', { name: '12,345.13' })).toBeVisible();
    await expect(table.locator('strong')).toHaveText('基準');
    await expect(table.getByText('状態の説明')).toBeVisible();
    const plot = mobile ? surface.locator('[data-pwa-view=Chart]') : surface.getByRole('img', { name: /^bar chart$/i });
    await expect(plot).toBeVisible();
    await expect(surface.locator('svg[aria-label="構成図"]')).toBeVisible();
    let confirmation: string | undefined;
    page.once('dialog', async (dialog) => { confirmation = dialog.message(); await dialog.dismiss(); });
    await surface.getByRole('link', { name: '確認資料' }).click();
    expect(confirmation).toContain('https://example.invalid/source');
    let lightCard = '';
    if (mobile) {
      const card = surface.locator('.k-card[data-pwa-view=Card]');
      await expect(card.locator('.k-block-title').getByRole('heading',{level:3, name:'操作の内訳'})).toHaveText('操作の内訳');
      await expect(list.locator('p.k-block-footer')).toHaveText('工程の注釈');
      await expect(card.locator('.pwa-oiu-card-content')).toHaveCSS('padding-top', '12px');
      await expect(card.locator('.pwa-oiu-card-content')).toHaveCSS('gap', '8px');
      lightCard = await cardAppearance(card);
      await expect(list.locator('li.k-list-item')).toHaveCount(2);
      const scroll = surface.getByRole('region', { name: '表' });
      await expect(scroll.locator('table.k-table')).toHaveCount(1);
      const numeric = scroll.getByRole('cell', { name: '12,345.13' });
      await expect(numeric).toHaveCSS('font-variant-numeric', 'tabular-nums');
      expect(await scroll.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true);
      await scroll.focus();
      await scroll.press('ArrowRight');
      await expect.poll(() => scroll.evaluate((node) => node.scrollLeft)).toBeGreaterThan(0);
      expect(await plot.evaluate((element) =>
        [element, ...element.querySelectorAll('*')].some((node) => getComputedStyle(node).fill === 'rgb(2, 133, 255)'))).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    } else {
      await expect(surface.locator('.agy-openui-ios-card, .agy-openui-ios-list, .agy-openui-ios-table-scroll')).toHaveCount(0);
    }
    const tableFrame = mobile ? surface.getByRole('region', { name: '表' }) : table;
    await page.screenshot({ path: info.outputPath('visuals-light.png') });
    await tableFrame.screenshot({ path: info.outputPath('table-light.png') });
    await plot.screenshot({ path: info.outputPath('chart-light.png') });
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(surface).toHaveAttribute('data-openui-mode', 'dark');
    if (mobile) await expect.poll(() => cardAppearance(surface.locator('.k-card[data-pwa-view=Card]'))).not.toBe(lightCard);
    await page.screenshot({ path: info.outputPath('visuals-dark.png') });
    await tableFrame.screenshot({ path: info.outputPath('table-dark.png') });
    await plot.screenshot({ path: info.outputPath('chart-dark.png') });
    expect(server.ctx.db.getMessage(user.userId, 'visuals')?.contentText).toBe(answer);
    expect(outside).toEqual([]);
    expect(exceptions).toEqual([]);
  } finally { await server.cleanup(); }
});
