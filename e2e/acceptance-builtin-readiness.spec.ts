import { expect, test, type Page } from '@playwright/test';
import type { SyncEventEnvelope } from '../server/src/types.js';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const composer = (page: Page) => page.getByRole('textbox', { name: 'メッセージ', exact: true });
const send = (page: Page) => page.getByRole('button', { name: /^(送信|フォローアップとして送信)$/ });
const retry = (page: Page) => page.getByRole('button', { name: '準備を再試行', exact: true });
const attached = (page: Page, name: string) =>
  page.getByRole('button', { name: `${name} を添付から除外`, exact: true });
const readBanner = (page: Page, code: string) => page.locator(`[data-builtin-readiness-error="${code}"]`);
const isPost = (request: { method(): string; url(): string }, suffix: string) =>
  request.method() === 'POST' && new URL(request.url()).pathname === suffix;
const responseFor = (page: Page, suffix: string) => page.waitForResponse((response) => isPost(response.request(), suffix));

type ReadinessEvent = Omit<SyncEventEnvelope, 'payload'> & { payload: { errorCode?: string; unsentInput?: unknown } };

type Fixture = Awaited<ReturnType<typeof createTestServer>> & Awaited<ReturnType<typeof registerAndSeedAgy>>;
const readiness = test.extend<{ world: Fixture }>({
  world: async ({ page }, use) => {
    const server = await createTestServer({ installDocRuntime: 'off' });
    try {
      const account = await registerAndSeedAgy(server, 'acceptance_readiness', 'user:acceptance-readiness');
      await page.goto(server.baseUrl);
      await page.getByLabel('ユーザー名').fill('acceptance_readiness');
      await page.getByLabel('パスワード').fill('password123');
      await page.getByRole('button', { name: 'ログイン', exact: true }).click();
      await expect(composer(page)).toBeVisible();
      await expect(page.locator('.sync-badge.warn')).toHaveCount(0);
      await use({ ...server, ...account });
    } finally {
      await server.cleanup();
    }
  },
});

function watchSessionResets(page: Page) {
  const resets: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && /\/api\/chats\/[^/]+\/session\/reset$/.test(new URL(request.url()).pathname)) {
      resets.push(request.url());
    }
  });
  return resets;
}

async function upload(page: Page, name: string) {
  await page.locator('.composer-box input[type=file]').setInputFiles({
    name,
    mimeType: 'text/plain',
    buffer: Buffer.from('readiness acceptance original attachment\n'),
  });
  await expect(attached(page, name)).toBeVisible();
}

async function assertRecoveryActions(page: Page, code: string) {
  await expect(readBanner(page, code)).toBeVisible();
  await expect(retry(page)).toBeEnabled();
  await expect(page.getByRole('button', { name: '新しい会話に切り替え', exact: true })).toHaveCount(0);
}

