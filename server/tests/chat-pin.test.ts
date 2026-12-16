import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { AppDatabase } from '../src/db/database.js';
import type { ChatRecord } from '../src/types.js';
import { createTestServer, registerAndSeedAgy, TestApiClient } from './helpers/test-harness.js';

it('pins only the owner’s saved conversation and keeps archive, messages, and native execution independent', async () => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const own = await registerAndSeedAgy(app, 'pin_owner');
    const other = await registerAndSeedAgy(app, 'pin_other');
    const db = app.ctx.db;
    const created = await own.client.request<{ chat: ChatRecord }>('POST', '/api/chats', { title: '固定する会話' });
    expect(created.status).toBe(201);
    const chatId = created.data.chat.id;
    const root = '/api/chats/' + chatId;
    const pin = (pinned: boolean) => own.client.request<{ chat: ChatRecord }>('PATCH', root + '/pin', { pinned });
    const archive = (archived: boolean) => own.client.request<{ chat: ChatRecord }>('PATCH', root + '/archive', { archived });
    expect((await pin(true)).status).toBe(404);
    expect((await new TestApiClient(app.baseUrl).request('PATCH', root + '/pin', { pinned: true })).status).toBe(401);
    expect((await own.client.request('PATCH', root + '/pin', { pinned: true }, { omitCsrf: true })).status).toBe(403);
    expect((await other.client.request('PATCH', root + '/pin', { pinned: true })).status).toBe(404);
    expect((await own.client.request('PATCH', root + '/pin', { pinned: 'true' })).status).toBe(400);
    expect((await own.client.request('PATCH', root + '/pin', { pinned: true, archived: true })).status).toBe(400);

    const identity = { userId: own.userId, chatId };
    db.createMessage({ ...identity, id: 'effective-question', role: 'user', status: 'completed', contentText: '書き留めたい話題。' });
    db.createMessage({ ...identity, id: 'effective-answer', role: 'assistant', status: 'streaming', contentText: '実行中です。' });
    const run = db.createRun({ ...identity, id: 'keep-native-run', status: 'awaiting_permission', queuePosition: 0,
      modelId: 'gemini-2.5-pro', effortValue: null, userMessageId: 'effective-question', assistantMessageId: 'effective-answer' });
    const messages = db.listMessages(own.userId, chatId);
    const before = db.getChat(own.userId, chatId)!;
    const seq = db.getLatestSyncSeq(own.userId);
    const init = vi.spyOn(app.ctx.acp, 'ensureSessionOptions');
    const config = vi.spyOn(app.ctx.acp, 'setChatConfig');
    const execution = vi.spyOn(app.ctx.acp, 'executeTurn');
    const deletionGuard = vi.spyOn(app.ctx.scheduler, 'isChatDeleting').mockReturnValue(true);
    expect((await pin(true)).status).toBe(409);
    expect((await other.client.request('PATCH', root + '/pin', { pinned: true })).status).toBe(404);
    deletionGuard.mockRestore();

    const first = await pin(true);
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('no-store');
    const pinnedAt = first.data.chat.pinnedAt;
    expect(pinnedAt).toEqual(expect.any(Number));
    expect(first.data.chat.updatedAt).toBeGreaterThan(before.updatedAt);
    expect(first.data.chat).toEqual({ ...before, pinnedAt, updatedAt: first.data.chat.updatedAt });
    expect((await pin(true)).data.chat).toEqual(first.data.chat);
    const firstEvents = db.getSyncEventsSince(own.userId, seq).events.filter(item => item.type === 'chat.updated');
    expect(firstEvents).toHaveLength(1);
    expect(firstEvents[0]).toMatchObject({ userId: own.userId, chatId, payload: { chat: first.data.chat } });
    expect(db.getSyncEventsSince(other.userId, seq).events).toEqual([]);

    const hidden = await archive(true);
    expect(hidden.data.chat.archivedAt).toEqual(expect.any(Number));
    expect(hidden.data.chat.pinnedAt).toBe(pinnedAt);
    expect((await pin(true)).data.chat).toEqual(hidden.data.chat);
    const visible = await archive(false);
    expect(visible.data.chat.archivedAt).toBeNull();
    expect(visible.data.chat.pinnedAt).toBe(pinnedAt);
    expect((await own.client.request<{ chats: ChatRecord[] }>('GET', root.split('/').slice(0, -1).join('/') + '?search=' +
      encodeURIComponent('書き留めたい'))).data.chats[0]).toMatchObject({ id: chatId, pinnedAt, activeRun: { id: run.id } });

    const cleared = await pin(false);
    expect(cleared.status).toBe(200);
    expect(cleared.data.chat.pinnedAt).toBeNull();
    expect(cleared.data.chat.archivedAt).toBeNull();
    expect(cleared.data.chat.updatedAt).toBeGreaterThan(visible.data.chat.updatedAt);
    expect(cleared.data.chat.lastMessageAt).toBe(before.lastMessageAt);
    expect((await pin(false)).data.chat).toEqual(cleared.data.chat);
    expect(db.getSyncEventsSince(own.userId, seq).events.filter(item => item.type === 'chat.updated')).toHaveLength(4);
    expect(db.listMessages(own.userId, chatId)).toEqual(messages);
    expect(db.getActiveRunForChat(own.userId, chatId)).toEqual(run);
    expect(init).not.toHaveBeenCalled();
    expect(config).not.toHaveBeenCalled();
    expect(execution).not.toHaveBeenCalled();
  } finally {
    await app.cleanup();
  }
});

it('adds the nullable pin field without rewriting old history or archived state', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-pin-migrate-'));
  const file = path.join(temp, 'db.sqlite');
  let first: AppDatabase | undefined;
  let upgraded: AppDatabase | undefined;
  try {
    first = new AppDatabase(file);
    const user = first.createUser({ id: 'pin-legacy-owner', username: 'pin-legacy', displayName: '既存',
      passwordHash: 'unused', role: 'user', profileDir: temp });
    const identity = { id: 'pin-old-chat', userId: user.id, projectId: null,
      title: '変更しないチャット', workspaceDir: temp, modelId: null, effortValue: null, projectContextVersion: 0 };
    first.createChat(identity);
    first.createMessage({ id: 'pin-old-message', userId: user.id, chatId: identity.id,
      role: 'user', status: 'completed', contentText: '旧本文' });
    const legacy = first.setChatArchived(user.id, identity.id, true)?.chat;
    first.db.exec('ALTER TABLE chats DROP COLUMN pinned_at');
    first.close();
    first = undefined;
    upgraded = new AppDatabase(file);
    expect(upgraded.getChat(user.id, identity.id)).toEqual({ ...legacy, pinnedAt: null });
    expect(upgraded.listMessages(user.id, identity.id)[0].contentText).toBe('旧本文');
    expect(upgraded.setChatPinned(user.id, identity.id, true)?.chat.archivedAt).toBe(legacy?.archivedAt);
  } finally {
    first?.close();
    upgraded?.close();
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
