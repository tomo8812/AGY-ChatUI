import { expect, test, type WebSocketRoute } from '@playwright/test';
import { FIXTURE_IDS, installMockApi } from './fixtures/mockApi';

test('header context usage shows live percentage and exact token counts without extra text', async ({ page }, info) => {
  await installMockApi(page);
  const chatId = FIXTURE_IDS.chatId;
  await page.route((url) => url.pathname === `/api/chats/${chatId}`, (route) => route.fulfill({
    json: {
      chat: {
        id: chatId,
        userId: 'user_1',
        title: 'コンテンツ専用ズーム',
        projectId: FIXTURE_IDS.projectId,
        workspaceDir: '/tmp/ws_1',
        acpSessionId: 'sess_1',
        modelId: 'gemini-2.5-pro',
        effortValue: null,
        projectContextVersion: 2,
        contextUsed: 18_500,
        contextSize: 200_000,
        createdAt: 0,
        updatedAt: 0,
        lastMessageAt: 0,
      },
      messages: [],
      artifacts: [],
      pendingPermissions: [],
      pendingElicitations: [],
      activeRun: null,
      sessionOptions: null,
    },
  }));
  let socket: WebSocketRoute | undefined;
  let sequence = 0;
  await page.routeWebSocket('**/api/ws*', (route) => {
    socket = route;
    route.send(JSON.stringify({
      kind: 'hello',
      userId: 'user_1',
      clientId: 'context-usage-test',
      latestSeq: 0,
      latestUserSeq: 0,
      resyncRequired: false,
      events: [],
    }));
  });
  const updateUsage = (payload: Record<string, unknown>, forChat = chatId) => {
    if (!socket) throw new Error('The mock WebSocket is not connected.');
    socket.send(JSON.stringify({
      kind: 'ephemeral',
      event: {
        eventId: `usage-${++sequence}`,
        userId: 'user_1',
        type: 'chat.context_usage',
        chatId: forChat,
        runId: null,
        payload,
        createdAt: Date.now(),
      },
    }));
  };
  await page.goto('/');

  const header = page.locator('.header-bar');
  const right = header.locator('.header-right');
  const meter = right.getByRole('button', { name: /^コンテキスト利用量/ });
  const details = page.getByRole('dialog', { name: 'コンテキスト利用量' });
  await expect(meter).toHaveText('—');
  await expect(header).not.toContainText('Antigravity');
  await meter.click();
  await expect(details).toHaveText('— / — トークン');
  await page.keyboard.press('Escape');
  await expect(details).toBeHidden();
  await expect(meter).toBeFocused();
  await expect.poll(() => Boolean(socket)).toBe(true);

  if (info.project.name === 'iphone-webkit') {
    await header.getByRole('button', { name: 'メニューを開く' }).click();
  }
  await page.locator('.sidebar .chat-item', { hasText: 'コンテンツ専用ズーム' }).click();
  await expect(meter).toHaveText('9.3%');
  await expect(page.locator('.composer-dock').getByRole('button', { name: /^コンテキスト利用量/ })).toHaveCount(0);

  await meter.click();
  await expect(details).toHaveText('18,500 / 200,000 トークン');
  updateUsage({ used: 187_000, size: 200_000 });
  await expect(meter).toHaveText('94%');
  await expect(details).toHaveText('187,000 / 200,000 トークン');
  await expect(meter.locator('.context-ring-fill')).toHaveAttribute('stroke-dashoffset', '6.5');

  updateUsage({ used: 12_000, size: 200_000 }, 'chat_secondary_02');
  updateUsage({ size: 200_000 });
  // Wait for socket delivery to render an earlier message before measuring again.
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(meter).toHaveText('94%');
  await expect(details).toHaveText('187,000 / 200,000 トークン');
  updateUsage({ used: 187_000, size: 0 });
  await expect(meter).toHaveText('—');
  await expect(details).toHaveText('— / — トークン');
  // Gemini's next real zero is distinct from both "unmeasured" and missing used.
  updateUsage({ used: 0, size: 200_000 });
  await expect(meter).toHaveText('0%');
  await expect(details).toHaveText('0 / 200,000 トークン');
  await expect(meter.locator('.context-ring-fill')).toHaveAttribute('stroke-opacity', '0');
  updateUsage({ used: 200_000, size: 200_000 });
  await expect(meter).toHaveText('100%');
  await expect(details).toHaveText('200,000 / 200,000 トークン');

  const widths = info.project.name === 'iphone-webkit' ? [375, 390, 430] : [1280];
  for (const width of widths) {
    await page.setViewportSize({ width, height: 812 });
    const ring = await meter.boundingBox();
    const panel = await details.boundingBox();
    expect(ring?.width).toBe(info.project.name === 'iphone-webkit' ? 44 : 40);
    expect(panel!.x).toBeGreaterThanOrEqual(0);
    expect(panel!.x + panel!.width).toBeLessThanOrEqual(width);
    expect(panel!.y).toBeGreaterThan(ring!.y + ring!.height);
  }

  await page.locator('.content-stage').click({ position: { x: 4, y: 4 } });
  await expect(details).toBeHidden();
  await meter.click();
  await header.getByRole('button', { name: '新しいチャット' }).click();
  await expect(meter).toHaveText('—');
  await expect(details).toBeHidden();
});
