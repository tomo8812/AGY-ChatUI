import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AppDatabase } from '../src/db/database.js';
import { expect, it, vi } from 'vitest';
import type { ChatRecord } from '../src/types.js';
import { createTestServer, registerAndSeedAgy, TestApiClient } from './helpers/test-harness.js';

it('stores archive state only for the owner, without touching a live run, messages or search', async () => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const owner = await registerAndSeedAgy(app, 'archive_owner');
    const other = await registerAndSeedAgy(app, 'archive_other');
    const db = app.ctx.db;
    const created = await owner.client.request<{ chat: ChatRecord }>('POST', '/api/chats', { title: '実行中の議事録' });
    expect(created.status).toBe(201);
    const chatId = created.data.chat.id;
    const url = '/api/chats/' + chatId + '/archive';
    const toggle = (archived: boolean) => owner.client.request<{ chat: ChatRecord }>('PATCH', url, { archived });
    expect((await toggle(true)).status).toBe(404); // still a private, unsent draft
    expect((await other.client.request('PATCH', url, { archived: true })).status).toBe(404);
    expect((await new TestApiClient(app.baseUrl).request('PATCH', url, { archived: true })).status).toBe(401);
    expect((await owner.client.request('PATCH', url, { archived: 'true' })).status).toBe(400);
    expect((await owner.client.request('PATCH', url, { archived: true, title: '別契約の操作' })).status).toBe(400);

    const scope = { userId: owner.userId, chatId };
    db.createMessage({ ...scope, id: 'user-message', role: 'user',
      contentText: '会議の記録を確認してください。', status: 'completed' });
    db.createMessage({ ...scope, id: 'assistant-message', role: 'assistant',
      contentText: '進捗の一部です。', status: 'streaming' });
    const run = db.createRun({ ...scope, id: 'live-archive-run', userMessageId: 'user-message',
      assistantMessageId: 'assistant-message', status: 'awaiting_permission', queuePosition: 0,
      modelId: 'gemini-2.5-pro', effortValue: 'medium' });
    const before = db.getChat(owner.userId, chatId)!;
    const messages = db.listMessages(owner.userId, chatId);
    // No send, restore or config update should occur as a side effect.
    const cfg = vi.spyOn(app.ctx.acp, 'setChatConfig');
    const init = vi.spyOn(app.ctx.acp, 'ensureSessionOptions');
    const beforeSeq = db.getLatestSyncSeq(owner.userId);

    const archived = await toggle(true);
    expect(archived.status).toBe(200);
    expect(archived.data.chat.archivedAt).toEqual(expect.any(Number));
    expect(archived.data.chat.updatedAt).toBeGreaterThan(before.updatedAt);
    expect(archived.data.chat).toEqual({ ...before,
      archivedAt: archived.data.chat.archivedAt, updatedAt: archived.data.chat.updatedAt });
    expect((await toggle(true)).data.chat).toEqual(archived.data.chat);
    const event = db.getSyncEventsSince(owner.userId, beforeSeq).events.filter(entry => entry.type === 'chat.updated');
    expect(event).toHaveLength(1);
    expect(event[0]).toMatchObject({ chatId, userId: owner.userId, payload: { chat: archived.data.chat } });
    expect(db.getSyncEventsSince(other.userId, beforeSeq).events).toEqual([]);

    const list = await owner.client.request<{ chats: ChatRecord[] }>('GET', '/api/chats?' + new URLSearchParams({ search: '記録を確認' }));
    expect(list.data.chats[0]).toMatchObject({ id: chatId, archivedAt: archived.data.chat.archivedAt,
      activeRun: { id: run.id, status: run.status } });
    const restored = await toggle(false);
    expect(restored.status).toBe(200);
    expect(restored.data.chat.archivedAt).toBeNull();
    expect(restored.data.chat.updatedAt).toBeGreaterThan(archived.data.chat.updatedAt);
    expect(db.listMessages(owner.userId, chatId)).toEqual(messages);
    expect(db.getActiveRunForChat(owner.userId, chatId)).toEqual(run);
    expect(cfg).not.toHaveBeenCalled();
    expect(init).not.toHaveBeenCalled();
  } finally {
    await app.cleanup();
  }
});

it('migrates an existing database without archiving or rewriting legacy conversations', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-migrate-'));
  const file = path.join(temp, 'db.sqlite');
  try {
    const old = new AppDatabase(file);
    let legacy: ChatRecord;
    let owner: string;
    try {
      owner = old.createUser({ id: 'legacy-owner', username: 'legacy', displayName: 'Legacy', passwordHash: 'unused',
        role: 'user', profileDir: path.join(temp, 'profile') }).id;
      legacy = old.createChat({ id: 'existing', userId: owner, projectId: null, title: '残す会話',
        workspaceDir: path.join(temp, 'work'), modelId: 'gemini-2.5-pro', effortValue: null, projectContextVersion: 0 });
      old.createMessage({ id: 'existing-message', userId: owner, chatId: legacy.id,
        role: 'user', contentText: '既存の本文', status: 'completed' });
      // Fixture representing the schema immediately before this migration.
      old.db.exec('ALTER TABLE chats DROP COLUMN archived_at;');
    } finally {
      old.close();
    }
    const upgraded = new AppDatabase(file);
    try {
      expect(upgraded.getChat(owner, legacy.id)).toEqual({ ...legacy, archivedAt: null });
      expect(upgraded.listMessages(owner, legacy.id)[0]?.contentText).toBe('既存の本文');
      expect(upgraded.setChatArchived(owner, legacy.id, true)?.chat.archivedAt).toEqual(expect.any(Number));
    } finally {
      upgraded.close();
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
