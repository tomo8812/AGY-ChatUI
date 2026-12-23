import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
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
          await page.getByRole('button', { name: /^(生成を停止|待機を取り消す)$/ }).click();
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
      await expect(card.getByRole('button')).toHaveText(['今回のみ許可', '拒否']);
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

test('[C04] native permission choices retain supplied IDs and there is no ChatUI cancel choice', async ({ page }) => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client, userId } = await registerAndSeedAgy(server, 'acceptance_session', 'user:acceptance-session@gmail.com');
    const { data: { chat } } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'ACP-owned permission' });
    await openChat(page, server.baseUrl, chat.id);
    const card = permissionCard(page);
    await send(page, 'Choose an option from ACP [NATIVE_ALWAYS] [MCP_PERMISSION]');
    await expect(card.getByRole('button')).toHaveText(['今回のみ許可', '拒否', '継続許可']);

    const accepted = waitForPost(page, permissionEndpoint);
    await card.getByRole('button', { name: '継続許可', exact: true }).click();
    const response = await accepted;
    expect(response.ok()).toBe(true);
    expect(response.request().postDataJSON()).toEqual({ optionId: 'allow_native_persist', clientId: expect.any(String) });
    expect((await response.json()).permission.selectedOptionId).toBe('allow_native_persist');
    await expect(page.locator('.assistant-markdown').getByText('MCP許可応答: optionId=allow_native_persist', { exact: true })).toBeVisible();
    await expect.poll(() => server.ctx.db.listMessages(userId, chat.id).filter((m) => m.role === 'assistant').at(-1)?.status).toBe('completed');

    await send(page, 'Reject the pending native request [MCP_PERMISSION]');
    await expect(card.getByRole('button')).toHaveText(['今回のみ許可', '拒否']);
    const rejected = waitForPost(page, permissionEndpoint);
    await card.getByRole('button', { name: '拒否', exact: true }).click();
    const rejectedResponse = await rejected;
    expect(rejectedResponse.ok()).toBe(true);
    expect(rejectedResponse.request().postDataJSON()).toEqual({ optionId: 'reject_once', clientId: expect.any(String) });
    expect((await rejectedResponse.json()).permission.selectedOptionId).toBe('reject_once');
    await expect(card).toHaveCount(0);
    await expect(page.locator('.assistant-markdown').getByText('MCP許可応答: optionId=reject_once', { exact: true })).toBeVisible();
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

test('compact approval keeps the one-time and persistent choices distinct and forwards only the tapped option', async ({ page, hasTouch }, info) => {
  test.skip(!hasTouch, 'Checks compact touch geometry.');
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    await page.setViewportSize({ width: 375, height: 812 });
    const { client, userId } = await registerAndSeedAgy(server, 'acceptance_session', 'user:approval-layout@example.test');
    const { data: { chat } } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'ツール許可の表示' });
    await openChat(page, server.baseUrl, chat.id);
    const posts: unknown[] = [];
    page.on('request', req => {
      if (req.method() === 'POST' && permissionEndpoint.test(new URL(req.url()).pathname)) posts.push(req.postDataJSON());
    });
    await send(page, '許可の選択肢を確認 [NATIVE_ALWAYS] [MCP_PERMISSION]');
    const card = permissionCard(page);
    const buttons = card.getByRole('button');
    await expect(buttons).toHaveText(['今回のみ許可', '拒否', '継続許可']);
    const geometry = await buttons.evaluateAll(nodes => nodes.map(node => {
      const r = node.getBoundingClientRect();
      return { label: node.textContent, w: r.width, h: r.height, left: r.left, right: r.right,
        primary: node.classList.contains('btn-primary'), hit: node.contains(document.elementFromPoint(r.left + 5, r.top + 5)) };
    }));
    console.log('PERMISSION_TOUCH', JSON.stringify(geometry));
    if (process.env.AGY_UX_VARIANT !== 'baseline') {
      expect(geometry.every(r => r.w >= 44 && r.h >= 44 && r.left >= 0 && r.right <= 375)).toBe(true);
      expect(geometry.map(r => r.primary)).toEqual([true, false, false]);
    }
    await card.screenshot({ path: info.outputPath('approval-card.png'), animations: 'disabled' });
    expect(posts).toEqual([]);
    const once = card.getByRole('button', { name: '今回のみ許可', exact: true });
    const receipt = waitForPost(page, permissionEndpoint);
    await once.tap({ position: { x: 7, y: 9 } });
    expect((await receipt).status()).toBe(200);
    expect(posts).toEqual([{ optionId: 'allow_once', clientId: expect.any(String) }]);
    await expect(card).toHaveCount(0);
    await expect.poll(() => server.ctx.db.listMessages(userId, chat.id).filter(m => m.role === 'assistant').at(-1)?.status).toBe('completed');
  } finally { await server.cleanup(); }
});

