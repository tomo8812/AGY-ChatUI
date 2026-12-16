import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const histogram = [
  '<ui state={{binCount:2,samples:[null,-1,0,1,2,3,4,5,6,7]}}',
  '    computed={{distribution:"histogram($state.samples,$state.binCount,0,6)"}}>',
  '<ui:card id="sample-histogram" title="合成標本の度数分布">',
  '<ui:slider id="histogram-range" bind="binCount" label="ビン数スライダー" min={2} max={20} step={1} />',
  '<ui:number_input id="histogram-number" bind="binCount" label="ビン数" min={2} max={20} step={1} />',
  '<ui:caption id="histogram-counts" content={"集計 " + $computed.distribution.included + " 件、欠測 " + $computed.distribution.missing + " 件、範囲外 " + $computed.distribution.outside + " 件"} />',
  '<ui:chart id="histogram-chart" chartType="bar" title="標本数の分布" xAxis={{label:"区間"}} yAxis={{label:"件数"}}',
  '    series={[{key:"frequency",label:"件数",data:{expr:"$computed.distribution.rows"}}]} />',
  '<ui:data_table id="histogram-table" ariaLabel="区間ごとの度数" rows={$computed.distribution.rows}',
  '    columns={[{key:"low",label:"下限",format:"number"},{key:"high",label:"上限",format:"number"},{key:"y",label:"件数",format:"number"}]} />',
  '<ui:caption content="区間は下限を含み、最終区間だけ上限も含みます。" />',
  '</ui:card>',
  '</ui>',
].join('\n');

const independentAnswer = [
  '<ui state={{binCount:4,samples:[5,6]}} computed={{distribution:"histogram($state.samples,$state.binCount,0,6)"}}>',
  '<ui:caption id="histogram-independent" content={"別回答：区間数 " + length($computed.distribution.rows) + "、標本数 " + $computed.distribution.included} />',
  '</ui>',
].join('\n');

test('answer-only histogram rebins the same samples for a chart and table without writes', async ({ page, hasTouch }, info) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const username = 'qa_histogram';
    const { userId, client } = await registerAndSeedAgy(app, username);
    const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '度数分布の操作' });
    expect(created.status).toBe(201);
    const { id: chatId } = created.data.chat;
    const seed = (id: string, contentText: string) => app.ctx.db.createMessage({
      userId, chatId, id, role: 'assistant', status: 'completed', contentText,
    });
    seed('histogram-independent-answer', independentAnswer);
    seed('histogram-main-answer', histogram);
    if (hasTouch) await page.setViewportSize({ width: 375, height: 812 });
    await page.emulateMedia({ reducedMotion: 'reduce' });

    const origin = new URL(app.baseUrl).origin;
    const external: string[] = [];
    const writes: string[] = [];
    let interacting = false;
    page.on('request', request => {
      const url = new URL(request.url());
      if (/^https?:$/.test(url.protocol) && url.origin !== origin) external.push(url.origin);
      if (interacting && url.pathname.startsWith('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(request.method())) {
        writes.push(request.method() + ' ' + url.pathname);
      }
    });
    page.on('websocket', socket => {
      const url = new URL(socket.url().replace(/^ws/, 'http'));
      if (url.origin !== origin) external.push(url.origin);
    });
    await page.goto(new URL('/?chatId=' + chatId, app.baseUrl).href);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();

    const card = page.locator('[data-rich-node-id="sample-histogram"]');
    const chart = card.locator('figure.rich-chart');
    const marks = chart.locator('[data-rich-chart-mark="bar"]');
    const table = card.getByRole('table');
    const rows = table.getByRole('row').filter({ has: page.getByRole('cell') });
    const binSlider = card.getByRole('slider', { name: 'ビン数スライダー', exact: true });
    const binInput = card.getByRole('spinbutton', { name: 'ビン数', exact: true });
    const otherAnswer = page.locator('[data-rich-node-id="histogram-independent"]');
    const assertDistribution = async (bins: number, expected: Array<[number, number, number]>) => {
      await expect(binSlider).toHaveValue(String(bins));
      await expect(binInput).toHaveValue(String(bins));
      await expect(card.getByText('集計 7 件、欠測 1 件、範囲外 2 件', { exact: true })).toBeVisible();
      await expect(otherAnswer).toHaveText('別回答：区間数 4、標本数 2');
      await expect(page.locator('figure.rich-chart')).toHaveCount(1);
      await chart.scrollIntoViewIfNeeded();
      await expect(chart).toHaveAccessibleName('標本数の分布');
      await expect(marks).toHaveCount(expected.length);
      for (const [index, [low, high, count]] of expected.entries()) {
        const interval = `[${low}, ${high}${index === expected.length - 1 ? ']' : ')'}`;
        await expect(marks.nth(index)).toBeVisible();
        await expect(marks.nth(index)).toHaveAttribute('aria-label', `件数 · ${interval} · ${count}`);
      }
      // Rich UI intentionally pauses heavy nodes outside the viewport.
      // Confirm the table when a reader has actually scrolled it into view.
      await table.scrollIntoViewIfNeeded();
      await expect(table.getByRole('columnheader')).toHaveText(['下限', '上限', '件数']);
      await expect(rows).toHaveCount(expected.length);
      for (const [index, values] of expected.entries()) {
        await expect(rows.nth(index).getByRole('cell')).toHaveText(values.map(String));
      }
      await expect(card.getByText('区間は下限を含み、最終区間だけ上限も含みます。', { exact: true })).toBeVisible();
    };

    const original: Array<[number, number, number]> = [[0, 3, 3], [3, 6, 4]];
    await assertDistribution(2, original);
    const initialChart = await chart.elementHandle();
    interacting = true;
    if (hasTouch) await card.getByRole('button', { name: 'ビン数を増やす', exact: true }).tap();
    else await binSlider.press('ArrowRight');

    await assertDistribution(3, [[0, 2, 2], [2, 4, 2], [4, 6, 3]]);
    expect(await chart.evaluate((element, initial) => element === initial, initialChart)).toBe(true);
    if (hasTouch) await binSlider.fill('2');
    else await card.getByRole('button', { name: 'ビン数を減らす', exact: true }).click();
    await assertDistribution(2, original);
    expect(await chart.evaluate((element, initial) => element === initial, initialChart)).toBe(true);
    await initialChart.dispose();

    expect(writes).toEqual([]);
    expect(external).toEqual([]);
    expect(app.ctx.db.getActiveRunForChat(userId, chatId)).toBeNull();
    const persisted = app.ctx.db.listMessages(userId, chatId)
      .sort((left, right) => left.id.localeCompare(right.id))
      .map(message => [message.id, message.contentText]);
    expect(persisted).toEqual([
      ['histogram-independent-answer', independentAnswer], ['histogram-main-answer', histogram],
    ]);
    // Capture the chart itself rather than a card extending behind fixed chat chrome.
    await chart.evaluate(figure => figure.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await chart.screenshot({ path: info.outputPath('histogram-final.png'), animations: 'disabled' });
  } finally {
    await app.cleanup();
  }
});
