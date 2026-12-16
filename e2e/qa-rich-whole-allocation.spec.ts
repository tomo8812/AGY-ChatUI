import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const allocation = [
  '<ui state={{total:101,first:2,recipients:[{id:"north",name:"北班"},{id:"east",name:"東班"},{id:"west",name:"西班"}]}}',
  '    computed={{shares:"allocateWhole($state.total, [$state.first, 1, 1])",distributed:"sum($computed.shares)"}}>',
  '<ui:card id="whole-allocation" title="合成データの整数配賦">',
  '<ui:slider bind="first" label="北班の重みスライダー" min={1} max={5} step={1} />',
  '<ui:number_input bind="first" label="北班の重み" min={1} max={5} step={1} />',
  '<ui:stack id="allocation-row" direction="row" repeat={{itemsExpr:"$state.recipients",as:"recipient",keyField:"id"}}>',
  '<ui:text id="allocation-recipient" content={$item.name} />',
  '<ui:text id="allocation-amount" content={at($computed.shares,$index) + " 単位"} />',
  '</ui:stack>',
  '<ui:caption id="allocation-total" content={"配賦済み合計 " + $computed.distributed + " 単位（元の合計 " + $state.total + " 単位）"} />',
  '<ui:caption content="試算のみ。支払い・請求・送信は行いません。" />',
  '</ui:card>',
  '</ui>',
].join('\n');

const independentAnswer = [
  '<ui state={{total:9,first:1}} computed={{shares:"allocateWhole($state.total, [$state.first, 1, 1])"}}>',
  '<ui:caption id="allocation-independent" content={"別回答：先頭 " + at($computed.shares,0) + "、合計 " + sum($computed.shares)} />',
  '</ui>',
].join('\n');

test('answer-local whole allocation updates the same recipients and never sends or pays', async ({ page, hasTouch }, info) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const username = 'qa_whole_allocation';
    const { userId, client } = await registerAndSeedAgy(app, username);
    const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '整数配賦の操作' });
    expect(created.status).toBe(201);
    const { id: chatId } = created.data.chat;
    const seed = (id: string, contentText: string) => app.ctx.db.createMessage({
      userId, chatId, id, role: 'assistant', status: 'completed', contentText,
    });
    seed('allocation-independent-answer', independentAnswer);
    seed('allocation-main-answer', allocation);
    if (hasTouch) await page.setViewportSize({ width: 375, height: 812 });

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

    const card = page.locator('[data-rich-node-id="whole-allocation"]');
    const slider = card.getByRole('slider', { name: '北班の重みスライダー', exact: true });
    const input = card.getByRole('spinbutton', { name: '北班の重み', exact: true });
    const recipients = card.locator('[data-rich-node-id="allocation-recipient"]');
    const amounts = card.locator('[data-rich-node-id="allocation-amount"]');
    const total = card.locator('[data-rich-node-id="allocation-total"]');
    const otherAnswer = page.locator('[data-rich-node-id="allocation-independent"]');
    const expectShares = async (weight: number, shares: number[]) => {
      await expect(slider).toHaveValue(String(weight));
      await expect(input).toHaveValue(String(weight));
      await recipients.last().scrollIntoViewIfNeeded();
      await expect(recipients).toHaveText(['北班', '東班', '西班']);
      await expect(amounts).toHaveText(shares.map(share => share + ' 単位'));
      await expect(total).toHaveText('配賦済み合計 101 単位（元の合計 101 単位）');
      await expect(otherAnswer).toHaveText('別回答：先頭 3、合計 9');
    };

    await expectShares(2, [51, 25, 25]);
    await expect(card.getByText('試算のみ。支払い・請求・送信は行いません。', { exact: true })).toBeVisible();
    const initialLabels = await recipients.elementHandles();
    interacting = true;
    if (hasTouch) await card.getByRole('button', { name: '北班の重みを増やす', exact: true }).tap();
    else await slider.press('ArrowRight');

    await expectShares(3, [61, 20, 20]);
    for (const [index, initial] of initialLabels.entries()) {
      expect(await recipients.nth(index).evaluate((element, previous) => element === previous, initial)).toBe(true);
    }
    if (hasTouch) await slider.fill('2');
    else await card.getByRole('button', { name: '北班の重みを減らす', exact: true }).click();
    await expectShares(2, [51, 25, 25]);
    for (const initial of initialLabels) await initial.dispose();

    expect(writes).toEqual([]);
    expect(external).toEqual([]);
    expect(app.ctx.db.getActiveRunForChat(userId, chatId)).toBeNull();
    const persisted = app.ctx.db.listMessages(userId, chatId)
      .sort((left, right) => left.id.localeCompare(right.id))
      .map(message => [message.id, message.contentText]);
    expect(persisted).toEqual([
      ['allocation-independent-answer', independentAnswer], ['allocation-main-answer', allocation],
    ]);
    await card.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await card.screenshot({ path: info.outputPath('allocation-final.png'), animations: 'disabled' });
  } finally {
    await app.cleanup();
  }
});
