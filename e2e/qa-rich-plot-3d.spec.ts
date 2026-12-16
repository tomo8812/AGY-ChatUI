import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

test('offline 3D rotates a shared projection while retaining selected raw coordinates', async ({ page, hasTouch }, info) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { userId, client } = await registerAndSeedAgy(app, 'plot3d_viewer');
    const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '座標の実験' });
    const chatId = created.data.chat.id;
    const points = [
      { x: 0, y: 0, z: 0, label: '原点' }, { x: 6, y: 0, z: 0, label: 'X端' },
      { x: 0, y: 4, z: 0, label: 'Y端' }, { x: 1, y: 2, z: 5, label: '頂点' },
    ];
    const segments = [{ from: 0, to: 1 }, { from: 0, to: 2 }, { from: 1, to: 3 }, { from: 2, to: 3 }];
    app.ctx.db.createMessage({ userId, chatId, id: 'plot3d-message', role: 'assistant', status: 'completed',
      contentText: [
        '<ui state={{selected:-1}}>',
        '<ui:plot_3d id="plot" title="座標の実験図" points={' + JSON.stringify(points) + '} segments={' + JSON.stringify(segments) + '} selectedPointBind="selected" />',
        '<ui:caption id="choice" content={$state.selected == 3 ? "頂点を選択中" : "点を選んでください"} />',
        '</ui>',
      ].join('\n') });
    const outside: string[] = [];
    const origin = new URL(app.baseUrl).origin;
    page.on('request', req => {
      const url = new URL(req.url());
      if (/^https?:$/.test(url.protocol) && url.origin !== origin) outside.push(url.href);
    });
    await page.goto(app.baseUrl + '/?chatId=' + chatId);
    await page.getByLabel('ユーザー名').fill('plot3d_viewer');
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    const plot = page.getByRole('region', { name: '座標の実験図' });
    const stage = plot.getByRole('group', { name: '回転できるプロット' });
    const tip = plot.getByRole('button', { name: '4. 頂点', exact: true });
    const rotate = plot.getByRole('button', { name: '立体を回転', exact: true });
    const reset = plot.getByRole('button', { name: '視点をリセット', exact: true });
    const dot = plot.locator('[data-plot-point="3"]');
    const raw = /X: 1\s+Y: 2\s+Z: 5/;
    await expect(plot.locator('.rich-plot-edge')).toHaveCount(4);
    await expect(stage).toHaveCSS('touch-action', 'auto');
    if (hasTouch) await tip.tap(); else await tip.press('Enter');
    await expect(tip).toHaveAttribute('aria-pressed', 'true');
    await expect(plot).toContainText(raw);
    await expect(page.locator('[data-rich-node-id="choice"]')).toHaveText('頂点を選択中');
    const initial = await dot.getAttribute('cx');
    if (!hasTouch) {
      const box = (await stage.boundingBox())!;
      await page.mouse.move(box.x + 10, box.y + 20);
      await page.mouse.down();
      await page.mouse.move(box.x + 80, box.y + 24, { steps: 6 });
      await page.mouse.up();
      await expect(dot).not.toHaveAttribute('cx', initial!);
      await reset.click();
      await expect(dot).toHaveAttribute('cx', initial!);
    }
    await rotate.press('Enter');
    await expect(stage).toBeFocused();
    await expect(stage).toHaveCSS('touch-action', 'none');
    await stage.press('ArrowRight');
    await expect(dot).not.toHaveAttribute('cx', initial!);
    await stage.press('Escape');
    await expect(rotate).toBeFocused();
    await expect(stage).toHaveCSS('touch-action', 'auto');
    await plot.getByRole('button', { name: '立体を拡大', exact: true }).click();
    await reset.click();
    await expect(dot).toHaveAttribute('cx', initial!);
    await expect(tip).toHaveAttribute('aria-pressed', 'true');
    await expect(plot).toContainText(raw);
    expect(await plot.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    expect(outside).toEqual([]);
    await plot.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('plot3d.png'), animations: 'disabled' });
  } finally { await app.cleanup(); }
});
