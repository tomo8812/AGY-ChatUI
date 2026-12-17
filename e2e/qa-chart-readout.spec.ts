import { expect, test, type Locator, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const accountName = 'qa_chart_readout';

async function scene<T>(page: Page, initial: string, run: (update: (content: string) => void) => Promise<T>, streaming = false) {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const account = await registerAndSeedAgy(server, accountName);
    const created = await account.client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Chart readout QA' });
    expect(created.status).toBe(201);
    const chatId = created.data.chat.id;
    const id = 'chart-readout-actor-answer';
    server.ctx.db.createMessage({
      userId: account.userId, chatId, id, role: 'assistant', contentText: initial,
      status: streaming ? 'streaming' : 'completed',
    });
    await page.goto(new URL('/?chatId=' + chatId, server.baseUrl).href);
    await page.getByLabel('ユーザー名').fill(accountName);
    await page.getByLabel('パスワード').fill('password123');
    const loaded = page.waitForResponse(response => response.request().method() === 'GET' &&
      new URL(response.url()).pathname === '/api/chats/' + chatId);
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    expect((await loaded).ok()).toBe(true);
    return await run(contentText => {
      const message = server.ctx.db.updateMessage(account.userId, id, { contentText, status: 'streaming' });
      server.ctx.hub.emitDurable({ userId: account.userId, chatId, type: 'message.updated', payload: { message } });
    });
  } finally {
    await server.cleanup();
  }
}

const staticChart = `<ui:chart title="応答時間" summary="火曜が最も遅い" chartType="bar"
  xAxis={{label:"日付"}} yAxis={{label:"応答時間",unit:"ms"}}
  categories={["月","火","水"]}
  series={[{key:"response",label:"応答時間",data:[180,246.12345,190]}]} />`;

const chartFigure = (page: Page, name = '応答時間') => page.locator('figure.rich-chart').filter({ has: page.locator(`svg[aria-label="${name}"]`) });
const readout = (chart: Locator) => chart.getByLabel('グラフの値', { exact: true });
const chartMark = (chart: Locator, name: string) => chart.locator(`[data-rich-chart-mark][aria-label*="${name}"]`);

