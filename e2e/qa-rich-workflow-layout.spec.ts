import { expect, test, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

async function withAnswer(page: Page, contentText: string, run: () => Promise<void>) {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const user = await registerAndSeedAgy(server, 'qa_rich_workflow');
    const created = await user.client.request<{chat:{id:string}}>('POST', '/api/chats', { title: '操作と表示の配置' });
    expect(created.status).toBe(201);
    const chatId = created.data.chat.id;
    server.ctx.db.createMessage({ id: 'workflow-fixture', chatId, userId: user.userId, role: 'assistant', status: 'completed', contentText });
    await page.goto(server.baseUrl + '/?chatId=' + chatId);
    await page.getByLabel('ユーザー名').fill('qa_rich_workflow');
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(page.locator('.rich-document')).toHaveCount(1);
    await run();
  } finally { await server.cleanup(); }
}

test('table count stays with page actions and only overflowing tables get a scroll focus stop', async ({ page }) => {
  const props = (n: number) => {
    const columns = Array.from({length:n}, (_, i) => ({ key: 'col' + i, label: '指標 ' + (i + 1) }));
    const rows = ['月曜', '火曜', '水曜'].map(day =>
      Object.fromEntries(columns.map((column, i) => [column.key, i ? '観測済み ' + i : day])));
    return `columns={${JSON.stringify(columns)}} rows={${JSON.stringify(rows)}}`;
  };
  await withAnswer(page, [
    '<ui:stack direction="col">',
    `<ui:data_table id="wide" searchable pageSize={2} ${props(14)} />`,
    `<ui:data_table id="simple" ${props(2)} />`,
    '<ui:data_table id="tall" columns={[{key:"label",label:"観測日"}]} rows={' +
      JSON.stringify(Array.from({length:24}, (_, i) => ({label:'観測 ' + (i + 1)}))) + '} />',
    '</ui:stack>',
  ].join('\n'), async () => {
    const wide = page.locator('[data-rich-node-id="wide"]');
    const simple = page.locator('[data-rich-node-id="simple"]');
    const region = wide.getByRole('region', { name: '表のスクロール領域', exact: true });
    await expect(region).toHaveAccessibleDescription('横にスクロールすると全列を表示できます');
    await expect(wide.getByText('横にスクロールすると全列を表示できます')).toBeVisible();
    await expect(simple.getByText('横にスクロールすると全列を表示できます')).toHaveCount(0);
    await expect(simple.locator('.rich-table-scroll')).not.toHaveAttribute('tabindex', '0');
    await expect(simple.locator('.rich-table-footer')).toHaveCount(0);
    await region.focus();
    await region.press('ArrowRight');
    await expect.poll(() => region.evaluate(node => node.scrollLeft)).toBeGreaterThan(0);

    const footer = wide.locator('.rich-table-footer');
    const count = footer.getByRole('status');
    const next = footer.getByRole('button', { name: '次へ', exact: true });
    await expect(count).toHaveText('3 件中 1–2 件');
    await expect(next).toBeVisible();
    await next.click();
    await expect(count).toHaveText('3 件中 3 件目');
    await expect(next).toHaveAttribute('aria-disabled', 'true');
    const search = wide.getByRole('searchbox', { name: '表を検索', exact: true });
    await search.fill('火曜');
    await expect(count).toHaveText('1 件（全 3 件）');
    await expect(footer.getByRole('navigation')).toHaveCount(0);
    await wide.getByRole('button', { name: '検索をクリア', exact: true }).click();
    await expect(search).toBeFocused();
    await expect(count).toHaveText('3 件中 1–2 件');

    const tall = page.locator('[data-rich-node-id="tall"]');
    await tall.scrollIntoViewIfNeeded();
    const vertical = tall.getByRole('region', { name: '表のスクロール領域', exact: true });
    await expect(vertical).toHaveAttribute('tabindex', '0');
    await expect(vertical).not.toHaveAttribute('aria-describedby');
    await expect(tall.getByText('横にスクロールすると全列を表示できます')).toHaveCount(0);
  });
});

test('checklist progress is announced as text only; the form action stays at the end and submits only when asked', async ({ page }, info) => {
  const dispatched: string[] = [];
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname.startsWith('/api/chats/')) {
      dispatched.push(request.url());
    }
  });
  await withAnswer(page, [
    '<ui state={{tasks:["data"],note:"確認済み",count:0}}>',
    '<ui:checklist id="tasks" bindKey="tasks" items={[{id:"data",title:"データを読む"},{id:"notes",title:"前提を確認する",description:"次に進む前に条件を確認してください"}]} />',
    '<ui:form id="apply" onSubmit={[{type:"increment_state",key:"count"}]}><ui:text_input bind="note" label="確認メモ" /></ui:form>',
    '<ui:text id="outcome" content={"適用回数: " + $state.count} />',
    '</ui>',
  ].join('\n'), async () => {
    const tasks = page.locator('[data-rich-node-id="tasks"]');
    const status = tasks.getByRole('status');
    const form = page.locator('[data-rich-node-id="apply"]');
    const submit = form.getByRole('button', { name: '適用', exact: true });
    const outcome = page.locator('[data-rich-node-id="outcome"]');
    await expect(status).toHaveText('2件中 1件完了');
    await expect(tasks.locator('progress')).toHaveCount(0);
    const item = tasks.getByText('前提を確認する', {exact:true});
    if (info.project.name === 'iphone-webkit') await item.tap();
    else await item.click();
    await expect(status).toHaveText('2件中 2件完了');
    await expect(outcome).toHaveText('適用回数: 0');
    const right = await submit.evaluate(button => {
      const action = button.getBoundingClientRect();
      const panel = button.closest('.rich-form')!.getBoundingClientRect();
      return panel.right - action.right;
    });
    expect(Math.abs(right)).toBeLessThan(2);
    await submit.press('Enter');
    await expect(outcome).toHaveText('適用回数: 1');
    expect(dispatched).toEqual([]);
  });
});

