import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const username = 'qa_clock_planner';
const example = [
  '<ui state={{start:"14:00",stages:[{id:"prep",label:"器材を準備する",offsetMinutes:-75},{id:"open",label:"受付を開始する",offsetMinutes:0},{id:"done",label:"観測会を終える",offsetMinutes:95}]}}>',
  '<ui:card id="clock-planner" title="観測会の予定">',
  '<ui:caption content="この予定内での相対時刻です。" />',
  '<ui:time_input id="clock-start" bind="start" label="開始時刻" />',
  '<ui:stack id="clock-row" direction="row" repeat={{itemsExpr:"$state.stages",as:"stage",keyField:"id"}}>',
  '<ui:text id="stage-label" content={$item.label} />',
  '<ui:text id="stage-time" content={coalesce(clockOffset($state.start,$item.offsetMinutes),"時刻未設定")} />',
  '</ui:stack>',
  '</ui:card>',
  '</ui>',
].join('\n');

test('an answer-only planner moves every stage with native time input without scheduling or sending', async ({ page, hasTouch }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { userId, client } = await registerAndSeedAgy(app, username);
    const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '予定の調整' });
    expect(created.status).toBe(201);
    const chatId = created.data.chat.id;
    app.ctx.db.createMessage({ userId, chatId, id: 'clock-planner-answer', role: 'assistant', status: 'completed', contentText: example });
    if (hasTouch) await page.setViewportSize({ width: 375, height: 812 });

    const external: string[] = [];
    const writes: string[] = [];
    const origin = new URL(app.baseUrl).origin;
    page.on('request', request => {
      const url = new URL(request.url());
      if (/^https?:$/.test(url.protocol) && url.origin !== origin) external.push(url.origin);
      if (url.pathname.startsWith('/api/chats') && !['GET', 'HEAD', 'OPTIONS'].includes(request.method())) {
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

    const planner = page.locator('[data-rich-node-id="clock-planner"]');
    const start = planner.getByLabel('開始時刻', { exact: true });
    const times = planner.locator('[data-rich-node-id="stage-time"]');
    const labels = planner.locator('[data-rich-node-id="stage-label"]');
    await expect(start).toHaveAttribute('type', 'time');
    await expect(start).toHaveValue('14:00');
    await expect(labels).toHaveText(['器材を準備する', '受付を開始する', '観測会を終える']);
    await expect(times).toHaveText(['12:45', '14:00', '15:35']);

    // Read all three labels in a single retryable assertion after each change.
    await start.fill('23:30');
    await expect(times).toHaveText(['22:15', '23:30', '01:05 (+1d)']);
    await start.fill('00:30');
    await expect(times).toHaveText(['23:15 (-1d)', '00:30', '02:05']);
    await start.fill('');
    await expect(start).toHaveValue('');
    await expect(times).toHaveText(['時刻未設定', '時刻未設定', '時刻未設定']);
    await start.fill('07:00');
    await expect(times).toHaveText(['05:45', '07:00', '08:35']);
    await expect(labels).toHaveText(['器材を準備する', '受付を開始する', '観測会を終える']);

    const geometry = await start.evaluate(input => {
      const card = input.closest<HTMLElement>('[data-rich-node-id="clock-planner"]')!;
      const bounds = card.getBoundingClientRect();
      const inputRect = input.getBoundingClientRect();
      return {
        overflows: card.scrollWidth - card.clientWidth,
        leftInset: inputRect.left - bounds.left,
        rightInset: bounds.right - inputRect.right,
        viewportRight: innerWidth - bounds.right,
      };
    });
    expect(geometry.overflows).toBeLessThanOrEqual(1);
    expect(geometry.leftInset).toBeGreaterThanOrEqual(-1);
    expect(geometry.rightInset).toBeGreaterThanOrEqual(-1);
    expect(geometry.viewportRight).toBeGreaterThanOrEqual(-1);
    expect(writes).toEqual([]);
    expect(external).toEqual([]);
    expect(app.ctx.db.listMessages(userId, chatId).map(message => message.id)).toEqual(['clock-planner-answer']);
    expect(app.ctx.db.getActiveRunForChat(userId, chatId)).toBeNull();
  } finally {
    await app.cleanup();
  }
});
