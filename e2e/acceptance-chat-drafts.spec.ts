import { sidebarAction } from './helpers/sidebarActions.js';
import { expect, test, type Page } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AttachmentRef } from '../server/src/types.js';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

type Draft = { text: string; attachments: AttachmentRef[] };
const composer = (page: Page) => page.getByRole('textbox', { name: 'メッセージ', exact: true });
const send = (page: Page) => page.getByRole('button', { name: /^(送信|フォローアップとして送信)$/ });
const attachment = (page: Page, filename: string) =>
  page.getByRole('button', { name: `${filename} を添付から除外`, exact: true });

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

async function openChat(page: Page, url: string) {
  await page.goto(url);
  await expect(page.locator('.header-bar')).toBeVisible();
  await expect(page).toHaveURL(url);
  await expect(composer(page)).toBeVisible();
  await expect(page.locator('.sync-badge.warn')).toHaveCount(0);
}

async function startOrdinaryChat(page: Page) {
  const header = page.locator('.header-bar').getByRole('button', { name: '新しいチャット', exact: true });
  if (await header.isVisible()) return header.click();
  const toggle = page.getByRole('button', { name: 'メニューを開く', exact: true });
  if (await toggle.isVisible() && !(await page.locator('.sidebar.open').isVisible())) await toggle.click();
  await page.locator('.sidebar').getByRole('button', { name: /^(新規チャット|新しいチャット)$/ }).click();
}

type ChatFixture = Awaited<ReturnType<typeof createTestServer>> &
  Awaited<ReturnType<typeof registerAndSeedAgy>> & { chatId: string; url: string };

const scenario = test.extend<{ chat: ChatFixture }>({
  chat: async ({ page }, use) => {
    const server = await createTestServer({ installDocRuntime: 'off' });
    try {
      const account = await registerAndSeedAgy(server, 'acceptance_drafts', 'user:acceptance-drafts');
      const created = await account.client.request<{ chat: { id: string } }>('POST', '/api/chats', {
        title: 'Chat acceptance',
      });
      expect(created.status).toBe(201);
      const chatId = created.data.chat.id;
      const url = `${server.baseUrl}/?chatId=${encodeURIComponent(chatId)}`;
      // Sign in through the product before navigating with the authenticated chat deep link.
      await page.goto(server.baseUrl);
      await page.getByLabel('ユーザー名').fill('acceptance_drafts');
      await page.getByLabel('パスワード').fill('password123');
      await page.getByRole('button', { name: 'ログイン', exact: true }).click();
      await expect(page.locator('.header-bar')).toBeVisible();
      await openChat(page, url);
      await use({ ...server, ...account, chatId, url });
    } finally {
      await server.cleanup();
    }
  },
});

async function upload(page: Page, filename: string) {
  await page.locator('.composer-box input[type=file]').setInputFiles({
    name: filename,
    mimeType: 'text/plain',
    buffer: Buffer.from(`Contents of ${filename}\n`),
  });
  await expect(attachment(page, filename)).toBeVisible();
}

async function createRecoveryDraft(chat: ChatFixture, label: string): Promise<Draft> {
  const filename = `${label.toLowerCase().replaceAll(' ', '-')}.txt`;
  const { artifact } = await chat.ctx.artifactService.createArtifact({
    userId: chat.userId,
    chatId: chat.chatId,
    scopeKind: 'chat',
    relPath: filename,
    content: Buffer.from(label),
    actorKind: 'user',
  });
  return {
    text: label,
    attachments: [{
      artifactId: artifact.id,
      filename,
      mimeType: 'text/plain',
      sizeBytes: Buffer.byteLength(label),
      relPath: filename,
      previewKind: 'code',
    }],
  };
}

function emitRecoverable(chat: ChatFixture, draft: Draft) {
  // Initial recovery state is seeded at the real persisted WS boundary. The subsequent
  // composer transitions and sends use product controls and the real HTTP/DB paths.
  chat.ctx.hub.emitDurable({
    type: 'run.finished',
    userId: chat.userId,
    chatId: chat.chatId,
    payload: { errorCode: 'ATTACHMENT_PREPARE_FAILED', unsentInput: draft },
  });
}

async function expectDraft(page: Page, draft: Draft) {
  await expect(composer(page)).toHaveValue(draft.text);
  await expect(page.locator('.attachment-grid--draft .attachment-tile')).toHaveCount(draft.attachments.length);
  for (const file of draft.attachments) {
    await expect(attachment(page, file.filename)).toBeVisible();
  }
}

