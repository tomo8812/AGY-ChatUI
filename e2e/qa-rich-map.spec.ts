import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

test('offline map binds a pin to the original index, fits categories and does not contact tile services', async ({ page, hasTouch }, info) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { userId, client } = await registerAndSeedAgy(app, 'map_viewer');
    const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '関西から東京へ' });
    const chatId = created.data.chat.id;
    const points = [
      {label:'大阪駅',lat:34.7025,lng:135.4959,category:'関西'},
      {label:'京都駅',lat:34.9858,lng:135.7588,category:'関西'},
      {label:'東京駅',lat:35.6812,lng:139.7671,category:'関東'},
    ];
    const contentText = [
      '関西から東京へ',
      '<ui state={{selected:-1}}>',
      '<ui:map id="places" title="立ち寄る場所" route markers={'+JSON.stringify(points)+'} selectedPointBind="selected"/>',
      '<ui:caption id="choice" content={$state.selected == 2 ? "東京で下車" : "駅を選択"} />',
      '</ui>',
    ].join('\n');
    app.ctx.db.createMessage({ userId, chatId, id:'map-message', role:'assistant', status:'completed', contentText });
    const external: string[] = [];
    page.on('request', request => {
      const url = new URL(request.url());
      if (/^https?:$/.test(url.protocol) && url.origin !== new URL(app.baseUrl).origin) external.push(url.host);
    });
    await page.goto(app.baseUrl+'/?chatId='+chatId);
    await page.getByLabel('ユーザー名').fill('map_viewer');
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const map = page.getByRole('region',{name:'立ち寄る場所'});
    const pin = map.getByRole('button',{name:'東京駅', exact:true});
    await expect(pin).toBeVisible();
    if(hasTouch) await pin.tap(); else await pin.press('Enter');
    await expect(pin).toHaveAttribute('aria-pressed','true');
    await expect(page.locator('[data-rich-node-id="choice"]')).toHaveText('東京で下車');
    await expect(map).toContainText('35.6812, 139.7671');
    await map.scrollIntoViewIfNeeded();
    await page.screenshot({path:info.outputPath('map.png'),animations:'disabled'});
    await map.getByRole('button',{name:'関東',exact:true}).click();
    await expect(map.getByRole('button',{name:'大阪駅',exact:true})).toHaveCount(0);
    await map.getByRole('button',{name:'地図を拡大'}).click();
    await expect(map.getByRole('button',{name:'地図を縮小'})).toBeEnabled();
    await map.getByRole('button',{name:'地図を縮小'}).click();
    await expect(map.getByRole('button',{name:'地図を縮小'})).toBeDisabled();
    await expect(pin).toHaveAttribute('aria-pressed','true');
    await expect(map).toContainText('35.6812, 139.7671');
    const pan = map.getByRole('button',{name:'地図を移動',exact:true});
    const surface = map.getByRole('group',{name:'地図の表示範囲',exact:true});
    await expect(surface).toHaveCSS('touch-action', 'auto');
    await pan.press('Enter');
    await expect(surface).toBeFocused();
    await expect(surface).toHaveCSS('touch-action', 'none');
    const before = (await pin.boundingBox())!.x;
    await surface.press('ArrowRight');
    await expect.poll(async()=> (await pin.boundingBox())?.x ?? Infinity).toBeLessThan(before - 35);
    await expect(pin).toHaveAttribute('aria-pressed', 'true');
    await surface.press('Escape');
    await expect(pan).toBeFocused();
    await expect(surface).toHaveCSS('touch-action', 'auto');
    await map.getByRole('button',{name:'全地点を表示',exact:true}).click();
    await expect(map.getByRole('button',{name:'大阪駅',exact:true})).toBeVisible();
    await expect(pin).toHaveAttribute('aria-pressed','true');
    expect(await map.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    expect(external).toEqual([]);
  } finally { await app.cleanup(); }
});
