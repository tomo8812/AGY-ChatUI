import { expect, test, type Page } from '@playwright/test';
import type { RichDocumentV1, RichNode } from '../shared/rich-schema';
import { createTestServer, seedAuthenticatedMockProfile, TestApiClient } from '../server/tests/helpers/test-harness.js';

async function mountRich(
  page: Page,
  children: RichNode[],
  state: RichDocumentV1['state'] = {},
  sources?: RichDocumentV1['sources'],
) {
  const document: RichDocumentV1 = {
    schemaVersion: 1,
    state,
    sources,
    root: { id: 'root', type: 'stack', direction: 'col', children },
  };
  await page.addInitScript((value) => {
    (window as Window & { __pr3aFixtureRichDocument?: RichDocumentV1 }).__pr3aFixtureRichDocument = value;
  }, document);
  await page.goto('http://127.0.0.1:4174/?kind=rich');
}

test('C01: switching between two disjoint 1,100-item repeat datasets succeeds without double-counting old nodes', async ({ page }, info) => {
  test.skip(info.project.name !== 'pc-chromium');
  const setA = Array.from({ length: 1100 }, (_, i) => ({ id: `a-${i}`, label: `Alpha ${i}` }));
  const setB = Array.from({ length: 1100 }, (_, i) => ({ id: `b-${i}`, label: `Beta ${i}` }));

  await mountRich(
    page,
    [
      { id: 'sw', type: 'toggle', label: 'Switch Dataset', bind: 'useB' },
      {
        id: 'row',
        type: 'text',
        repeat: {
          itemsExpr: '$state.useB ? $state.setB : $state.setA',
          as: 'entry',
          keyField: 'id',
        },
        content: { expr: 'entry.label' },
      },
    ],
    {
      useB: false,
      setA,
      setB,
    },
  );

  await expect(page.locator('[data-rich-node-id="row"]')).toHaveCount(1100);
  await expect(page.locator('[data-rich-node-id="row"]').first()).toHaveText('Alpha 0');
  await expect(page.locator('.error-box')).toHaveCount(0);

  // Toggle to disjoint dataset B (1,100 new keys) — must NOT exceed 2,000 node ceiling
  await page.getByRole('switch', { name: 'Switch Dataset' }).click();
  await expect(page.locator('[data-rich-node-id="row"]')).toHaveCount(1100);
  await expect(page.locator('[data-rich-node-id="row"]').first()).toHaveText('Beta 0');
  await expect(page.locator('.error-box')).toHaveCount(0);

  // Toggle back to dataset A
  await page.getByRole('switch', { name: 'Switch Dataset' }).click();
  await expect(page.locator('[data-rich-node-id="row"]').first()).toHaveText('Alpha 0');
  await expect(page.locator('.error-box')).toHaveCount(0);
});

test('C02: browser renderer enforces shared 10,000 SVG element ceiling on chart and node_edge_diagram', async ({ page }, info) => {
  test.skip(info.project.name !== 'pc-chromium');

  await mountRich(
    page,
    [
      { id: 'sw', type: 'toggle', label: 'Show Oversized Chart', bind: 'oversized' },
      {
        id: 'c1',
        type: 'chart',
        chartType: 'line',
        series: [
          {
            key: 's1',
            label: 'Series',
            data: { expr: '$state.oversized ? $state.big : $state.small' },
          },
        ],
      },
    ],
    {
      oversized: false,
      small: [1, 2, 3, 4, 5],
      big: Array.from({ length: 5050 }, (_, i) => i),
    },
  );

  await expect(page.locator('figure.rich-chart')).toHaveCount(1);
  await expect(page.locator('.error-box')).toHaveCount(0);

  // Toggling to 5,050 points (>10,100 SVG elements) must trigger the block error boundary
  await page.getByRole('switch', { name: 'Show Oversized Chart' }).click();
  await expect(page.locator('.error-box')).toHaveCount(1);
});

