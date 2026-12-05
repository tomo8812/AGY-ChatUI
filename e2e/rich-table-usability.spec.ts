import { expect, test } from '@playwright/test';
import type { RichDocumentV1 } from '../shared/rich-schema';

const rows = [
  { city: 'Tokyo', date: '2025-08-03', status: '登録済' },
  { city: 'Kyoto', date: Date.UTC(2025, 0, 10), status: '確認待ち' },
  { city: 'Osaka', date: null, status: '登録済' },
  { city: 'Tokyo 2', date: '2024-05-01', status: '確認待ち' },
  { city: 'Nara', date: 'not a date', status: '登録済' },
];
const fixture: RichDocumentV1 = {
  schemaVersion: 1,
  state: { rows, shortRows: rows.slice(0, 3), emptyRows: [], selected: null, lastIndex: -1, lastCity: '' },
  root: { id: 'root', type: 'stack', direction: 'col', children: [
    { id: 'shrink', type: 'button', label: 'データを縮小', onClick: [
      { type: 'set_state', key: 'rows', valueExpr: '$state.shortRows' },
    ] },
    { id: 'expand', type: 'button', label: '元のデータに戻す', onClick: [
      { type: 'reset_state', keys: ['rows'] },
    ] },
    { id: 'empty', type: 'button', label: '空データに切り替える', onClick: [
      { type: 'set_state', key: 'rows', valueExpr: '$state.emptyRows' },
    ] },
    { id: 'clear-selection', type: 'button', label: '選択を解除', onClick: [
      { type: 'reset_state', keys: ['selected'] },
    ] },
    { id: 'selected-origin', type: 'text', content: { expr: '"選択元: " + $state.lastIndex + " · " + $state.lastCity' } },
    { id: 'data', type: 'data_table', searchable: true, pageSize: 2, selectedRowBind: 'selected',
      onRowSelect: [
        { type: 'set_state', key: 'lastIndex', valueExpr: '$index' },
        { type: 'set_state', key: 'lastCity', valueExpr: '$item.city' },
      ],
      columns: [
        { key: 'city', label: '観測地点', sortable: true },
        { key: 'date', label: '観測日', format: 'date', sortable: true },
        { key: 'status', label: '状態' },
      ], rows: { expr: '$state.rows' } },
  ] },
};

test('table sorting, filter recovery, and paging retain authoritative row selection', async ({ page }) => {
  await page.addInitScript(doc => { window.__pr3aFixtureRichDocument = doc; }, fixture);
  await page.goto('http://127.0.0.1:4174/?kind=rich-catalog');
  const table = page.locator('[data-rich-node-id="data"]');
  const cities = table.locator('tbody tr[data-index] td:first-child');
  const dateSort = table.getByRole('button', { name: '観測日', exact: true });
  const heading = table.getByRole('columnheader', { name: '観測日' });
  const search = table.getByRole('searchbox', { name: '表を検索' });
  const status = table.locator('.rich-table-count');
  const next = table.getByRole('button', { name: '次へ' });
  const nav = table.getByRole('navigation', { name: '表のページ' });
  await expect(cities).toHaveText(['Tokyo', 'Kyoto']);
  await expect(status).toHaveText('5 件中 1–2 件');
  await next.click();
  await expect(cities).toHaveText(['Osaka', 'Tokyo 2']);
  await expect(status).toHaveText('5 件中 3–4 件');

  await dateSort.click();
  await expect(heading).toHaveAttribute('aria-sort', 'ascending');
  await expect(cities).toHaveText(['Tokyo 2', 'Kyoto']);
  await next.click();
  await expect(cities).toHaveText(['Tokyo', 'Nara']);
  await next.press('Enter');
  await expect(cities).toHaveText(['Osaka']);
  await expect(next).toBeDisabled();
  await expect(next).toBeFocused();
  await dateSort.click();
  await expect(heading).toHaveAttribute('aria-sort', 'descending');
  await expect(cities).toHaveText(['Tokyo', 'Kyoto']);
  const selected = table.getByRole('button', { name: 'Kyoto の行を選択' });
  await selected.press('Enter');
  await expect(selected).toHaveAttribute('aria-pressed', 'true');

  await search.fill('ＴＯＫＹＯ 確認待ち');
  await expect(cities).toHaveText(['Tokyo 2']);
  await expect(status).toHaveText('1 件（全 5 件）');
  await expect(nav).toHaveCount(0);
  const filteredSelection = table.getByRole('button', { name: 'Tokyo 2 の行を選択' });
  await filteredSelection.press('Enter');
  await expect(filteredSelection).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('選択元: 3 · Tokyo 2', { exact: true })).toBeVisible();
  await search.fill('not found');
  await expect(table.getByText('検索条件に一致する行がありません。')).toBeVisible();
  await expect(status).toHaveText('0 件（全 5 件）');
  await table.getByRole('button', { name: '検索をクリア' }).click();
  await expect(search).toBeFocused();
  await expect(selected).toHaveAttribute('aria-pressed', 'false');
  await next.click();
  await expect(filteredSelection).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: '選択を解除' }).click();
  await expect(filteredSelection).toHaveAttribute('aria-pressed', 'false');

  await dateSort.click();
  await expect(heading).not.toHaveAttribute('aria-sort');
  await expect(cities).toHaveText(['Tokyo', 'Kyoto']);
  await next.click();
  await next.click();
  await expect(nav).toContainText('3 / 3');
  await page.getByRole('button', { name: 'データを縮小' }).click();
  await expect(nav).toContainText('2 / 2');
  await page.getByRole('button', { name: '元のデータに戻す' }).click();
  await expect(nav).toContainText('2 / 3');
  await expect(cities).toHaveText(['Osaka', 'Tokyo 2']);

  await page.getByRole('button', { name: '空データに切り替える' }).click();
  await expect(table.getByText('表示できるデータがありません。')).toBeVisible();
  await expect(nav).toHaveCount(0);
});