for (const missingReceipt of ['connection reset', 'gateway timeout'] as const) {
  test(`a lost approval receipt is not shown as a failed send and eventual sync settles without resending (${missingReceipt})`, async ({ page }) => {
    const server = await createTestServer({ installDocRuntime: 'off' });
    try {
      const { client, userId } = await registerAndSeedAgy(server, 'acceptance_session', 'user:approval-receipt@example.test');
      const { data: { chat } } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '許可結果の通信確認' });
      let hold = false;
      const replay: (() => void)[] = [];
      await page.routeWebSocket(url => url.pathname === '/api/ws', socket => {
        const upstream = socket.connectToServer();
        upstream.onMessage(frame => {
          if (hold) replay.push(() => socket.send(frame));
          else socket.send(frame);
        });
      });
      await openChat(page, server.baseUrl, chat.id);
      await send(page, '承認結果の到着を待つ [MCP_PERMISSION]');
      const card = permissionCard(page);
      await expect(card).toBeVisible();
      const once = card.getByRole('button', { name: '今回のみ許可', exact: true });
      let posted = 0;
      let id = '';
      let responseStatus = 0;
      let denyWithKnownResponse = true;
      await page.route(permissionEndpoint, async route => {
        if (route.request().method() !== 'POST') return route.continue();
        posted++;
        if (denyWithKnownResponse) {
          return route.fulfill({ status: 409, json: { error: 'CHOICE_REJECTED_FOR_TEST', message: 'この選択肢は受け付けられませんでした。' } });
        }
        id = new URL(route.request().url()).pathname.split('/').at(-1)!;
        const reply = await route.fetch({ maxRetries: 0 });
        responseStatus = reply.status();
        if (missingReceipt === 'gateway timeout') {
          await route.fulfill({ status: 504, contentType: 'text/html', body: '<h1>Gateway Timeout</h1>' });
        } else {
          await route.abort('connectionreset');
        }
      });
      await once.click();
      await expect(card.getByRole('alert')).toHaveText('この選択肢は受け付けられませんでした。');
      expect(posted).toBe(1);
      denyWithKnownResponse = false;
      hold = true;
      await once.click();
      await expect(card.getByRole('alert')).toHaveText('処理結果を確認できません。接続と画面の状態を確認してください。');
      expect(responseStatus).toBe(200);
      expect(server.ctx.db.getPermission(userId, id)?.selectedOptionId).toBe('allow_once');
      await expect.poll(() => replay.length).toBeGreaterThan(0);
      hold = false;
      replay.splice(0).forEach(deliver => deliver());
      await expect(card).toHaveCount(0);
      await expect.poll(() => server.ctx.db.listMessages(userId, chat.id).filter(m => m.role === 'assistant').at(-1)?.status).toBe('completed');
      expect(posted).toBe(2);
    } finally { await server.cleanup(); }
  });

  test(`a lost answer receipt neither mislabels the agent form submission nor resends it (${missingReceipt})`, async ({ page }) => {
    const server = await createTestServer({ installDocRuntime: 'off' });
    try {
      const { client, userId } = await registerAndSeedAgy(server, 'acceptance_session', 'user:question-receipt@example.test');
      const { data: { chat } } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '質問への回答と通信' });
      let hold = false;
      const replay: (() => void)[] = [];
      await page.routeWebSocket(url => url.pathname === '/api/ws', socket => {
        const upstream = socket.connectToServer();
        upstream.onMessage(frame => {
          if (hold) replay.push(() => socket.send(frame));
          else socket.send(frame);
        });
      });
      await openChat(page, server.baseUrl, chat.id);
      await send(page, 'プロジェクトの確認 [ELICITATION_FORM]');
      const card = page.getByRole('region', { name: 'エージェントからの質問' });
      await expect(card).toContainText('初期設定を選択してください');
      await card.getByText('React', { exact: true }).click();
      const submit = card.getByRole('button', { name: '回答を送信', exact: true });
      const endpoint = /\/api\/chats\/[^/]+\/elicitations\/[^/?]+$/;
      let posted = 0;
      let id = '';
      let responseStatus = 0;
      await page.route(endpoint, async route => {
        if (route.request().method() !== 'POST') return route.continue();
        posted++;
        if (posted === 1) return route.fulfill({ status: 400, json: { error: 'INVALID_INPUT', message: '入力値が不正です。' } });
        id = new URL(route.request().url()).pathname.split('/').at(-1)!;
        const reply = await route.fetch({ maxRetries: 0 });
        responseStatus = reply.status();
        if (missingReceipt === 'gateway timeout') {
          await route.fulfill({ status: 504, contentType: 'text/html', body: '<h1>Gateway Timeout</h1>' });
        } else {
          await route.abort('connectionreset');
        }
      });
      await submit.click();
      await expect(card.getByRole('alert')).toHaveText('入力値が不正です。');
      hold = true;
      await submit.click();
      await expect(card.getByRole('alert')).toHaveText('処理結果を確認できません。接続と画面の状態を確認してください。');
      expect(responseStatus).toBe(200);
      expect(server.ctx.db.getElicitation(userId, id)?.selectedAction).toBe('accept');
      expect(server.ctx.db.getElicitation(userId, id)?.responseContent?.framework).toBe('react');
      await expect.poll(() => replay.length).toBeGreaterThan(0);
      hold = false;
      replay.splice(0).forEach(deliver => deliver());
      await expect(card).toHaveCount(0);
      await expect(page.getByText(/Elicitation結果: action=accept/)).toBeVisible();
      expect(posted).toBe(2);
    } finally { await server.cleanup(); }
  });

}

test('[C04] native permission withdrawal clears both tabs without selecting an option or stopping the turn', async ({ page, context }) => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client, userId } = await registerAndSeedAgy(server, 'acceptance_session', 'user:withdrawal@example.test');
    const { data: { chat } } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'AGYからの承認取り下げ' });
    const workspace = server.ctx.db.getChat(userId, chat.id)!.workspaceDir;
    const marker = (name: string) => writeFile(join(workspace, name), '');
    await openChat(page, server.baseUrl, chat.id);
    const second = await context.newPage();
    await openChat(second, server.baseUrl, chat.id);
    let posts = 0;
    for (const tab of [page, second]) tab.on('request', req => {
      if (req.method() === 'POST' && permissionEndpoint.test(new URL(req.url()).pathname)) posts++;
    });
    await send(page, '承認の取り下げを確認 [NATIVE_PERMISSION_WITHDRAWAL]');
    const a = (tab: Page) => permissionCard(tab).filter({ hasText: '許可 A' });
    const b = (tab: Page) => permissionCard(tab).filter({ hasText: '許可 B' });
    for (const tab of [page, second]) {
      await expect(a(tab)).toBeVisible();
      await expect(b(tab)).toBeVisible();
    }
    const pending = server.ctx.db.listPendingPermissionsForChat(userId, chat.id);
    expect(pending).toHaveLength(2);
    const run = server.ctx.db.getActiveRunForChat(userId, chat.id)!;
    expect(run.status).toBe('awaiting_permission');
    await marker('.withdraw-permission-a');
    await expect.poll(() => server.ctx.db.getPermission(userId, pending.find(p => p.toolCall.title === '許可 A')!.id)?.status).toBe('cancelled');
    for (const tab of [page, second]) {
      await expect(a(tab)).toHaveCount(0, { timeout: 3000 });
      await expect(b(tab)).toBeVisible();
    }
    expect(server.ctx.db.getRun(userId, run.id)?.status).toBe('awaiting_permission');
    await marker('.withdraw-permission-b');
    for (const tab of [page, second]) await expect(b(tab)).toHaveCount(0);
    expect(server.ctx.db.getRun(userId, run.id)?.status).toBe('running');
    for (const request of pending) {
      const stored = server.ctx.db.getPermission(userId, request.id);
      expect(stored?.status).toBe('cancelled');
      expect(stored?.selectedOptionId).toBeNull();
    }
    await marker('.end-withdrawal-turn');
    for (const tab of [page, second]) {
      await expect(tab.getByText('取消結果: cancelled / cancelled', { exact: true })).toBeVisible();
    }
    expect(posts).toBe(0);
  } finally { await server.cleanup(); }
});

