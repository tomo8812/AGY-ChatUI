import { expect, test, type Locator } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const columns = [
  { key: 'name', label: '観測地点' },
  { key: 'score', label: '測定値', format: 'number', sortable: true, missingLabel: '欠測' },
  { key: 'status', label: '測定方式' },
  { key: 'backup', label: '予備測定値', missingLabel: '未測定' },
];
const rows = [
  { id: 7, name: 'アルファ', score: { value: 42, sourceId: 'survey', asOf: '2026-12-15' }, status: '光学', backup: null },
  { id: 'other', name: 'ブラボー', score: 12, status: '光学', backup: 8 },
  { id: '7', name: 'チャーリー', score: { value: null, missingReason: '測定を延期' }, status: '光学', backup: null },
  { id: 'last', name: 'デルタ', score: 28, status: '光学', backup: null },
];

test('comparison follows stable IDs across pages, search and sort without changing the selected row', async ({ page, hasTouch }, info) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const username = 'qa_table_compare';
    const { userId, client } = await registerAndSeedAgy(app, username);
    const chat = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '観測地点を比較する' });
    expect(chat.status).toBe(201);
    const chatId = chat.data.chat.id;
    app.ctx.db.createMessage({ userId, chatId, id: 'qa-table-comparison', role: 'assistant', status: 'completed', contentText: [
      '<ui state={{selected:-1,lastName:"なし",selectionCount:0}} sources={[{"id":"survey","name":"合成観測データ"}]}>',
      '<ui:data_table id="observations" compareBy="id" searchable pageSize={2}',
      'selectedRowBind="selected" onRowSelect={[{type:"set_state",key:"lastName",valueExpr:"$item.name"},{type:"increment_state",key:"selectionCount"}]}',
      `columns={${JSON.stringify(columns)}} rows={${JSON.stringify(rows)}} />`,
      '<ui:caption id="selected-origin" content={"元の選択: " + $state.selected + " · " + $state.lastName + " · " + $state.selectionCount} />',
      '</ui>',
    ].join('\n') });

    await page.goto(new URL('/?chatId='+chatId, app.baseUrl).href);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    const node = page.locator('[data-rich-node-id="observations"]');
    const comparison = node.getByRole('region', { name: '行の比較', exact: true });
    const result = comparison.getByRole('region', { name: '選択した行の比較表', exact: true });
    const summary = comparison.getByRole('status');
    const originalSelection = page.locator('[data-rich-node-id="selected-origin"]');
    const search = node.getByRole('searchbox', { name: '表を検索', exact: true });
    const sort = node.getByRole('button', { name: '測定値', exact: true });
    const next = node.getByRole('button', { name: '次へ', exact: true });
    const pick = (name: string) => node.getByRole('checkbox', { name: new RegExp(`^${name}（元の\\d行目）を比較$`) });
    const activate = (control: Locator, key = 'Enter') => hasTouch ? control.tap() : control.press(key);
    const headers = () => result.getByRole('columnheader');
    const writes: string[] = [];
    const external: string[] = [];
    const origin = new URL(app.baseUrl).origin;
    page.on('request', request => {
      const url = new URL(request.url());
      if (/^https?:$/.test(url.protocol) && url.origin !== origin) external.push(url.origin);
      if (['GET', 'HEAD'].includes(request.method())) return;
      // The app refreshes quota automatically on login, independently of comparison.
      if (request.method() === 'POST' && url.origin === origin && url.pathname === '/api/quota/refresh') return;
      writes.push(request.url());
    });

    const bravo = node.getByRole('button', { name: 'ブラボー の行を選択', exact: true });
    await activate(bravo);
    await expect(bravo).toHaveAttribute('aria-pressed', 'true');
    await expect(originalSelection).toHaveText('元の選択: 1 · ブラボー · 1');
    await activate(pick('アルファ'), 'Space');
    await expect(summary).toContainText('1 / 3 件を選択');
    await expect(result).toHaveCount(0);
    await activate(next);
    await activate(pick('チャーリー'), 'Space');
    await expect(headers()).toHaveText(['項目', 'アルファ', 'チャーリー']);
    await activate(pick('デルタ'), 'Space');
    const chosen = ['項目', 'アルファ', 'チャーリー', 'デルタ'];
    await expect(headers()).toHaveText(chosen);
    await expect(summary).toHaveText('3 / 3 件を選択');

    await search.fill('ブラボー');
    await expect(pick('ブラボー')).toBeDisabled();
    await expect(bravo).toHaveAttribute('aria-pressed', 'true');
    await expect(headers()).toHaveText(chosen);
    await search.fill('');
    await activate(sort);
    await expect(node.getByRole('columnheader', { name: '測定値', exact: true })).toHaveAttribute('aria-sort', 'ascending');
    await activate(sort);
    await expect(node.getByRole('columnheader', { name: '測定値', exact: true })).toHaveAttribute('aria-sort', 'descending');
    await expect(pick('アルファ')).toBeChecked();
    await expect(pick('デルタ')).toBeChecked();
    await expect(headers()).toHaveText(chosen);
    await search.fill('チャーリー');
    await expect(pick('チャーリー')).toBeChecked();

    await activate(comparison.getByRole('checkbox', { name: '違いだけ表示', exact: true }), 'Space');
    await expect(result.getByRole('rowheader')).toHaveText(['観測地点', '測定値', '予備測定値']);
    const measurement = result.getByRole('row').filter({ has: page.getByRole('rowheader', { name: '測定値', exact: true }) });
    const scores = measurement.getByRole('cell');
    await expect(scores).toHaveCount(3);
    await expect(scores.nth(0).getByText('42', { exact: true })).toBeVisible();
    await expect(scores.nth(0).getByText('合成観測データ · 2026-12-15', { exact: true })).toBeVisible();
    await expect(scores.nth(1).getByText('欠測', { exact: true })).toBeVisible();
    await expect(scores.nth(1).getByText('測定を延期', { exact: true })).toBeVisible();
    await expect(scores.nth(2)).toHaveText('28');
    await expect(result.getByText('未測定', { exact: true })).toHaveCount(3);
    await comparison.screenshot({ path: info.outputPath('comparison-table.png'), animations: 'disabled' });

    const bounds = await result.evaluate(el => ({
      localOverflow: el.scrollWidth - el.clientWidth,
      nodeOverflow: (el.closest('.rich-data-table')?.scrollWidth ?? 0) - (el.closest('.rich-data-table')?.clientWidth ?? 0),
      pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }));
    expect(bounds.nodeOverflow).toBeLessThanOrEqual(1);
    expect(bounds.pageOverflow).toBeLessThanOrEqual(1);
    if (hasTouch) {
      expect(bounds.localOverflow).toBeGreaterThan(1);
      await result.evaluate(el => { el.scrollLeft = el.scrollWidth; });
      await expect.poll(() => result.evaluate(el => el.scrollLeft)).toBeGreaterThan(1);
      expect(await page.evaluate(() => window.scrollX)).toBe(0);
    }

    await search.fill('ブラボー');
    await activate(result.getByRole('button', { name: 'チャーリー（元の3行目）を比較から外す', exact: true }));
    await expect(headers()).toHaveText(['項目', 'アルファ', 'デルタ']);
    await expect(summary).toBeFocused();
    await search.fill('チャーリー');
    await expect(pick('チャーリー')).not.toBeChecked();
    await search.fill('ブラボー');
    await expect(pick('ブラボー')).toBeEnabled();
    await activate(comparison.getByRole('button', { name: '比較を解除', exact: true }));
    await expect(result).toHaveCount(0);
    await expect(bravo).toHaveAttribute('aria-pressed', 'true');
    await expect(originalSelection).toHaveText('元の選択: 1 · ブラボー · 1');
    expect(writes).toEqual([]);
    expect(external).toEqual([]);
    expect(app.ctx.db.listMessages(userId, chatId).map(message => message.id)).toEqual(['qa-table-comparison']);
  } finally {
    await app.cleanup();
  }
});