readiness('[B01] failed built-in startup preserves draft through real-time recovery and retries the same chat', async ({ page, world }) => {
  await world.client.connectWs();
  const service = world.ctx.mcpService;
  const bind = service.bindBuiltinArtifactServer.bind(service);
  let fail = true;
  service.bindBuiltinArtifactServer = async (binding) => {
    if (fail) throw new Error('readiness acceptance: loopback binding unavailable');
    return bind(binding);
  };
  const resets = watchSessionResets(page);
  const filename = 'builtin-startup-original.txt';
  const original = 'Require built-in readiness for this original message';
  try {
    await composer(page).fill(original);
    const createdResponse = responseFor(page, '/api/chats');
    await upload(page, filename);
    const created = await createdResponse;
    expect(created.status()).toBe(503);
    const { chat, error, builtinReadinessError, sessionOptions } = await created.json();
    expect(error).toBe('BUILTIN_MCP_STARTUP_FAILED');
    expect(sessionOptions).toBeNull();
    expect(builtinReadinessError.code).toBe('BUILTIN_MCP_STARTUP_FAILED');
    expect(chat.acpSessionId).toBeNull();
    await assertRecoveryActions(page, 'BUILTIN_MCP_STARTUP_FAILED');
    await expect(composer(page)).toHaveValue(original);

    // No ACP session has begun. A direct send becomes a durable run and the
    // real scheduler reports the unsent text+file over the WebSocket.
    const failedRun = world.client.waitForFrame((frame) => {
      const event = frame.event as ReadinessEvent | undefined;
      return frame.kind === 'event' && event?.type === 'run.finished' &&
        event.chatId === chat.id && event.payload.errorCode === 'BUILTIN_MCP_STARTUP_FAILED';
    }, 15_000);
    const submitted = responseFor(page, `/api/chats/${chat.id}/messages`);
    await send(page).click();
    const submission = await submitted;
    expect(submission.status()).toBe(202);
    const attachmentIds = submission.request().postDataJSON().attachmentIds;
    expect(attachmentIds).toHaveLength(1);
    const outcome = (await failedRun).event as ReadinessEvent;
    expect(outcome.payload.unsentInput).toMatchObject({
      text: original, attachments: [{ filename, artifactId: attachmentIds[0] }],
    });
    await expect(composer(page)).toHaveValue(original);
    await expect(attached(page, filename)).toBeVisible();
    expect(world.ctx.db.getChat(world.userId, chat.id)?.acpSessionId).toBeNull();

    const stillFailed = responseFor(page, `/api/chats/${chat.id}/session/retry`);
    await retry(page).click();
    expect((await stillFailed).status()).toBe(503);
    await assertRecoveryActions(page, 'BUILTIN_MCP_STARTUP_FAILED');
    await expect(composer(page)).toHaveValue(original);
    await expect(attached(page, filename)).toBeVisible();

    // A second actor loading the failed chat receives the same typed warning
    // from the GET contract, not an invitation to reset the ACP session.
    const secondTab = await page.context().newPage();
    try {
      const loaded = secondTab.waitForResponse((response) => response.request().method() === 'GET' &&
        new URL(response.url()).pathname === `/api/chats/${chat.id}`);
      await secondTab.goto(new URL(`/?chatId=${chat.id}`, world.baseUrl).href);
      const detail = await loaded;
      expect(detail.status()).toBe(200);
      expect((await detail.json()).builtinReadinessError?.code).toBe('BUILTIN_MCP_STARTUP_FAILED');
      await assertRecoveryActions(secondTab, 'BUILTIN_MCP_STARTUP_FAILED');
    } finally {
      await secondTab.close();
    }
    await page.bringToFront();
    // The WebSocket may replay a past failure before fresh GET readiness
    // completes. Prove the reload itself still fails before unblocking retry.
    const reloadedDetail = page.waitForResponse((response) => response.request().method() === 'GET' &&
      new URL(response.url()).pathname === `/api/chats/${chat.id}`);
    await page.reload();
    const failedAfterReload = await reloadedDetail;
    expect(failedAfterReload.status()).toBe(200);
    expect((await failedAfterReload.json()).builtinReadinessError?.code).toBe('BUILTIN_MCP_STARTUP_FAILED');
    await assertRecoveryActions(page, 'BUILTIN_MCP_STARTUP_FAILED');
    await expect(composer(page)).toHaveValue(original);
    await expect(attached(page, filename)).toBeVisible();

    fail = false;
    const readyAgain = responseFor(page, `/api/chats/${chat.id}/session/retry`);
    await retry(page).click();
    expect((await readyAgain).status()).toBe(200);
    await expect(readBanner(page, 'BUILTIN_MCP_STARTUP_FAILED')).toHaveCount(0);
    await expect(composer(page)).toHaveValue(original);
    await expect(attached(page, filename)).toBeVisible();
    const resend = responseFor(page, `/api/chats/${chat.id}/messages`);
    await send(page).click();
    const accepted = await resend;
    expect(accepted.status()).toBe(202);
    expect(accepted.request().postDataJSON()).toMatchObject({ text: original, attachmentIds });
    await expect.poll(() => world.ctx.db.listMessages(world.userId, chat.id)
      .filter((message) => message.role === 'assistant').at(-1)?.status).toBe('completed');
    await expect(page.locator('.assistant-markdown').filter({ hasText: original })).toBeVisible();
    await expect(composer(page)).toHaveValue('');
    const attemptedRows = page.locator('.msg-row.user').filter({ has: page.getByText(original, { exact: true }) });
    const undelivered = attemptedRows.locator('[data-undelivered-message]');
    await expect(undelivered).toHaveText(/未送信/);

    // Inspect the real hello without changing it: a reload must exercise the
    // same old failed event, not pass simply because the server omitted it.
    let replayedEventIds: string[] = [];
    await page.routeWebSocket((url) => url.pathname === '/api/ws', (browserSocket) => {
      const serverSocket = browserSocket.connectToServer();
      serverSocket.onMessage((wire) => {
        const frame = JSON.parse(String(wire));
        browserSocket.send(wire);
        if (frame.kind === 'hello') replayedEventIds = (frame.events as ReadinessEvent[]).map((event) => event.eventId);
      });
    });
    await page.reload();
    await expect.poll(() => replayedEventIds).toContain(outcome.eventId);
    await expect.poll(() => new URL(page.url()).searchParams.get('chatId')).toBe(chat.id);
    await expect(attemptedRows).toHaveCount(2);

    // A real remote rename crosses the same ordered WebSocket stream after
    // hello. Wait for it to render before asserting absence (no timing sleep).
    const afterHello = 'Readiness chat after synchronized reload';
    expect((await world.client.request('PATCH', `/api/chats/${chat.id}`, { title: afterHello })).status).toBe(200);
    await expect(page.locator('.header-title-fallback')).toHaveText(afterHello);
    await expect(undelivered).toHaveCount(1);
    await expect(undelivered).toHaveText(/未送信/);
    await expect(composer(page)).toHaveValue('');
    await expect(attached(page, filename)).toHaveCount(0);
    await expect(page.locator('[data-held-recovered-draft]')).toHaveCount(0);
    expect(resets).toEqual([]);
  } finally {
    world.client.ws?.close();
    service.bindBuiltinArtifactServer = bind;
  }
});

