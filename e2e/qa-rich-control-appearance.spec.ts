import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

test('native controls retain keyboard, touch targets, and long labels on the quieter surfaces', async ({ page }, info) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client, userId } = await registerAndSeedAgy(app, 'qa_rich_control_appearance');
    const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '回答内UIの操作' });
    expect(created.status).toBe(201);
    const { id: chatId } = created.data.chat;
    const long = '利用可能な日付範囲と集計結果の表示をここで確認する';
    app.ctx.db.createMessage({
      userId, chatId, id: 'qa-polished-controls', role: 'assistant', status: 'completed',
      contentText: [
        '<ui state={{checked:false,notify:false,value:"first",tab:"first"}}>',
        '<ui:toggle id="switch" label="通知する" bind="notify" />',
        '<ui:checkbox id="checkbox" label="追加する" bind="checked" />',
        '<ui:segmented id="segment" label="範囲" bind="value" options={'+JSON.stringify([
          { value: 'first', label: long }, { value: 'second', label: '今回だけ' }, { value: 'third', label: '過去のみ', disabled: true },
        ])+'} />',
        '<ui:tabs id="tabs" bind="tab"><ui:tab id="first" label="概要"><ui:text>最初のパネル</ui:text></ui:tab>',
        '<ui:tab id="second" label="'+long+'"><ui:text>二番目のパネル</ui:text></ui:tab></ui:tabs>',
        '<ui:button id="apply" label="'+long+'" variant="primary" onClick={[{type:"toggle_state",key:"checked"}]} />',
        '</ui>',
      ].join('\n'),
    });
    await page.goto(app.baseUrl + '/?chatId=' + chatId);
    await page.getByLabel('ユーザー名').fill('qa_rich_control_appearance');
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    const sliderSwitch = page.getByRole('switch', { name: '通知する', exact: true });
    const checkbox = page.getByRole('checkbox', { name: '追加する', exact: true });
    const mobile=info.project.name==='iphone-webkit';
    const toggleLabel = page.locator('[data-rich-node-id="switch"] label').filter({hasText:'通知する'});
    const checkboxLabel = mobile?checkbox.locator('xpath=ancestor::label[1]'):page.locator('[data-rich-node-id="checkbox"] .openui-check-box-item-container');
    const radio = page.getByRole('radio', { name: '今回だけ', exact: true });
    const action = page.getByRole('button', { name: long, exact: true });
    if (info.project.name === 'iphone-webkit') {
      for (const hit of [toggleLabel, checkboxLabel, radio, action]) {
        await expect(hit).toBeVisible();
        expect((await hit.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
      await toggleLabel.tap();
    } else await toggleLabel.click();
    await expect(sliderSwitch).toBeChecked();
    await sliderSwitch.press('Space');
    await expect(sliderSwitch).not.toBeChecked();

    const initial = page.getByRole('radio', { name: long, exact: true });
    await initial.press('ArrowRight');
    await expect(radio).toBeChecked();
    await expect(page.getByRole('radio', { name: '過去のみ', exact: true })).toBeDisabled();
    const firstTab = page.getByRole('tab', { name: '概要', exact: true });
    await firstTab.press('End');
    const secondTab = page.getByRole('tab', { name: long, exact: true });
    await expect(secondTab).toHaveAttribute('aria-selected', 'true');
    await expect(secondTab).toBeFocused();
    await expect(page.getByText('二番目のパネル', { exact: true })).toBeVisible();

    for (const label of [action.locator('.rich-action-text'), mobile?initial.locator('.agy-v1-choice-label'):initial.locator('..').locator('span'), secondTab.locator('.rich-tab-label')]) {
      await expect(label).toHaveText(long);
      const sizes = await label.evaluate(node => ({ viewport: node.getBoundingClientRect().width, content: node.scrollWidth }));
      expect(sizes.content).toBeLessThanOrEqual(Math.ceil(sizes.viewport) + 1);
    }
    await action.click();
    await expect(checkbox).toBeChecked();
  } finally { await app.cleanup(); }
});
