import { expect, it, vi } from 'vitest';
import { createTestServer, registerAndSeedAgy, TestApiClient } from './helpers/test-harness.js';
import type { AnswerFeedbackList, AnswerFeedbackSave } from '../../shared/answer-feedback.js';

it('permits private feedback only on an owned completed assistant reply, without native calls or transcript mutations', async () => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const alice = await registerAndSeedAgy(app, 'feedback_alice');
    const bob = await registerAndSeedAgy(app, 'feedback_bob');
    const db = app.ctx.db;
    const makeChat = (id: string, userId: string) => db.createChat({
      id, userId, projectId: null, title: '会話', workspaceDir: '/not-mounted/' + id,
      modelId: null, effortValue: null, projectContextVersion: 0,
    });
    const chat = makeChat('own-thread', alice.userId);
    const other = makeChat('same-owner-different-thread', alice.userId);
    const foreign = makeChat('foreign-thread', bob.userId);
    const add = (id: string, owner = alice.userId, chatId = chat.id,
      role: 'assistant' | 'user' | 'system' = 'assistant', status: 'completed' | 'streaming' | 'queued' | 'error' = 'completed') =>
      db.createMessage({ id, userId: owner, chatId, role, status, contentText: '会話本文' });
    add('allowed');
    add('user-message', alice.userId, chat.id, 'user');
    add('system-message', alice.userId, chat.id, 'system');
    add('running-message', alice.userId, chat.id, 'assistant', 'streaming');
    add('pending-message', alice.userId, chat.id, 'assistant', 'queued');
    add('failed-message', alice.userId, chat.id, 'assistant', 'error');
    add('another-own-chat', alice.userId, other.id);
    add('foreign-message', bob.userId, foreign.id);
    add('foreign-parent', alice.userId, foreign.id);
    const originalChat = db.getChat(alice.userId, chat.id);
    const originalMessages = db.listMessages(alice.userId, chat.id);
    const startingSeq = db.getLatestUserSyncSeq(alice.userId);
    const start = vi.spyOn(app.ctx.acp, 'ensureSessionOptions');
    const noAuth = new TestApiClient(app.baseUrl);
    const list = (client = alice.client, chatId = chat.id) =>
      client.request<AnswerFeedbackList>('GET', '/api/chats/' + chatId + '/answer-feedback');
    const save = (id: string, input: unknown, client = alice.client, chatId = chat.id, omitCsrf = false) =>
      client.request<AnswerFeedbackSave>('PUT', '/api/chats/' + chatId + '/messages/' + id + '/feedback', input, { omitCsrf });

    expect((await list(noAuth)).status).toBe(401);
    expect((await save('allowed', { rating: 'up' }, noAuth)).status).toBe(401);
    expect((await save('allowed', { rating: 'up' }, alice.client, chat.id, true)).status).toBe(403);
    expect((await list(bob.client)).status).toBe(404);
    expect((await list(alice.client, foreign.id)).status).toBe(404);
    expect((await list()).data).toEqual({ feedback: [] });
    for (const invalid of [
      await save('allowed', { rating: 'up' }, bob.client),
      await save('allowed', { rating: 'up' }, alice.client, other.id),
      await save('foreign-parent', { rating: 'up' }, alice.client, foreign.id),
      ...await Promise.all(['absent', 'another-own-chat', 'foreign-message', 'user-message', 'system-message',
        'running-message', 'pending-message', 'failed-message'].map(id => save(id, { rating: 'up' }))),
    ]) expect(invalid.status).toBe(404);

    const first = await save('allowed', { rating: 'up' });
    expect(first.status).toBe(200);
    expect(first.data).toEqual({ messageId: 'allowed', rating: 'up' });
    expect(first.headers.get('cache-control')).toBe('private, no-store');
    expect(first.headers.get('vary')).toContain('Cookie');
    const invalid = [
      { rating: 'up', details: 'unsupported' }, { rating: null, reason: 'other' },
      { rating: 'down', reason: 'new' }, { rating: 'down', messageId: 'wrong' },
      { rating: 'down', details: '日'.repeat(2001) },
      { rating: 'down', details: 'e\u0301'.repeat(2001) },
      { rating: 'down', details: 'x\u0000y' },
    ];
    for (const input of invalid) expect((await save('allowed', input)).status).toBe(400);
    expect((await list()).data.feedback).toEqual([{ messageId: 'allowed', rating: 'up' }]);
    expect((await save('allowed', { rating: 'down', reason: 'incorrect', details: '🇯🇵'.repeat(2000) })).status).toBe(200);
    expect((await save('allowed', { rating: 'down', reason: 'incorrect', details: '  非公開コメント  ' })).data)
      .toEqual({ messageId: 'allowed', rating: 'down' });
    const row = () => db.db.prepare('SELECT rating, reason, details FROM answer_feedback WHERE message_id=?').get('allowed');
    expect(row()).toEqual({ rating: 'down', reason: 'incorrect', details: '非公開コメント' });
    expect((await list()).data).toEqual({ feedback: [{ messageId: 'allowed', rating: 'down' }] });
    expect((await list(alice.client, other.id)).data).toEqual({ feedback: [] });
    expect((await list(bob.client, foreign.id)).data).toEqual({ feedback: [] });
    expect(JSON.stringify(db.getSyncSnapshot(alice.userId, chat.id))).not.toContain('非公開コメント');

    expect((await save('allowed', { rating: 'up' })).status).toBe(200);
    expect(row()).toEqual({ rating: 'up', reason: null, details: null });
    expect((await save('allowed', { rating: null })).data).toEqual({ messageId: 'allowed', rating: null });
    expect(row()).toBeUndefined();
    expect((await save('allowed', { rating: null })).status).toBe(200); // Idempotent.
    expect(db.getChat(alice.userId, chat.id)).toEqual(originalChat);
    expect(db.listMessages(alice.userId, chat.id)).toEqual(originalMessages);
    expect(db.getLatestUserSyncSeq(alice.userId)).toBe(startingSeq);
    expect(start).not.toHaveBeenCalled();

    await save('allowed', { rating: 'down', details: '削除対象' });
    db.deleteMessagesFrom(alice.userId, chat.id, 0);
    expect(row()).toBeUndefined();
    expect((await list()).data.feedback).toEqual([]);
    expect((await save('allowed', { rating: null })).status).toBe(404);
  } finally {
    await app.cleanup();
  }
});
