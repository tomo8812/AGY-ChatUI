import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { MAX_CHAT_ARCHIVE_BATCH } from '../../shared/chat-archive.js';
import type { ChatRecord } from '../src/types.js';
import { createTestServer, TestApiClient } from './helpers/test-harness.js';

const endpoint = '/api/chats/archive-batch';

async function registerWebOnly(baseUrl: string, username: string) {
  const client = new TestApiClient(baseUrl);
  const created = await client.request<{
    user: { id: string }; agyProfile: { authStatus: string };
  }>('POST', '/api/auth/register', { username, password: 'password123' });
  expect(created.status).toBe(201);
  expect(created.data.agyProfile.authStatus).toBe('unauthenticated');
  return { client, userId: created.data.user.id };
}

function seed(app: Awaited<ReturnType<typeof createTestServer>>, userId: string, id: string, hasHistory = true) {
  const chat = app.ctx.db.createChat({
    id, userId, title: '履歴 ' + id, modelId: 'model-a', effortValue: 'medium',
    workspaceDir: path.join(app.dataRoot, id), projectId: null, projectContextVersion: 0,
  });
  if (hasHistory) app.ctx.db.createMessage({
    chatId: id, userId, id: id + '-prompt', role: 'user', contentText: '以前の質問 ' + id, status: 'completed',
  });
  return app.ctx.db.getChat(userId, chat.id)!;
}

it('archives explicitly selected owner history with one ordered durable event per change and no native execution', async () => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  const { db, acp, scheduler } = app.ctx;
  let owner: Awaited<ReturnType<typeof registerWebOnly>> | undefined;
  let other: Awaited<ReturnType<typeof registerWebOnly>> | undefined;
  try {
    owner = await registerWebOnly(app.baseUrl, 'batch_archive_owner');
    other = await registerWebOnly(app.baseUrl, 'batch_archive_other');
    const { userId, client } = owner;
    const rows = Array.from({ length: MAX_CHAT_ARCHIVE_BATCH }, (_, n) => seed(app, userId, 'selected-' + n)).reverse();
    const unselected = seed(app, userId, 'not-selected');
    const foreign = seed(app, other.userId, 'other-owner');
    const alreadyArchived = db.setChatArchived(userId, rows[2].id, true)!.chat;
    const chatId = rows[0].id;
    const current = db.setChatPinned(userId, chatId, true)!.chat;
    db.createMessage({ chatId, userId, id: 'queued-answer', role: 'assistant',
      contentText: '処理中の本文', status: 'streaming' });
    const run = db.createRun({ id: 'awaiting-run', userId, chatId, userMessageId: chatId + '-prompt',
      assistantMessageId: 'queued-answer', status: 'awaiting_permission', queuePosition: 0,
      modelId: current.modelId, effortValue: current.effortValue });
    const permission = db.createPendingPermission({ id: 'still-pending', runId: run.id, chatId, userId,
      toolCall: { toolCallId: 'sample-tool', title: '確認中', status: 'pending' },
      options: [{ optionId: 'review', name: '確認', kind: 'allow_once' }] });
    const messages = db.listMessages(userId, chatId);
    const native = [
      vi.spyOn(acp, 'ensureSessionOptions'), vi.spyOn(acp, 'setChatConfig'),
      vi.spyOn(acp, 'cancelTurn'), vi.spyOn(acp, 'stopChatWorker'), vi.spyOn(scheduler, 'cancelRun'),
    ];
    const beforeSeq = db.getLatestUserSyncSeq(userId);
    await client.connectWs({ sinceSeq: beforeSeq, clientId: 'batch-owner-tab' });
    await other.client.connectWs({ sinceSeq: db.getLatestUserSyncSeq(other.userId), clientId: 'batch-other-tab' });
    const ids = rows.map(row => row.id);
    const result = await client.request<{ chats: ChatRecord[] }>('POST', endpoint, { chatIds: ids });
    expect(result.status).toBe(200);
    expect(result.headers.get('cache-control')).toBe('private, no-store');
    expect(result.data.chats.map(chat => chat.id)).toEqual(ids);
    expect(result.data.chats[2]).toEqual(alreadyArchived);
    expect(result.data.chats[0]).toEqual({
      ...db.getChat(userId, chatId), pinnedAt: current.pinnedAt, archivedAt: expect.any(Number),
      updatedAt: expect.any(Number), lastMessageAt: current.lastMessageAt,
    });
    expect(result.data.chats[0].updatedAt).toBeGreaterThan(current.updatedAt);
    expect(db.getChat(userId, unselected.id)).toEqual(unselected);
    expect(db.getChat(other.userId, foreign.id)).toEqual(foreign);

    const changed = ids.filter(id => id !== alreadyArchived.id);
    const replay = db.getSyncEventsSince(userId, 0).events.filter(event => event.type === 'chat.updated');
    expect(replay.map(event => event.chatId)).toEqual(changed);
    expect(replay[0]).toMatchObject({ userId, chatId, payload: { chat: result.data.chats[0] }, userSeq: beforeSeq + 1 });
    await client.waitForFrame(frame => frame.kind === 'event' &&
      (frame.event as { chatId: string; type: string } | undefined)?.chatId === changed.at(-1));
    expect(client.wsFrames.filter(frame => frame.kind === 'event').map(frame => frame.event)).toEqual(replay);
    expect(other.client.wsFrames.filter(frame => frame.kind === 'event')).toEqual([]);
    expect((await client.request('POST', endpoint, { chatIds: ids })).data).toEqual(result.data);
    expect(db.getLatestUserSyncSeq(userId)).toBe(beforeSeq + changed.length);

    const history = await client.request<{ chats: Array<ChatRecord & { activeRun: { id: string; status: string } }> }>(
      'GET', '/api/chats?' + new URLSearchParams({ search: '以前の質問 ' + chatId }),
    );
    expect(history.data.chats[0]).toMatchObject({ id: chatId, archivedAt: result.data.chats[0].archivedAt,
      activeRun: { id: run.id, status: run.status } });
    const detail = await client.request('GET', '/api/chats/' + chatId);
    expect(detail.data.pendingPermissions).toEqual([permission]);
    expect((await client.request<{ chat: ChatRecord }>('PATCH', '/api/chats/' + chatId + '/archive', { archived: false }))
      .data.chat).toMatchObject({ archivedAt: null, pinnedAt: current.pinnedAt });
    expect(db.listMessages(userId, chatId)).toEqual(messages);
    expect(db.getActiveRunForChat(userId, chatId)).toEqual(run);
    for (const fn of native) expect(fn).not.toHaveBeenCalled();
  } finally {
    owner?.client.closeWs();
    other?.client.closeWs();
    await app.cleanup();
  }
});