test('chart explains itself and exact values stay above the plot on mouse, touch, and arrows', async ({ page }, info) => {
  const mobile = info.project.name === 'iphone-webkit';
  await scene(page, staticChart, async () => {
    const chart = chartFigure(page);
    const plot = chart.locator('svg');
    const output = readout(chart);
    await expect(chart.getByText('火曜が最も遅い')).toBeVisible();
    await expect(chart.getByLabel('軸と単位')).toContainText('日付');
    await expect(chart.getByLabel('軸と単位')).toContainText('応答時間 (ms)');
    await expect(plot.locator('text').filter({ hasText: /応答時間|日付|ms/ })).toHaveCount(0);
    await expect.poll(() => plot.locator('.rich-chart-tick').first().evaluate(el => Number.parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(15);
    await expect(chart.locator('.rich-chart-legend')).toHaveText('応答時間');
    // The login click can leave the desktop pointer above a newly rendered bar.
    await page.mouse.move(0, 0);
    await plot.focus();
    await plot.press('Escape');
    await expect(output).toContainText('点に触れる');
    await plot.scrollIntoViewIfNeeded();
    const before = await plot.boundingBox();
    const grid = await plot.locator('clipPath rect').evaluate(el => {
      const rect = el as SVGRectElement;
      const matrix = rect.ownerSVGElement!.getScreenCTM()!;
      const start = new DOMPoint(rect.x.baseVal.value, 0).matrixTransform(matrix).x;
      const end = new DOMPoint(rect.x.baseVal.value + rect.width.baseVal.value, 0).matrixTransform(matrix).x;
      return { x: start, width: end - start };
    });
    expect(grid.x - before!.x).toBeCloseTo(before!.x + before!.width - grid.x - grid.width, 0);
    const mark = chartMark(chart, '火');
    if (mobile) await mark.tap();
    else await mark.hover();
    await expect(output).toContainText('火');
    await expect(output).toContainText('246.12345 ms');
    const box = await output.boundingBox();
    expect(box!.height).toBeLessThanOrEqual(38);
    await expect(output.locator('strong')).toHaveAttribute('title', '246.12345 ms');
    const after = await plot.boundingBox();
    expect(box!.y + box!.height).toBeLessThanOrEqual(after!.y + 1);
    expect(Math.abs(before!.y - after!.y)).toBeLessThanOrEqual(1);
    const scrollBefore = await plot.evaluate(el => el.closest('.assistant-markdown')!.scrollWidth);
    expect(scrollBefore).toBeLessThanOrEqual(await plot.evaluate(el => el.closest('.assistant-markdown')!.clientWidth + 1));
    await expect(chart.locator('svg title')).toHaveCount(0);
    await plot.focus();
    await plot.press('Home');
    await expect(output).toContainText('180 ms');
    await plot.press('ArrowRight');
    await expect(output).toContainText('246.12345 ms');
    await plot.press('End');
    await expect(output).toContainText('190 ms');
    await plot.press('Escape');
    await expect(output).toContainText('点に触れる');
    await plot.press('Home');
    await expect(output).toContainText('180 ms');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await chart.screenshot({ path: info.outputPath('fixed-chart-readout.png'), animations: 'disabled' });
  });
});

test('preview is local and does not dispatch native or outer Rich actions; explicit activation still chooses a point', async ({ page }, info) => {
  const raw = `<ui state={{ chosen:null, parent:0 }}>
  <ui:clickable onClick={[{type:"increment_state",key:"parent",deltaExpr:"1"}]}>
    <ui:chart chartType="line" title="静的" categories={["月","火"]} series={[{key:"read",label:"計測",data:[10,20]}]} />
    <ui:chart chartType="bar" title="0件を含む" categories={["月","火"]} series={[{key:"none",label:"件数",data:[0,20]}]} />
  </ui:clickable>
  <ui:chart chartType="bar" title="選択式" selectedPointBind="chosen" categories={["月","火"]} series={[{key:"pick",label:"選択肢",data:[5,8]}]} />
  <ui:text id="ancestor-state" content={formatNumber($state.parent)} />
  <ui:text id="selection-state" content={$state.chosen ? $state.chosen.x : "未選択"} />
</ui>`;
  const dispatches: string[] = [];
  page.on('request', request => {
    const pathname = new URL(request.url()).pathname;
    if (request.method() === 'POST' && pathname.startsWith('/api/chats/')) dispatches.push(pathname);
  });
  await scene(page, raw, async () => {
    const staticFigure = chartFigure(page, '静的');
    const actionable = chartFigure(page, '選択式');
    const parentState = page.locator('[data-rich-node-id="ancestor-state"]');
    const selectionState = page.locator('[data-rich-node-id="selection-state"]');
    await expect(parentState).toBeVisible();
    const point = chartMark(staticFigure, '火');
    if (info.project.name === 'iphone-webkit') await point.tap();
    else await point.click();
    await expect(readout(staticFigure)).toContainText('20');
    await expect(parentState).toHaveText('0');
    const withZero = chartFigure(page, '0件を含む');
    const withZeroPlot = withZero.locator('svg');
    await withZeroPlot.scrollIntoViewIfNeeded();
    const zeroTarget = await chartMark(withZero, '月').evaluate(el => {
      const box = el.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y - 5 };
    });
    if (info.project.name === 'iphone-webkit') await page.touchscreen.tap(zeroTarget.x, zeroTarget.y);
    else await page.mouse.move(zeroTarget.x, zeroTarget.y);
    await expect(readout(withZero)).toContainText('月');
    await expect(readout(withZero).locator('strong')).toHaveText('0');
    if (info.project.name === 'iphone-webkit') await withZeroPlot.tap({ position: { x: 5, y: 5 } });
    else await withZeroPlot.click({ position: { x: 5, y: 5 } });
    await expect(parentState).toHaveText('0');
    const choiceA = actionable.getByRole('button', { name: /選択肢 · 月/ });
    const choiceB = actionable.getByRole('button', { name: /選択肢 · 火/ });
    await choiceA.focus();
    await choiceA.press('ArrowRight');
    await expect(choiceB).toBeFocused();
    await expect(readout(actionable)).toContainText('8');
    await expect(selectionState).toHaveText('未選択');
    await choiceB.press('Enter');
    await expect(selectionState).toHaveText('火');
    expect(dispatches).toEqual([]);
  });
});

test('real streaming keeps the same unique point on reorder and drops summaries and ambiguous or removed selections', async ({ page }) => {
  type Datum = { x: string; y: number; label?: string };
  const render = (data: Datum[], summary?: string) =>
    '<ui:chart title="応答時間" chartType="bar" streamKey="actor-inspection" ' +
    (summary ? 'summary=' + JSON.stringify(summary) + ' ' : '') +
    'series={' + JSON.stringify([{ key: 'latency', label: '応答', data }]) + '} />';
  const initial = render([{ x: '月', y: 10 }, { x: '火', y: 20 }], '初回の要点');
  await scene(page, initial, async update => {
    const chart = chartFigure(page);
    const output = readout(chart);
    const plot = chart.locator('svg');
    await expect(chart.getByText('初回の要点')).toBeVisible();
    const chartHandle = await chart.elementHandle();
    // The login click can leave an idle desktop pointer over the plot.
    // Isolate the keyboard selection so new SVG marks cannot also hover.
    await page.mouse.move(0, 0);
    await plot.focus();
    await plot.press('End');
    await expect(output).toContainText('火');
    await expect(output).toContainText('20');
    const reordering = initial + '\n' + render([{ x: '火', y: 31 }, { x: '月', y: 10 }, { x: '水', y: 17 }]);
    update(reordering);
    await expect(output).toContainText('31');
    await expect(chart.getByText('初回の要点')).toHaveCount(0);
    await expect(plot).toBeFocused();
    expect(await chart.evaluate((node, previous) => node === previous, chartHandle)).toBe(true);

    const ambiguous = reordering + '\n' + render([{ x: '火', y: 23, label: '午前' }, { x: '火', y: 80, label: '午後' }], '新しい要点');
    update(ambiguous);
    await expect(chart.getByText('新しい要点')).toBeVisible();
    await expect(output).toContainText('点に触れる');
    await plot.press('End');
    await expect(output).toContainText('午後');
    const reorderedTwins = ambiguous + '\n' + render([{ x: '火', y: 80, label: '午後' }, { x: '火', y: 23, label: '午前' }]);
    update(reorderedTwins);
    await expect(output).toContainText('点に触れる');
    await expect(output).not.toContainText('午前');
    await plot.press('Home');
    await expect(output).toContainText('午後');
    const removed = reorderedTwins + '\n' + render([{ x: '金', y: 17 }]);
    update(removed);
    await expect(output).toContainText('点に触れる');
    update(removed + '\n' + render([{ x: '火', y: 80, label: '午後' }, { x: '火', y: 23, label: '午前' }]));
    await expect(chartMark(chart, '午後')).toHaveCount(1);
    await expect(output).toContainText('点に触れる');
    await expect(page.locator('.assistant-markdown')).not.toContainText('streamKey');
  }, true);
});

test('pie and donut expose a fixed readout without creating a region-selection UI', async ({ page }, info) => {
  const charts = ['pie', 'donut'].map(kind => `<ui:chart title="${kind}" chartType="${kind}"
    categories={["朝","夜"]} series={[{key:"count",label:"件数",unit:"件",data:[15,20]}]} />`).join('\n\n');
  await scene(page, charts, async () => {
    for (const kind of ['pie', 'donut']) {
      const chart = chartFigure(page, kind);
      const plot = chart.locator('svg');
      const mark = chartMark(chart, '夜');
      await expect(mark).toHaveCSS('vector-effect', 'non-scaling-stroke');
      await expect(mark).toHaveAttribute('stroke-width', '1.5');
      await plot.scrollIntoViewIfNeeded();
      // The center of a path's bounding box need not be inside an arc.
      const position = await mark.evaluate((element: SVGPathElement) => {
        const matrix = element.getScreenCTM()!;
        return new DOMPoint(-87, 21).matrixTransform(matrix).toJSON();
      });
      const bounds = await plot.boundingBox();
      expect(position.x).toBeGreaterThan(bounds!.x);
      if (info.project.name === 'iphone-webkit') await page.touchscreen.tap(position.x, position.y);
      else await page.mouse.move(position.x, position.y);
      await expect(readout(chart)).toContainText('20件');
      await expect(mark).toHaveCSS('stroke-width', '2px');
      await expect(chart.getByRole('button')).toHaveCount(0);
    }
  });
});

test('a scroll that starts on the plot keeps scrolling the chat', async ({ browser, browserName }) => {
  const isTouchChromium = browserName === 'chromium';
  // Playwright exposes Chromium touch swipes but not WebKit mobile swipes/wheels.
  // Verify touch-swipe on Chromium and a real wheel scroll in narrow WebKit.
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: isTouchChromium, hasTouch: isTouchChromium });
  try {
    const actor = await context.newPage();
    const content = staticChart + '\n\n' + Array.from({ length: 45 }, (_, i) => '検証シナリオの続き ' + (i + 1)).join('\n\n');
    await scene(actor, content, async () => {
      const plot = chartFigure(actor).locator('svg');
      await plot.scrollIntoViewIfNeeded();
      const before = await plot.boundingBox();
      const x = Math.round(before!.x + before!.width * 0.65);
      const y = Math.round(before!.y + before!.height / 2);
      if (isTouchChromium) {
        const cdp = await context.newCDPSession(actor);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
        for (let i = 1; i <= 7; i++) {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - i * 10 }] });
        }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else {
        await actor.mouse.move(x, y);
        await actor.mouse.wheel(0, 90);
      }
      await expect.poll(async () => before!.y - ((await plot.boundingBox())?.y ?? before!.y)).toBeGreaterThan(25);
      await expect(chartFigure(actor).getByText('火曜が最も遅い')).toHaveCount(1);
      await expect(plot).toHaveCSS('touch-action', 'auto');
    });
  } finally {
    await context.close();
  }
});