test('form labels distinguish browser apply, confirmed chat send and other explicit actions', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const writes: string[] = [];
  page.on('request', request => {
    if (request.method() === 'POST' && /\/api\/chats\/[^/]+\/messages$/.test(new URL(request.url()).pathname)) {
      writes.push(request.postDataJSON()?.text);
    }
  });
  await withAnswer(page, [
    '<ui state={{local:0,note:"意図した送信"}}>',
    '<ui:form id="local-form" onSubmit={[{type:"increment_state",key:"local"}]}><ui:text content="ローカルだけ" /></ui:form>',
    '<ui:form id="send-form" onSubmit={[{type:"submit_to_chat",textExpr:"$state.note"}]}><ui:text content="チャットへ" /></ui:form>',
    '<ui:form id="other-form" onSubmit={[{type:"copy_text",textExpr:"$state.note"}]}><ui:text content="コピー" /></ui:form>',
    '<ui:text id="local-result" content={"回数: " + $state.local} />',
    '</ui>',
  ].join('\n'), async () => {
    const form = (id: string) => page.locator(`[data-rich-node-id="${id}"]`);
    await form('local-form').getByRole('button', { name: '適用', exact: true }).click();
    await expect(page.locator('[data-rich-node-id="local-result"]')).toHaveText('回数: 1');
    await expect(form('other-form').getByRole('button', { name: '実行', exact: true })).toBeVisible();
    expect(writes).toEqual([]);
    const send = form('send-form').getByRole('button', { name: 'チャットへ送信', exact: true });
    for (const accept of [false, true]) {
      const next = page.waitForEvent('dialog');
      const click = send.click();
      const dialog = await next;
      expect(dialog.message()).toContain('意図した送信');
      if (accept) await dialog.accept();
      else await dialog.dismiss();
      await click;
      if (!accept) expect(writes).toEqual([]);
    }
    await expect.poll(() => writes).toEqual(['意図した送信']);
  });
});

test('same-name table rows keep their identity and disclose selection hidden by page or filter', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await withAnswer(page, [
    '<ui state={{selected:null, origin:"なし"}}>',
    '<ui:data_table id="duplicate-rows" searchable={true} pageSize={1} selectedRowBind="selected"',
    'columns={[{key:"city",label:"都市"},{key:"area",label:"地区"}]}',
    'rows={[{city:"東京",area:"東地区"},{city:"東京",area:"西地区"},{city:"札幌",area:"北地区"}]}',
    'onRowSelect={' + JSON.stringify([{ type: 'set_state', key: 'origin', valueExpr: '$index + " · " + $item.area' }]) + '} />',
    '<ui:text id="origin" content={$state.origin} />',
    '</ui>',
  ].join('\n'), async () => {
    const table = page.locator('[data-rich-node-id="duplicate-rows"]');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    const first = table.getByRole('button', { name: /東京.*元の1行目/ });
    const second = table.getByRole('button', { name: /東京.*元の2行目/ });
    const next = table.getByRole('button', { name: '次へ', exact: true });
    const previous = table.getByRole('button', { name: '前へ', exact: true });
    const status = table.getByRole('status');
    await expect(first).toBeVisible();
    await next.click();
    await second.press('Enter');
    await expect(second).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[data-rich-node-id="origin"]')).toHaveText('1 · 西地区');

    await previous.click();
    await expect(first).toHaveAttribute('aria-pressed', 'false');
    await expect(status).toContainText('選択した行は別のページ');
    expect(await table.locator('.rich-table-footer').evaluate(footer => footer.scrollWidth - footer.clientWidth)).toBeLessThanOrEqual(1);
    await table.getByRole('searchbox', { name: '表を検索' }).fill('東地区');
    await expect(status).toContainText('選択した行は絞り込み条件の外');
    await page.emulateMedia({ colorScheme: 'light' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(status).toContainText('選択した行は絞り込み条件の外');
    await table.getByRole('button', { name: '検索をクリア' }).click();
    await next.click();
    await expect(second).toHaveAttribute('aria-pressed', 'true');
    await expect(status).not.toContainText('選択した行');
    await expect(page.locator('[data-rich-node-id="origin"]')).toHaveText('1 · 西地区');
  });
});
