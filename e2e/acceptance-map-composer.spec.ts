import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

test('the expanded answer map keeps its composer menu in the viewer and returns the unsent draft', async ({ page }) => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const username = 'map_menu';
    const { client, userId } = await registerAndSeedAgy(server, username);
    const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Map menu' });
    expect(created.status).toBe(201);
    const chatId = created.data.chat.id;
    const now = Date.now();
    server.ctx.db.createMessage({
      id: 'map-menu-answer', chatId, userId, clientMessageId: null, role: 'assistant',
      contentText: '<map><map-marker label="North" lat="35.71" lng="139.77"/></map>',
      thoughtsText: '', toolCalls: [], attachments: [], artifactIds: [], status: 'completed',
      runId: null, errorMessage: null, createdAt: now, updatedAt: now,
    });
    await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost).*/, route=>route.abort());
    await page.goto(server.baseUrl + '/?chatId=' + chatId);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();

    const draft = page.getByRole('textbox', { name: 'メッセージ', exact: true });
    await draft.fill('まだ送らない');
    const homeHeight = () => page.locator('.chat-view').evaluate(view =>
      parseFloat((view as HTMLElement).style.getPropertyValue('--chat-composer-height')));
    await expect.poll(homeHeight).toBeGreaterThan(0);
    const send = page.locator('.composer-box .send-btn');
    const appearance = () => send.evaluate(el => {
      const icon = el.querySelector('svg')!;
      const css = getComputedStyle(icon);
      const box = el.closest('form')!.getBoundingClientRect();
      return {iconW:css.width, iconH:css.height, iconColor:css.color,
        disc:getComputedStyle(el,'::before').width, width:el.getBoundingClientRect().width,
        bottom:Math.round(window.innerHeight - box.bottom)};
    });
    await draft.blur();
    const before = await appearance();
    await page.getByRole('button', { name: '地図を全画面表示' }).click();
    const viewer = page.locator('.iui-map.is-expanded');
    await expect(viewer.getByRole('textbox', { name: 'メッセージ' })).toHaveValue('まだ送らない');
    await expect.poll(homeHeight).toBe(0);
    const after = await appearance();
    expect(Math.abs(after.bottom-before.bottom)).toBeLessThanOrEqual(2);
    expect({...after,bottom:before.bottom}).toEqual(before);
    await viewer.locator('.effort-trigger-btn').click();
    await expect(viewer.locator('.effort-trigger-btn')).toHaveAttribute('aria-expanded','true');
    await page.locator('dialog.reasoning-dialog[open] .reasoning-close').click();
    await expect(page.locator('dialog.reasoning-dialog[open]')).toHaveCount(0);
    await viewer.getByRole('button', { name: '追加', exact: true }).click();
    // A body portal can be visible to the DOM yet unreachable behind the map's native top layer.
    const item = viewer.getByRole('menuitem', { name: 'プラグイン', exact: true });
    await expect(item).toBeVisible();
    await item.click({ trial: true });
    await item.press('Escape');
    await viewer.getByRole('button', { name: '地図を閉じる' }).click();
    await expect(viewer).toHaveCount(0);
    await expect(draft).toHaveValue('まだ送らない');
    await expect.poll(homeHeight).toBeGreaterThan(0);
    await page.getByRole('button', { name: '追加', exact: true }).click();
    const homeMenu = page.getByRole('menuitem', { name: 'プラグイン', exact: true });
    await expect(homeMenu).toBeVisible();
    await homeMenu.press('Escape');
    await page.getByRole('button', { name: '地図を全画面表示' }).click();
    await viewer.getByRole('textbox', { name:'メッセージ' }).fill('地図について質問');
    await viewer.getByRole('button',{name:'送信',exact:true}).click();
    await expect.poll(()=>server.ctx.db.listMessages(userId,chatId)
      .filter(m=>m.role==='user' && m.contentText==='地図について質問').length).toBe(1);
  } finally {
    await server.cleanup();
  }
});