readiness('[B01] an unsuccessful first send keeps the new chat and does not enqueue until ready', async ({ page, world }) => {
  const service = world.ctx.mcpService;
  const bind = service.bindBuiltinArtifactServer.bind(service);
  let fail = true;
  service.bindBuiltinArtifactServer = async (binding) => {
    if (fail) throw new Error('readiness acceptance: cold chat binding unavailable');
    return bind(binding);
  };
  let createRequests = 0;
  const prompts: string[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'POST') return;
    const suffix = new URL(request.url()).pathname;
    if (suffix === '/api/chats') createRequests += 1;
    if (/^\/api\/chats\/[^/]+\/messages$/.test(suffix)) prompts.push(suffix);
  });
  const original = 'Cold-chat input stays editable until ACP is ready';
  try {
    await composer(page).fill(original);
    const creation = responseFor(page, '/api/chats');
    await send(page).click();
    const unavailable = await creation;
    expect(unavailable.status()).toBe(503);
    const rejected = await unavailable.json();
    expect(rejected.error).toBe('BUILTIN_MCP_STARTUP_FAILED');
    expect(rejected.sessionOptions).toBeNull();
    const chatId: string = rejected.chat.id;
    const endpoint = `/api/chats/${chatId}/messages`;
    expect(chatId).toBeTruthy();

    await assertRecoveryActions(page, rejected.error);
    await expect(composer(page)).toHaveValue(original);
    await expect(send(page)).toBeEnabled();
    expect(prompts).toEqual([]);
    expect(world.ctx.db.listMessages(world.userId, chatId)).toEqual([]);

    fail = false;
    const restored = responseFor(page, `/api/chats/${chatId}/session/retry`);
    await retry(page).click();
    expect((await restored).ok()).toBe(true);
    await expect(readBanner(page, rejected.error)).toHaveCount(0);
    await expect(composer(page)).toHaveValue(original);
    const resend = responseFor(page, endpoint);
    await send(page).click();
    expect((await resend).status()).toBe(202);
    await expect(page.locator('.assistant-markdown').filter({ hasText: original })).toBeVisible();
    expect(createRequests).toBe(1);
    expect(prompts).toEqual([endpoint]);
    await expect(page).toHaveURL(new RegExp('chatId=' + chatId));
  } finally {
    service.bindBuiltinArtifactServer = bind;
  }
});

for (const [code, reason] of [
  ['BUILTIN_RULES_UNAVAILABLE', '内蔵ルールを準備できません。配置・アクセス権を確認してください。'],
  ['BUILTIN_SKILLS_UNAVAILABLE', '内蔵スキルを準備できません。配布パッケージを修復してください。'],
] as const) {
  readiness(`[B01] ${code} keeps an existing chat draft and retries without reset`, async ({ page, world }) => {
    const resets = watchSessionResets(page);
    const initial = 'A prior answer that must survive readiness failure';
    await composer(page).fill(initial);
    await send(page).click();
    await expect(page.locator('.assistant-markdown').filter({ hasText: initial })).toBeVisible();
    const chatId = new URL(page.url()).searchParams.get('chatId')!;
    expect(chatId).toBeTruthy();
    const sessionId = world.ctx.db.getChat(world.userId, chatId)?.acpSessionId;
    expect(sessionId).toBeTruthy();

    const draft = `Work after the ${code} readiness problem`;
    const filename = 'readiness-draft.txt';
    await composer(page).fill(draft);
    await upload(page, filename);
    const messages = `/api/chats/${chatId}/messages`;
    // Exercise the typed transport contract without damaging the packaged
    // runtime on the test machine; retry and final delivery use the actual server.
    const pattern = `**${messages}`;
    await page.route(pattern, (route) => isPost(route.request(), messages)
      ? route.fulfill({ status: 503, json: { error: code, message: reason } })
      : route.fallback());
    const rejected = responseFor(page, messages);
    await send(page).click();
    const failure = await rejected;
    expect(failure.status()).toBe(503);
    const payload = failure.request().postDataJSON();
    await page.unroute(pattern);
    await assertRecoveryActions(page, code);
    await expect(readBanner(page, code)).toContainText(reason);
    await expect(composer(page)).toHaveValue(draft);
    await expect(attached(page, filename)).toBeVisible();
    expect(world.ctx.db.listMessages(world.userId, chatId)
      .filter((message) => message.role === 'user').map((message) => message.contentText)).toEqual([initial]);

    const readyAgain = responseFor(page, `/api/chats/${chatId}/session/retry`);
    await retry(page).click();
    expect((await readyAgain).status()).toBe(200);
    await expect(readBanner(page, code)).toHaveCount(0);
    await expect(composer(page)).toHaveValue(draft);
    await expect(attached(page, filename)).toBeVisible();
    const accepted = responseFor(page, messages);
    await send(page).click();
    const success = await accepted;
    expect(success.status()).toBe(202);
    expect(success.request().postDataJSON()).toMatchObject({ text: draft, attachmentIds: payload.attachmentIds });
    await expect(page.locator('.assistant-markdown').filter({ hasText: draft })).toBeVisible();
    expect(world.ctx.db.getChat(world.userId, chatId)?.acpSessionId).toBe(sessionId);
    expect(resets).toEqual([]);
  });
}
