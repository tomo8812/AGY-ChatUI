import { expect, it, vi } from 'vitest';
import type { ArtifactLibraryResponse } from '../../shared/artifact-library.js';
import type { ArtifactRecord } from '../src/types.js';
import { createTestServer, registerAndSeedAgy, TestApiClient } from './helpers/test-harness.js';

it('lists only minimal metadata of owned committed artifacts, with stable keyset pages', async () => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const alice = await registerAndSeedAgy(app, 'library_alice');
    const bob = await registerAndSeedAgy(app, 'library_bob');
    const db = app.ctx.db;
    const makeChat = (userId: string, id: string) => db.createChat({
      id, userId, projectId: null, title: '会話', workspaceDir: '/not-mounted/' + id,
      modelId: null, effortValue: null, projectContextVersion: 0,
    });
    const history = makeChat(alice.userId, 'saved-chat');
    const empty = makeChat(alice.userId, 'draft-chat');
    const foreign = makeChat(bob.userId, 'other-chat');
    const project = db.createProject({ id: 'saved-project', userId: alice.userId, name: '案件',
      description: '', instructions: '', storageDir: '/not-mounted/owned-project' });
    const foreignProject = db.createProject({ id: 'other-project', userId: bob.userId, name: '他者案件',
      description: '', instructions: '', storageDir: '/not-mounted/other-project' });
    const add = (filename: string, options: {
      userId?: string;
      chatId?: string;
      projectId?: string;
      source?: ArtifactRecord['source'];
    } = {}) => db.upsertArtifact({
      id: 'art-' + filename,
      userId: options.userId ?? alice.userId, chatId: options.projectId ? null : options.chatId ?? history.id,
      projectId: options.projectId ?? null,
      relPath: 'private-path/' + filename, filename, mimeType: 'text/plain', sizeBytes: 146, previewKind: 'code',
      sha256: 'f'.repeat(64), diffPatch: 'private actual body', source: options.source ?? 'generated',
      messageId: null, runId: null,
    });
    const committed = add('添付.txt', { source: 'attachment' });
    add('下書き-only.txt', { source: 'attachment' });
    add('blank-thread.txt', { chatId: empty.id });
    add('foreign-file.txt', { userId: bob.userId, chatId: foreign.id });
    add('inconsistent-owner.txt', { chatId: foreign.id });
    add('wrong-project.txt', { projectId: foreignProject.id });
    const removed = add('removed.txt');
    const noDisk = add('gone.txt');
    db.db.prepare("UPDATE artifacts SET lifecycle_state = 'deleted' WHERE id = ?").run(removed.id);
    db.db.prepare('UPDATE artifacts SET deleted_on_disk = 1 WHERE id = ?').run(noDisk.id);
    db.createMessage({ id: 'committed-prompt', userId: alice.userId, chatId: history.id, role: 'user',
      status: 'completed', contentText: 'DELIVERED', attachments: [{
        artifactId: committed.id, filename: committed.filename, mimeType: committed.mimeType,
        sizeBytes: committed.sizeBytes, previewKind: committed.previewKind, relPath: committed.relPath,
      }] });
    db.createMessage({ id: 'foreign-prompt', userId: bob.userId, chatId: foreign.id, role: 'user',
      status: 'completed', contentText: 'PRIVATE' });

    const saved = Array.from({ length: 33 }, (_, index) => add('Report%_' + String(index).padStart(2, '0') + '.txt'));
    const projectFile = add('Report%_P.txt', { projectId: project.id, source: 'project_upload' });
    // Deliberately tie all timestamps so the id tiebreaker must drive page two.
    db.db.prepare('UPDATE artifacts SET updated_at = ?').run(123456);
    const startSeq = db.getLatestUserSyncSeq(alice.userId);
    const sync = vi.spyOn(app.ctx.artifactService, 'syncExternalIfChangedForLegacyRead');
    const list = (query: Record<string, string> = {}, owner = alice) =>
      owner.client.request<ArtifactLibraryResponse>('GET', '/api/files?' + new URLSearchParams(query));

    expect((await new TestApiClient(app.baseUrl).request('GET', '/api/files')).status).toBe(401);
    const first = await list({ search: ' report%_ ' });
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('private, no-store');
    expect(first.headers.get('vary')).toContain('Cookie');
    expect(first.data.files).toHaveLength(30);
    expect(first.data.nextCursor).toEqual(expect.any(String));
    const cursor = first.data.nextCursor!;
    const next = await list({ search: 'report%_', cursor });
    expect(next.status).toBe(200);
    expect(next.data.files).toHaveLength(4);
    expect(next.data.nextCursor).toBeNull();
    const files = [...first.data.files, ...next.data.files];
    expect(files.map(file => file.id)).toEqual([...saved, projectFile].map(file => file.id).sort().reverse());
    expect(Object.keys(files[0]).sort()).toEqual(['id', 'filename', 'mimeType', 'previewKind', 'scopeKind', 'sizeBytes', 'updatedAt'].sort());
    expect(JSON.stringify(files)).not.toMatch(/private-path|private actual body|sha256|chatId|projectId|workspaceDir/);

    const projectOnly = await list({ scope: 'project' });
    expect(projectOnly.data.files.map(file => file.id)).toEqual([projectFile.id]);
    const chatOnly = await list({ scope: 'chat', search: '添付' });
    expect(chatOnly.data.files.map(file => file.id)).toEqual([committed.id]);
    expect((await list({}, bob)).data.files.map(file => file.filename)).toEqual(['foreign-file.txt']);
    for (const invalid of [
      await list({ search: 'report%_', cursor }, bob),
      await list({ search: 'report%_', scope: 'project', cursor }),
      await list({ search: 'other', cursor }),
      await list({ search: 'report%_', cursor: (cursor[0] === 'A' ? 'B' : 'A') + cursor.slice(1) }),
    ]) {
      expect(invalid.status).toBe(400);
      expect(invalid.data).toMatchObject({ error: 'INVALID_CURSOR' });
    }
    for (const search of ['下書き-only', 'blank-thread', 'inconsistent-owner', 'wrong-project', 'removed', 'gone']) {
      expect((await list({ search })).data.files).toEqual([]);
    }
    expect((await list({ search: '字'.repeat(86) })).status).toBe(400);
    expect((await list({ cursor: 'a'.repeat(513) })).status).toBe(400);
    expect((await list({ scope: 'invalid' })).status).toBe(400);
    expect(sync).not.toHaveBeenCalled();
    expect(db.getLatestUserSyncSeq(alice.userId)).toBe(startSeq);
  } finally {
    await app.cleanup();
  }
});
