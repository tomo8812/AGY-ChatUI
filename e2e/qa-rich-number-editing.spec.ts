import { expect, test, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

async function withAnswer(page: Page, content: string, run: () => Promise<void>) {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client, userId } = await registerAndSeedAgy(app, 'qa_number_editing');
    const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '数値入力の確認' });
    expect(created.status).toBe(201);
    const chatId = created.data.chat.id;
    app.ctx.db.createMessage({ userId, chatId, id: 'number-form-answer', role: 'assistant', contentText: content, status: 'completed' });
    await page.goto(`${app.baseUrl}/?chatId=${chatId}`);
    await page.getByLabel('ユーザー名').fill('qa_number_editing');
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(page.locator('.rich-document')).toHaveCount(1);
    await run();
  } finally {
    await app.cleanup();
  }
}

test('bounded number editing keeps intermediate text and live calculations, then describes an invalid blur', async ({ page }, info) => {
  await withAnswer(page, [
    '<ui state={{"fare":500}}>',
    '<ui:number_input id="fare-input" bind="fare" label="交通費" min={100} max={2000} step={100} unit="円" />',
    '<ui:text id="budget-result" content={"計算結果: " + ($state.fare + 300)} />',
    '<ui:button label="交通費を戻す" onClick={[{"type":"set_state","key":"fare","valueExpr":"1250"}]} />',
    '</ui>',
  ].join('\n'), async () => {
    const field = page.getByRole('spinbutton', { name: '交通費', exact: true });
    const calculated = page.locator('[data-rich-node-id="budget-result"]');
    const inc = page.getByRole('button', { name: '交通費を増やす', exact: true });
    const dec = page.getByRole('button', { name: '交通費を減らす', exact: true });
    const input = page.locator('[data-rich-node-id="fare-input"]');
    await expect(input.locator('.rich-input-unit')).toHaveText('円');
    await expect(field).toHaveAttribute('inputmode', 'decimal');
    await expect(field).toHaveAttribute('aria-valuetext', '500円');
    if (info.project.name === 'iphone-webkit') {
      const button = (await inc.boundingBox())!;
      expect(button.width).toBeGreaterThanOrEqual(44);
      expect(button.height).toBeGreaterThanOrEqual(44);
      await field.tap();
    }
    await field.fill('');
    await expect(field).toHaveValue('');
    await expect(calculated).toHaveText('計算結果: 800');
    await field.press('1');
    await field.press('5');
    await expect(field).toHaveValue('15');
    await expect(calculated).toHaveText('計算結果: 800');
    await field.press('0');
    await expect(field).toHaveValue('150');
    await expect(calculated).toHaveText('計算結果: 450');
    await field.press('0');
    await expect(field).toHaveValue('1500');
    await expect(calculated).toHaveText('計算結果: 1800');
    await field.press('0');
    await expect(field).toHaveValue('15000');
    await expect(calculated).toHaveText('計算結果: 1800');

    await field.blur();
    await expect(field).toHaveValue('15000');
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    await expect(input.getByRole('alert')).toHaveText('100円～2000円の範囲で入力してください。 適用中の値: 1500円');
    if (info.project.name === 'iphone-webkit') await inc.tap();
    else await inc.click();
    await expect(input.getByRole('alert')).toHaveCount(0);
    await expect(field).toHaveValue('1600');
    await expect(calculated).toHaveText('計算結果: 1900');
    await dec.click();
    await expect(field).toHaveValue('1500');

    await field.fill('2000');
    await expect(inc).toBeDisabled();
    await field.press('ArrowUp');
    await expect(field).toHaveValue('2000');
    await page.getByRole('button', { name: '交通費を戻す', exact: true }).click();
    await expect(field).toHaveValue('1250');
    await expect(calculated).toHaveText('計算結果: 1550');
  });
});

