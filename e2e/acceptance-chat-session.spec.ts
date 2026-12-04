import { expect, test, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

async function openChat(page: Page, baseUrl: string, chatId: string) {
  await page.goto(new URL('/?chatId=' + chatId, baseUrl).href);
  const login = page.getByRole('button', { name: 'ログイン', exact: true });
  const composer = page.locator('.composer-inner textarea');
  await expect(login.or(composer)).toBeVisible();
  if (await login.isVisible()) {
    await page.getByLabel('ユーザー名').fill('acceptance_session');
    await page.getByLabel('パスワード').fill('password123');
    await login.click();
  }
  await expect(composer).toBeVisible();
  await expect(page).toHaveURL(new RegExp('chatId=' + chatId));
}

async function send(page: Page, input: string) {
  await page.bringToFront();
  await page.locator('.composer-inner textarea').fill(input);
  await page.getByRole('button', { name: '送信', exact: true }).click();
}

function waitForPost(page: Page, suffix: RegExp) {
  return page.waitForResponse((response) =>
    response.request().method() === 'POST' && suffix.test(new URL(response.url()).pathname),
  );
}

for (const order of ['approve-first', 'cancel-first'] as const) {
  test(`[C04] two tabs converge after ${order}, stale competing rejection and reconnect`, async ({ page, context }) => {
    const server = await createTestServer({ installDocRuntime: 'off' });
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    try {
      const { client, userId } = await registerAndSeedAgy(server, 'acceptance_session', 'user:acceptance-session@gmail.com');
      const { data: { chat } } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'C04' });
      await openChat(page, server.baseUrl, chat.id);
      const tabB = await context.newPage();
      await openChat(tabB, server.baseUrl, chat.id);

      await send(page, 'Approval race [PERMISSION]');
      const card = (tab: Page) => tab.getByRole('region', { name: 'ツール実行の承認待ち' });
      await expect(card(page)).toBeVisible();
      await expect(card(tabB)).toBeVisible();
      let intercepted!: () => void;
      const bClicked = new Promise<void>((resolve) => { intercepted = resolve; });
      const permissionEndpoint = /\/permissions\/[^/]+$/;
      await tabB.route(permissionEndpoint, async (route) => {
        if (route.request().method() !== 'POST') {
          await route.continue();
          return;
        }
        intercepted();
        await held;
        await route.continue();
      });

      const bResponse = waitForPost(tabB, permissionEndpoint);
      await tabB.bringToFront();
      await card(tabB).getByRole('button', { name: '拒否', exact: true }).click();
      await bClicked;
      await page.bringToFront();
      if (order === 'approve-first') {
        const accepted = waitForPost(page, permissionEndpoint);
        await card(page).getByRole('button', { name: '今回のみ許可', exact: true }).click();
        expect((await accepted).ok()).toBe(true);
      } else {
        const tactileStop = page.locator('input[switch][aria-label="生成・キューを停止"]');
        if (await tactileStop.isVisible()) {
          await tactileStop.click();
        } else {
          await page.getByRole('button', { name: '生成・キューを停止' }).click();
        }
      }

      // Wait for the authoritative settled state before delivering the older B request.
      await expect(card(page)).toHaveCount(0);
      release();
      expect((await bResponse).status()).toBe(409);
      await expect(card(tabB)).toHaveCount(0);

      const expectedStatus = order === 'approve-first' ? 'completed' : 'cancelled';
      const persisted = () => server.ctx.db.listMessages(userId, chat.id).filter((m) => m.role === 'assistant');
      await expect.poll(() => persisted().map((m) => m.status)).toEqual([expectedStatus]);
      const artifact = () => server.ctx.db.findArtifactByRelPath(userId, chat.id, 'created-by-tool.md');
      if (order === 'approve-first') {
        await expect.poll(() => Boolean(artifact())).toBe(true);
      } else {
        expect(artifact()).toBeFalsy();
      }
      await tabB.reload();
      await expect(tabB.getByText('Approval race [PERMISSION]', { exact: true })).toBeVisible();
      await expect(card(tabB)).toHaveCount(0);
      expect(persisted().map((m) => m.status)).toEqual([expectedStatus]);
      await tabB.close();
    } finally {
      release();
      await server.cleanup();
    }
  });
}