test('inline diagram zoom is visually quiet without shrinking touch controls or changing zoom', async ({ page }, info) => {
  const raw = `<ui:mermaid zoomable={true}>
flowchart LR
  A[開始] --> B[完了]
</ui:mermaid>`;
  await scene(page, raw, async () => {
    const toolbar = page.locator('.assistant-markdown .mermaid-card .viewer-zoom-toolbar');
    const view = page.locator('.assistant-markdown .mermaid-zoom-scroll');
    const zoom = toolbar.getByRole('button', { name: '拡大', exact: true });
    await expect(toolbar).toBeVisible();
    await expect(toolbar).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(toolbar).toHaveCSS('box-shadow', 'none');
    const bounds = (await zoom.boundingBox())!;
    if (info.project.name === 'iphone-webkit') {
      expect(bounds.width).toBeGreaterThanOrEqual(44);
      expect(bounds.height).toBeGreaterThanOrEqual(44);
      await zoom.tap();
    } else {
      expect(bounds.height).toBeLessThanOrEqual(34);
      await zoom.click();
    }
    await expect.poll(async () => Number(await view.getAttribute('data-zoom-scale'))).toBeGreaterThan(100);
  });
});

test('large chart ticks use numeric shorthand and long exact values remain visibly readable', async ({ page }, info) => {
  const unit = '米ドル換算済み長期観測の合計値';
  const longLabel = '非常に長い系列ラベルのテスト'.repeat(5);
  const raw = [
    '<ui:chart title="千単位" chartType="bar" categories={["A","B"]} series={[{key:"scale",label:"数量",data:[1000,4000]}]} />',
    `<ui:chart title="厳密な表示" chartType="bar" categories={["A","B"]} series={[{key:"large",label:${JSON.stringify(longLabel)},unit:${JSON.stringify(unit)},data:[1e26,2e26]}]} />`,
  ].join('\n\n');
  await scene(page, raw, async () => {
    const scale = chartFigure(page, '千単位');
    const tick = scale.locator('.rich-chart-tick[aria-label="1,000"]');
    await expect(tick).toHaveText('1K');
    await expect(scale.locator('.rich-chart-tick').filter({ hasText: /…/ })).toHaveCount(0);

    const figure = chartFigure(page, '厳密な表示');
    const plot = figure.locator('svg');
    const mark = figure.locator('[data-rich-chart-mark]').first();
    if (info.project.name === 'iphone-webkit') await mark.tap();
    else await mark.hover();
    const value = readout(figure).locator('strong');
    await expect(value).toHaveText('100,000,000,000,000,000,000,000,000' + unit);
    const bounds = await value.evaluate(el => {
      const area = el.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(el);
      const lines = Array.from(range.getClientRects());
      return {
        wraps: lines.length > 1,
        unclipped: lines.every(line => line.left >= area.left - 1 && line.right <= area.right + 1 && line.bottom <= area.bottom + 1),
        ellipsis: getComputedStyle(el).textOverflow,
      };
    });
    if (info.project.name === 'iphone-webkit') expect(bounds.wraps).toBe(true);
    expect(bounds.unclipped).toBe(true);
    expect(bounds.ellipsis).not.toBe('ellipsis');
    const readoutBounds = (await readout(figure).boundingBox())!;
    const plotBounds = (await plot.boundingBox())!;
    expect(readoutBounds.y + readoutBounds.height).toBeLessThanOrEqual(plotBounds.y + 1);
  });
});