test('signed decimal and IME drafts stay intact until complete and the stepper keeps decimal precision', async ({ page }) => {
  await withAnswer(page, [
    '<ui state={{"weight":2.5}}>',
    '<ui:number_input id="weight" bind="weight" label="重量差" min={-5} max={5} step={0.1} unit="kg" />',
    '<ui:text id="applied-weight" content={"適用値: " + $state.weight} />',
    '</ui>',
  ].join('\n'), async () => {
    const field = page.getByRole('spinbutton', { name: '重量差', exact: true });
    const applied = page.locator('[data-rich-node-id="applied-weight"]');
    await field.fill('-');
    await expect(field).toHaveValue('-');
    await expect(applied).toHaveText('適用値: 2.5');
    await field.press('0');
    await field.press('.');
    await expect(field).toHaveValue('-0.');
    await expect(applied).toHaveText('適用値: 0');
    await field.press('3');
    await expect(field).toHaveValue('-0.3');
    await expect(applied).toHaveText('適用値: -0.3');
    await field.press('ArrowUp');
    await expect(field).toHaveValue('-0.2');
    await field.press('ArrowDown');
    await expect(field).toHaveValue('-0.3');

    // Actual browsers carry the edit events, while the operating-system
    // composition lifecycle is injected because the test host has no IME.
    await field.dispatchEvent('compositionstart', { data: '' });
    await field.fill('＋０．４');
    await expect(field).toHaveValue('＋０．４');
    await expect(applied).toHaveText('適用値: -0.3');
    await field.dispatchEvent('compositionend', { data: '＋０．４' });
    await expect(applied).toHaveText('適用値: 0.4');
    await expect(field).toHaveValue('＋０．４');
    await field.blur();
    await expect(field).toHaveValue('0.4');
    await expect(field).toHaveAttribute('aria-valuetext', '0.4kg');
  });
});

for (const nesting of ['native', 'nested'] as const) {
  test(`${nesting} numeric form cannot submit an invalid draft with last applied data`, async ({ page }) => {
    const form = [
      '<ui:form id="quantity-form" onSubmit={[{"type":"set_state","key":"submitted","valueExpr":"$state.quantity"},{"type":"increment_state","key":"count","deltaExpr":"1"}]}>',
      '<ui:number_input bind="quantity" label="個数" min={1} max={$state.cap} />',
      '</ui:form>',
    ].join('\n');
    await withAnswer(page, [
      '<ui state={{"quantity":3,"submitted":0,"count":0,"cap":12}}>',
      '<ui:text id="submitted-status" content={"送信: " + $state.submitted + " / 回数: " + $state.count} />',
      '<ui:button label="上限を下げる" onClick={[{"type":"set_state","key":"cap","valueExpr":"4"}]} />',
      '<ui:button label="上限を戻す" onClick={[{"type":"set_state","key":"cap","valueExpr":"12"}]} />',
      nesting === 'nested' ? '<ui:form id="outer-form" onSubmit={[{"type":"set_state","key":"count","valueExpr":"99"}]}>' : '',
      form,
      nesting === 'nested' ? '</ui:form>' : '',
      '</ui>',
    ].join('\n'), async () => {
      const outer = page.locator('[data-rich-node-id="quantity-form"]');
      const field = outer.getByRole('spinbutton', { name: '個数', exact: true });
      const submit = outer.getByRole('button', { name: '適用', exact: true });
      const status = page.locator('[data-rich-node-id="submitted-status"]');
      await field.fill('19');
      await field.press('Enter');
      await expect(status).toHaveText('送信: 0 / 回数: 0');
      await submit.click();
      await expect(status).toHaveText('送信: 0 / 回数: 0');
      await expect(field).toHaveValue('19');
      await expect(field).toHaveAttribute('aria-invalid', 'true');

      await field.fill('7');
      await field.press('Enter');
      await expect(status).toHaveText('送信: 7 / 回数: 1');
      await field.fill('8');
      await submit.click();
      await expect(status).toHaveText('送信: 8 / 回数: 2');

      await page.getByRole('button', { name: '上限を下げる', exact: true }).click();
      await expect(field).toHaveAttribute('aria-valuemax', '4');
      await expect(field).toHaveValue('8');
      await submit.click();
      await expect(status).toHaveText('送信: 8 / 回数: 2');
      await expect(outer.getByRole('alert')).toContainText('1～4の範囲で入力してください。');
      await field.fill('4');
      await submit.click();
      await expect(status).toHaveText('送信: 4 / 回数: 3');

      // A later bounds change must not silently make a different display/datum pair submittable.
      await field.fill('8');
      await page.getByRole('button', { name: '上限を戻す', exact: true }).click();
      await expect(field).toHaveValue('8');
      await expect(field).toHaveAttribute('aria-valuemax', '12');
      await field.press('Enter');
      await submit.click();
      await expect(status).toHaveText('送信: 4 / 回数: 3');
      await expect(outer.getByRole('alert')).toContainText('入力した値はまだ適用されていません。');
      await field.fill('9');
      await field.press('Enter');
      await expect(status).toHaveText('送信: 9 / 回数: 4');
    });
  });
}

