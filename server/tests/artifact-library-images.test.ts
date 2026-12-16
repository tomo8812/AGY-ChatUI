import fs from 'node:fs';
import { PNG } from 'pngjs';
import { expect, it, vi } from 'vitest';
import type { ArtifactLibraryResponse } from '../../shared/artifact-library.js';
import { createTestServer, registerAndSeedAgy, TestApiClient } from './helpers/test-harness.js';

function samplePng(width = 12, height = 8) {
  const png = new PNG({ width, height });
  png.data.fill(160);
  return PNG.sync.write(png);
}

it('renders only bounded current raster snapshots that an authenticated owner can already see in the library', async () => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const db = app.ctx.db;
    const service = app.ctx.artifactService;
    const owner = await registerAndSeedAgy(app, 'gallery_snapshot_owner');
    const foreign = await registerAndSeedAgy(app, 'gallery_snapshot_foreign');
    const addChat = async (account: typeof owner) => {
      const created = await account.client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '画像の資料' });
      expect(created.status).toBe(201);
      const id = created.data.chat.id;
      db.createMessage({ id: 'visible-' + id, userId: account.userId, chatId: id, role: 'user', status: 'completed', contentText: '画像' });
      return id;
    };
    const ownerChat = await addChat(owner);
    const foreignChat = await addChat(foreign);
    const seed = async (name: string, bytes: Buffer, account = owner, source: 'generated' | 'attachment' = 'generated') =>
      (await service.createArtifact({
        relPath: name, scopeKind: 'chat', userId: account.userId,
        chatId: account === owner ? ownerChat : foreignChat,
        source, actorKind: source === 'attachment' ? 'user' : 'ai', content: bytes,
      })).artifact;
    const shot = samplePng();
    const good = await seed('verified.png', shot);
    const pending = await seed('not-sent.png', shot, owner, 'attachment');
    const privateFile = await seed('not-yours.png', shot, foreign);
    const mimeMismatch = await seed('not-a-jpeg.jpg', shot);
    const svg = await seed('vector.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>'));
    const largeBytes = await seed('too-large.png', Buffer.alloc(1024 * 1024 + 1, 9));
    const pixels = samplePng(2001, 2000);
    expect(pixels.length).toBeLessThan(1024 * 1024);
    const largePixels = await seed('too-many-pixels.png', pixels);
    // The preview should never start an animation on entry.
    const animationHeader = Buffer.from([0, 0, 0, 0, 97, 99, 84, 76, 0, 0, 0, 0]);
    const animated = await seed('animated.png', Buffer.concat([shot.subarray(0, 33), animationHeader, shot.subarray(33)]));
    const legacy = db.upsertArtifact({
      id: 'legacy-no-blob', userId: owner.userId, chatId: ownerChat, projectId: null,
      relPath: 'legacy.png', filename: 'legacy.png', mimeType: 'image/png', previewKind: 'image',
      sizeBytes: 61, sha256: 'a'.repeat(64), source: 'generated', messageId: null, runId: null, diffPatch: null,
    });
    const migrate = vi.spyOn(service, 'ensureLegacyHistoryMigrated');
    const sync = vi.spyOn(service, 'syncExternalIfChangedForLegacyRead');

    const base = '/api/files/';
    const imagePath = (file: { id: string; revision: number }, rev = String(file.revision)) =>
      base + file.id + '/library-image/' + rev;
    const list = (query: string, client = owner.client) => client.request<ArtifactLibraryResponse>('GET', base.slice(0, -1) + '?' + query);
    const get = (file: { id: string; revision: number }, rev?: string, client = owner.client) =>
      fetch(app.baseUrl + imagePath(file, rev), { headers: { Cookie: client.cookieHeader } });
    const requested = await get(good);
    expect(requested.status).toBe(200);
    expect(requested.headers.get('cache-control')).toBe('private, no-store');
    expect(requested.headers.get('vary')).toBe('Cookie');
    expect(requested.headers.get('content-type')).toBe('image/png');
    expect(requested.headers.get('x-content-type-options')).toBe('nosniff');
    expect(Buffer.from(await requested.arrayBuffer()).equals(shot)).toBe(true);
    expect((await get(good, undefined, new TestApiClient(app.baseUrl))).status).toBe(401);
    for (const file of [pending, privateFile, mimeMismatch, svg, largeBytes, largePixels, animated, legacy]) {
      expect((await get(file)).status).toBe(404);
    }
    for (const rev of ['01', '2', '1extra', '0']) expect((await get(good, rev)).status).toBe(404);
    expect((await get(good, undefined, foreign.client)).status).toBe(404);
    expect((await list('kind=image&search=not-sent')).data.files).toEqual([]);
    expect((await list('kind=image&search=vector')).data.files).toEqual([]);
    expect((await list('kind=image&search=not-yours')).data.files).toEqual([]);
    expect((await list('kind=image&search=legacy')).data.files[0].imagePreviewRevision).toBeUndefined();
    expect((await list('kind=image&search=too-large')).data.files[0].imagePreviewRevision).toBeUndefined();
    expect((await list('kind=image&search=verified')).data.files[0].imagePreviewRevision).toBe(good.revision);
    const oldList = await list('search=verified');
    expect(oldList.data.files[0]).not.toHaveProperty('imagePreviewRevision');
    expect(oldList.data.files[0]).not.toHaveProperty('blobSha');
    expect((await list('kind=unknown')).status).toBe(400);
    expect(db.db.prepare('SELECT count(*) AS n FROM artifact_revisions WHERE artifact_id = ?').get(legacy.id)).toEqual({ n: 0 });

    // Change only local test data: the catalog must not generate a fresh
    // preview or read a legacy path when the expected snapshot is gone.
    db.db.prepare('UPDATE artifacts SET revision = ? WHERE id = ?').run(2, good.id);
    expect((await get(good)).status).toBe(404);
    expect((await get(good, '2')).status).toBe(404);
    db.db.prepare('UPDATE artifacts SET revision = ? WHERE id = ?').run(1, good.id);
    const blobPath = service.blobManager.getBlobPath(owner.userId, good.sha256);
    fs.writeFileSync(blobPath, Buffer.alloc(shot.length, 1));
    expect((await get(good)).status).toBe(404);

    for (let i = 0; i < 31; i++) {
      db.upsertArtifact({ id: 'cursor-' + i, userId: owner.userId, chatId: ownerChat, projectId: null,
        relPath: 'page-' + i + '.png', filename: 'page-' + i + '.png', mimeType: 'image/png', previewKind: 'image',
        sizeBytes: 61, sha256: 'b'.repeat(64), source: 'generated', messageId: null, runId: null, diffPatch: null,
      });
    }
    const first = await list('kind=image&search=page-');
    expect(first.data.files).toHaveLength(30);
    const after = 'search=page-&cursor=' + encodeURIComponent(first.data.nextCursor!);
    expect((await list(after)).status).toBe(400);
    expect((await list('kind=image&' + after, foreign.client)).status).toBe(400);
    expect((await list('kind=image&' + after)).data.files).toHaveLength(1);
    expect(migrate).not.toHaveBeenCalled();
    expect(sync).not.toHaveBeenCalled();
  } finally {
    await app.cleanup();
  }
});