scenario('[C01] product chat streams, joins another tab, sends next turn, and reloads both messages', async ({ page, chat }) => {
  const first = '[ACCEPTANCE_CHAT_STREAM] Acceptance chat first';
  const second = 'Acceptance chat second';
  const filename = 'actor-attachment.txt';
  const workspace = chat.ctx.db.getChat(chat.userId, chat.chatId)?.workspaceDir;
  if (!workspace) throw new Error('Chat workspace was not created');
  const releaseFile = path.join(workspace, '.acceptance-chat-stream-release');
  let released = false;
  const releaseStream = async () => {
    if (released) return;
    await writeFile(releaseFile, '');
    released = true;
  };
  // Observe exact browser-delivered deltas from the authenticated product socket.
  const chunks: string[] = [];
  page.on('websocket', (socket) => socket.on('framereceived', ({ payload }) => {
    if (typeof payload !== 'string') return;
    const msg = JSON.parse(payload);
    if (msg.kind === 'ephemeral' && msg.event?.type === 'run.delta' &&
        msg.event.chatId === chat.chatId && msg.event.payload?.field === 'content') {
      chunks.push(msg.event.payload.chunk);
    }
  }));
  await openChat(page, chat.url);
  await composer(page).fill(first);
  await upload(page, filename);
  await send(page).click();
  await expect(page.getByRole('button', { name: /停止/ })).toBeVisible();

  const tab = await page.context().newPage();
  try {
    await openChat(tab, chat.url);
    const row = tab.locator('.msg-row.user').filter({ hasText: first });
    await expect(row.getByRole('button', { name: filename })).toBeVisible();
    await expect.poll(() => chunks.length).toBe(1);
    await releaseStream();
    await expect.poll(() => chunks.length).toBeGreaterThan(1);
    await expect.poll(() => chunks.join('')).toContain(filename);
    await expect(tab.locator('.assistant-markdown').filter({ hasText: first })).toContainText(filename);
    await expect(tab.locator('.assistant-markdown .stream-cursor')).toHaveCount(0);

    await composer(tab).fill(second);
    await send(tab).click();
    for (const surface of [page, tab]) {
      await expect(surface.locator('.msg-row.user').filter({ hasText: second })).toHaveCount(1);
      await expect(surface.locator('.assistant-markdown').filter({ hasText: second })).toContainText(second);
    }
    await expect.poll(() => chat.ctx.db.listMessages(chat.userId, chat.chatId).map(
      ({ role, status }) => [role, status]
    )).toEqual([
      ['user', 'completed'], ['assistant', 'completed'],
      ['user', 'completed'], ['assistant', 'completed'],
    ]);

    await tab.reload();
    await expect(tab.locator('.msg-row.user')).toHaveCount(2);
    await expect(tab.locator('.msg-row.user').filter({ hasText: first }).getByRole('button', { name: filename })).toBeVisible();
    await expect(tab.locator('.assistant-markdown').filter({ hasText: second })).toBeVisible();
  } finally {
    await releaseStream();
    await tab.close();
  }
});

for (const outcome of ['send', 'clear', 'reject'] as const) {
  scenario(`[C02] recovery queue keeps two text+attachment groups distinct after ${outcome}`, async ({ page, chat }) => {
    // Promote the initially empty chat through the product before seeding recovery events.
    await composer(page).fill('Establish draft recovery chat');
    await send(page).click();
    await expect.poll(() => chat.ctx.db.listMessages(chat.userId, chat.chatId).map(({ status }) => status))
      .toEqual(['completed', 'completed']);
    await expect(page.locator('.header-title-fallback')).toHaveText('Chat acceptance');
    const a = await createRecoveryDraft(chat, 'Recovered A');
    const b = await createRecoveryDraft(chat, 'Recovered B');
    emitRecoverable(chat, a);
    await expectDraft(page, a);
    emitRecoverable(chat, b);
    await expect(page.getByRole('button', { name: '前回の依頼を復元' })).toBeVisible();

    if (outcome === 'clear') {
      await composer(page).clear();
      await attachment(page, a.attachments[0].filename).click();
    } else {
      if (outcome === 'reject') {
        await page.route(`**/api/chats/${chat.chatId}/messages`, async (route) => {
          if (route.request().method() !== 'POST') return route.continue();
          await route.fulfill({ status: 422, json: { error: 'ATTACHMENT_PREPARE_FAILED', message: '添付の準備に失敗しました' } });
        }, { times: 1 });
      }
      await send(page).click();
    }

    if (outcome === 'reject') {
      await expect(page.getByText('添付の準備に失敗しました', { exact: true })).toBeVisible();
      await expectDraft(page, a);
      await expect(page.getByRole('button', { name: '前回の依頼を復元' })).toBeVisible();
      expect(chat.ctx.db.listMessages(chat.userId, chat.chatId)).toHaveLength(2);
      // B must still be the next recovered item.
      await composer(page).clear();
      await attachment(page, a.attachments[0].filename).click();
    }
    await expectDraft(page, b);
    await expect(attachment(page, a.attachments[0].filename)).toHaveCount(0);
    if (outcome === 'send') {
      const row = page.locator('.msg-row.user').filter({ hasText: a.text });
      await expect(row.getByRole('button', { name: a.attachments[0].filename })).toBeVisible();
    }
  });
}

scenario('[C03] rejected in-flight send preserves fresh draft and recovers the original with its attachment', async ({ page, chat }) => {
  const a = 'Submitted A pending';
  const b = 'Fresh B pending';
  await composer(page).fill(a);
  await upload(page, 'submitted-a.txt');

  const seen = deferred();
  const release = deferred();
  await page.route(`**/api/chats/${chat.chatId}/messages`, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    seen.resolve();
    await release.promise;
    await route.fulfill({ status: 422, json: { error: 'ATTACHMENT_PREPARE_FAILED', message: '添付の準備に失敗しました' } });
  }, { times: 1 });
  try {
    await send(page).click();
    await seen.promise;
    await composer(page).fill(b);
    await upload(page, 'fresh-b.txt');
  } finally {
    release.resolve();
  }
  await expect(page.getByText('添付の準備に失敗しました', { exact: true })).toBeVisible();
  await expect(composer(page)).toHaveValue(b);
  await expect(attachment(page, 'fresh-b.txt')).toBeVisible();
  await expect(attachment(page, 'submitted-a.txt')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '前回の依頼を復元' })).toBeVisible();
  expect(chat.ctx.db.listMessages(chat.userId, chat.chatId)).toHaveLength(0);

  await page.getByRole('button', { name: '前回の依頼を復元' }).click();
  await expect(composer(page)).toHaveValue(a);
  await expect(attachment(page, 'submitted-a.txt')).toBeVisible();
  await expect(attachment(page, 'fresh-b.txt')).toHaveCount(0);
  await composer(page).clear();
  await attachment(page, 'submitted-a.txt').click();
  await expect(composer(page)).toHaveValue(b);
  await expect(attachment(page, 'fresh-b.txt')).toBeVisible();
  await expect(attachment(page, 'submitted-a.txt')).toHaveCount(0);
});