test('one user stop sends one native notification and allows the next prompt', async ({ page }) => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client, userId } = await registerAndSeedAgy(server, 'acceptance_session', 'user:stop@example.test');
    const { data: { chat } } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '生成停止と次の送信' });
    const workspace = server.ctx.db.getChat(userId, chat.id)!.workspaceDir;
    await openChat(page, server.baseUrl, chat.id);
    await send(page, '停止通知を検証 [ACCEPTANCE_COUNT_STOP] [SLEEP_MS:15000]');
    const stop = page.getByRole('button', { name: '生成を停止', exact: true });
    await expect(stop).toBeVisible();
    const active = server.ctx.db.getActiveRunForChat(userId, chat.id)!;
    const cancelled = waitForPost(page, /\/runs\/[^/]+\/cancel$/);
    await stop.click();
    expect((await cancelled).ok()).toBe(true);
    await expect.poll(() => server.ctx.db.getRun(userId, active.id)?.status).toBe('cancelled');
    await expect(stop).toHaveCount(0);
    const stopNotice = page.getByRole('status').filter({ hasText: '停止しました' });
    await expect(stopNotice).toBeVisible();
    await send(page, '停止後に続ける');
    await expect(page.locator('.assistant-markdown').filter({ hasText: '停止後に続ける' })).toBeVisible();
    await expect.poll(() => server.ctx.db.listMessages(userId, chat.id).filter(m => m.role === 'assistant').at(-1)?.status).toBe('completed');
    await expect(stopNotice).toHaveCount(0, { timeout: 3_000 });
    // The following prompt shares this native session, and follows the prior notifications on the wire.
    expect(await readFile(join(workspace, '.native-stop-notifications'), 'utf8')).toBe('cancel\n');
  } finally { await server.cleanup(); }
});

test('native question withdrawal clears both tabs and only resumes after the last pending question', async ({ page, context }) => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client, userId } = await registerAndSeedAgy(server, 'acceptance_session', 'user:withdraw-question@example.test');
    const { data: { chat } } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '質問の取り下げ' });
    const workspace = server.ctx.db.getChat(userId, chat.id)!.workspaceDir;
    await openChat(page, server.baseUrl, chat.id);
    const second = await context.newPage();
    await openChat(second, server.baseUrl, chat.id);
    let posts = 0;
    for (const tab of [page, second]) tab.on('request', req => {
      if (req.method() === 'POST' && /\/elicitations\//.test(new URL(req.url()).pathname)) posts++;
    });
    await send(page, 'AGYからの質問の取り下げ [NATIVE_QUESTION_WITHDRAWAL]');
    const question = (tab: Page, label: string) => tab.getByText('取り下げ試験の質問 ' + label, { exact: true });
    for (const tab of [page, second]) {
      await expect(question(tab, 'A')).toBeVisible();
      await expect(question(tab, 'B')).toBeVisible();
    }
    const pending = server.ctx.db.listPendingElicitationsForChat(userId, chat.id);
    expect(pending).toHaveLength(2);
    const run = server.ctx.db.getActiveRunForChat(userId, chat.id)!;
    expect(run.status).toBe('awaiting_permission');
    await writeFile(join(workspace, '.withdraw-question-a'), '');
    for (const tab of [page, second]) {
      await expect(question(tab, 'A')).toHaveCount(0);
      await expect(question(tab, 'B')).toBeVisible();
    }
    expect(server.ctx.db.getRun(userId, run.id)?.status).toBe('awaiting_permission');
    await writeFile(join(workspace, '.withdraw-question-b'), '');
    for (const tab of [page, second]) await expect(question(tab, 'B')).toHaveCount(0);
    for (const request of pending) {
      const stored = server.ctx.db.getElicitation(userId, request.id);
      expect(stored?.status).toBe('cancelled');
      expect(stored?.responseContent).toBeNull();
    }
    expect(server.ctx.db.getRun(userId, run.id)?.status).toBe('running');
    await writeFile(join(workspace, '.end-question-withdrawal-turn'), '');
    for (const tab of [page, second]) await expect(tab.getByText('質問の取消結果: cancel / cancel', { exact: true })).toBeVisible();
    expect(posts).toBe(0);
  } finally { await server.cleanup(); }
});

test('one user stop clears pending approval and question in both tabs before native turn ends', async ({ page, context }) => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client, userId } = await registerAndSeedAgy(server, 'acceptance_session', 'user:stop-interactions@example.test');
    const { data: { chat } } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '停止時の確認と質問' });
    await client.connectWs();
    try {
      const workspace = server.ctx.db.getChat(userId, chat.id)!.workspaceDir;
      await openChat(page, server.baseUrl, chat.id);
      const second = await context.newPage();
      await openChat(second, server.baseUrl, chat.id);
      await send(page, '生成全体を停止する試験 [ACCEPTANCE_STOP_INTERACTIONS]');
      const question = (tab: Page) => tab.getByText('停止試験の質問', { exact: true });
      for (const tab of [page, second]) {
        await expect(permissionCard(tab)).toBeVisible();
        await expect(question(tab)).toBeVisible();
      }
      const run = server.ctx.db.getActiveRunForChat(userId, chat.id)!;
      const permission = server.ctx.db.listPendingPermissionsForChat(userId, chat.id)[0];
      const elicitation = server.ctx.db.listPendingElicitationsForChat(userId, chat.id)[0];
      const received: Record<string, unknown>[] = [];
      const events = Promise.all(['permission.resolved', 'elicitation.resolved'].map(type =>
        client.waitForFrame(frame => {
          if (frame.kind !== 'event') return false;
          const event = frame.event as { type: string; runId: string; payload: Record<string, unknown> };
          if (event.type !== type || event.runId !== run.id) return false;
          received.push(event.payload);
          return true;
        })));
      // Consume an expected timeout if the baseline fails the UI assertion first.
      void events.catch(() => {});
      await page.getByRole('button', { name: '生成を停止', exact: true }).click();
      for (const tab of [page, second]) {
        await expect(permissionCard(tab)).toHaveCount(0, { timeout: 4_000 });
        await expect(question(tab)).toHaveCount(0, { timeout: 4_000 });
      }
      await events;
      expect(received).toHaveLength(2);
      expect(received.every(p => p.resumeRun === false)).toBe(true);
      expect(server.ctx.db.getRun(userId, run.id)?.status).toBe('awaiting_permission');
      expect(server.ctx.db.getPermission(userId, permission.id)).toMatchObject({ status: 'cancelled', selectedOptionId: null });
      expect(server.ctx.db.getElicitation(userId, elicitation.id)).toMatchObject({ status: 'cancelled', selectedAction: 'cancel', responseContent: null });
      await writeFile(join(workspace, '.start-late-stop-interactions'), '');
      await expect.poll(async () =>
        await readFile(join(workspace, '.late-stop-interactions-result'), 'utf8').catch(() => null),
        { timeout: 5_000 }
      ).toBe('cancelled/cancel');
      expect(server.ctx.db.listPendingPermissionsForChat(userId, chat.id)).toHaveLength(0);
      expect(server.ctx.db.listPendingElicitationsForChat(userId, chat.id)).toHaveLength(0);
      for (const tab of [page, second]) {
        await expect(tab.getByText('停止後の承認', { exact: true })).toHaveCount(0);
        await expect(tab.getByText('停止後の質問', { exact: true })).toHaveCount(0);
      }
      await writeFile(join(workspace, '.end-stop-interactions'), '');
      await expect.poll(() => server.ctx.db.getRun(userId, run.id)?.status).toBe('cancelled');
      for (const tab of [page, second]) {
        await expect(tab.getByRole('button', { name: '生成を停止', exact: true })).toHaveCount(0);
      }
      await send(page, '次の通常の承認 [MCP_PERMISSION]');
      for (const tab of [page, second]) await expect(permissionCard(tab)).toBeVisible();
      const denied = waitForPost(page, permissionEndpoint);
      await permissionCard(page).getByRole('button', { name: '拒否', exact: true }).click();
      expect((await denied).ok()).toBe(true);
      for (const tab of [page, second]) await expect(permissionCard(tab)).toHaveCount(0);
    } finally { client.closeWs(); }
  } finally { await server.cleanup(); }
});