test('vertical bars keep larger rounded value ends, keeping zero, stacks and horizontal bars square', async ({ page }, info) => {
  const raw = [
    '<ui:chart title="縦棒の端" chartType="bar" categories={["正","負","零"]} series={[{key:"bar",label:"差",data:[7,-5,0]}]} />',
    '<ui:chart title="横棒の端" chartType="hbar" categories={["横"]} series={[{key:"bar",label:"差",data:[7]}]} />',
    '<ui:chart title="積み上げの端" chartType="stacked_bar" categories={["積"]} series={[{key:"a",label:"下段",data:[2]},{key:"b",label:"上段",data:[5]}]} />',
  ].join('\n\n');
  await scene(page, raw, async () => {
    const vertical = chartFigure(page, '縦棒の端');
    const positive = chartMark(vertical, '正');
    const negative = chartMark(vertical, '負');
    const zero = chartMark(vertical, '零');
    await expect(positive).toHaveAttribute('data-chart-bar-cap', 'top');
    await expect(negative).toHaveAttribute('data-chart-bar-cap', 'bottom');
    const hitCorners = async (mark: Locator) => {
      await mark.scrollIntoViewIfNeeded();
      return mark.evaluate(el => {
        const { left, top, bottom } = el.getBoundingClientRect();
        // SVG edges can be fractionally aligned; WebKit rounds hit-test
        // coordinates. Use an interior baseline probe and a separate cap probe.
        const topCap = el.getAttribute('data-chart-bar-cap') === 'top';
        const end = topCap ? top + 0.1 : bottom - 0.1;
        const base = topCap ? bottom - 0.75 : top + 0.75;
        return {
          rounded: document.elementFromPoint(left + 0.1, end) !== el,
          baseline: document.elementFromPoint(left + 0.75, base) === el,
          clip: getComputedStyle(el).clipPath,
        };
      });
    };
    expect(await hitCorners(positive)).toMatchObject({ rounded: true, baseline: true, clip: expect.stringContaining('14px') });
    expect(await hitCorners(negative)).toMatchObject({ rounded: true, baseline: true, clip: expect.stringContaining('14px') });
    await expect(zero).toHaveCSS('clip-path', 'none');
    if (info.project.name === 'iphone-webkit') await positive.tap();
    else await positive.hover();
    await expect(readout(vertical)).toContainText('7');
    await expect(positive).toHaveAttribute('data-chart-active', 'true');
    await expect(positive).toHaveCSS('stroke-width', '2px');
    await vertical.screenshot({ path: info.outputPath('rounded-vertical-bars.png'), animations: 'disabled' });
    for (const title of ['横棒の端', '積み上げの端']) {
      const figure = chartFigure(page, title);
      await figure.scrollIntoViewIfNeeded();
      const marks = figure.locator('[data-rich-chart-mark="bar"]');
      await expect(marks).toHaveCount(title === '横棒の端' ? 1 : 2);
      for (const mark of await marks.all()) await expect(mark).toHaveCSS('clip-path', 'none');
    }
  });
});