scenario('[C03] a lost accepted response is replayed with the same id and persists one turn', async ({ page, chat }) => {
  const original = 'Submitted A accepted but unacknowledged';
  await composer(page).fill(original);
  await upload(page, 'accepted-a.txt');

  const ids: string[] = [];
  await page.route(`**/api/chats/${chat.chatId}/messages`, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    ids.push(route.request().postDataJSON().clientMessageId);
    if (ids.length === 1) {
      const accepted = await route.fetch();
      expect(accepted.status()).toBe(202);
      await route.abort('failed');
    } else {
      await route.continue();
    }
  });
  await send(page).click();

  await expect.poll(() => ids.length).toBe(2);
  expect(ids[0]).toBeTruthy();
  expect(ids[1]).toBe(ids[0]);
  await expect(composer(page)).toHaveValue('');
  await expect(page.locator('.msg-row.user').filter({ hasText: original })).toHaveCount(1);
  await expect.poll(() => chat.ctx.db.listMessages(chat.userId, chat.chatId).map(
    ({ role, status }) => [role, status]
  )).toEqual([['user', 'completed'], ['assistant', 'completed']]);
});

async function disconnectProductSocket(page: Page) {
  // The HTTP server still runs the turn; this selectively removes live receipts to
  // exercise reconciliation rather than accidentally passing on a WS acknowledgement.
  await page.routeWebSocket((url) => url.pathname === '/api/ws', async (socket) => {
    await socket.close({ code: 1011, reason: 'test: withhold WS acknowledgement' });
  });
  await page.reload();
  await expect(composer(page)).toBeVisible();
  await expect(page.locator('.sync-badge.warn')).toBeVisible();
}

async function dropTwoAcceptedResponses(
  page: Page,
  chat: ChatFixture,
  beforeFirstDelivery?: Promise<void>,
  holdExplicitRetry?: { accepted: () => void; release: Promise<void> },
) {
  const posts: Array<{ clientMessageId: string; text: string; attachmentIds: string[] }> = [];
  const receiptId = deferred();
  await page.route(`**/api/chats/${chat.chatId}/messages`, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const payload = route.request().postDataJSON();
    posts.push(payload);
    const i = posts.length;
    if (i <= 2) {
      if (i === 1) {
        receiptId.resolve();
        await beforeFirstDelivery;
      }
      const response = await route.fetch();
      expect(response.status()).toBe(i === 1 ? 202 : 200);
      await route.abort('failed');
    } else if (holdExplicitRetry && i === 3) {
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      expect(await response.json()).toMatchObject({
        deduplicated: true,
        userMessage: { clientMessageId: posts[0].clientMessageId },
      });
      holdExplicitRetry.accepted();
      await holdExplicitRetry.release;
      await route.fulfill({ response });
    } else {
      await route.continue();
    }
  });
  return { posts, firstStarted: receiptId.promise };
}

const unconfirmedPrompt = (page: Page) => page.locator('[data-unconfirmed-prompt]');
const retrySamePrompt = (page: Page) => page.getByRole('button', { name: '同じ依頼を再試行', exact: true });

scenario('[C13] two lost accepted responses reconcile through the authoritative committed receipt', async ({ page, chat }) => {
  await disconnectProductSocket(page);
  const original = 'C13 accepted original';
  await composer(page).fill(original);
  await upload(page, 'accepted-original.txt');
  const { posts } = await dropTwoAcceptedResponses(page, chat);
  const receipt = page.waitForResponse((response) => response.ok() && response.url().endsWith('/receipt'));
  await send(page).click();
  const response = await (await receipt).json();
  expect(response.receipt.userMessage.clientMessageId).toBe(posts[0].clientMessageId);
  expect(posts).toHaveLength(2);
  expect(posts[1]).toEqual(posts[0]);

  await expect(page.locator('.msg-row.user').filter({ hasText: original })).toHaveCount(1);
  await expect(composer(page)).toHaveValue('');
  await expect(unconfirmedPrompt(page)).toHaveCount(0);
  expect(chat.ctx.db.listMessages(chat.userId, chat.chatId).filter((message) => message.role === 'user'))
    .toHaveLength(1);
});

scenario('[C13] unavailable receipt keeps same id, original attachment, and new draft across chat switches', async ({ page, chat }) => {
  await disconnectProductSocket(page);
  const release = deferred();
  const retryAccepted = deferred();
  const releaseRetry = deferred();
  const { posts, firstStarted } = await dropTwoAcceptedResponses(page, chat, release.promise, {
    accepted: retryAccepted.resolve,
    release: releaseRetry.promise,
  });
  await page.route(`**/api/chats/${chat.chatId}/messages/*/receipt`, (route) => route.abort('failed'));

  const original = 'C13 switch original';
  const newDraft = 'C13 switch unrelated draft';
  await composer(page).fill(original);
  await upload(page, 'switch-original.txt');
  try {
    await send(page).click();
    await firstStarted;
    await composer(page).fill(newDraft);
    await upload(page, 'switch-unrelated.txt');
  } finally {
    release.resolve();
  }
  await expect(retrySamePrompt(page)).toBeVisible();
  await expect(unconfirmedPrompt(page)).toContainText('switch-original.txt');
  await expect(composer(page)).toHaveValue(newDraft);
  await expect(attachment(page, 'switch-unrelated.txt')).toBeVisible();
  await expect(attachment(page, 'switch-original.txt')).toHaveCount(0);

  await page.route(`**/api/chats/${chat.chatId}`, async (route) => {
    if (route.request().method() === 'GET') await route.abort('failed');
    else await route.continue();
  });
  await startOrdinaryChat(page);
  await expect(composer(page)).toHaveValue('');
  await expect(retrySamePrompt(page)).toHaveCount(0);
  await page.getByRole('button', { name: '送信結果を確認できないチャットを開く', exact: true }).click();
  await expect(composer(page)).toHaveValue(newDraft);
  await expect(attachment(page, 'switch-unrelated.txt')).toBeVisible();
  try {
    await retrySamePrompt(page).click();
    await retryAccepted.promise;
    // The retry button changes label before the HTTP result reaches the
    // browser. That is not proof the original intent has been confirmed.
    await expect(unconfirmedPrompt(page).getByRole('button', { name: '送信結果を確認中…', exact: true }))
      .toBeDisabled();
    expect(posts).toEqual([posts[0], posts[0], posts[0]]);
    await expect(composer(page)).toHaveValue(newDraft);
    await expect(attachment(page, 'switch-unrelated.txt')).toBeVisible();
  } finally {
    releaseRetry.resolve();
  }
  await expect(unconfirmedPrompt(page)).toHaveCount(0);
  await expect(page.locator('.msg-row.user').filter({ hasText: original })).toHaveCount(1);
  expect(chat.ctx.db.listMessages(chat.userId, chat.chatId)
    .filter((message) => message.role === 'user')).toMatchObject([{
    clientMessageId: posts[0].clientMessageId,
    contentText: original,
    attachments: [{ artifactId: posts[0].attachmentIds[0], filename: 'switch-original.txt' }],
  }]);
  await expect(composer(page)).toHaveValue(newDraft);
  await expect(attachment(page, 'switch-unrelated.txt')).toBeVisible();
});