test('approval follows light and dark themes without changing its pending native choice', async ({ page }, info) => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    await page.emulateMedia({ colorScheme: 'light' });
    const { client } = await registerAndSeedAgy(server, 'acceptance_session', 'user:approval-theme@example.test');
    const { data: { chat } } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '承認の配色' });
    await openChat(page, server.baseUrl, chat.id);
    const posts: unknown[] = [];
    page.on('request', req => {
      if (req.method() === 'POST' && permissionEndpoint.test(new URL(req.url()).pathname)) posts.push(req.postDataJSON());
    });
    await send(page, 'ツール実行前の確認 [NATIVE_ALWAYS] [MCP_PERMISSION]');
    const card = permissionCard(page);
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await expect(card.getByRole('button')).toHaveText(['今回のみ許可', '拒否', '継続許可']);
      const colors = await card.evaluate(el => {
        const probe = document.createElement('span');
        probe.style.backgroundColor = 'var(--bg-surface)';
        probe.style.borderColor = 'var(--border)';
        probe.style.color = 'var(--warn)';
        el.append(probe);
        const expected = getComputedStyle(probe);
        const actual = getComputedStyle(el);
        const icon = getComputedStyle(el.querySelector('.warn-icon')!);
        const result = {
          surface: actual.backgroundColor === expected.backgroundColor,
          border: actual.borderTopColor === expected.borderTopColor,
          icon: icon.color === expected.color,
        };
        probe.remove();
        return result;
      });
      expect(colors).toEqual({ surface: true, border: true, icon: true });
      await card.screenshot({ path: info.outputPath('approval-' + theme + '.png'), animations: 'disabled' });
    }
    expect(posts).toEqual([]);
    const resolved = waitForPost(page, permissionEndpoint);
    await card.getByRole('button', { name: '継続許可', exact: true }).click();
    expect((await resolved).ok()).toBe(true);
    expect(posts).toEqual([{ optionId: 'allow_native_persist', clientId: expect.any(String) }]);
    await expect(card).toHaveCount(0);
  } finally { await server.cleanup(); }
});

test('approval shows complete arguments and keeps controls aligned across narrow touch widths', async ({ page, hasTouch }, info) => {
  test.skip(!hasTouch, 'Exercises browser touch layout.');
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client } = await registerAndSeedAgy(server, 'acceptance_session', 'user:approval-details@example.test');
    const { data: { chat } } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '承認の内容と操作' });
    await openChat(page, server.baseUrl, chat.id);
    await page.emulateMedia({ colorScheme: 'light' });
    const posts: unknown[] = [];
    page.on('request', req => {
      if (req.method() === 'POST' && permissionEndpoint.test(new URL(req.url()).pathname)) posts.push(req.postDataJSON());
    });
    const card = permissionCard(page);
    const buttons = card.getByRole('button');
    const geometry = () => buttons.evaluateAll(nodes => nodes.map(node => {
      const r = node.getBoundingClientRect();
      return { x: r.left, top: r.top, right: r.right, height: r.height, width: r.width };
    }));
    const reject = async () => {
      const receipt = waitForPost(page, permissionEndpoint);
      await card.getByRole('button', { name: '拒否', exact: true }).tap();
      expect((await receipt).ok()).toBe(true);
      await expect(card).toHaveCount(0);
    };
    await send(page, 'ツール実行前の確認 [NATIVE_ALWAYS] [NATIVE_REJECT_ALWAYS] [MCP_PERMISSION]');
    await expect(card.getByLabel('実行内容').locator('dt')).toHaveText(['ServerName', 'ToolName']);
    await expect(card.getByLabel('実行内容').locator('dd')).toHaveText(['known_mcp', 'safe_fetch']);
    await expect(card.getByText('known_mcp: safe_fetch', { exact: true })).toBeVisible();
    for (const width of [320, 375, 390, 430]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(buttons).toHaveText(['今回のみ許可', '継続許可', '拒否', '今後も拒否']);
      const rows = await geometry();
      expect(rows.every(r => r.width >= 44 && r.height >= 44 && r.x >= 0 && r.right <= width)).toBe(true);
      expect(rows[0].top).toBe(rows[1].top);
      expect(rows[2].top).toBe(rows[3].top);
      expect(rows[0].x).toBe(rows[2].x);
      expect(rows[1].x).toBe(rows[3].x);
      expect(rows[2].top).toBeGreaterThan(rows[0].top);
      if (width === 390) await card.screenshot({ path: info.outputPath('approval-compact.png'), animations: 'disabled' });
    }
    expect(posts).toEqual([]);
    await reject();
    await expect(page.getByRole('button', { name: '送信', exact: true })).toBeVisible();
    await page.setViewportSize({ width: 320, height: 844 });
    await send(page, '長い引数の確認 [APPROVAL_LAYOUT_INPUT] [MCP_PERMISSION]');
    const args = card.getByLabel('実行内容');
    await expect(args.locator('dt')).toHaveText(['ServerName', 'ToolName', 'target', 'filters', 'note']);
    const values = await args.locator('dd').allTextContents();
    expect(values).toEqual([
      'known_mcp', 'safe_fetch', 'reports/' + '長いファイル名'.repeat(12) + '.csv',
      JSON.stringify({ columns: ['日付', '数量'], maxRows: 8 }, null, 2), '  一行目\n二行目',
    ]);
    expect(await args.evaluate(e => e.scrollWidth === e.clientWidth)).toBe(true);
    await expect(buttons).toHaveText(['今回のみ許可', '拒否']);
    const rows = await geometry();
    expect(rows.every(r => r.top === rows[0].top && r.height >= 44 && r.right <= 320)).toBe(true);
    expect(posts).toEqual([{ optionId: 'reject_once', clientId: expect.any(String) }]);
    await reject();
  } finally { await server.cleanup(); }
});