test('an authored state transform cannot submit a number different from the visible draft', async ({ page }) => {
  await withAnswer(page, [
    '<ui state={{"quantity":3,"submitted":0}}>',
    '<ui:text id="submitted-transform" content={"送信: " + $state.submitted} />',
    '<ui:form id="transform-form" onSubmit={[{"type":"set_state","key":"submitted","valueExpr":"$state.quantity"}]}>',
    '<ui:number_input bind="quantity" label="個数" min={1} max={12} onChange={[{"type":"set_state","key":"quantity","valueExpr":"4"}]} />',
    '</ui:form>', '</ui>',
  ].join('\n'), async () => {
    const field = page.getByRole('spinbutton', { name: '個数', exact: true });
    const form = page.locator('[data-rich-node-id="transform-form"]');
    const status = page.locator('[data-rich-node-id="submitted-transform"]');
    await field.fill('7');
    await expect(field).toHaveValue('7');
    await expect(field).toHaveAttribute('aria-valuenow', '4');
    await field.press('Enter');
    await expect(status).toHaveText('送信: 0');
    await expect(form.getByRole('alert')).toContainText('入力した値はまだ適用されていません。');
    await field.fill('4');
    await field.press('Enter');
    await expect(status).toHaveText('送信: 4');
  });
});

for (const visibility of ['tab', 'disclosure'] as const) {
  test(`invalid number in a hidden ${visibility} does not block the visible form but is preserved`, async ({ page }) => {
    const secondary = '<ui:number_input id="secondary-field" bind="secondary" label="別の個数" min={1} max={9} />';
    await withAnswer(page, [
      '<ui state={{"visible":3,"secondary":2,"count":0}}>',
      '<ui:text id="visible-submissions" content={"回数: " + $state.count} />',
      '<ui:form id="visibility-form" onSubmit={[{"type":"increment_state","key":"count","deltaExpr":"1"}]}>',
      '<ui:number_input bind="visible" label="主な個数" min={1} max={9} />',
      ...(visibility === 'tab' ? [
        '<ui:tabs>', '<ui:tab id="details" label="詳細">', secondary, '</ui:tab>',
        '<ui:tab id="summary" label="概要"><ui:text>正しい内容</ui:text></ui:tab>', '</ui:tabs>',
      ] : [
        '<ui:collapsible title="詳細" defaultOpen={true}>', secondary, '</ui:collapsible>',
      ]),
      '</ui:form>', '</ui>',
    ].join('\n'), async () => {
      const secondaryField = page.getByRole('spinbutton', { name: '別の個数', exact: true });
      const visible = page.getByRole('spinbutton', { name: '主な個数', exact: true });
      const formSubmit = page.locator('[data-rich-node-id="visibility-form"]').getByRole('button', { name: '適用', exact: true });
      const status = page.locator('[data-rich-node-id="visible-submissions"]');
      const toggle = page.getByRole('button', { name: /詳細/ });
      await secondaryField.fill('19');
      await formSubmit.click();
      await expect(status).toHaveText('回数: 0');
      await expect(secondaryField).toHaveAttribute('aria-invalid', 'true');

      if (visibility === 'tab') await page.getByRole('tab', { name: '概要' }).click();
      else await toggle.click();
      await expect(secondaryField).toHaveCount(0);
      await visible.fill('5');
      await formSubmit.click();
      await expect(status).toHaveText('回数: 1');

      if (visibility === 'tab') await page.getByRole('tab', { name: '詳細' }).click();
      else await toggle.click();
      await expect(secondaryField).toHaveValue('19');
      await formSubmit.click();
      await expect(status).toHaveText('回数: 1');
      await secondaryField.fill('7');
      await formSubmit.click();
      await expect(status).toHaveText('回数: 2');
    });
  });
}