scenario('[C13] unresolved receipt survives browser reload and explicit retry never creates another message', async ({ page, chat }) => {
  await disconnectProductSocket(page);
  const { posts } = await dropTwoAcceptedResponses(page, chat);
  await page.route(`**/api/chats/${chat.chatId}/messages/*/receipt`, (route) => route.abort('failed'));
  await composer(page).fill('C13 reload retained original');
  await upload(page, 'reload-original.txt');
  await send(page).click();
  await expect(retrySamePrompt(page)).toBeVisible();

  // Reload without access to the positively acknowledged chat state. The pending
  // intent itself must have been retained before the first POST, not restored as a draft.
  await page.route(`**/api/chats/${chat.chatId}`, async (route) => {
    if (route.request().method() === 'GET') await route.abort('failed');
    else await route.continue();
  });
  await page.reload();
  await expect(retrySamePrompt(page)).toBeVisible();
  await expect(composer(page)).toHaveValue('');
  await expect(unconfirmedPrompt(page)).toContainText('reload-original.txt');
  await retrySamePrompt(page).click();
  await expect(unconfirmedPrompt(page)).toHaveCount(0);
  expect(posts).toHaveLength(3);
  expect(posts[2]).toEqual(posts[0]);
  const persisted = chat.ctx.db.listMessages(chat.userId, chat.chatId).filter((message) => message.role === 'user');
  expect(persisted).toHaveLength(1);
  expect(persisted[0].clientMessageId).toBe(posts[0].clientMessageId);
});

scenario('[C13] deleting the chat in another tab retains the unresolved request text but disables replay', async ({ page, chat }) => {
  // Keep durable deletion events live, while deliberately withholding only the
  // message-created receipt from this actor without creating a sequence gap.
  await page.routeWebSocket((url) => url.pathname === '/api/ws', (socket) => {
    const server = socket.connectToServer();
    const hideReceipt = (event: { type: string; chatId?: string }) =>
      event.type === 'message.created' && event.chatId === chat.chatId
        ? { ...event, type: 'test.receipt-withheld', payload: {} }
        : event;
    server.onMessage((wire) => {
      const frame = JSON.parse(String(wire));
      if (frame.kind === 'event') frame.event = hideReceipt(frame.event);
      if (frame.kind === 'hello') frame.events = frame.events.map(hideReceipt);
      socket.send(JSON.stringify(frame));
    });
  });
  await openChat(page, chat.url);
  const { posts } = await dropTwoAcceptedResponses(page, chat);
  await page.route(`**/api/chats/${chat.chatId}/messages/*/receipt`, (route) => route.abort('failed'));
  const original = 'C13 deleted chat original\n' + 'retained in full '.repeat(10);
  await composer(page).fill(original);
  await upload(page, 'deleted-target.txt');
  await send(page).click();
  await expect(retrySamePrompt(page)).toBeVisible();

  const other = await page.context().newPage();
  try {
    await openChat(other, chat.url);
    const sidebar = other.locator('.sidebar');
    const toggle = other.getByRole('button', { name: 'メニューを開く' });
    if (await toggle.isVisible() && !(await sidebar.evaluate((element) => element.classList.contains('open')))) {
      await toggle.click();
    }
    const title = chat.ctx.db.getChat(chat.userId, chat.chatId)!.title;
    const row = sidebar.locator('.chat-item').filter({ has: other.getByRole('button', { name: title, exact: true }) });
    const remove = await sidebarAction(other, row, title, 'delete');
    await Promise.all([
      other.waitForEvent('dialog').then((dialog) => dialog.accept()),
      remove.click(),
    ]);
    await expect.poll(() => chat.ctx.db.getChat(chat.userId, chat.chatId) ?? null).toBeNull();
    await page.bringToFront();
    const recovered = page.getByRole('textbox', { name: '再試行できない依頼の本文' });
    // The WebSocket deletion should transition without user-triggered Retry or reload.
    await expect(recovered).toHaveValue(original);
    await expect(retrySamePrompt(page)).toHaveCount(0);
    await expect(unconfirmedPrompt(page)).toContainText('deleted-target.txt');
    await expect(composer(page)).toHaveValue('');
    await page.reload();
    await expect(recovered).toHaveValue(original);
    await page.getByRole('button', { name: 'この依頼を破棄', exact: true }).click();
    await expect(unconfirmedPrompt(page)).toHaveCount(0);
    await page.reload();
    await expect(unconfirmedPrompt(page)).toHaveCount(0);
    expect(posts).toHaveLength(2);
  } finally {
    await other.close();
  }
});