test('permission-protocol questions preserve native choice order and only show user-facing preview content', async ({ page }) => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client, userId } = await registerAndSeedAgy(server, 'acceptance_session', 'user:question-options@example.test');
    const { data: { chat } } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'AGYの質問' });
    const approvalFrames: string[] = [];
    page.on('websocket', socket => socket.on('framereceived', ({ payload }) => {
      const wire = String(payload);
      if (wire.includes('permission.requested')) approvalFrames.push(wire);
    }));
    await openChat(page, server.baseUrl, chat.id);
    await send(page, '選択肢の順番 [QUESTION_INTERACTION] [QUESTION_OPTION_ORDER]');
    const card = page.getByRole('region', { name: 'エージェントからの質問' });
    await expect(card.getByRole('button')).toHaveText(['React + Vite', 'キャンセル', 'Next.js App Router']);
    const preview = card.getByRole('group', { name: '実行前のプレビュー' });
    await expect(preview).toContainText('フレームワークはあとから変更できます。');
    await expect(preview).toContainText('この内容はプレビューできません。');
    await expect(card).not.toContainText('assistant-only fixture text');
    await expect(card).not.toContainText('fixture-opaque-terminal');
    expect(server.ctx.db.listPendingPermissionsForChat(userId, chat.id)[0]?.toolCall.approvalContent).toEqual([
      { type: 'text', text: 'フレームワークはあとから変更できます。' },
      { type: 'unavailable' },
    ]);
    expect(approvalFrames.join('')).toContain('フレームワークはあとから変更できます。');
    expect(approvalFrames.join('')).not.toMatch(/assistant-only fixture text|fixture-opaque-terminal/);
    const detail = await client.request('GET', '/api/chats/' + chat.id);
    expect(detail.status).toBe(200);
    expect(JSON.stringify(detail.data)).toContain('フレームワークはあとから変更できます。');
    expect(JSON.stringify(detail.data)).not.toMatch(/assistant-only fixture text|fixture-opaque-terminal/);
    const receipt = waitForPost(page, permissionEndpoint);
    await card.getByRole('button', { name: 'キャンセル', exact: true }).click();
    const response = await receipt;
    expect(response.ok()).toBe(true);
    expect(response.request().postDataJSON()).toEqual({ optionId: 'skip', clientId: expect.any(String) });
    await expect(page.locator('.assistant-markdown')).toContainText('質問への回答: optionId=skip');
  } finally { await server.cleanup(); }
});

test('[C04] an empty approval has no invented choice and the separate stop preserves the native outcome', async ({ page }) => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client, userId } = await registerAndSeedAgy(server, 'acceptance_session', 'user:empty-options@example.test');
    const { data: { chat } } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '選択肢がない承認' });
    await openChat(page, server.baseUrl, chat.id);
    let approvalPosts = 0;
    page.on('request', req => {
      if (req.method() === 'POST' && permissionEndpoint.test(new URL(req.url()).pathname)) approvalPosts++;
    });
    await send(page, '選択肢なし [MCP_PERMISSION] [NATIVE_NO_CHOICES]');
    const card = permissionCard(page);
    await expect(card.getByRole('button')).toHaveCount(0);
    await expect(card.getByRole('alert')).toContainText('AGYから選択肢が届いていません');
    const run = server.ctx.db.getActiveRunForChat(userId, chat.id)!;
    const permission = server.ctx.db.listPendingPermissionsForChat(userId, chat.id)[0];
    const stop = waitForPost(page, /\/runs\/[^/]+\/cancel$/);
    await page.getByRole('button', { name: '生成を停止', exact: true }).click();
    expect((await stop).ok()).toBe(true);
    await expect(card).toHaveCount(0);
    // This AGY fixture reports end_turn after the request is cancelled. Do not
    // rewrite the whole response as cancelled just because the user asked to stop.
    await expect.poll(() => server.ctx.db.getRun(userId, run.id)?.status).toBe('completed');
    await expect(page.locator('.composer-stop-state')).toContainText('停止の確認前に生成が完了しました');
    expect(server.ctx.db.getPermission(userId, permission.id)).toMatchObject({ status: 'cancelled', selectedOptionId: null });
    expect(approvalPosts).toBe(0);
  } finally { await server.cleanup(); }
});

