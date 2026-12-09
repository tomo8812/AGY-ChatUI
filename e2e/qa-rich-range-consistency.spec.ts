import { expect, test, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

async function withRange(page: Page, exact: boolean, run: () => Promise<void>) {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client, userId } = await registerAndSeedAgy(app, 'qa_range_consistency');
    const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'スライダーの確認' });
    expect(created.status).toBe(201);
    const chatId = created.data.chat.id;
    const contentText = [
      '<ui state={{"amount":4,"changes":0,"applied":0,"max":10}}>',
      '<ui:form id="amount-form" onSubmit={[{"type":"set_state","key":"applied","valueExpr":"$state.amount"}]}>',
      '<ui:slider id="amount-range" bind="amount" label="金額" min={0} max={$state.max} step={3} unit="円"' +
        (exact ? ' exactInput' : '') + ' onChange={[{"type":"increment_state","key":"changes"}]} />',
      '</ui:form>',
      '<ui:text id="amount-state" content={"現在: " + $state.amount + " / 変更: " + $state.changes + " / 適用: " + $state.applied} />',
      '<ui:button label="値を10円に戻す" onClick={[{"type":"set_state","key":"amount","valueExpr":"10"}]} />',
      '<ui:button label="上限を下げる" onClick={[{"type":"set_state","key":"max","valueExpr":"5"}]} />',
      '</ui>',
    ].join('\n');
    app.ctx.db.createMessage({ userId, chatId, id: 'range-consistency-answer', role: 'assistant', contentText, status: 'completed' });
    await page.goto(`${app.baseUrl}/?chatId=${chatId}`);
    await page.getByLabel('ユーザー名').fill('qa_range_consistency');
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(page.locator('.rich-document')).toHaveCount(1);
    await run();
  } finally {
    await app.cleanup();
  }
}

test('ordinary range distinguishes an off-grid bound value from the native thumb without mutating on display', async ({ page }, info) => {
  await withRange(page, false, async () => {
    const node = page.locator('[data-rich-node-id="amount-range"]');
    const slider = node.getByRole('slider', { name: '金額', exact: true });
    const value = node.locator('.rich-slider-value');
    const hint = node.locator('.rich-slider-position > [aria-hidden]');
    const state = page.locator('[data-rich-node-id="amount-state"]');
    const rail = node.locator('.rich-range');
    const railPercent = () => rail.evaluate(el => parseFloat((el as HTMLElement).style.getPropertyValue('--rich-range-percent')));

    await expect(value).toHaveText('現在 4円');
    await expect(hint).toHaveText('つまみ: 3円');
    await expect(slider).toHaveAccessibleDescription('現在の値は4円です。');
    await expect(slider).toHaveAttribute('aria-valuetext', '3円');
    await expect(slider).toHaveValue('3');
    expect(await railPercent()).toBeCloseTo(30);
    await slider.focus();
    await expect(state).toHaveText('現在: 4 / 変更: 0 / 適用: 0');
    await page.getByRole('button', { name: '適用', exact: true }).click();
    await expect(state).toHaveText('現在: 4 / 変更: 0 / 適用: 4');

    await slider.press('ArrowRight');
    await expect(slider).toHaveValue('6');
    await expect(slider).toHaveAttribute('aria-valuetext', '6円');
    await expect(value).toHaveText('6円');
    await expect(hint).toHaveCount(0);
    await expect(state).toHaveText('現在: 6 / 変更: 1 / 適用: 4');
    expect(await railPercent()).toBeCloseTo(60);

    await page.getByRole('button', { name: '値を10円に戻す', exact: true }).click();
    await expect(slider).toHaveValue('9');
    await expect(value).toHaveText('現在 10円');
    await expect(hint).toHaveText('つまみ: 9円');
    expect(await railPercent()).toBeCloseTo(90);
    await page.getByRole('button', { name: '上限を下げる', exact: true }).click();
    await expect(slider).toHaveValue('3');
    await expect(value).toHaveText('現在 10円');
    await expect(hint).toHaveText('つまみ: 3円');
    await expect(state).toHaveText('現在: 10 / 変更: 1 / 適用: 4');
    expect(await railPercent()).toBeCloseTo(60);

    const box = (await slider.boundingBox())!;
    const y = box.y + box.height / 2;
    if (info.project.name === 'iphone-webkit') {
      await page.touchscreen.tap(box.x + box.width * .10, y);
    } else {
      await page.mouse.move(box.x + box.width * .60, y);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * .10, y, { steps: 8 });
      await page.mouse.up();
    }
    await expect(slider).toHaveValue('0');
    await expect(state).toHaveText(/^現在: 0 \/ 変更: [2-9]\d* \/ 適用: 4$/);
    expect(await railPercent()).toBe(0);
    await slider.press('End');
    await expect(slider).toHaveValue('3');
    await expect(value).toHaveText('3円');
    await slider.press('Home');
    await expect(slider).toHaveValue('0');
  });
});