const retryFailures = [
  { code: 'SESSION_RESTORE_FAILED', status: 502, message: '前のセッションを復元できません。' },
  { code: 'AGY_AUTH_REQUIRED', status: 403, message: 'メッセージ送信の前にAntigravity公式認証を完了してください。' },
  { code: 'ATTACHMENT_PREPARE_FAILED', status: 422, message: '添付ファイルの準備に失敗しました。' },
] as const;

for (const failure of retryFailures) {
  scenario(`[C13] explicit retry shows ${failure.code} and preserves the original id`, async ({ page, chat }) => {
    await disconnectProductSocket(page);
    const { posts } = await dropTwoAcceptedResponses(page, chat);
    await page.route(`**/api/chats/${chat.chatId}/messages/*/receipt`, (route) => route.abort('failed'));
    const original = 'C13 original with retry obstacle';
    await composer(page).fill(original);
    await upload(page, 'blocked-original.txt');
    await send(page).click();
    await expect(retrySamePrompt(page)).toBeVisible();
    await composer(page).fill('An independent new draft');
    const postPattern = `**/api/chats/${chat.chatId}/messages`;
    const withholdAcceptance = async (route: import('@playwright/test').Route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      posts.push(route.request().postDataJSON());
      await route.fulfill({
        status: failure.status,
        json: { error: failure.code, message: failure.message, sessionId: 'retained-session' },
      });
    };
    await page.route(postPattern, withholdAcceptance);
    await retrySamePrompt(page).click();
    await expect(unconfirmedPrompt(page)).toContainText(failure.message);
    if (failure.code === 'SESSION_RESTORE_FAILED') {
      const recovery = page.locator('[data-session-restore-error]');
      await expect(recovery).toContainText('retained-session');
      await expect(recovery.getByRole('button', { name: '復元を再試行', exact: true })).toBeVisible();
      await expect(recovery.getByRole('button', { name: '新しい会話に切り替え', exact: true })).toBeVisible();
    }
    await expect(composer(page)).toHaveValue('An independent new draft');
    await page.unroute(postPattern, withholdAcceptance);
    await retrySamePrompt(page).click();
    await expect(unconfirmedPrompt(page)).toHaveCount(0);
    expect(posts).toHaveLength(4);
    for (const request of posts.slice(1)) expect(request).toEqual(posts[0]);
    expect(chat.ctx.db.listMessages(chat.userId, chat.chatId)
      .filter((message) => message.role === 'user').map((message) => message.contentText)).toEqual([original]);
    await expect(composer(page)).toHaveValue('An independent new draft');
  });
}

scenario('[C14] unsent text and attachment survive reload, and confirmed send clears only that chat draft', async ({ page, chat }) => {
  const original = 'Draft typed by the actor before reloading';
  const filename = 'reload-attachment.txt';
  const second = await chat.client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Unrelated draft' });
  const secondUrl = `${chat.baseUrl}/?chatId=${second.data.chat.id}`;
  await openChat(page, secondUrl);
  await composer(page).fill('Text in the unrelated chat');
  await upload(page, 'keep-in-other-chat.txt');

  await openChat(page, chat.url);
  await composer(page).fill(original);
  await upload(page, filename);
  await page.reload();
  await expect(page).toHaveURL(chat.url);
  await expect(composer(page)).toHaveValue(original);
  await expect(attachment(page, filename)).toBeVisible();
  await expect(attachment(page, 'keep-in-other-chat.txt')).toHaveCount(0);
  expect(chat.ctx.db.listMessages(chat.userId, chat.chatId)).toHaveLength(0);

  await send(page).click();
  await expect(page.locator('.assistant-markdown').filter({ hasText: original })).toBeVisible();
  await page.reload();
  await expect(page.locator('.msg-row.user .user-text').filter({ hasText: original })).toHaveCount(1);
  await expect(composer(page)).toHaveValue('');
  await expect(attachment(page, filename)).toHaveCount(0);
  await openChat(page, secondUrl);
  await expect(composer(page)).toHaveValue('Text in the unrelated chat');
  await expect(attachment(page, 'keep-in-other-chat.txt')).toBeVisible();

  // Another tab deletes the original chat after it acquires a new unsent draft.
  // Deletion must invalidate only that draft, not its off-chat sibling.
  await openChat(page, chat.url);
  await composer(page).fill('Delete together with the owning chat');
  const otherTab = await page.context().newPage();
  try {
    await openChat(otherTab, chat.url);
    const sidebar = otherTab.locator('.sidebar');
    const toggle = otherTab.getByRole('button', { name: 'メニューを開く', exact: true });
    if (await toggle.isVisible() && !(await sidebar.evaluate((element) => element.classList.contains('open')))) {
      await toggle.click();
    }
    const title = chat.ctx.db.getChat(chat.userId, chat.chatId)!.title;
    const row = sidebar.locator('.chat-item').filter({ has: otherTab.getByRole('button', { name: title, exact: true }) });
    const remove = await sidebarAction(otherTab, row, title, 'delete');
    await Promise.all([
      otherTab.waitForEvent('dialog').then((dialog) => dialog.accept()),
      remove.click(),
    ]);
    await page.bringToFront();
    await expect.poll(() => new URL(page.url()).searchParams.get('chatId')).toBeNull();
    await expect(composer(page)).toHaveValue('');
    await openChat(page, secondUrl);
    await expect(composer(page)).toHaveValue('Text in the unrelated chat');
    await expect(attachment(page, 'keep-in-other-chat.txt')).toBeVisible();
    expect(chat.ctx.db.getChat(chat.userId, chat.chatId)).toBeNull();
  } finally {
    await otherTab.close();
  }
});