test('canonical numeric strings share typed numeric order without guessing labelled values', async ({ page }) => {
  const values = [
    { label: 'Number two', value: 2 },
    { label: 'String one', value: '1' },
    { label: 'String decimal', value: '1.5' },
    { label: 'Labelled value', value: '0%' },
    { label: 'Missing', value: null },
  ];
  const numericFixture: RichDocumentV1 = {
    schemaVersion: 1,
    root: { id: 'numeric', type: 'stack', direction: 'col', children: (['number', 'currency', 'percent'] as const).map(format => ({
      id: format, type: 'data_table', rows: values,
      columns: [{ key: 'label', label: '内容' }, { key: 'value', label: '値', sortable: true, format }],
    })) },
  };
  await page.addInitScript(doc => { window.__pr3aFixtureRichDocument = doc; }, numericFixture);
  await page.goto('http://127.0.0.1:4174/?kind=rich-catalog');
  for (const format of ['number', 'currency', 'percent']) {
    const table = page.locator(`[data-rich-node-id="${format}"]`);
    const cells = table.locator('tbody td:first-child');
    await table.getByRole('button', { name: '値', exact: true }).click();
    await expect(cells).toHaveText(['String one', 'String decimal', 'Number two', 'Labelled value', 'Missing']);
    await table.getByRole('button', { name: '値', exact: true }).click();
    await expect(cells).toHaveText(['Number two', 'String decimal', 'String one', 'Labelled value', 'Missing']);
  }
});

test('Enter searches without submitting an enclosing or nested Rich form', async ({ page }) => {
  const searchFixture: RichDocumentV1 = {
    schemaVersion: 1,
    state: { outerCount: 0, innerCount: 0 },
    root: { id: 'forms', type: 'stack', direction: 'col', children: [
      { id: 'report', type: 'text', content: { expr: '"送信: " + $state.outerCount + " / " + $state.innerCount' } },
      { id: 'outer', type: 'form', onSubmit: [{ type: 'increment_state', key: 'outerCount' }], children: [
        { id: 'outer-search', type: 'data_table', searchable: true, columns: [{ key: 'name', label: '内容' }],
          rows: [{ name: 'Alpha' }, { name: 'Beta' }] },
        { id: 'inner', type: 'form', onSubmit: [{ type: 'increment_state', key: 'innerCount' }], children: [
          { id: 'inner-search', type: 'data_table', searchable: true, columns: [{ key: 'name', label: '内容' }],
            rows: [{ name: 'Alpha' }, { name: 'Beta' }] },
        ] },
      ] },
    ] },
  };
  await page.addInitScript(doc => { window.__pr3aFixtureRichDocument = doc; }, searchFixture);
  await page.goto('http://127.0.0.1:4174/?kind=rich-catalog');
  const report = page.locator('[data-rich-node-id="report"]');
  for (const id of ['outer-search', 'inner-search']) {
    const table = page.locator(`[data-rich-node-id="${id}"]`);
    const search = table.getByRole('searchbox', { name: '表を検索' });
    await search.fill('Beta');
    await search.press('Enter');
    await expect(table.locator('tbody td')).toHaveText(['Beta']);
    await expect(report).toHaveText('送信: 0 / 0');
  }
  await page.locator('[data-rich-node-id="inner"]').getByRole('button', { name: '適用', exact: true }).click();
  await expect(report).toHaveText('送信: 0 / 1');
});