test('only an opted-in slider offers exact entry; the paired input and range share one validated value', async ({ page }, info) => {
  await withAnswer(page, [
    '<ui state={{"rate":0.3,"ordinary":2,"committed":0,"count":0,"changes":0}}>',
    '<ui:slider bind="ordinary" label="標準スライダー" min={0} max={10} />',
    '<ui:text id="exact-result" content={"現在: " + $state.rate + " / 変更: " + $state.changes + " / 送信: " + $state.committed + " / 回数: " + $state.count} />',
    '<ui:form id="exact-outer" onSubmit={[{"type":"set_state","key":"count","valueExpr":"99"}]}>',
    '<ui:form id="exact-form" onSubmit={[{"type":"set_state","key":"committed","valueExpr":"$state.rate"},{"type":"increment_state","key":"count"}]}>',
    '<ui:slider id="exact-slider" bind="rate" label="配分" min={0.1} max={0.92} step={0.2} unit="kg" exactInput={true} onChange={[{"type":"increment_state","key":"changes"}]} />',
    '</ui:form>',
    '</ui:form>',
    '</ui>',
  ].join('\n'), async () => {
    const form = page.locator('[data-rich-node-id="exact-form"]');
    const slider = form.getByRole('slider', { name: '配分', exact: true });
    const field = form.getByRole('textbox', { name: '配分を直接入力', exact: true });
    const submit = form.getByRole('button', { name: '適用', exact: true });
    const status = page.locator('[data-rich-node-id="exact-result"]');
    await expect(page.getByRole('slider', { name: '標準スライダー', exact: true })).toBeVisible();
    await expect(page.getByRole('spinbutton')).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: /を直接入力$/ })).toHaveCount(1);
    await expect(field).toHaveValue('0.3');
    await expect(slider).toHaveValue('0.3');

    if (info.project.name === 'iphone-webkit') {
      await field.tap();
      const box = (await field.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    }
    await field.fill('0.4');
    await field.press('Enter');
    await submit.click();
    await expect(field).toHaveValue('0.4');
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    await expect(form.getByRole('alert')).toContainText('0.1kgから0.2kg刻み');
    await expect(slider).toHaveValue('0.3');
    await expect(status).toHaveText('現在: 0.3 / 変更: 0 / 送信: 0 / 回数: 0');

    await field.dispatchEvent('compositionstart', { data: '' });
    await field.fill('０．５');
    await expect(slider).toHaveValue('0.3');
    await field.dispatchEvent('compositionend', { data: '０．５' });
    await expect(slider).toHaveValue('0.5');
    await expect(status).toHaveText('現在: 0.5 / 変更: 1 / 送信: 0 / 回数: 0');
    await field.press('Enter');
    await expect(status).toHaveText('現在: 0.5 / 変更: 1 / 送信: 0.5 / 回数: 1');

    await field.fill('999');
    await slider.press('ArrowRight');
    await expect(slider).toHaveValue('0.7');
    await expect(field).toHaveValue('0.7');
    await expect(field).not.toHaveAttribute('aria-invalid');
    await expect(slider).toBeFocused();
    await submit.click();
    await expect(status).toHaveText('現在: 0.7 / 変更: 2 / 送信: 0.7 / 回数: 2');

    // The authored maximum is off-grid. Typing it must neither commit nor
    // snap; the native slider's End still reaches only the last eligible step.
    await field.fill('0.92');
    await field.blur();
    await expect(field).toHaveValue('0.92');
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    await expect(slider).toHaveValue('0.7');
    await slider.press('End');
    await expect(slider).toHaveValue('0.9');
    await expect(field).toHaveValue('0.9');
    await slider.press('Home');
    await expect(slider).toHaveValue('0.1');
    await expect(field).toHaveValue('0.1');
  });
});