async function signOut(page: Page) {
  const sidebar = page.getByRole('button', { name: 'メニューを開く', exact: true });
  if (await sidebar.isVisible() && !(await page.locator('.sidebar.open').isVisible())) await sidebar.click();
  await page.getByRole('button', { name: '設定を開く', exact: true }).click();
  const settings = page.getByRole('dialog', { name: '設定', exact: true });
  await settings.getByRole('button', { name: 'アカウント', exact: true }).click();
  await settings.getByRole('button', { name: 'ログアウト', exact: true }).click();
  // The administrator's username and password inputs remain mounted until logout is acknowledged.
  await expect(settings).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'ログイン', exact: true })).toBeVisible();
}
async function signIn(page: Page, name: string) {
  await page.getByLabel('ユーザー名').fill(name);
  await page.getByLabel('パスワード').fill('password123');
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
  await expect(composer(page)).toBeVisible();
}

scenario('[C14] a first attachment keeps the unsent chat reachable after reload without mixing account drafts', async ({ page, chat }) => {
  const filename = 'new-chat-preserved.txt';
  const original = 'First draft before a chat exists';
  await startOrdinaryChat(page);
  await composer(page).fill(original);
  await upload(page, filename);
  await expect.poll(() => new URL(page.url()).searchParams.get('chatId')).not.toBeNull();
  const materializedUrl = page.url();
  expect(materializedUrl).not.toBe(chat.url);
  await page.reload();
  await expect(page).toHaveURL(materializedUrl);
  await expect(composer(page)).toHaveValue(original);
  await expect(attachment(page, filename)).toBeVisible();

  await registerAndSeedAgy(chat, 'other_draft_actor', 'user:other-draft-actor');
  await signOut(page);
  await signIn(page, 'other_draft_actor');
  await expect(composer(page)).toHaveValue('');
  await expect(attachment(page, filename)).toHaveCount(0);
  await composer(page).fill('Draft for the second Web user');
  await signOut(page);
  await signIn(page, 'acceptance_drafts');
  await openChat(page, materializedUrl);
  await expect(composer(page)).toHaveValue(original);
  await expect(attachment(page, filename)).toBeVisible();
});

scenario('[C14] blocked draft storage requests a leave warning while preserving live input', async ({ page, chat }) => {
  await page.addInitScript(() => {
    const save = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key.startsWith('agy-chat:composer-draft:')) throw new DOMException('Test storage refusal', 'QuotaExceededError');
      return save.call(this, key, value);
    };
  });
  await page.reload();
  await expect(page).toHaveURL(chat.url);
  await composer(page).fill('Draft cannot be written to storage');
  await expect.poll(() => page.evaluate(() => {
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    return unload.defaultPrevented;
  })).toBe(true);
  await expect(composer(page)).toHaveValue('Draft cannot be written to storage');
});

scenario('[C14] cancelling a partial streamed answer keeps its content and cancellation status after reload', async ({ page, chat }) => {
  await composer(page).fill('[ACCEPTANCE_CHAT_STREAM] Keep this interrupted answer');
  await send(page).click();
  const response = page.locator('.msg-row.assistant').filter({ has: page.locator('.assistant-markdown') });
  await expect(response.locator('.stream-cursor')).toBeVisible();
  const partial = (await response.locator('.assistant-markdown').innerText()).trim();
  expect(partial).not.toBe('');
  const toggle = page.locator('input[switch][aria-label="生成・キューを停止"]');
  const stop = page.getByRole('button', { name: /^(生成を停止|待機を取り消す)$/ });
  if (await toggle.isVisible()) await toggle.click();
  else await stop.click();
  await expect(response.getByText('（生成がキャンセルされました）', { exact: true })).toBeVisible();
  await expect(response.locator('.assistant-markdown')).toHaveText(partial);
  await expect.poll(() => chat.ctx.db.listMessages(chat.userId, chat.chatId)
    .find((message) => message.role === 'assistant')?.status).toBe('cancelled');
  await page.reload();
  await expect(response.locator('.assistant-markdown')).toHaveText(partial);
  await expect(response.getByText('（生成がキャンセルされました）', { exact: true })).toBeVisible();
});

for (const phase of ['chat creation', 'attachment upload'] as const) {
  scenario(`[C14] switching drafts during ${phase} keeps the first attachment with its original chat`, async ({ page, chat }) => {
    const original = `Original draft during ${phase}`;
    const replacement = `Separate draft during ${phase}`;
    const filename = 'stay-with-original.txt';
    const gate = deferred();
    const release = deferred();
    const originalChatCreated = page.waitForResponse((response) =>
      response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/chats');
    const attachmentDelivered = page.waitForResponse((response) =>
      response.request().method() === 'POST' && /\/api\/chats\/[^/]+\/attachments$/.test(new URL(response.url()).pathname));
    const pattern = phase === 'chat creation' ? '**/api/chats' : '**/api/chats/*/attachments';
    await page.route(pattern, async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      gate.resolve();
      await release.promise;
      await route.continue();
    });
    await startOrdinaryChat(page);
    await composer(page).fill(original);
    try {
      await page.locator('.composer-box input[type=file]').setInputFiles({
        name: filename, mimeType: 'text/plain', buffer: Buffer.from('Attachment ownership\n'),
      });
      await gate.promise;
      await startOrdinaryChat(page);
      await expect(composer(page)).toBeEditable();
    } finally {
      release.resolve();
    }
    const created = await originalChatCreated;
    expect(created.status()).toBe(201);
    const originalId = (await created.json()).chat.id;
    expect(originalId).toBeTruthy();
    const storedFile = await attachmentDelivered;
    expect(storedFile.status()).toBe(201);
    expect(new URL(storedFile.url()).pathname).toBe(`/api/chats/${originalId}/attachments`);
    await expect(composer(page)).toHaveValue('');
    await composer(page).fill(replacement);
    await expect(composer(page)).toHaveValue(replacement);
    await expect(attachment(page, filename)).toHaveCount(0);
    // The only attachment request is complete; wait for browser persistence
    // before navigating, rather than racing the attachment response handler.
    await expect.poll(() => page.evaluate((chatId) =>
      Object.keys(sessionStorage).some((key) => key.startsWith('agy-chat:composer-draft:') && key.endsWith(':' + chatId) &&
        !!JSON.parse(sessionStorage.getItem(key) ?? 'null')?.attachments?.length), originalId)).toBe(true);
    await openChat(page, `${chat.baseUrl}/?chatId=${originalId}`);
    await expect(composer(page)).toHaveValue(original);
    await expect(attachment(page, filename)).toBeVisible();
    await send(page).click();
    await expect(page.locator('.assistant-markdown').filter({ hasText: original })).toBeVisible();
    expect(chat.ctx.db.listMessages(chat.userId, originalId).find((message) => message.role === 'user')
      ?.attachments.map((file) => file.filename)).toEqual([filename]);
  });
}