test('one Tab enters and leaves an actionable chart; arrow inspection does not activate it', async ({ page }) => {
  const raw = `<ui state={{ chosen:null, actions:0 }}>
  <ui:button label="図の前" onClick={[{type:"reset_state"}]} />
  <ui:chart title="キーで選べる図" chartType="bar" selectedPointBind="chosen"
    onPointSelect={[{type:"increment_state",key:"actions"}]}
    categories={["月","火","水"]} series={[{key:"read",label:"観測",data:[10,20,30]}]} />
  <ui:button label="図の後" onClick={[{type:"reset_state"}]} />
  <ui:text id="picked" content={$state.chosen ? $state.chosen.x + " · " + $state.actions : "未選択"} />
</ui>`;
  await scene(page, raw, async () => {
    const chart = chartFigure(page, 'キーで選べる図');
    const before = page.getByRole('button', { name: '図の前' });
    const after = page.getByRole('button', { name: '図の後' });
    const monday = chart.getByRole('button', { name: /観測 · 月/ });
    const tuesday = chart.getByRole('button', { name: /観測 · 火/ });
    const picked = page.locator('[data-rich-node-id="picked"]');
    await expect(chart.locator('[data-chart-order][tabindex="0"]')).toHaveCount(1);
    await before.focus();
    await page.keyboard.press('Tab');
    await expect(monday).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(tuesday).toBeFocused();
    await expect(readout(chart)).toContainText('20');
    await expect(picked).toHaveText('未選択');
    await expect(tuesday).toHaveAttribute('tabindex', '0');
    await expect(monday).toHaveAttribute('tabindex', '-1');
    await page.keyboard.press('Enter');
    await expect(picked).toHaveText('火 · 1');
    await page.keyboard.press('Tab');
    await expect(after).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(tuesday).toBeFocused();
    await expect(picked).toHaveText('火 · 1');
  });
});