test('C01/C02: swapping SVG weight across surviving sibling charts (100<->800) and visibleWhen subtrees does not mix old and new generations', async ({ page }, info) => {
  test.skip(info.project.name !== 'pc-chromium');
  const small = Array.from({ length: 100 }, (_, i) => i + 1);
  const large = Array.from({ length: 800 }, (_, i) => i + 1);

  await mountRich(
    page,
    [
      { id: 'sw', type: 'toggle', label: 'Swap Charts', bind: 'swap' },
      {
        id: 'chartA',
        type: 'chart',
        chartType: 'line',
        series: [{ key: 'a', label: 'Chart A', data: { expr: '$state.swap ? $state.large : $state.small' } }],
      },
      {
        id: 'chartB',
        type: 'chart',
        chartType: 'line',
        series: [{ key: 'b', label: 'Chart B', data: { expr: '$state.swap ? $state.small : $state.large' } }],
      },
    ],
    {
      swap: false,
      small,
      large,
    },
  );

  const chartA = page.locator('[data-rich-node-id="chartA"] circle');
  const chartB = page.locator('[data-rich-node-id="chartB"] circle');
  await expect(chartA).toHaveCount(100);
  await expect(chartB).toHaveCount(800);
  await expect(page.locator('.error-box')).toHaveCount(0);

  // Swap: chartA grows 100->800 while chartB shrinks 800->100 simultaneously
  await page.getByRole('switch', { name: 'Swap Charts' }).click();
  await expect(chartA).toHaveCount(800);
  await expect(chartB).toHaveCount(100);
  await expect(page.locator('.error-box')).toHaveCount(0);

  // Swap back: chartA shrinks 800->100 while chartB grows 100->800
  await page.getByRole('switch', { name: 'Swap Charts' }).click();
  await expect(chartA).toHaveCount(100);
  await expect(chartB).toHaveCount(800);
  await expect(page.locator('.error-box')).toHaveCount(0);
});

test('C01/C02: onscreen chart growing (100->3000) evicts stale offscreen paused chart DOM (3000->100) and resumes cleanly on scroll', async ({ page }, info) => {
  test.skip(info.project.name !== 'pc-chromium');
  const small = Array.from({ length: 100 }, (_, i) => i + 1);
  const large = Array.from({ length: 3000 }, (_, i) => i + 1);
  const spacers: RichNode[] = Array.from({ length: 80 }, (_, i) => ({
    id: `sp-${i}`,
    type: 'spacer',
    size: 'lg',
  }));

  await mountRich(
    page,
    [
      { id: 'sw', type: 'toggle', label: 'Swap Offscreen', bind: 'swap' },
      {
        id: 'onscreenChart',
        type: 'chart',
        chartType: 'line',
        series: [{ key: 'a', label: 'Onscreen', data: { expr: '$state.swap ? $state.large : $state.small' } }],
      },
      ...spacers,
      {
        id: 'offscreenChart',
        type: 'chart',
        chartType: 'line',
        series: [{ key: 'b', label: 'Offscreen', data: { expr: '$state.swap ? $state.small : $state.large' } }],
      },
    ],
    {
      swap: false,
      small,
      large,
    },
  );

  const onscreenNode = page.locator('[data-rich-node-id="onscreenChart"]');
  const offscreenNode = page.locator('[data-rich-node-id="offscreenChart"]');
  await expect(onscreenNode.locator('circle')).toHaveCount(100);
  await expect(offscreenNode.locator('circle')).toHaveCount(3000);
  expect(await offscreenNode.evaluate((el) => el.getBoundingClientRect().top)).toBeGreaterThan(1000);
  await expect(page.locator('.error-box')).toHaveCount(0);

  // Toggle while offscreenChart is paused offscreen: onscreenChart grows to 3,000 (~6,000 SVG elements),
  // offscreenChart's stale 3,000-point DOM is evicted so neither DOM nor accounting exceeds 10,000 SVG elements.
  await page.getByRole('switch', { name: 'Swap Offscreen' }).click();
  await expect(onscreenNode.locator('circle')).toHaveCount(3000);
  await expect(offscreenNode.locator('circle')).toHaveCount(0);
  await expect(offscreenNode.locator('.rich-paused-placeholder')).toHaveCount(1);
  await expect(page.locator('.error-box')).toHaveCount(0);

  // Scroll offscreenChart into view: it resumes and renders its fresh 100-point chart.
  await offscreenNode.scrollIntoViewIfNeeded();
  await expect(offscreenNode.locator('circle')).toHaveCount(100);
  await expect(offscreenNode.locator('.rich-paused-placeholder')).toHaveCount(0);
  await expect(page.locator('.error-box')).toHaveCount(0);
});

