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
  await expect(page.locator('.att-chip-row.staged .staged-item')).toHaveCount(draft.attachments.length);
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
  await page.getByRole('button', { name: '新しいチャット', exact: true }).click();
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
    if (!(await toggle.isVisible())) await row.hover();
    await Promise.all([
      other.waitForEvent('dialog').then((dialog) => dialog.accept()),
      row.getByRole('button', { name: `「${title}」を削除`, exact: true }).click(),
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