test('exact-entry slider honors very small declared steps without changing the legacy slider', async ({ page }) => {
  await withAnswer(page, [
    '<ui state={{"size":0.0000002,"ordinary":0}}>',
    '<ui:slider bind="size" label="微調整" min={0.0000001} max={0.0000006} step={0.0000001} exactInput={true} />',
    '<ui:slider bind="ordinary" label="従来の刻み" min={0} max={1} step={0.0000001} />',
    '<ui:text id="small-value" content={"値: " + ($state.size * 10000000)} />',
    '</ui>',
  ].join('\n'), async () => {
    const field = page.getByRole('textbox', { name: '微調整を直接入力', exact: true });
    const slider = page.getByRole('slider', { name: '微調整', exact: true });
    const ordinary = page.getByRole('slider', { name: '従来の刻み', exact: true });
    const value = page.locator('[data-rich-node-id="small-value"]');
    expect(Number(await slider.getAttribute('step'))).toBe(1e-7);
    expect(Number(await ordinary.getAttribute('step'))).toBe(1e-6);
    await field.fill('0.0000003');
    await expect(value).toHaveText('値: 3');
    await expect.poll(async () => Number(await slider.inputValue())).toBe(3e-7);
    await slider.press('ArrowRight');
    await expect(value).toHaveText('値: 4');
    await expect.poll(async () => Number(await field.inputValue())).toBe(4e-7);
  });
});