test('MCP approval keeps raw identifiers even when they disagree with the title', async ({ page }, info) => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client } = await registerAndSeedAgy(server, 'acceptance_session', 'user:approval-copy@example.test');
    const { data: { chat } } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '承認の表記' });
    await openChat(page, server.baseUrl, chat.id);
    const card = permissionCard(page);
    await send(page, '表記の確認 [APPROVAL_NATIVE_TITLE] [NATIVE_ALWAYS] [MCP_PERMISSION]');
    await expect(card.getByText('売上レポートの対象行を読み取る', { exact: true })).toBeVisible();
    const args = card.getByLabel('実行内容');
    await expect(args.locator('dt')).toHaveText(['ServerName', 'ToolName']);
    await expect(args.locator('dd')).toHaveText(['known_mcp', 'safe_fetch']);
    await expect(card.getByRole('button')).toHaveText(['今回のみ許可', '拒否', '継続許可']);
    await card.screenshot({ path: info.outputPath('approval-copy.png'), animations: 'disabled' });
    let receipt = waitForPost(page, permissionEndpoint);
    await card.getByRole('button', { name: '拒否', exact: true }).click();
    expect((await receipt).request().postDataJSON()).toEqual({ optionId: 'reject_once', clientId: expect.any(String) });
    await expect(card).toHaveCount(0);
    await expect(page.getByRole('button', { name: '送信', exact: true })).toBeVisible();

    await send(page, '不一致の確認 [APPROVAL_UNCERTAIN_LABEL] [MCP_PERMISSION]');
    await expect(card.getByText('known_mcp: safe_fetch', { exact: true })).toBeVisible();
    await expect(card.getByLabel('実行内容').locator('dt')).toHaveText(['ServerName', 'ToolName']);
    await expect(card.getByLabel('実行内容').locator('dd')).toHaveText(['known_mcp', 'other_operation']);
    receipt = waitForPost(page, permissionEndpoint);
    await card.getByRole('button', { name: '拒否', exact: true }).click();
    expect((await receipt).ok()).toBe(true);
  } finally { await server.cleanup(); }
});

test('Japanese fetch approval keeps the original argument keys and values and only offered choices in the requested order', async ({ page, hasTouch }, info) => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client } = await registerAndSeedAgy(server, 'acceptance_session', 'user:fetch-approval-copy@example.test');
    const { data: { chat } } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '承認画面の試作' });
    await page.emulateMedia({ colorScheme: 'dark' });
    await openChat(page, server.baseUrl, chat.id);
    const card = permissionCard(page);
    const verify = async () => {
      await expect(card.getByText('Run mcp_tinyfish_fetch_content', { exact: true })).toBeVisible();
      const args = card.getByLabel('実行内容');
      await expect(card.locator('.permission-subject')).toHaveText('サンプルページの取得');
      await expect(args.locator('dt')).toHaveText(['purpose', 'urls']);
      expect(await args.locator('dd').allTextContents()).toEqual([
        '日本語の説明で取得内容を確認するため',
        JSON.stringify(['https://example.com'], null, 2),
      ]);
      await expect(card.getByText('対象URL', { exact: true })).toHaveCount(0);
    };
    await send(page, 'サンプルページを取得して [JAPANESE_FETCH_APPROVAL] [FETCH_OFFER_ALWAYS]');
    await verify();
    const buttons = card.getByRole('button');
    await expect(buttons).toHaveText(['許可', '拒否', '常に許可']);
    if (hasTouch) {
      const rows = await buttons.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()));
      expect(rows.every(row => row.top === rows[0].top && row.height >= 44 && row.width >= 44)).toBe(true);
    }
    await card.screenshot({ path: info.outputPath('approval-japanese-three.png'), animations: 'disabled' });
    let receipt = waitForPost(page, permissionEndpoint);
    await card.getByRole('button', { name: '常に許可', exact: true }).click();
    expect((await receipt).request().postDataJSON()).toEqual({ optionId: 'preview-allow-all', clientId: expect.any(String) });
    await expect(page.locator('.assistant-markdown')).toContainText('選択: preview-allow-all');
    await send(page, 'サンプルページを取得して [JAPANESE_FETCH_APPROVAL]');
    await verify();
    await expect(buttons).toHaveText(['許可', '拒否']);
    await card.screenshot({ path: info.outputPath('approval-japanese-two.png'), animations: 'disabled' });
    receipt = waitForPost(page, permissionEndpoint);
    await card.getByRole('button', { name: '拒否', exact: true }).click();
    expect((await receipt).request().postDataJSON()).toEqual({ optionId: 'preview-deny-1', clientId: expect.any(String) });
  } finally { await server.cleanup(); }
});

test('[C04] observed native file and command inputs remain readable without inventing descriptions or diffs', async ({ page }) => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client } = await registerAndSeedAgy(server, 'acceptance_session', 'user:observed-native-approval@example.test');
    const { data: { chat } } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '実画面の承認引数' });
    await openChat(page, server.baseUrl, chat.id);
    const card = permissionCard(page);
    const file = '/workspace/approval-example.txt';
    const fixtures = [
      { case: 'CREATE', title: 'File approval-example.txt', keys: ['Content', 'Overwrite', 'Path'],
        values: ['line 1: before\nline 2: keep\n', 'true', file], summary: null },
      { case: 'REPLACE', title: 'File approval-example.txt', keys: ['Path', 'Replacement', 'Target'],
        values: [file, 'line 1: after', 'line 1: before'], summary: null },
      { case: 'COMMAND', title: 'pwd', keys: ['CommandLine', 'WaitMsBeforeAsync'],
        values: ['pwd', '5000'], summary: '作業ディレクトリの確認' },
    ];
    for (const example of fixtures) {
      await send(page, `実画面の引数を確認 [NATIVE_APPROVAL_SHAPE_${example.case}]`);
      await expect(card.locator('.permission-tool-title')).toHaveText(example.title);
      const subject = card.locator('.permission-subject');
      if (example.summary) await expect(subject).toHaveText(example.summary);
      else await expect(subject).toHaveCount(0);
      const args = card.getByLabel('実行内容');
      await expect(args.locator('dt')).toHaveText(example.keys);
      expect(await args.locator('dd').allTextContents()).toEqual(example.values);
      await expect(card.getByRole('group', { name: '実行前のプレビュー' })).toHaveCount(0);
      await expect(card.getByRole('button')).toHaveText(['Allow', 'Deny']);
      const receipt = waitForPost(page, permissionEndpoint);
      await card.getByRole('button', { name: 'Deny', exact: true }).click();
      expect((await receipt).request().postDataJSON()).toEqual({ optionId: 'observed-deny', clientId: expect.any(String) });
      await expect(card).toHaveCount(0);
      await expect(page.getByRole('button', { name: '送信', exact: true })).toBeVisible();
    }
  } finally { await server.cleanup(); }
});