scenario('[C14] a new project draft keeps its project on reload and never silently sends into a deleted project', async ({ page, chat }) => {
  const first = await chat.client.request<{ project: { id: string } }>('POST', '/api/projects', { name: 'Draft project preserved' });
  const second = await chat.client.request<{ project: { id: string } }>('POST', '/api/projects', { name: 'Draft project removed' });
  expect(first.status).toBe(201);
  expect(second.status).toBe(201);
  const openProjectHome = async (name: string) => {
    const toggle = page.getByRole('button', { name: 'メニューを開く', exact: true });
    if (await toggle.isVisible() && !(await page.locator('.sidebar.open').isVisible())) await toggle.click();
    const row = page.locator('.project-row').filter({ hasText: name });
    await (await sidebarAction(page, row, name, 'project-home')).click();
    const home = page.locator('[data-project-hub]');
    const chatsTab = home.getByRole('tab', { name: 'チャット', exact: true });
    await expect(chatsTab).toHaveAttribute('aria-selected', 'true');
    await home.getByRole('tab', { name: '情報源', exact: true }).click();
    await expect(home.getByRole('tabpanel', { name: '情報源', exact: true })).toBeVisible();
    await chatsTab.click();
    await expect(home.getByRole('tabpanel', { name: 'チャット', exact: true })).toBeVisible();
    return home;
  };
  const startInProject = async (name: string) => {
    const home = await openProjectHome(name);
    await home.getByLabel('プロジェクトの操作').click();
    await home.getByRole('button', { name: '新規チャット', exact: true }).click();
    await expect.poll(() => new URL(page.url()).searchParams.get('chatId')).toBeNull();
  };

  await startInProject('Draft project preserved');
  const original = 'Text-only draft routed into its original project';
  await composer(page).fill(original);
  await page.reload();
  await expect(composer(page)).toHaveValue(original);
  const createdResponse = page.waitForResponse((response) =>
    response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/chats');
  await send(page).click();
  const created = await createdResponse;
  expect(created.status()).toBe(201);
  expect(created.request().postDataJSON()).toMatchObject({ projectId: first.data.project.id });
  const createdId = (await created.json()).chat.id;
  await expect(page.locator('.assistant-markdown').filter({ hasText: original })).toBeVisible();
  expect(chat.ctx.db.getChat(chat.userId, createdId)?.projectId).toBe(first.data.project.id);

  const firstHome = await openProjectHome('Draft project preserved');
  await expect(firstHome.locator('.chat-row-text small')).toHaveText(original);
  await firstHome.getByRole('button', { name: '元のチャットに戻る' }).click();
  await startInProject('Draft project removed');
  const missing = 'Do not send this project draft in an ordinary chat';
  await composer(page).fill(missing);
  expect((await chat.client.request('DELETE', `/api/projects/${second.data.project.id}`)).status).toBe(200);
  await expect(page.getByText(/下書きのプロジェクトは削除/)).toBeVisible();
  await page.reload();
  await expect(composer(page)).toHaveValue(missing);
  const rejectedResponse = page.waitForResponse((response) =>
    response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/chats');
  await send(page).click();
  const rejected = await rejectedResponse;
  expect(rejected.status()).toBe(404);
  expect(rejected.request().postDataJSON()).toMatchObject({ projectId: second.data.project.id });
  expect((await rejected.json()).error).toBe('PROJECT_NOT_FOUND');
  await expect(composer(page)).toHaveValue(missing);
  expect(chat.ctx.db.listChats(chat.userId).map((item) => item.id)).toEqual([createdId]);
});

for (const destination of ['a created chat', 'no created chat'] as const) {
  scenario(`[C14] failed first send with ${destination} recovers the original project without replacing the new draft`, async ({ page, chat }) => {
    const alice = await chat.client.request<{ project: { id: string } }>('POST', '/api/projects', { name: 'First prompt project A' });
    const bob = await chat.client.request<{ project: { id: string } }>('POST', '/api/projects', { name: 'New draft project B' });
    const startInProject = async (name: string) => {
      const toggle = page.getByRole('button', { name: 'メニューを開く', exact: true });
      if (await toggle.isVisible() && !(await page.locator('.sidebar.open').isVisible())) await toggle.click();
      const row = page.locator('.project-row').filter({ hasText: name });
      await (await sidebarAction(page, row, name, 'project-home')).click();
      const home = page.locator('[data-project-hub]');
      await home.getByLabel('プロジェクトの操作').click();
      await home.getByRole('button', { name: '新規チャット', exact: true }).click();
    };
    const first = 'Original first prompt from project A';
    const fresh = 'A separate project B draft';
    await startInProject('First prompt project A');
    await composer(page).fill(first);
    const queued = deferred();
    const release = deferred();
    let shellId: string | undefined;
    const failure = { code: 'BUILTIN_MCP_STARTUP_FAILED', message: '内蔵MCPを準備できませんでした。' };
    const intercept = async (route: import('@playwright/test').Route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      if (destination === 'a created chat') {
        const result = await route.fetch();
        expect(result.status()).toBe(201);
        const created = await result.json();
        shellId = created.chat.id;
        queued.resolve();
        await release.promise;
        await route.fulfill({ response: result, json: { ...created, builtinReadinessError: failure } });
      } else {
        queued.resolve();
        await release.promise;
        await route.fulfill({ status: 503, json: { error: failure.code, message: failure.message } });
      }
    };
    await page.route('**/api/chats', intercept);
    const rejected = page.waitForResponse((response) =>
      response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/chats');
    try {
      await send(page).click();
      await queued.promise;
      await startInProject('New draft project B');
      await composer(page).fill(fresh);
    } finally {
      release.resolve();
    }
    const response = await rejected;
    expect(response.request().postDataJSON()).toMatchObject({ projectId: alice.data.project.id });
    await page.unroute('**/api/chats', intercept);
    await expect(composer(page)).toHaveValue(fresh);
    if (destination === 'a created chat') {
      expect(shellId).toBeTruthy();
      await expect.poll(() => page.evaluate((needle) =>
        Object.keys(sessionStorage).some((key) => key.startsWith('agy-chat:composer-draft:') &&
          key.endsWith(':' + needle.id) && JSON.parse(sessionStorage.getItem(key) ?? 'null')?.text === needle.body),
        { id: shellId, body: first })).toBe(true);
      expect(chat.ctx.db.listMessages(chat.userId, shellId!)).toHaveLength(0);
      expect(chat.ctx.db.getChat(chat.userId, shellId!)?.projectId).toBe(alice.data.project.id);
      await openChat(page, `${chat.baseUrl}/?chatId=${shellId}`);
      await expect(composer(page)).toHaveValue(first);
      await send(page).click();
      await expect(page.locator('.assistant-markdown').filter({ hasText: first })).toBeVisible();
    } else {
      const restore = page.getByRole('button', { name: '前回の依頼を復元' });
      await expect(restore).toBeVisible();
      await page.reload();
      await expect(composer(page)).toHaveValue(fresh);
      await registerAndSeedAgy(chat, 'other_recovery_actor', 'user:other-recovery-actor');
      await signOut(page);
      await signIn(page, 'other_recovery_actor');
      await expect(composer(page)).toHaveValue('');
      await expect(restore).toHaveCount(0);
      await signOut(page);
      await signIn(page, 'acceptance_drafts');
      // Settings opened through the mobile history drawer can leave it open
      // after login. Reload also confirms both owner-scoped drafts still exist.
      await page.reload();
      await expect(composer(page)).toHaveValue(fresh);
      await restore.click();
      await expect(composer(page)).toHaveValue(first);
      const recreated = page.waitForResponse((result) =>
        result.request().method() === 'POST' && new URL(result.url()).pathname === '/api/chats');
      await send(page).click();
      expect((await recreated).request().postDataJSON()).toMatchObject({ projectId: alice.data.project.id });
      await expect(page.locator('.assistant-markdown').filter({ hasText: first })).toBeVisible();
    }
    expect(bob.data.project.id).not.toBe(alice.data.project.id);
  });
}

scenario('[C14] recovery swap retains both text and attachments across reload and refuses a denied write', async ({ page, chat }) => {
  const prior = 'Failed recovery candidate with first attachment';
  const fresh = 'Independently edited next draft with second attachment';
  await composer(page).fill(prior);
  await upload(page, 'recovery-first.txt');
  const entered = deferred();
  const release = deferred();
  const endpoint = `**/api/chats/${chat.chatId}/messages`;
  await page.route(endpoint, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    entered.resolve();
    await release.promise;
    await route.fulfill({ status: 422, json: { error: 'ATTACHMENT_PREPARE_FAILED', message: '添付の準備に失敗しました' } });
  }, { times: 1 });
  try {
    await send(page).click();
    await entered.promise;
    await composer(page).fill(fresh);
    await upload(page, 'recovery-second.txt');
  } finally {
    release.resolve();
  }
  const restore = page.getByRole('button', { name: '前回の依頼を復元' });
  await expect(restore).toBeVisible();
  await page.evaluate(() => {
    const saved = Storage.prototype.setItem;
    (window as Window & { restoreDraftWrites?: () => void }).restoreDraftWrites = () => {
      Storage.prototype.setItem = saved;
    };
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('agy-chat:composer-draft:')) throw new DOMException('Denied swap', 'QuotaExceededError');
      return saved.call(this, key, value);
    };
  });
  await restore.click();
  await expect(page.getByText(/下書きを保存できないため、入れ替えませんでした/)).toBeVisible();
  await expect(composer(page)).toHaveValue(fresh);
  await expect(attachment(page, 'recovery-second.txt')).toBeVisible();
  await expect(restore).toBeVisible();
  await page.evaluate(() => (window as Window & { restoreDraftWrites?: () => void }).restoreDraftWrites?.());
  await restore.click();
  await expect(composer(page)).toHaveValue(prior);
  await expect(attachment(page, 'recovery-first.txt')).toBeVisible();
  await page.reload();
  await expect(composer(page)).toHaveValue(prior);
  await expect(attachment(page, 'recovery-first.txt')).toBeVisible();
  await expect(attachment(page, 'recovery-second.txt')).toHaveCount(0);
  await restore.click();
  await expect(composer(page)).toHaveValue(fresh);
  await expect(attachment(page, 'recovery-second.txt')).toBeVisible();
  await expect(attachment(page, 'recovery-first.txt')).toHaveCount(0);
});
