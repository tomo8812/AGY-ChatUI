import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';
import { buildSyntheticPng } from './fixtures/syntheticAssets.js';

// Actual AGY login, stored answer, host permission resolver, and the mobile
// OpenUI registration. Test content is synthetic and does not invoke services.
test('Konsta PWA media: table window, chart touch/legend, SVG geometry, and authorized photo', async ({ page }, info) => {
  test.skip(info.project.name !== 'iphone-webkit', 'Konsta views are selected only in the mobile host.');
  test.setTimeout(100_000);
  const server = await createTestServer({ installDocRuntime: 'off', ...(process.env.AGY_QA_DIST && { webDistDir: process.env.AGY_QA_DIST }) });
  const outside: string[] = [];
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route((url) => /^https?:$/.test(url.protocol) && url.origin !== server.baseUrl, (route) => {
    outside.push(route.request().url()); return route.abort();
  });
  try {
    const { client, userId } = await registerAndSeedAgy(server, 'swift_media');
    const create = async (title: string) => (await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title })).data.chat.id;
    const id = await create('Photo and drawing'), other = await create('Other');
    const photo = await server.ctx.artifactService.createArtifact({ chatId: id, userId, scopeKind: 'chat', relPath: 'local.png', content: buildSyntheticPng(29, 17), actorKind:'user' });
    const locked = await server.ctx.artifactService.createArtifact({ chatId: other, userId, scopeKind: 'chat', relPath: 'other.png', content: buildSyntheticPng(71, 19), actorKind:'user' });
    const rows = Array.from({ length: 112 }, (_, i) => [`Entry ${i}`, i + 1000.257]);
    const source = `<col>
  <row><image src="/api/files/${photo.artifact.id}/content" alt="Local image" aspectRatio="2" radius="lg" fit="contain" /><text>Note</text></row>
  <row><box><image src="/api/files/${photo.artifact.id}/content" alt="Boxed photo" aspectRatio="2" /></box><text>Box note</text></row>
  <image src="/api/files/${locked.artifact.id}/content" alt="Other conversation" aspectRatio="1.5" />
  <image src="https://example.invalid/image.jpg" alt="Remote resource" aspectRatio="5" />
  <icon name="map-pin" size="lg" color="info" />
  <svg viewBox="0 0 100 80" label="Measured drawing" width="220">
    <g transform="translate(5, 5) rotate(2 50 50)" opacity="0.5">
      <circle cx="22" cy="20" r="10" fill="chart1" /><ellipse cx="42" cy="20" rx="8" ry="5" />
      <rect x="20" y="44" width="25" height="16" fill="none" stroke="ink" /><line x1="10" y1="5" x2="45" y2="7" />
      <path d="M0 0 A 10 10 0 01 15 20" fill="none" stroke="ink" /><polyline points="2,6 12,22 21,5" />
      <polygon points="50,40 61,21 81,48" /><svg-text x="60" y="64" size="13" fill="muted" anchor="middle" weight="semibold">svg label</svg-text>
    </g>
  </svg>
  <circle cx="20" cy="20" r="12" fill="chart2" />
  <chart type="bar" data='[{"name":"A","first":2,"second":123499},{"name":"B","first":4,"second":5}]' x="name" series='["first","second"]' stacked="true" height="220" />
  <chart type="donut" data='[{"name":"A","count":15},{"name":"B","count":25}]' x="name" series='["count"]' format="percent" />
  <chart type="line" data='[{"name":"A","first":2,"second":15},{"name":"B","first":7,"second":5}]' x="name" series='["first","second"]' stacked="false" height="180" />
  <chart type="area" data='[{"name":"A","first":6,"second":12},{"name":"B","first":8,"second":3}]' x="name" series='["first","second"]' stacked="true" height="180" />
  <chart type="scatter" data='[{"x":1,"first":4,"second":7},{"x":3,"first":6,"second":11}]' x="x" series='["first","second"]' stacked="false" height="180" />
  <chart type="pie" data='[{"name":"A","n":86},{"name":"B","n":3},{"name":"C","n":2},{"name":"D","n":2},{"name":"E","n":1},{"name":"F","n":1},{"name":"G","n":1},{"name":"H","n":1},{"name":"I","n":1},{"name":"J","n":1},{"name":"K","n":1}]' x="name" series='["n"]' format="number" />
  <table columns='["Entry","Value"]' rows='${JSON.stringify(rows)}' />
</col>`;
    server.ctx.db.createMessage({ id:'swift-media-1', userId, chatId:id, role:'assistant', status:'completed', contentText:source });
    const crossed: string[] = [];
    page.on('request', (request) => { if (new URL(request.url()).pathname === `/api/files/${locked.artifact.id}/content`) crossed.push(request.url()); });
    await page.goto(server.baseUrl + '/?chatId=' + id);
    await page.getByLabel('ユーザー名').fill('swift_media');
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name:'ログイン', exact:true }).click();
    const answer = page.locator('[data-native-openui] .agy-openui-surface');
    await expect(answer).toBeVisible({timeout:60_000});
    const view = (name: string) => answer.locator(`[data-pwa-view="${name}"]`);
    const photoBox = view('Image').first();
    await photoBox.scrollIntoViewIfNeeded();
    await expect.poll(() => photoBox.locator('img').evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(29);
    await expect(photoBox).toHaveCSS('border-radius','12px');
    await expect(photoBox).toHaveCSS('aspect-ratio','2 / 1');
    const boxed = view('Box').locator('[data-pwa-view="Image"]');
    await expect(boxed).toHaveCSS('aspect-ratio','2 / 1');
    await expect(view('Image').last()).toHaveCSS('aspect-ratio',/^1\.5(?: \/ 1)?$/);
    await expect(answer.getByRole('img', {name:'Other conversation'})).toBeVisible();
    await expect(answer.getByRole('img', {name:'Remote resource'})).toBeVisible();
    await expect(view('Icon').locator('svg')).toHaveCSS('width','24px');

    const svg = answer.getByRole('img', { name:'Measured drawing' });
    await expect(svg).toHaveAttribute('viewBox','0 0 100 80');
    await expect(svg.locator('g')).toHaveAttribute('transform','translate(5, 5) rotate(2 50 50)');
    await expect(svg.locator('g')).toHaveAttribute('opacity','0.5');
    for (const name of ['circle','ellipse','rect','line','path','polyline','polygon','text']) await expect(svg.locator(`g > ${name}`)).toHaveCount(1);
    await expect(svg.locator('text')).toHaveAttribute('text-anchor','middle');
    await expect(svg.locator('path')).toHaveAttribute('d','M0 0 A 10 10 0 01 15 20');
    await expect(view('Circle').locator('circle')).toHaveAttribute('r','12');

    const chart = answer.locator('[data-pwa-chart="bar"]');
    const plot = chart.getByRole('img',{name:'Bar chart'});
    await expect(plot).toBeVisible();
    const bars = plot.locator('.openui-bar-chart-bar');
    await expect(bars).toHaveCount(4);
    const region = chart.getByRole('region',{name:'チャートの操作'});
    await region.focus(); await region.press('Enter');
    const tooltip = chart.getByRole('status');
    await expect(tooltip).toContainText('A'); await expect(tooltip).toContainText('123.4K');
    await region.press('ArrowRight'); await expect(tooltip).toContainText('B');
    await region.press('Escape'); await expect(tooltip).toHaveCount(0);
    const tallBar = await bars.evaluateAll((nodes) => nodes.reduce((best, node, index) =>
      node.getBoundingClientRect().height > nodes[best]!.getBoundingClientRect().height ? index : best, 0));
    await bars.nth(tallBar).tap();
    await expect(tooltip).toContainText('123.4K');
    await chart.getByRole('button', { name:'Hide first' }).click();
    await expect(chart.getByRole('button', { name:'Show first' })).toHaveAttribute('aria-pressed','false');
    await expect(bars).toHaveCount(2);
    await chart.getByRole('button', { name:'Show first' }).click();
    await expect(chart.getByRole('button', { name:'Hide first' })).toHaveAttribute('aria-pressed','true');
    await expect(bars).toHaveCount(4);
    const donut = answer.locator('[data-pwa-chart="donut"]');
    await expect(donut.getByRole('button',{name:'Hide B, 62.5%'})).toBeVisible();
    const polarRegion = donut.getByRole('region',{name:'チャートの操作'});
    await polarRegion.focus(); await polarRegion.press('Enter');
    await expect(donut.getByRole('status')).toContainText('62.5%');
    await donut.getByRole('button',{name:'Hide B, 62.5%'}).click();
    await expect(donut.getByRole('button',{name:'Hide A, 100.0%'})).toBeVisible();

    for (const kind of ['line', 'area'] as const) {
      const figure = answer.locator(`[data-pwa-chart="${kind}"]`);
      const svgPlot = figure.getByRole('img', {name: kind === 'line' ? 'Line chart' : 'Area chart'});
      await expect(svgPlot).toBeVisible();
      await svgPlot.tap({position:{x:40,y:40}});
      await expect(figure.getByRole('status')).toContainText('second');
      await figure.getByRole('button',{name:'Hide second'}).click();
      const inspect = figure.getByRole('region',{name:'チャートの操作'});
      await inspect.focus(); await inspect.press('Enter');
      await expect(figure.getByRole('status')).toContainText('first');
      await expect(figure.getByRole('status')).not.toContainText('second');
    }
    const scatter = answer.locator('[data-pwa-chart="scatter"]');
    const scatterPlot = scatter.getByRole('img',{name:'Scatter chart'});
    await expect(scatterPlot.locator('.openui-scatter-chart-dot')).toHaveCount(4);
    const tapScatterDot = async () => {
      const dot = scatterPlot.locator('.openui-scatter-chart-dot').first();
      await dot.scrollIntoViewIfNeeded();
      const box = await dot.boundingBox();
      if (!box) throw new Error('Expected measured scatter dot');
      const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      expect(await page.evaluate(({ x, y }) =>
        Boolean(document.elementFromPoint(x, y)?.closest('svg.openui-scatter-chart-svg')), point)).toBe(true);
      await page.touchscreen.tap(point.x, point.y);
    };
    await tapScatterDot();
    const scatterValues = scatter.getByRole('status');
    await expect(scatterValues).toContainText('first');
    await expect(scatterValues).toContainText('X');
    await expect(scatterValues).toContainText('Y');
    await expect(scatterValues.getByText('1', { exact:true })).toBeVisible();
    await expect(scatterValues.getByText('4', { exact:true })).toBeVisible();
    await tapScatterDot();
    await expect(scatterValues).toHaveCount(0);
    await scatter.getByRole('button',{name:'Hide second'}).click();
    await expect(scatterPlot.locator('.openui-scatter-chart-dot')).toHaveCount(2);

    const pie = answer.locator('[data-pwa-chart="pie"]');
    const piePlot = pie.getByRole('img',{name:'Pie chart'});
    await piePlot.scrollIntoViewIfNeeded();
    const pieRect = await piePlot.boundingBox();
    if (!pieRect) throw new Error('Expected measured pie plot');
    await page.touchscreen.tap(pieRect.x + pieRect.width * .60, pieRect.y + pieRect.height * .30);
    await expect(pie.getByRole('status')).toContainText('86');
    const seventh = pie.getByRole('button',{name:'Hide G, 1.0%', includeHidden:true});
    await expect(seventh).toBeHidden();
    await pie.getByRole('button',{name:'Show more'}).click();
    await expect(seventh).toBeVisible();
    await pie.getByRole('button',{name:'Show less'}).click();
    await expect(seventh).toBeHidden();

    const table = view('Table');
    await table.scrollIntoViewIfNeeded();
    await expect(table.locator('table')).toHaveAttribute('aria-rowcount','113');
    await expect(table.getByRole('columnheader',{name:'Value'})).toHaveCSS('text-align','right');
    expect(await table.locator('tr[data-pwa-row]').count()).toBeLessThan(112);
    await page.locator('.messages-scroll').evaluate((element) => { element.scrollTop = element.scrollHeight; });
    await expect(table.locator('tr[data-pwa-row="111"]')).toContainText('Entry 111');
    await expect(table.locator('tr[data-pwa-row="111"]')).toContainText('1,111.26');
    expect(await table.locator('tr[data-pwa-row]').count()).toBeLessThan(112);
    await page.setViewportSize({width:844,height:390});
    const down = pie.getByRole('button',{name:'Scroll legend down'});
    const up = pie.getByRole('button',{name:'Scroll legend up'});
    await expect(down).toBeEnabled();
    await expect(up).toBeDisabled();
    await down.tap();
    await expect.poll(() => pie.locator('.agy-konsta-polar-rows').evaluate((element) => element.scrollTop)).toBe(32);
    await expect(up).toBeEnabled();
    await up.tap();
    await expect(up).toBeDisabled();
    expect(outside).toEqual([]); expect(crossed).toEqual([]); expect(errors).toEqual([]);
    expect(server.ctx.db.getMessage(userId, 'swift-media-1')?.contentText).toBe(source);
    if (process.env.AGY_SWIFT_SHOTS === '1') await page.screenshot({ path:info.outputPath('swift-media.png') });
  } finally { await server.cleanup(); }
});