test('streamed actionable chart retains the same focus and safely rehomes it when its point is removed', async ({ page }) => {
  const snapshot = (points: Array<{ x: string; y: number }>) =>
    '<ui:chart title="更新できる図" chartType="bar" streamKey="roving-chart" ' +
    'onPointSelect={[{type:"reset_state"}]} series={' +
    JSON.stringify([{ key: 'read', label: '観測', data: points }]) + '} />';
  const outside = '\n\n<ui:button label="更新中も外側" onClick={[{type:"reset_state"}]} />';
  const initial = snapshot([{ x: '月', y: 10 }, { x: '火', y: 20 }, { x: '水', y: 30 }]);
  await scene(page, initial + outside, async update => {
    const chart = chartFigure(page, '更新できる図');
    const mark = (day: string) => chart.getByRole('button', { name: new RegExp('観測 · ' + day) });
    await mark('月').focus();
    await page.keyboard.press('ArrowRight');
    await expect(mark('火')).toBeFocused();
    const reordered = initial + outside + '\n\n' +
      snapshot([{ x: '火', y: 31 }, { x: '水', y: 30 }, { x: '月', y: 10 }]);
    update(reordered);
    await expect(mark('火')).toHaveAccessibleName('観測 · 火 · 31');
    await expect(mark('火')).toBeFocused();
    await expect(readout(chart)).toContainText('31');

    const removed = reordered + '\n\n' + snapshot([{ x: '水', y: 25 }, { x: '月', y: 10 }]);
    update(removed);
    await expect(mark('火')).toHaveCount(0);
    await expect(mark('水')).toBeFocused();
    await expect(chart.locator('[data-chart-order][tabindex="0"]')).toHaveCount(1);
    const away = page.getByRole('button', { name: '更新中も外側' });
    await away.focus();
    update(removed + '\n\n' + snapshot([{ x: '月', y: 40 }]));
    await expect(mark('月')).toHaveAccessibleName('観測 · 月 · 40');
    await expect(away).toBeFocused();
    await expect(chart.locator('[data-chart-order][tabindex="0"]')).toHaveCount(1);
  }, true);
});