test('command approval preserves the command and unknown fields with or without a summary', async ({ page }, info) => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client } = await registerAndSeedAgy(server, 'acceptance_session', 'user:command-approval@example.test');
    const { data: { chat } } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'コマンドの承認' });
    await page.emulateMedia({ colorScheme: 'dark' });
    await openChat(page, server.baseUrl, chat.id);
    const card = permissionCard(page);
    for (const summary of [true, false]) {
      await send(page, '作業フォルダの状態を確認 [COMMAND_APPROVAL]' + (summary ? ' [COMMAND_WITH_SUMMARY]' : ''));
      await expect(card.getByText('Run command', { exact: true })).toBeVisible();
      await expect(card.getByText('作業フォルダの場所と状態を確認するため', { exact: true })).toBeVisible();
      await expect(card.getByText('対象URL', { exact: true })).toHaveCount(0);
      const args = card.getByLabel('実行内容');
      if (summary) await expect(card.locator('.permission-subject')).toHaveText('作業フォルダの情報を確認');
      else await expect(card.locator('.permission-subject')).toHaveCount(0);
      await expect(args.locator('dt')).toHaveText(['purpose', 'command', 'environment', 'urls']);
      expect(await args.locator('dd').allTextContents()).toEqual([
        '作業フォルダの場所と状態を確認するため',
        'pwd\nprintf "%s\\n" "two  spaces"', JSON.stringify({ LANG: 'ja_JP.UTF-8' }, null, 2),
        JSON.stringify({ notAUrlList: true }, null, 2),
      ]);
      await expect(card.getByRole('button')).toHaveText(['許可', '拒否']);
      if (summary) await card.screenshot({ path: info.outputPath('approval-command.png'), animations: 'disabled' });
      const receipt = waitForPost(page, permissionEndpoint);
      await card.getByRole('button', { name: '拒否', exact: true }).click();
      expect((await receipt).request().postDataJSON()).toEqual({ optionId: 'command-deny', clientId: expect.any(String) });
      await expect(card).toHaveCount(0);
      await expect(page.getByRole('button', { name: '送信', exact: true })).toBeVisible();
    }
  } finally { await server.cleanup(); }
});

for (const sparse of [false, true]) {
  test(sparse
    ? '[C04] sparse approval keeps native edit details across reload without exposing private blocks'
    : 'two native edit previews survive pending reload and are readable before approval', async ({ page, context }, info) => {
    const server = await createTestServer({ installDocRuntime: 'off' });
    try {
      const { client, userId } = await registerAndSeedAgy(server, 'acceptance_session', 'user:approval-preview@example.test');
      const { data: { chat } } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '承認前の変更内容' });
      const file = join(server.ctx.db.getChat(userId, chat.id)!.workspaceDir, 'preview-two-hunks.txt');
      const original = '件数: 2\n表示: 月次\n';
      await writeFile(file, original);
      await page.emulateMedia({ colorScheme: 'dark' });
      const wireFrames: string[] = [];
      page.on('websocket', socket => socket.on('framereceived', ({ payload }) => wireFrames.push(String(payload))));
      await openChat(page, server.baseUrl, chat.id);
      await send(page, 'レポートを編集 [APPROVAL_TWO_HUNKS]' + (sparse ? ' [APPROVAL_SPARSE]' : ''));
      const assertPreview = async (tab: Page) => {
        const card = permissionCard(tab);
        await expect(card.getByText('Edit preview-two-hunks.txt', { exact: true })).toBeVisible();
        await expect(card.locator('.permission-subject')).toHaveText('レポートの二か所を編集');
        await expect(card.getByLabel('実行内容')).toHaveCount(0);
        await expect(card.getByText('対象パス', { exact: true })).toBeVisible();
        await expect(card.getByText('対象URL', { exact: true })).toHaveCount(0);
        const preview = card.getByRole('group', { name: '実行前のプレビュー' });
        const first = preview.getByRole('region', { name: '変更箇所 1', exact: true });
        const second = preview.getByRole('region', { name: '変更箇所 2', exact: true });
        await expect(first.locator('pre')).toHaveText(['件数: 2', '件数: 3']);
        await expect(second.locator('pre')).toHaveText(['表示: 月次', '表示: 週次']);
        if (sparse) await expect(preview).toContainText('公開の編集プレビュー');
        await expect(card.getByRole('button')).toHaveText(['変更しない', '今回の編集を許可']);
      };
      await assertPreview(page);
      await permissionCard(page).screenshot({ path: info.outputPath('approval-edit.png'), animations: 'disabled' });
      const second = await context.newPage();
      await openChat(second, server.baseUrl, chat.id);
      await second.reload();
      await assertPreview(second);
      expect(await readFile(file, 'utf8')).toBe(original);
      expect(server.ctx.db.listPendingPermissionsForChat(userId, chat.id)[0]?.toolCall.approvalContent).toEqual([
        { type: 'diff', path: file, oldText: '件数: 2', newText: '件数: 3' },
        { type: 'diff', path: file, oldText: '表示: 月次', newText: '表示: 週次' },
        ...(sparse ? [{ type: 'text', text: '公開の編集プレビュー' }] : []),
      ]);
      if (sparse) {
        const forbidden = /assistant-only sparse preview|assistant-only session chunk|assistant-sparse-secret|private resource body/;
        const detail = await client.request('GET', '/api/chats/' + chat.id);
        expect(detail.status).toBe(200);
        expect(wireFrames.join('')).toContain('公開の編集プレビュー');
        expect(wireFrames.join('')).toContain('公開セッションメッセージ');
        expect(wireFrames.join('')).not.toMatch(forbidden);
        expect(JSON.stringify(detail.data)).not.toMatch(forbidden);
        expect(JSON.stringify(server.ctx.db.listMessages(userId, chat.id))).not.toMatch(forbidden);
        expect(JSON.stringify(server.ctx.db.listPendingPermissionsForChat(userId, chat.id))).not.toMatch(forbidden);
      }
      const receipt = waitForPost(second, permissionEndpoint);
      await permissionCard(second).getByRole('button', { name: '今回の編集を許可', exact: true }).click();
      const response = await receipt;
      expect(response.ok()).toBe(true);
      expect(response.request().postDataJSON()).toEqual({ optionId: 'allow-edit', clientId: expect.any(String) });
      await expect.poll(() => readFile(file, 'utf8')).toBe('件数: 3\n表示: 週次\n');
      await expect(permissionCard(page)).toHaveCount(0);
      if (sparse) {
        expect(JSON.stringify(server.ctx.db.listArtifactsForChat(userId, chat.id))).not.toContain('assistant-sparse-secret');
      }
    } finally { await server.cleanup(); }
  });
}

