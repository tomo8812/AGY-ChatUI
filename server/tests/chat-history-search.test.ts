import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import type { MessageRecord } from '../src/types.js';
import { createTestServer, registerAndSeedAgy } from './helpers/test-harness.js';

it('returns bounded search-only snippets from the signed-in owner’s visible message bodies', async () => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const alice = await registerAndSeedAgy(server, 'alice_search');
    const bob = await registerAndSeedAgy(server, 'bob_search');
    const createChat = async (owner: typeof alice, title: string, lastMessageAt: number) => {
      const response = await owner.client.request<{ chat: { id: string } }>('POST', '/api/chats', { title });
      expect(response.status).toBe(201);
      server.ctx.db.updateChat(owner.userId, response.data.chat.id, { lastMessageAt });
      return response.data.chat.id;
    };
    const message = (
      owner: typeof alice, chatId: string,
      body: Pick<MessageRecord, 'role' | 'contentText'> & Partial<Pick<MessageRecord, 'thoughtsText' | 'attachments' | 'sessionMessages'>>,
      createdAt = 1,
    ) => server.ctx.db.createMessage({ id: randomUUID(), userId: owner.userId, chatId, status: 'completed', createdAt, ...body });
    const recent = await createChat(alice, 'Body result', 400);
    const titleOnly = await createChat(alice, 'Release 40%_Ready schedule', 300);
    const fuzzy = await createChat(alice, 'Unrelated', 200);
    const privateMatch = await createChat(bob, 'Release 40%_Ready private', 500);
    await createChat(alice, 'Release 40%_Ready draft', 600);
    message(alice, recent, { role: 'user', contentText: 'Old release 40%_ready line' });
    message(alice, recent, {
      role: 'assistant',
      contentText: '先'.repeat(170) + ' <em>Release 40%_READY</em> ' + '後'.repeat(170),
      thoughtsText: 'private-thought-tag',
      attachments: [{ artifactId: 'fixture', filename: 'attachment-name-tag', mimeType: 'text/plain', sizeBytes: 0, relPath: 'attachment-name-tag', previewKind: 'code' }],
      sessionMessages: [{ messageId: 'internal-1', contentText: 'nested-session-tag', updatedAt: 1, done: true }],
    }, 2);
    message(alice, recent, { role: 'system', contentText: 'system-message-tag' }, 3);
    message(alice, titleOnly, { role: 'user', contentText: 'Continued planning' });
    message(alice, fuzzy, { role: 'user', contentText: 'Release 40xxReady and Release 40%XREADY' });
    message(bob, privateMatch, { role: 'user', contentText: 'Release 40%_Ready and other-account-tag' });
    type Result = { chats: Array<{ id: string; searchSnippet?: string }> };
    const search = (query: string, owner = alice) => owner.client.request<Result>('GET', '/api/chats?' + new URLSearchParams({ search: query }));

    const found = await search('  release 40%_ready  ');
    expect(found.status).toBe(200);
    expect(found.data.chats.map(({ id }) => id)).toEqual([recent, titleOnly]);
    const excerpt = found.data.chats[0].searchSnippet!;
    expect(excerpt).toContain('<em>Release 40%_READY</em>');
    expect([...excerpt]).toHaveLength(120);
    expect(found.data.chats[1]).not.toHaveProperty('searchSnippet');
    expect((await search('old release')).data.chats[0].searchSnippet).toBe('Old release 40%_ready line');
    for (const excluded of ['private-thought-tag', 'attachment-name-tag', 'nested-session-tag', 'system-message-tag', 'other-account-tag']) {
      expect((await search(excluded)).data.chats).toEqual([]);
    }
    expect((await search('40%_ready', bob)).data.chats.map(({ id }) => id)).toEqual([privateMatch]);
    for (const path of ['/api/chats', '/api/chats?search=%20']) {
      const ordinary = await alice.client.request<Result>('GET', path);
      expect(ordinary.data.chats.map(({ id }) => id)).toEqual([recent, titleOnly, fuzzy]);
      for (const chat of ordinary.data.chats) expect(chat).not.toHaveProperty('searchSnippet');
    }
  } finally {
    await server.cleanup();
  }
});