test('exact entry does not submit or normalize an off-grid bound value until explicit valid input', async ({ page }) => {
  await withRange(page, true, async () => {
    const node = page.locator('[data-rich-node-id="amount-range"]');
    const slider = node.getByRole('slider', { name: '金額', exact: true });
    const field = node.getByRole('textbox', { name: '金額を直接入力', exact: true });
    const state = page.locator('[data-rich-node-id="amount-state"]');
    const submit = page.getByRole('button', { name: '適用', exact: true });
    await expect(field).toHaveValue('4');
    await expect(slider).toHaveValue('3');
    await expect(slider).toHaveAttribute('aria-valuetext', '3円');
    await submit.click();
    await expect(state).toHaveText('現在: 4 / 変更: 0 / 適用: 0');
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    await field.fill('6');
    await expect(slider).toHaveValue('6');
    await submit.click();
    await expect(state).toHaveText('現在: 6 / 変更: 1 / 適用: 6');
  });
});

test('the visual rail and native thumb share both reachable end positions', async ({page,isMobile},info) => {
  await page.emulateMedia({colorScheme:'light',forcedColors:'none'});
  await withRange(page,false,async () => {
    const root=page.locator('[data-rich-node-id="amount-range"] .rich-range');
    const slider=root.getByRole('slider');
    const metrics=await root.evaluate(el => {
      const wrapper=el.getBoundingClientRect();
      const range=el.querySelector('input')!.getBoundingClientRect();
      const rail=el.querySelector('.rich-range-rail')!.getBoundingClientRect();
      const style=getComputedStyle(el);
      return {left:rail.left-range.left,right:range.right-rail.right,thumb:parseFloat(style.getPropertyValue('--rich-range-thumb')),
        visualHeight:parseFloat(style.getPropertyValue('--rich-range-thumb-height')),tapHeight:wrapper.height};
    });
    // The light PC reference draws the full shell. Mobile still draws the
    // fill rail between native thumb centers.
    expect(metrics.left).toBeCloseTo(isMobile ? metrics.thumb/2 : -2, 0);
    expect(metrics.right).toBeCloseTo(isMobile ? metrics.thumb/2 : -2, 0);
    expect(metrics.thumb).toBe(isMobile ? 36 : 20);
    expect(metrics.visualHeight).toBe(isMobile ? 24 : 20);
    if (isMobile) expect(metrics.tapHeight).toBeGreaterThanOrEqual(44);
    else {
      expect(metrics.tapHeight).toBe(36);
      await expect(root.locator('.rich-range-rail')).toHaveCSS('height', '24px');
      await expect(root.locator('.rich-range-fill')).toHaveCSS('opacity', '0');
    }
    const box=(await slider.boundingBox())!;
    const y=box.y+box.height/2;
    if(isMobile) await page.touchscreen.tap(box.x+2,y); else await page.mouse.click(box.x+2,y);
    await expect(slider).toHaveValue('0');
    await expect(root.locator('.rich-range-fill')).toHaveCSS('width','0px');
    if(isMobile) await page.touchscreen.tap(box.x+box.width-2,y); else await page.mouse.click(box.x+box.width-2,y);
    // max=10 and step=3 deliberately cannot select 10 on the native grid.
    await expect(slider).toHaveValue('9');
    await expect(root.locator('.rich-range-fill')).toBeVisible();
    await info.attach('range-metrics',{body:JSON.stringify(metrics),contentType:'application/json'});
  });
});