test('[C04] sparse approval respects explicit empty collections and isolates parent and child tool IDs', async ({ page }) => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client, userId } = await registerAndSeedAgy(server, 'acceptance_session', 'user:approval-session-scope@example.test');
    const { data: { chat } } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '承認のセッション境界' });
    const workspace = server.ctx.db.getChat(userId, chat.id)!.workspaceDir;
    await openChat(page, server.baseUrl, chat.id);
    await send(page, '親と子の承認 [APPROVAL_CHILD_SCOPE]');
    const card = permissionCard(page);
    const preview = card.getByRole('group', { name: '実行前のプレビュー' });
    const pending = () => server.ctx.db.listPendingPermissionsForChat(userId, chat.id)[0]?.toolCall;
    const reject = async (label: string) => {
      const receipt = waitForPost(page, permissionEndpoint);
      await card.getByRole('button', { name: '変更しない', exact: true }).click();
      expect((await receipt).request().postDataJSON()).toEqual({ optionId: label + '-deny', clientId: expect.any(String) });
    };
    await expect(card.getByText('child tool identity', { exact: true })).toBeVisible();
    await expect(card.getByText('child tool summary', { exact: true })).toBeVisible();
    await expect(card.getByText('child tool input', { exact: true })).toBeVisible();
    await expect(card.getByText('対象パス', { exact: true })).toHaveCount(0);
    await expect(preview).toHaveCount(0);
    await expect(card).not.toContainText('parent');
    expect(pending()).toMatchObject({ toolCallId: 'same-native-tool-id', locations: [] });
    expect(pending()?.approvalContent).toBeUndefined();
    await reject('child');

    await expect(card.getByText('nested tool identity', { exact: true })).toBeVisible();
    await expect(card.getByText('nested tool summary', { exact: true })).toBeVisible();
    await expect(preview.locator('pre')).toHaveText(['nested before', 'nested after']);
    await expect(card.locator('.permission-paths code')).toHaveText(join(workspace, 'nested.txt'));
    await reject('nested');

    const target = join(workspace, 'parent.txt');
    await expect(card.getByText('parent tool identity', { exact: true })).toBeVisible();
    await expect(card.getByText('parent tool summary', { exact: true })).toBeVisible();
    await expect(card.getByText('parent tool input', { exact: true })).toBeVisible();
    await expect(card.getByText('対象パス', { exact: true })).toBeVisible();
    await expect(card.locator('.permission-paths code')).toHaveText(target);
    await expect(preview.locator('pre')).toHaveText(['parent before', 'parent after']);
    await expect(card).not.toContainText('child');
    expect(pending()).toMatchObject({
      toolCallId: 'same-native-tool-id',
      approvalContent: [{ type: 'diff', path: target, oldText: 'parent before', newText: 'parent after' }],
    });
    await reject('parent');
    await expect(card).toHaveCount(0);
    await expect.poll(() => {
      const tools = server.ctx.db.listMessages(userId, chat.id).flatMap(msg => msg.toolCalls);
      const nested = tools.find(tool => tool.toolCallId.startsWith('nested-subagent:'));
      return nested?.subagentToolCalls?.find(tool => tool.toolCallId === 'same-native-tool-id')?.status;
    }).toBe('completed');
  } finally { await server.cleanup(); }
});


test('[C04] parent stop preserves child approvals until their own outcomes', async ({ page }) => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client, userId } = await registerAndSeedAgy(server, 'acceptance_session', 'user:approval-stop-boundary@example.test');
    const { data: { chat } } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '親停止時の子承認' });
    const workspace = server.ctx.db.getChat(userId, chat.id)!.workspaceDir;
    await openChat(page, server.baseUrl, chat.id);
    await send(page, '親の停止と子の承認 [APPROVAL_CHILD_CANCEL_SCOPE]');
    const rootTitle = '親セッションの確認';
    const survivingTitle = '続く子セッションの確認';
    const withdrawingTitle = '取り下げる子セッションの確認';
    const lateTitle = '停止中に届く子セッションの確認';
    const card = (label: string) => permissionCard(page).filter({ hasText: label });
    for (const label of [rootTitle, survivingTitle, withdrawingTitle]) await expect(card(label)).toBeVisible();
    const run = server.ctx.db.getActiveRunForChat(userId, chat.id)!;
    const byTitle = new Map(server.ctx.db.listPendingPermissionsForChat(userId, chat.id).map(p => [p.toolCall.title, p.id]));
    expect(byTitle.size).toBe(3);
    const stored = (label: string) => server.ctx.db.getPermission(userId, byTitle.get(label)!);

    const stop = waitForPost(page, /\/runs\/[^/]+\/cancel$/);
    await page.getByRole('button', { name: '生成を停止', exact: true }).click();
    expect((await stop).ok()).toBe(true);
    await expect(card(rootTitle)).toHaveCount(0);
    await expect(card(lateTitle)).toBeVisible();
    await writeFile(join(workspace, '.finish-parent-cancel-receipt'), '');
    await expect.poll(() => server.ctx.db.getRun(userId, run.id)?.status).toBe('cancelled');
    expect(stored(rootTitle)).toMatchObject({ status: 'cancelled', selectedOptionId: null });
    expect(stored(survivingTitle)?.status).toBe('pending');
    expect(stored(withdrawingTitle)?.status).toBe('pending');
    for (const label of [survivingTitle, withdrawingTitle, lateTitle]) await expect(card(label)).toBeVisible();
    await page.reload();
    for (const label of [survivingTitle, withdrawingTitle, lateTitle]) await expect(card(label)).toBeVisible();

    await writeFile(join(workspace, '.cancel-child-approval'), '');
    await expect(card(withdrawingTitle)).toHaveCount(0);
    expect(stored(withdrawingTitle)).toMatchObject({ status: 'cancelled', selectedOptionId: null });
    for (const label of [survivingTitle, lateTitle]) {
      await expect(card(label)).toBeVisible();
      const response = waitForPost(page, permissionEndpoint);
      await card(label).getByRole('button', { name: '今回だけ許可', exact: true }).click();
      expect((await response).request().postDataJSON()).toEqual({ optionId: 'native-allow', clientId: expect.any(String) });
      await expect(card(label)).toHaveCount(0);
    }
    await expect.poll(async () => {
      try { return JSON.parse(await readFile(join(workspace, '.child-approval-outcomes'), 'utf8')); }
      catch { return null; }
    }).toEqual({
      accepted: { outcome: 'selected', optionId: 'native-allow' },
      cancelled: { outcome: 'cancelled' },
      lateAccepted: { outcome: 'selected', optionId: 'native-allow' },
    });
  } finally { await server.cleanup(); }
});
