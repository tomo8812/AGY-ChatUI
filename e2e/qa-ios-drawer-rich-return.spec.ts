import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

test('closing the iPhone drawer clears the return button from an answer chart that arrived while open', async ({ page }, info) => {
  test.skip(info.project.name !== 'iphone-webkit', 'Requires the iPhone chart and drawer layout');
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const username = 'qa_drawer_live_chart';
    const { userId, client } = await registerAndSeedAgy(app, username);
    const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '週次の比較を読み返す' });
    expect(created.status).toBe(201);
    const chatId = created.data.chat.id;
    const other = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '別の会話の比較' });
    expect(other.status).toBe(201);
    const otherChatId = other.data.chat.id;
    const start = Date.now();
    for (let i = 0; i < 12; i += 1) {
      app.ctx.db.createMessage({ userId, chatId, id: 'comparison-history-' + i, role: 'user', status: 'completed',
        contentText: '過去の確認事項 ' + (i + 1) + '\n日程はあとで確認します。', createdAt: start + i });
    }
    const markerText = '合成データの週次結果';
    const tail = Array.from({ length: 18 }, (_, i) => '図のあとの説明 ' + (i + 1)).join('\n\n');
    const messageId = 'drawer-live-chart-answer';
    app.ctx.db.createMessage({ userId, chatId, id: messageId, role: 'assistant', status: 'streaming',
      contentText: markerText + '\n\n' + tail, createdAt: start + 12 });
    app.ctx.db.createMessage({ userId, chatId: otherChatId, id: 'other-chart', role: 'assistant', status: 'streaming',
      contentText: '別の会話で生成中', createdAt: start });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(app.baseUrl + '/?chatId=' + chatId);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    const rail = page.locator('.messages-scroll');
    const pane = page.locator('main.main-pane');
    const drawer = page.locator('#main-sidebar');
    const open = page.getByRole('button', { name: 'メニューを開く', exact: true });
    const close = drawer.getByRole('button', { name: 'サイドバーを閉じる', exact: true });
    const marker = page.getByText(markerText, { exact: true });
    const arrow = pane.locator('.composer-jump-latest');
    const chart = pane.locator('figure.rich-chart svg[data-message-gesture-owner="chart"]');
    const tailDistance = () => rail.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop);
    const scrollTop = () => rail.evaluate(node => node.scrollTop);
    const markerY = () => marker.evaluate(node => node.getBoundingClientRect().top);
    await expect(marker).toBeAttached();
    await expect.poll(tailDistance).toBeLessThan(4);
    await marker.evaluate(node => {
      const scroller = node.closest('.messages-scroll')!;
      const dock = document.querySelector('.composer-dock')!;
      scroller.scrollTop += node.getBoundingClientRect().top - dock.getBoundingClientRect().top + 160;
    });
    await expect.poll(tailDistance).toBeGreaterThan(128);
    await expect(arrow).toHaveAttribute('data-jump-placement', 'center');
    const beforeOpening = await scrollTop();
    await open.tap();
    await expect(drawer).toHaveClass(/\bopen\b/);
    await expect(pane).toHaveAttribute('inert', '');
    await expect(close).toBeFocused();
    expect(Math.abs(await scrollTop() - beforeOpening)).toBeLessThanOrEqual(1);

    const contentText = markerText + '\n\n' + '<ui><ui:chart chartType="bar" title="週次の合成比較" ' +
      'categories={["月","火","水"]} series={[{"key":"sample","label":"件数","data":[12,31,18]}]} /></ui>' + '\n\n' + tail;
    const otherMessage = app.ctx.db.updateMessage(userId, 'other-chart', {
      contentText: contentText.replace('週次の合成比較', '別の会話のグラフ'), status: 'completed',
    });
    app.ctx.hub.emitDurable({ userId, chatId: otherChatId, type: 'message.updated', payload: { message: otherMessage } });
    const message = app.ctx.db.updateMessage(userId, messageId, { contentText, status: 'completed' });
    app.ctx.hub.emitDurable({ userId, chatId, type: 'message.updated', payload: { message } });
    await expect(chart).toBeAttached();
    await expect(pane).toHaveAttribute('inert', '');
    // Set up the fixture with the incoming plot in the arrow's low band. This
    // is not a user scroll: WebKit can choose a different anchor while the
    // streaming answer is replaced, even with identical synthetic content.
    await chart.evaluate(async plot => {
      // Wait for the content change's layout and scroll anchoring first.
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      const scroller = plot.closest('.messages-scroll')!;
      const dock = document.querySelector('.composer-dock')!;
      scroller.scrollTop += plot.getBoundingClientRect().top - dock.getBoundingClientRect().top + 104;
    });
    await expect.poll(() => chart.evaluate(plot =>
      document.querySelector('.composer-dock')!.getBoundingClientRect().top - plot.getBoundingClientRect().top,
    )).toBeCloseTo(104, 0);
    await expect(arrow).toHaveAttribute('data-jump-placement', 'center');
    // From this point on, the real close and tap must not jump the reader.
    const readingPosition = await scrollTop();
    const readingY = await markerY();
    await close.tap();
    await expect(drawer).not.toHaveClass(/\bopen\b/);
    await expect(pane).not.toHaveAttribute('inert', '');
    await expect(open).toBeFocused();
    await expect(chart).toHaveCount(1);
    await expect(chart).toHaveAttribute('aria-label', '週次の合成比較');
    expect(new URL(page.url()).searchParams.get('chatId')).toBe(chatId);
    expect(Math.abs(await scrollTop() - readingPosition)).toBeLessThanOrEqual(1);
    expect(Math.abs(await markerY() - readingY)).toBeLessThanOrEqual(1);

    const hit = await pane.evaluate(node => {
      const chart = node.querySelector<SVGSVGElement>('figure.rich-chart svg[data-message-gesture-owner="chart"]')!;
      const dock = node.querySelector<HTMLElement>('.composer-dock')!.getBoundingClientRect();
      const button = node.querySelector<HTMLButtonElement>('.composer-jump-latest')!;
      const plot = chart.getBoundingClientRect();
      const arrow = button.getBoundingClientRect();
      const x = dock.left + dock.width / 2;
      const y = dock.top - 23;
      const target = document.elementFromPoint(x, y);
      const signedGap = Math.max(plot.left - arrow.right, arrow.left - plot.right,
        plot.top - arrow.bottom, arrow.top - plot.bottom);
      return {
        point: { x, y }, plot: plot.toJSON(), arrow: arrow.toJSON(),
        signedGap, placement: button.dataset.jumpPlacement, visibility: getComputedStyle(button).visibility,
        hitChart: Boolean(target?.closest('svg[data-message-gesture-owner="chart"]')),
        hitArrow: Boolean(target?.closest('.composer-jump-latest')),
      };
    });
    await info.attach('chart hit on drawer close', { body: JSON.stringify(hit, null, 2), contentType: 'application/json' });
    expect(hit.point.y).toBeGreaterThan(hit.plot.top);
    expect(hit.point.y).toBeLessThan(hit.plot.bottom);
    expect(hit.hitChart, JSON.stringify(hit)).toBe(true);
    expect(hit.hitArrow).toBe(false);
    if (hit.visibility === 'visible') expect(hit.signedGap).toBeGreaterThanOrEqual(0);

    const tap = await chart.locator('[data-chart-order="1"]').evaluate(mark => {
      const bar = mark.getBoundingClientRect();
      const viewport = mark.closest('.messages-scroll')!.getBoundingClientRect();
      // The reading rail underlaps the dock on iPhone; the dock is on top.
      const dock = document.querySelector('.composer-dock')!.getBoundingClientRect();
      const bottom = Math.min(bar.bottom, viewport.bottom, dock.top);
      const x = (bar.left + bar.right) / 2;
      const y = (bar.top + bottom) / 2;
      return { x, y, visibleHeight: bottom - bar.top,
        hitsChart: Boolean(document.elementFromPoint(x, y)?.closest('svg[data-message-gesture-owner="chart"]')) };
    });
    expect(tap.visibleHeight, JSON.stringify(tap)).toBeGreaterThan(2);
    expect(tap.hitsChart).toBe(true);
    await page.touchscreen.tap(tap.x, tap.y);
    const readout = pane.locator('.rich-chart-readout');
    await expect(readout).toHaveAttribute('data-inspecting', 'true');
    await expect(readout).toContainText('31');
    expect(Math.abs(await scrollTop() - readingPosition)).toBeLessThanOrEqual(1);
    await expect.poll(tailDistance).toBeGreaterThan(128);
  } finally {
    await app.cleanup();
  }
});
