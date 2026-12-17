import { expect, test, type WebSocketRoute } from '@playwright/test';
import { FIXTURE_IDS, installMockApi } from './fixtures/mockApi';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

for (const phase of ['requested', 'resolved'] as const) {
  test('a stale detail cannot undo a live approval ' + phase + ' or context projection', async ({ page, isMobile }) => {
    const chatId = FIXTURE_IDS.chatId;
    const userId = 'user_1';
    const runId = 'projection-run';
    const now = Date.now();
    const permission = {
      id: 'projection-permission', chatId, userId, runId, createdAt: now,
      status: 'pending', selectedOptionId: null, resolvedByClientId: null, resolvedAt: null,
      toolCall: { toolCallId: 'projection-tool', title: '確認のテスト', status: 'pending' },
      options: [{ optionId: 'allow_once', name: '今回のみ許可', kind: 'allow_once' }],
    };
    let captured!: () => void;
    const capturing = new Promise<void>(r => { captured = r; });
    let release!: () => void;
    const holding = new Promise<void>(r => { release = r; });
    await installMockApi(page);
    await page.route('**/api/chats/' + chatId, async route => {
      captured();
      await holding;
      return route.fulfill({ json: {
        chat: { id: chatId, userId, title: 'コンテンツ専用ズーム', projectId: FIXTURE_IDS.projectId,
          contextUsed: 20, contextSize: 80, updatedAt: now },
        messages: [], artifacts: [], pendingElicitations: [], sessionOptions: null, projectionUserSeq: 0,
        pendingPermissions: phase === 'resolved' ? [permission] : [],
        activeRun: {
          id: runId, userId, chatId, assistantMessageId: 'fixture-message', userMessageId: 'fixture-request',
          status: phase === 'resolved' ? 'awaiting_permission' : 'running',
          queuePosition: 0, createdAt: now, startedAt: now, finishedAt: null,
        },
      } });
    });
    let socket: WebSocketRoute | undefined;
    await page.routeWebSocket('**/api/ws*', route => {
      socket = route;
      route.send(JSON.stringify({
        kind: 'hello', userId, clientId: 'projection-client',
        latestSeq: 0, latestUserSeq: 0, resyncRequired: false, events: [],
      }));
    });
    await page.goto('/');
    if (isMobile) await page.getByRole('button', { name: 'メニューを開く', exact: true }).click();
    await page.locator('.sidebar .chat-item', { hasText: 'コンテンツ専用ズーム' }).click();
    await capturing;
    const meter = page.getByRole('button', { name: /^コンテキスト利用量/ });
    const card = page.getByRole('region', { name: 'ツール実行の承認待ち' });
    await expect.poll(() => Boolean(socket)).toBe(true);
    const event = { userId, chatId, runId, createdAt: now };
    socket!.send(JSON.stringify({
      kind: 'event',
      event: { ...event, userSeq: 1, seq: 1, eventId: 'permission-update', type: 'permission.' + phase,
        payload: { permission: phase === 'requested' ? permission : { ...permission, status: 'resolved' }, resumeRun: true },
      },
    }));
    socket!.send(JSON.stringify({
      kind: 'ephemeral',
      event: { ...event, eventId: 'usage-update', type: 'chat.context_usage', payload: { used: 0, size: 80 } },
    }));
    await expect(meter).toHaveText('0%');
    if (phase === 'requested') await expect(card).toBeVisible();
    const returned = page.waitForResponse(resp => new URL(resp.url()).pathname === '/api/chats/' + chatId);
    release();
    await returned;
    await expect(page.getByRole('button', { name: '生成を停止', exact: true })).toBeVisible();
    await expect(meter).toHaveText('0%');
    if (phase === 'requested') await expect(card.getByRole('button', { name: '今回のみ許可' })).toBeVisible();
    else await expect(card).toHaveCount(0);
  });
}