it('rejects anonymous, non-CSRF, malformed, unsent, foreign, absent and deleting selections with no partial change', async () => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { db, scheduler } = app.ctx;
    const owner = await registerWebOnly(app.baseUrl, 'batch_reject_owner');
    const other = await registerWebOnly(app.baseUrl, 'batch_reject_other');
    const own = seed(app, owner.userId, 'owned');
    const draft = seed(app, owner.userId, 'not-sent', false);
    const foreign = seed(app, other.userId, 'foreign');
    const deleting = seed(app, owner.userId, 'deleting');
    const canDelete = scheduler.isChatDeleting.bind(scheduler);
    vi.spyOn(scheduler, 'isChatDeleting').mockImplementation(id => id === deleting.id || canDelete(id));
    const post = (chatIds: unknown) => owner.client.request('POST', endpoint, { chatIds });
    const beforeSeq = db.getLatestUserSyncSeq(owner.userId);
    expect((await new TestApiClient(app.baseUrl).request('POST', endpoint, { chatIds: [own.id] })).status).toBe(401);
    expect(await owner.client.request('POST', endpoint, { chatIds: [own.id] }, { omitCsrf: true }))
      .toMatchObject({ status: 403, data: { error: 'CSRF_INVALID' } });
    for (const allowedNever of [null, 'all', [], [''], [own.id, own.id], [own.id + '\n'], [own.id + ' '],
      ['あ'], ['a'.repeat(129)], [1], Array.from({ length: MAX_CHAT_ARCHIVE_BATCH + 1 }, (_, n) => 'id-' + n)]) {
      expect((await post(allowedNever)).status).toBe(400);
    }
    expect((await owner.client.request('POST', endpoint, { chatIds: [own.id], all: true })).status).toBe(400);

    const unavailable = await post(['missing']);
    expect(unavailable.status).toBe(404);
    for (const id of [draft.id, foreign.id, deleting.id, 'missing']) {
      const res = await post([own.id, id]);
      expect(res.status).toBe(404);
      expect(res.data).toEqual(unavailable.data);
    }
    expect((await other.client.request('POST', endpoint, { chatIds: [own.id] })).data).toEqual(unavailable.data);
    expect(db.getChat(owner.userId, own.id)).toEqual(own);
    expect(db.getChat(owner.userId, draft.id)).toEqual(draft);
    expect(db.getChat(owner.userId, deleting.id)).toEqual(deleting);
    expect(db.getChat(other.userId, foreign.id)).toEqual(foreign);
    expect(db.getLatestUserSyncSeq(owner.userId)).toBe(beforeSeq);
  } finally {
    await app.cleanup();
  }
});

it('rolls back every history change and durable event if a later event cannot be recorded', async () => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { db, hub } = app.ctx;
    const { userId, client } = await registerWebOnly(app.baseUrl, 'batch_rollback_owner');
    const first = seed(app, userId, 'rollback-first');
    const blocked = seed(app, userId, 'rollback-blocked');
    const broadcast = vi.spyOn(hub, 'broadcastPersistedEvent');
    const beforeSeq = db.getLatestUserSyncSeq(userId);
    db.db.exec(`
      CREATE TRIGGER prevent_selected_batch_event BEFORE INSERT ON sync_events
      WHEN NEW.chat_id = 'rollback-blocked' AND NEW.type = 'chat.updated'
      BEGIN SELECT RAISE(ABORT, 'fixture: unable to insert the second event'); END;
    `);
    const request = () => client.request('POST', endpoint, { chatIds: [first.id, blocked.id] });
    expect((await request()).status).toBe(500);
    expect(db.getChat(userId, first.id)).toEqual(first);
    expect(db.getChat(userId, blocked.id)).toEqual(blocked);
    expect(db.getLatestUserSyncSeq(userId)).toBe(beforeSeq);
    expect(broadcast).not.toHaveBeenCalled();

    db.db.exec('DROP TRIGGER prevent_selected_batch_event');
    expect((await request()).status).toBe(200);
    expect(db.getChat(userId, first.id)?.archivedAt).toEqual(expect.any(Number));
    expect(db.getChat(userId, blocked.id)?.archivedAt).toEqual(expect.any(Number));
    expect(db.getLatestUserSyncSeq(userId)).toBe(beforeSeq + 2);
    expect(broadcast).toHaveBeenCalledTimes(2);
  } finally {
    await app.cleanup();
  }
});