const permissionCard = (page: Page) => page.getByRole('region', { name: 'ツール実行の承認待ち' });
const permissionEndpoint = /\/permissions\/[^/]+$/;

test('[C04] legacy pending permission metadata cannot create a ChatUI-only always-allow choice', async ({ page, context }) => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client, userId } = await registerAndSeedAgy(server, 'acceptance_session', 'user:acceptance-session@gmail.com');
    const { data: { chat } } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Native options only' });
    await openChat(page, server.baseUrl, chat.id);
    await send(page, 'Wait for an ACP decision [PERMISSION]');
    await expect(permissionCard(page)).toBeVisible();

    const previousClient = await context.newPage();
    try {
      const legacyRule = 'legacy-mcp:safe-fetch';
      const legacyPermission = (permission: Record<string, unknown>) => ({ ...permission, alwaysAllowRule: legacyRule });
      const applyLegacyEvent = (event: { type: string; payload?: { permission?: Record<string, unknown> } }) => {
        if (event.type !== 'permission.requested' || !event.payload?.permission) return event;
        return { ...event, payload: { ...event.payload, permission: legacyPermission(event.payload.permission) } };
      };
      // Simulate pending JSON persisted/emitted by an old ChatUI while preserving
      // the ACP options and real server effect for the actor's response.
      await previousClient.routeWebSocket((url) => url.pathname === '/api/ws', (socket) => {
        const upstream = socket.connectToServer();
        upstream.onMessage((wire) => {
          const frame = JSON.parse(String(wire));
          if (frame.kind === 'event') frame.event = applyLegacyEvent(frame.event);
          if (frame.kind === 'hello') frame.events = frame.events.map(applyLegacyEvent);
          socket.send(JSON.stringify(frame));
        });
      });
      await previousClient.route((url) => url.pathname === `/api/chats/${chat.id}`, async (route) => {
        if (route.request().method() !== 'GET') return route.continue();
        const response = await route.fetch();
        const detail = await response.json();
        detail.pendingPermissions = detail.pendingPermissions?.map(legacyPermission);
        await route.fulfill({ response, json: detail });
      });
      const loadedLegacy = previousClient.waitForResponse((response) => response.request().method() === 'GET' &&
        new URL(response.url()).pathname === `/api/chats/${chat.id}`);
      await openChat(previousClient, server.baseUrl, chat.id);
      expect((await (await loadedLegacy).json()).pendingPermissions).toEqual([
        expect.objectContaining({ alwaysAllowRule: legacyRule }),
      ]);
      const card = permissionCard(previousClient);
      await expect(card.getByRole('button')).toHaveText(['今回のみ許可', '拒否', 'キャンセル']);
      await expect(card).not.toContainText(legacyRule);
      const accepted = waitForPost(previousClient, permissionEndpoint);
      await card.getByRole('button', { name: '今回のみ許可', exact: true }).click();
      const response = await accepted;
      expect(response.ok()).toBe(true);
      expect(response.request().postDataJSON()).toEqual({ optionId: 'allow_once', clientId: expect.any(String) });
      await expect(permissionCard(page)).toHaveCount(0);
      await expect.poll(() => Boolean(server.ctx.db.findArtifactByRelPath(userId, chat.id, 'created-by-tool.md'))).toBe(true);
    } finally {
      await previousClient.close();
    }
  } finally {
    await server.cleanup();
  }
});