test('a real follow-up queued during chat detail loading never takes the stop control from the earlier run', async ({ page, isMobile }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  let release!: () => void;
  const hold = new Promise<void>(r => { release = r; });
  try {
    const { client, userId } = await registerAndSeedAgy(app, 'queue_projection');
    const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Queue projection' });
    const chatId = created.data.chat.id;
    const route = '/api/chats/' + chatId;
    const first = await client.request<{ run: { id: string } }>('POST', route + '/messages', {
      text: 'Hold first turn [PERMISSION]', clientMessageId: 'initial-projection-run', attachmentIds: [],
    });
    expect(first.status).toBe(202);
    await expect.poll(() => app.ctx.db.listPendingPermissionsForChat(userId, chatId).length).toBe(1);
    await page.goto(app.baseUrl);
    await page.getByLabel('ユーザー名').fill('queue_projection');
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    if (isMobile) await page.getByRole('button', { name: 'メニューを開く', exact: true }).click();
    let captured!: () => void;
    const capture = new Promise<void>(r => { captured = r; });
    await page.route('**' + route, async request => {
      if (request.request().method() !== 'GET') return request.continue();
      const details = await request.fetch();
      expect(await details.json()).toMatchObject({ activeRun: { id: first.data.run.id, status: 'awaiting_permission' } });
      captured();
      await hold;
      await request.fulfill({ response: details });
    });
    await page.locator('.sidebar .chat-item', { hasText: 'Queue projection' }).click();
    await capture;
    const input = page.getByRole('textbox', { name: 'メッセージ', exact: true });
    await input.fill('Queued follow-up');
    const accepted = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === route + '/messages');
    await page.getByRole('button', { name: '送信', exact: true }).click();
    const followup = await (await accepted).json();
    expect(followup.run.status).toBe('queued');
    await expect(input).toHaveValue('');
    release();
    const stop = page.getByRole('button', { name: '生成を停止', exact: true });
    await expect(stop).toBeVisible();
    await stop.click();
    await expect.poll(() => app.ctx.db.getRun(userId, first.data.run.id)?.status).toBe('cancelled');
  } finally {
    release();
    await app.cleanup();
  }
});

test('a resync snapshot without ACP options does not throw away options later delivered by the current detail', async ({ page, isMobile }) => {
  const chatId = FIXTURE_IDS.chatId;
  const userId = 'user_1';
  const chat = { id: chatId, userId, title: 'コンテンツ専用ズーム', projectId: FIXTURE_IDS.projectId, contextUsed: 0, contextSize: 30 };
  const detail = { chat, messages: [], artifacts: [], pendingPermissions: [], pendingElicitations: [], activeRun: null };
  const sessionOptions = {
    configOptions: [{ id: 'model', category: 'model', type: 'select', name: 'Model', currentValue: 'gemini-4-hydragen',
      options: [{ value: 'gemini-4-hydragen', name: 'Gemini 4 Hydragen' }] }],
    currentModelId: 'gemini-4-hydragen', currentEffortValue: null,
    modelOptionId: 'model', effortOptionId: null,
  };
  await installMockApi(page);
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket('**/api/ws*', route => { socket = route; });
  let captured!: () => void;
  const capture = new Promise<void>(r => { captured = r; });
  let release!: () => void;
  const hold = new Promise<void>(r => { release = r; });
  await page.route('**/api/chats/' + chatId, async route => {
    captured();
    await hold;
    return route.fulfill({ json: { ...detail, sessionOptions } });
  });
  await page.route('**/api/sync/snapshot*', route => route.fulfill({ json: {
    snapshotUserSeq: 0, latestSeq: 0, activeChatDetail: detail, sessionOptions: null,
    projects: [], chats: [chat], artifacts: [],
    agyProfile: { userId, profileDir: '/tmp/qa-home', authStatus: 'authenticated', authMethod: 'oauth-personal',
      accountLabel: 'fixture@example.test', lastVerifiedAt: 1, lastError: null, updatedAt: 1 },
    preferences: { userId, theme: 'system' }, loginFlow: null,
    quota: { userId, status: 'unknown', models: [], fetchedAt: 0 },
  } }));
  try {
    await page.goto('/');
    if (isMobile) await page.getByRole('button', { name: 'メニューを開く', exact: true }).click();
    await page.locator('.sidebar .chat-item', { hasText: 'コンテンツ専用ズーム' }).click();
    await capture;
    await expect.poll(() => Boolean(socket)).toBe(true);
    socket!.send(JSON.stringify({ kind: 'hello', userId, clientId: 'snapshot-test',
      latestSeq: 0, latestUserSeq: 0, resyncRequired: true, events: [] }));
    await expect(page.getByRole('button', { name: /^コンテキスト利用量/ })).toHaveText('0%');
    release();
    await page.getByRole('textbox', { name: 'メッセージ', exact: true }).focus();
    await expect(page.locator('.effort-trigger-btn')).toContainText('4 Hydragen');
    await expect(page.locator('.effort-trigger-btn')).toBeEnabled();
  } finally { release(); }
});