test('C01/C02: AST step evaluation reclaims stale offscreen paused chart steps (60k<->small) and resumes cleanly on scroll', async ({ page }, info) => {
  test.skip(info.project.name !== 'pc-chromium');
  const bigArr = Array.from({ length: 15000 }, () => 1);
  const smallArr = [1];
  const spacers: RichNode[] = Array.from({ length: 80 }, (_, i) => ({
    id: `ast-sp-${i}`,
    type: 'spacer',
    size: 'lg',
  }));

  await mountRich(
    page,
    [
      { id: 'sw', type: 'toggle', label: 'Swap AST Load', bind: 'swap' },
      {
        id: 'onscreenAstChart',
        type: 'chart',
        chartType: 'line',
        title: { expr: '$state.swap ? "Big " + (sum($state.bigArr) + sum($state.bigArr) + sum($state.bigArr) + sum($state.bigArr)) : "Small " + sum($state.smallArr)' },
        series: [{ key: 'a', label: 'Onscreen', data: [1, 2, 3] }],
      },
      ...spacers,
      {
        id: 'offscreenAstChart',
        type: 'chart',
        chartType: 'line',
        title: { expr: '$state.swap ? "Small " + sum($state.smallArr) : "Big " + (sum($state.bigArr) + sum($state.bigArr) + sum($state.bigArr) + sum($state.bigArr))' },
        series: [{ key: 'b', label: 'Offscreen', data: [1, 2, 3] }],
      },
    ],
    {
      swap: false,
      bigArr,
      smallArr,
    },
  );

  const onscreenNode = page.locator('[data-rich-node-id="onscreenAstChart"]');
  const offscreenNode = page.locator('[data-rich-node-id="offscreenAstChart"]');
  await expect(onscreenNode.locator('figcaption')).toHaveText('Small 1');
  await expect(offscreenNode.locator('figcaption')).toHaveText('Big 60000');
  expect(await offscreenNode.evaluate((el) => el.getBoundingClientRect().top)).toBeGreaterThan(1000);
  await expect(page.locator('.error-box')).toHaveCount(0);

  // Toggle while offscreenAstChart is paused: onscreenAstChart evaluates ~60k AST steps,
  // reclaiming offscreenAstChart's stale ~60k steps + DOM instead of hitting 100k limit.
  await page.getByRole('switch', { name: 'Swap AST Load' }).click();
  await expect(onscreenNode.locator('figcaption')).toHaveText('Big 60000');
  await expect(offscreenNode.locator('.rich-paused-placeholder')).toHaveCount(1);
  await expect(page.locator('.error-box')).toHaveCount(0);

  // Scroll offscreenAstChart into view: it resumes and renders its fresh "Small 1" title.
  await offscreenNode.scrollIntoViewIfNeeded();
  await expect(offscreenNode.locator('figcaption')).toHaveText('Small 1');
  await expect(offscreenNode.locator('.rich-paused-placeholder')).toHaveCount(0);
  await expect(page.locator('.error-box')).toHaveCount(0);
});

test('C05: RichDataTable resolves cell sourceId to source name, asOf, fetchedAt with cell-level timestamp priority', async ({ page }, info) => {
  test.skip(info.project.name !== 'pc-chromium');

  await mountRich(
    page,
    [
      {
        id: 'tbl',
        type: 'data_table',
        columns: [
          { key: 'metric', label: '指標' },
          { key: 'val', label: '値', format: 'number' },
        ],
        rows: [
          {
            metric: '売上',
            val: { value: 120, sourceId: 'src1' },
          },
          {
            metric: '利益',
            val: { value: 95, sourceId: 'src1', asOf: '2026-03-01' },
          },
          {
            metric: '予測',
            val: { value: null, missingReason: '未公表', sourceId: 'src2' },
          },
        ],
      },
    ],
    {},
    [
      { id: 'src1', name: '公式決算資料', asOf: '2026-01-31', fetchedAt: '2026-02-01' },
      { id: 'src2', name: 'アナリスト予測', asOf: '2026-02-15' },
    ],
  );

  const cells = page.locator('.rich-data-table tbody tr td:nth-child(2)');
  await expect(cells).toHaveCount(3);

  // Row 0: inherits name, asOf, fetchedAt from src1 (never raw "src1")
  await expect(cells.nth(0)).toContainText('公式決算資料');
  await expect(cells.nth(0)).toContainText('2026-01-31');
  await expect(cells.nth(0)).toContainText('2026-02-01');
  await expect(cells.nth(0)).not.toContainText('src1');

  // Row 1: cell-level asOf overrides src1.asOf while keeping name and fetchedAt
  await expect(cells.nth(1)).toContainText('公式決算資料');
  await expect(cells.nth(1)).toContainText('2026-03-01');
  await expect(cells.nth(1)).toContainText('2026-02-01');
  await expect(cells.nth(1)).not.toContainText('2026-01-31');

  // Row 2: null value displays missingLabel + missingReason + resolved src2
  await expect(cells.nth(2)).toContainText('—');
  await expect(cells.nth(2)).toContainText('未公表');
  await expect(cells.nth(2)).toContainText('アナリスト予測');
  await expect(cells.nth(2)).toContainText('2026-02-15');
  await expect(cells.nth(2)).not.toContainText('src2');
});

