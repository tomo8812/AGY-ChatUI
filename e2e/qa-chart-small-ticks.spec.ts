import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

test('small default ticks and colliding category abbreviations remain distinct without changing the data', async ({ page }, info) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.emulateMedia({ colorScheme: 'dark' });
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const actor = await registerAndSeedAgy(server, 'qa_small_ticks');
    const created = await actor.client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '微小値と軸ラベル' });
    expect(created.status).toBe(201);
    const chatId = created.data.chat.id;
    const categories = 'categories={["東京サービス（法人）","東京サービス（個人）"]}';
    const series = 'series={[{key:"s",label:"値",data:[0.000001,0.000002]}]}';
    const raw = [
      `<ui:chart title="既定の極小値" chartType="bar" ${categories} ${series} />`,
      `<ui:chart title="明示フォーマット" chartType="bar" yAxis={{format:".2f"}} ${categories} ${series} />`,
      '<ui:chart title="通常の軸" chartType="bar" categories={["北","南"]} series={[{key:"s",label:"値",data:[100,200]}]} />',
    ].join('\n\n');
    server.ctx.db.createMessage({ userId: actor.userId, chatId, id: 'small-ticks-answer',
      role: 'assistant', contentText: raw, status: 'completed' });
    await page.goto(server.baseUrl + '/?chatId=' + chatId);
    await page.getByLabel('ユーザー名').fill('qa_small_ticks');
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    const chart = page.locator('figure[aria-label="既定の極小値"]');
    const values = chart.locator('text.rich-chart-tick[text-anchor="end"]');
    await expect(values.first()).toHaveText('0');
    const display = await values.allTextContents();
    expect(display.length).toBeGreaterThan(2);
    expect(new Set(display).size).toBe(display.length);
    expect(display.some(tick => /E-/.test(tick))).toBe(true);
    await expect(values.last()).toHaveAttribute('aria-label', '0.000002');

    const business = chart.locator('.rich-chart-tick[aria-label="東京サービス（法人）"]');
    const personal = chart.locator('.rich-chart-tick[aria-label="東京サービス（個人）"]');
    await expect(business).toHaveText('東京…（法人）');
    await expect(personal).toHaveText('東京…（個人）');
    const mark = chart.locator('[data-rich-chart-mark="bar"]').first();
    if (info.project.name === 'iphone-webkit') await mark.tap();
    else await mark.hover();
    await expect(chart.getByLabel('グラフの値', { exact: true })).toContainText('0.000001');
    await chart.screenshot({ path: info.outputPath('distinct-small-ticks.png'), animations: 'disabled' });

    const explicit = page.locator('figure[aria-label="明示フォーマット"] text.rich-chart-tick[text-anchor="end"]');
    await expect(explicit.first()).toHaveText('0.00');
    expect(new Set(await explicit.allTextContents())).toEqual(new Set(['0.00']));

    const ordinary = page.locator('figure[aria-label="通常の軸"]');
    await expect(ordinary.locator('.rich-chart-tick[aria-label="100"]')).toHaveText('100');
    await expect(ordinary.locator('.rich-chart-tick[aria-label="北"]')).toHaveText('北');
  } finally {
    await server.cleanup();
  }
});