test('rich slider keeps its inline value, endpoints, and focus in light and dark', async ({ page }, info) => {
  await withAnswer(page, [
    '<ui state={{exact:37,plain:0,pinned:4}}>',
    '<ui:slider id="visual-exact" bind="exact" label="出力音量" min={0} max={100} step={1} unit="%" exactInput />',
    '<ui:slider id="visual-plain" bind="plain" label="再生位置" min={0} max={100} step={1} unit="%" />',
    '<ui:slider id="visual-pinned" bind="pinned" label="固定値" min={4} max={4} step={1} />',
    '</ui>',
  ].join('\n'), async () => {
    const exact = page.locator('[data-rich-node-id="visual-exact"]');
    const plain = page.locator('[data-rich-node-id="visual-plain"]');
    const slider = exact.getByRole('slider', { name: '出力音量', exact: true });
    const field = exact.getByRole('textbox', { name: '出力音量を直接入力', exact: true });
    const pinned = page.getByRole('slider', { name: '固定値', exact: true });
    await expect(pinned).toBeDisabled();
    await expect(plain.getByRole('slider')).toHaveAccessibleName('再生位置');
    await expect(plain.getByRole('textbox')).toHaveCount(0);
    const label = await exact.locator('.rich-slider-label').boundingBox();
    const editor = await field.boundingBox();
    const range = await slider.boundingBox();
    expect(Math.abs((label!.y + label!.height / 2) - (editor!.y + editor!.height / 2))).toBeLessThan(2);
    expect(editor!.x).toBeGreaterThan(label!.x + label!.width);
    if (info.project.name === 'iphone-webkit') {
      expect(editor!.height).toBeGreaterThanOrEqual(44);
      expect(range!.height).toBeGreaterThanOrEqual(44);
      await slider.tap({ position: { x: range!.width * .64, y: range!.height / 2 } });
    } else {
      await slider.click({ position: { x: range!.width * .64, y: range!.height / 2 } });
    }
    expect(Number(await slider.inputValue())).toBeGreaterThan(55);
    await expect(field).toHaveValue(await slider.inputValue());
    const unit = exact.locator('.rich-input-unit');
    if (info.project.name === 'iphone-webkit') await unit.tap();
    else await unit.click();
    await expect(field).toBeFocused();

    // Endpoint geometry follows the visual thumb center: the 36px touch
    // thumb deliberately differs from the 22px mouse/keyboard decoration.
    const expectedThumbInset = await page.evaluate(() => matchMedia('(pointer: coarse)').matches) ? 18 : 11;
    for (const theme of ['light', 'dark']) {
      await page.locator('html').evaluate((node, mode) => { node.dataset.theme = mode; }, theme);
      for (const [key, expected] of [['Home', '0'], ['End', '100']] as const) {
        await slider.press(key);
        await expect(slider).toBeFocused();
        await expect(field).toHaveValue(expected);
        const geometry = await exact.locator('.rich-range').evaluate(box => {
          const rail = box.querySelector('.rich-range-rail')!.getBoundingClientRect();
          const fill = box.querySelector('.rich-range-fill')!.getBoundingClientRect();
          const frame = box.getBoundingClientRect();
          return { ratio: fill.width / rail.width, inset: [rail.left - frame.left, frame.right - rail.right] };
        });
        expect(geometry.ratio).toBeCloseTo(Number(expected) / 100, 3);
        expect(geometry.inset[0]).toBeCloseTo(expectedThumbInset, 1);
        expect(geometry.inset[1]).toBeCloseTo(expectedThumbInset, 1);
      }
      // The native range and visible outline survive the move from the range
      // to the inline field; the new layout does not swap their tab order.
      await slider.press('Tab');
      await expect(field).toBeFocused();
      await expect(exact.locator('.rich-number-unit-row')).toHaveCSS('outline-style', 'solid');
      await field.fill('37');
      await field.blur();
      await expect(slider).toHaveValue('37');
      await page.locator('.rich-document').screenshot({path:info.outputPath('slider-'+theme+'.png'), animations:'disabled'});
    }
  });
});