test('C04: mixed LF+CRLF source selection, edit request creation, and jump-back match line 4 (D) for both line and char ranges', async ({ page }, info) => {
  test.skip(info.project.name !== 'pc-chromium');
  test.setTimeout(90_000);
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const client = new TestApiClient(server.baseUrl);
    const { data: { user } } = await client.request<{ user: { id: string } }>('POST', '/api/auth/register', {
      username: 'mixedeol', displayName: 'Mixed EOL', password: 'password123',
    });
    const userId = user.id;
    seedAuthenticatedMockProfile(server.ctx, userId);
    const { data: { chat } } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Mixed EOL chat' });
    const { artifact } = await server.ctx.artifactService.createArtifact({
      userId, chatId: chat.id, scopeKind: 'chat', relPath: 'mixed.txt', actorKind: 'user', actorId: userId,
      content: Buffer.from('A\r\nB\nC\r\nD', 'utf8'),
    });

    const origin = 'http://mixedeol.test';
    await page.addInitScript((value) => {
      if (location.origin !== 'http://mixedeol.test') return;
      Object.assign(window, { __pr3aFixtureArtifact: value });
    }, artifact);
    await page.route(origin + '/**', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const backend = url.pathname.startsWith('/api/');
      const result = await route.fetch({
        url: (backend ? server.baseUrl : 'http://127.0.0.1:4174') + url.pathname + url.search,
        headers: backend ? { ...req.headers(), cookie: client.cookieHeader, 'x-csrf-token': decodeURIComponent(client.csrfToken) } : undefined,
      });
      await route.fulfill({ response: result });
    });

    await page.goto(origin + '/?kind=code');
    await page.getByRole('button', { name: '依頼', exact: true }).click();

    // Verify CodeMirror displays 4 logical lines (A, B, C, D)
    const cmLines = page.locator('.cm-line');
    await expect(cmLines).toHaveCount(4);
    await expect(cmLines.nth(3)).toHaveText('D');

    // 1. Line-range selection on line 4 ("D")
    await cmLines.nth(3).click();
    await page.getByRole('button', { name: '選択行を対象にする' }).click();
    await expect(page.locator('.workspace-selection')).toContainText('4–4 行');

    await page.getByRole('textbox', { name: '変更内容' }).fill('Update line D');
    await page.getByRole('button', { name: '依頼を追加' }).click();
    await expect(page.locator('.workspace-request-item')).toContainText('Update line D');

    const [lineReq] = server.ctx.editRequestService.listRequests(userId, chat.id);
    expect(lineReq.selector).toMatchObject({ kind: 'code_line_range', startLine: 4, endLine: 4 });
    expect(lineReq.selectedContentSnapshot).toBe('D');

    // Jump back to line request selects "D"
    await cmLines.nth(0).click();
    await page.getByRole('button', { name: '対象へ移動' }).click();
    await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe('D');

    // 2. Char-range selection on line 4 ("D")
    await cmLines.nth(3).dblclick();
    await page.getByRole('button', { name: '選択文字を対象にする' }).click();
    await expect(page.locator('.workspace-selection')).toContainText('4–4 行の選択文字列');

    await page.getByRole('textbox', { name: '変更内容' }).fill('Update char D');
    await page.getByRole('button', { name: '依頼を追加' }).click();
    await expect(page.locator('.workspace-request-item').filter({ hasText: 'Update char D' })).toHaveCount(1);
    const requests = server.ctx.editRequestService.listRequests(userId, chat.id);
    const charReq = requests.find((r) => r.instruction === 'Update char D')!;
    expect(charReq.selector).toMatchObject({
      kind: 'code_char_range',
      startLine: 4,
      startCol: 1,
      endLine: 4,
      endCol: 2,
    });
    expect(charReq.selectedContentSnapshot).toBe('D');

    // Jump back to char-range request selects "D"
    await cmLines.nth(0).click();
    await page.locator('.workspace-request-item').filter({ hasText: 'Update char D' }).getByRole('button', { name: '対象へ移動' }).click();
    await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe('D');
  } finally {
    await server.cleanup();
  }
});