test('[C04] ACP-provided continuous permission and native cancellation forward only their own actions', async ({ page }) => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client, userId } = await registerAndSeedAgy(server, 'acceptance_session', 'user:acceptance-session@gmail.com');
    const { data: { chat } } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'ACP-owned permission' });
    await openChat(page, server.baseUrl, chat.id);
    const card = permissionCard(page);
    await send(page, 'Choose an option from ACP [NATIVE_ALWAYS] [MCP_PERMISSION]');
    await expect(card.getByRole('button')).toHaveText(['今回のみ許可', 'ACP が提示した継続許可', '拒否', 'キャンセル']);

    const accepted = waitForPost(page, permissionEndpoint);
    await card.getByRole('button', { name: 'ACP が提示した継続許可', exact: true }).click();
    const response = await accepted;
    expect(response.ok()).toBe(true);
    expect(response.request().postDataJSON()).toEqual({ optionId: 'allow_native_persist', clientId: expect.any(String) });
    expect((await response.json()).permission.selectedOptionId).toBe('allow_native_persist');
    await expect(page.locator('.assistant-markdown').getByText('MCP許可応答: optionId=allow_native_persist', { exact: true })).toBeVisible();
    await expect.poll(() => server.ctx.db.listMessages(userId, chat.id).filter((m) => m.role === 'assistant').at(-1)?.status).toBe('completed');

    await send(page, 'Cancel the pending native request [MCP_PERMISSION]');
    await expect(card.getByRole('button')).toHaveText(['今回のみ許可', '拒否', 'キャンセル']);
    const cancelled = waitForPost(page, permissionEndpoint);
    await card.getByRole('button', { name: 'キャンセル', exact: true }).click();
    const cancelResponse = await cancelled;
    expect(cancelResponse.ok()).toBe(true);
    expect(cancelResponse.request().postDataJSON()).toEqual({ cancel: true, clientId: expect.any(String) });
    expect((await cancelResponse.json()).permission.status).toBe('cancelled');
    await expect(card).toHaveCount(0);
    await expect(page.locator('.assistant-markdown').getByText('MCP許可キャンセル: cancelled', { exact: true })).toBeVisible();
  } finally {
    await server.cleanup();
  }
});

test('[C05] failed restore retains history and old reset cannot replace another tab’s recovery', async ({ page, context }) => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client, userId } = await registerAndSeedAgy(server, 'acceptance_session', 'user:acceptance-session@gmail.com');
    await client.connectWs();
    try {
      const { data: { chat } } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'C05' });
      await client.request('POST', '/api/chats/' + chat.id + '/messages', { text: 'History before restore' });
      await client.waitForFrame((frame) => frame.kind === 'event' && (frame.event as { type: string }).type === 'run.finished');
      const sessionId = server.ctx.db.getChat(userId, chat.id)?.acpSessionId;
      expect(sessionId).toBeTruthy();
      await server.ctx.acp.stopChatWorker(userId, chat.id);
      // Fault setup: this opaque session reference intentionally fails the fixture ACP load.
      const unavailable = 'acceptance-session-unavailable';
      server.ctx.db.updateChat(userId, chat.id, { acpSessionId: unavailable });
      await openChat(page, server.baseUrl, chat.id);
      const restore = page.getByRole('button', { name: '復元を再試行' });
      await expect(restore).toBeVisible();
      const failed = waitForPost(page, /\/session\/retry$/);
      await restore.click();
      expect((await failed).status()).toBe(502);
      await expect(page.getByText('History before restore', { exact: true })).toBeVisible();
      expect(server.ctx.db.getChat(userId, chat.id)?.acpSessionId).toBe(unavailable);

      // Make the saved ACP session available again; another real UI tab opens it.
      server.ctx.db.updateChat(userId, chat.id, { acpSessionId: sessionId! });
      const tabB = await context.newPage();
      await openChat(tabB, server.baseUrl, chat.id);
      await expect(tabB.getByText('History before restore', { exact: true })).toBeVisible();
      await page.bringToFront();
      const reset = waitForPost(page, /\/session\/reset$/);
      await page.getByRole('button', { name: '新しい会話に切り替え' }).click();
      expect((await reset).status()).toBe(409);
      await expect(page.getByText('History before restore', { exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: '復元を再試行' })).toHaveCount(0);
      expect(server.ctx.db.getChat(userId, chat.id)?.acpSessionId).toBe(sessionId);
      await send(tabB, 'Follow-up after safe restore');
      await expect.poll(() => server.ctx.db.listMessages(userId, chat.id).filter((m) =>
        m.role === 'assistant' && m.status === 'completed',
      ).length).toBe(2);
      expect(server.ctx.db.getChat(userId, chat.id)?.acpSessionId).toBe(sessionId);
      await tabB.close();
    } finally {
      client.closeWs();
    }
  } finally {
    await server.cleanup();
  }
});