test('the compact numeric stepper centers its unit and keeps full-size touch targets', async ({ page }, info) => {
  await withAnswer(page, [
    '<ui state={{value:37,volume:37}}>',
    '<ui:number_input id="symmetric-stepper" label="表示上限" bind="value" min={0} max={100} step={1} unit="件" />',
    '<ui:slider id="detail-slider" label="出力音量" bind="volume" min={0} max={100} step={1} unit="%" exactInput />',
    '</ui>',
  ].join('\n'), async () => {
    const stepper = page.locator('[data-rich-node-id="symmetric-stepper"]');
    const field = stepper.getByRole('spinbutton', { name: '表示上限', exact:true });
    const target = stepper.locator('.rich-number-unit-row');
    const rects = await stepper.evaluate(el => {
      const rect = (selector: string) => el.querySelector(selector)!.getBoundingClientRect().toJSON();
      return { widget: el.getBoundingClientRect().toJSON(), controls: rect('.rich-number-controls'),
        minus: rect('.rich-number-step:first-child'), plus: rect('.rich-number-step:last-child'),
        edit: rect('input'), unit: rect('.rich-input-unit'), face: rect('.rich-number-step-face') };
    });
    expect(rects.controls.width).toBeLessThan(rects.widget.width);
    expect(rects.controls.width).toBeLessThanOrEqual(155);
    expect(rects.face.width).toBe(36);
    expect(rects.face.height).toBe(36);
    const desktopRail = await page.locator('html').evaluate(root => root.dataset.layoutMode === 'desktop' &&
      matchMedia('(hover: hover) and (pointer: fine) and (forced-colors: none)').matches);
    for (const face of await stepper.locator('.rich-number-step-face').all()) {
      await expect(face).toHaveCSS('border-radius', '50%');
      await expect(face).toHaveCSS('border-top-width', desktopRail ? '0px' : '1px');
    }
    await expect(stepper.locator('.rich-number-controls')).toHaveCSS('border-top-width', '0px');
    if (desktopRail) expect(rects.widget.right - rects.controls.right).toBeCloseTo(0, 0);
    else expect(rects.controls.left - rects.widget.left).toBeCloseTo(rects.widget.right - rects.controls.right, 0);
    expect(rects.controls.left - rects.widget.left).toBeGreaterThan(12);
    expect(rects.plus.width).toBeCloseTo(rects.minus.width, 1);
    const leftInset = rects.minus.left - rects.controls.left;
    const rightInset = rects.controls.right - rects.plus.right;
    expect(leftInset).toBeCloseTo(rightInset, 1);
    expect(rects.unit.top).toBeGreaterThanOrEqual(rects.edit.bottom);
    const center = (rect: {left: number; right: number}) => (rect.left + rect.right) / 2;
    expect(center(rects.unit)).toBeCloseTo(center(rects.edit), 0);
    expect(center(rects.edit)).toBeCloseTo(center(rects.controls), 0);
    await stepper.screenshot({ path:info.outputPath('round-stepper-light.png'), animations:'disabled' });
    await page.locator('html').evaluate(el => { el.dataset.theme = 'dark'; });
    await stepper.screenshot({ path:info.outputPath('round-stepper-dark.png'), animations:'disabled' });
    const plus = stepper.getByRole('button', {name:'表示上限を増やす',exact:true});
    if (info.project.name === 'iphone-webkit') {
      expect(rects.plus.width).toBeGreaterThanOrEqual(44);
      expect(rects.plus.height).toBeGreaterThanOrEqual(44);
      await target.tap({position:{x:8,y:20}});
      await expect(field).toBeFocused();
      // The outer transparent part still responds to touch.
      await plus.tap({position:{x:3,y:20}});
    } else {
      await target.click({position:{x:8,y:20}});
      await expect(field).toBeFocused();
      await field.press('Tab');
      await expect(plus).toBeFocused();
      await plus.press('Space');
    }
    await expect(field).toHaveValue('38');
    await field.fill('000000000000000038');
    await expect(field).toHaveValue('000000000000000038');
    const editing = (await plus.boundingBox())!;
    expect(editing.x).toBeCloseTo(rects.plus.left, 1);
    // The first press both normalizes the long draft and increments.
    if (info.project.name === 'iphone-webkit') await plus.tap();
    else await plus.click();
    await expect(field).toHaveValue('39');
    await field.fill('100');
    await expect(plus).toBeDisabled();
    const maxed = (await stepper.locator('.rich-number-controls').boundingBox())!;
    expect(maxed.width).toBeCloseTo(rects.controls.width, 1);

    const sliderNode = page.locator('[data-rich-node-id="detail-slider"]');
    const slider = sliderNode.getByRole('slider', { name: '出力音量', exact: true });
    await expect(sliderNode.locator('.rich-range-rail')).toHaveCSS('height', '6px');
    await slider.press('End');
    await expect(slider).toHaveValue('100');
    await expect(sliderNode.getByRole('textbox', {name:'出力音量を直接入力'})).toHaveValue('100');
    await slider.press('Home');
    await expect(slider).toHaveValue('0');
  });
});
