import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveRelativeFrom, scanArtifactDependencies } from '../src/artifacts/dependency-manifest.js';
import { parseProcRssKb } from '../src/artifacts/sandbox-worker.js';
import { CsvAdapter, parseCsvRows } from '../src/artifacts/adapters/csv-adapter.js';
import { CodeAdapter } from '../src/artifacts/adapters/code-adapter.js';
import { MarkdownAdapter } from '../src/artifacts/adapters/markdown-adapter.js';
import { HtmlAdapter } from '../src/artifacts/adapters/html-adapter.js';
import { SvgAdapter } from '../src/artifacts/adapters/svg-adapter.js';
import { MermaidAdapter } from '../src/artifacts/adapters/mermaid-adapter.js';
import { DiffAdapter } from '../src/artifacts/adapters/diff-adapter.js';
import { inspectGifAnimationFd, inspectImageAnimationFromBuffer } from '../src/artifacts/adapters/registry.js';
import { validateRichDocument, validateRichMarkdownContent, validateRichMermaidCode } from '../src/rich/rich-validator.js';
import { countSvgSceneElement } from '../../shared/rich-svg-accounting.js';
import type { RichDocumentV1 } from '../../shared/rich-schema.js';
import { createTestServer, seedAuthenticatedMockProfile, TestApiClient } from './helpers/test-harness.js';

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanups.length) {
    await cleanups.pop()!();
  }
});

async function setupUserAndChat(extraEnv: Record<string, string> = {}) {
  const srv = await createTestServer({ INSTALL_DOC_RUNTIME: '0', ...extraEnv });
  cleanups.push(srv.cleanup);
  const client = new TestApiClient(srv.baseUrl);
  const reg = await client.request<{ user: { id: string } }>('POST', '/api/auth/register', {
    username: `audit3_${crypto.randomUUID().slice(0, 6)}`,
    displayName: 'Audit3 User',
    password: 'password123',
  });
  const userId = reg.data.user.id;
  seedAuthenticatedMockProfile(srv.ctx, userId);
  const chatRes = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Audit3 Chat' });
  const chatId = chatRes.data.chat.id;
  const workspaceDir = srv.ctx.db.getChat(userId, chatId)!.workspaceDir;
  return { srv, client, userId, chatId, workspaceDir };
}

function buildMinimalGif(frameCount: number, firstFramePadBytes = 0): Buffer {
  const parts: Buffer[] = [];
  // GIF89a header + 1x1 logical screen descriptor (no GCT)
  parts.push(Buffer.from('GIF89a', 'ascii'));
  parts.push(Buffer.from([0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00]));
  for (let f = 0; f < frameCount; f++) {
    // Image descriptor (0x2c), 1x1, no LCT
    parts.push(Buffer.from([0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]));
    // LZW min code size = 2
    parts.push(Buffer.from([0x02]));
    if (f === 0 && firstFramePadBytes > 0) {
      let rem = firstFramePadBytes;
      while (rem > 0) {
        const chunk = Math.min(255, rem);
        parts.push(Buffer.from([chunk]));
        parts.push(Buffer.alloc(chunk, 0x00));
        rem -= chunk;
      }
    } else {
      parts.push(Buffer.from([0x02, 0x4c, 0x01]));
    }
    // Block terminator
    parts.push(Buffer.from([0x00]));
  }
  // Trailer
  parts.push(Buffer.from([0x3b]));
  return Buffer.concat(parts);
}

describe('PR #38 round-3 integrated design conformance fixes (A01-A09, B01-B06, C02-C04)', () => {
  it('A01: renames project original via REST/ArtifactService preserving artifact identity, history, context_version, events, and dual-path dep propagation', async () => {
    const { srv, client, userId } = await setupUserAndChat();
    const { artifactService, db } = srv.ctx;

    const projRes = await client.request<{ project: { id: string; contextVersion: number } }>('POST', '/api/projects', {
      name: 'RenameProj',
      instructions: '',
    });
    const projectId = projRes.data.project.id;

    // Upload image + parent markdown referencing old path + another markdown referencing new path
    const { artifact: imgArt, file: imgFile } = await artifactService.uploadProjectFile({
      userId,
      projectId,
      filename: 'old-logo.png',
      mimeType: 'image/png',
      buffer: Buffer.from('PNG_LOGO_V1'),
    });
    const { artifact: oldParent } = await artifactService.uploadProjectFile({
      userId,
      projectId,
      filename: 'doc-old.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# Doc Old\n\n![logo](old-logo.png)\n'),
    });
    const { artifact: newParent } = await artifactService.uploadProjectFile({
      userId,
      projectId,
      filename: 'doc-new.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# Doc New\n\n![logo](new-logo.png)\n'),
    });

    const beforeProj = db.getProject(userId, projectId)!;
    const beforeOldParentRev = db.getArtifact(userId, oldParent.id)!.revision;
    const beforeNewParentRev = db.getArtifact(userId, newParent.id)!.revision;

    // Rename via REST PATCH /api/projects/:projectId/files/:fileId
    const renameRes = await client.request<{
      artifact: { id: string; relPath: string; filename: string; revision: number };
      file: { id: string; relPath: string; filename: string };
      project: { contextVersion: number; files: Array<{ id: string; relPath: string }> };
    }>('PATCH', `/api/projects/${projectId}/files/${imgFile.id}`, {
      relPath: 'new-logo.png',
      expectedRevision: imgArt.revision,
      idempotencyKey: 'rename-idem-1',
    });

    expect(renameRes.status).toBe(200);
    // Same artifact identity & incremented revision history
    expect(renameRes.data.artifact.id).toBe(imgArt.id);
    expect(renameRes.data.artifact.relPath).toBe('new-logo.png');
    expect(renameRes.data.artifact.filename).toBe('new-logo.png');
    expect(renameRes.data.artifact.revision).toBe(imgArt.revision + 1);
    expect(renameRes.data.file.id).toBe(imgFile.id);
    expect(renameRes.data.file.relPath).toBe('new-logo.png');
    expect(renameRes.data.project.contextVersion).toBe(beforeProj.contextVersion + 1);

    // History preserved (rev 1 + rev 2)
    const history = artifactService.listHistory(userId, imgArt.id);
    expect(history.length).toBeGreaterThanOrEqual(2);
    expect(history.some((h) => h.operationType === 'rename')).toBe(true);

    // Disk file moved cleanly
    const storageDir = db.getProject(userId, projectId)!.storageDir;
    expect(fs.existsSync(path.join(storageDir, 'old-logo.png'))).toBe(false);
    expect(fs.existsSync(path.join(storageDir, 'new-logo.png'))).toBe(true);

    // Dual-path dependency propagation: oldParent bumped (missing), newParent bumped (present)
    const afterOldParent = db.getArtifact(userId, oldParent.id)!;
    const afterNewParent = db.getArtifact(userId, newParent.id)!;
    expect(afterOldParent.revision).toBe(beforeOldParentRev + 1);
    expect(afterNewParent.revision).toBe(beforeNewParentRev + 1);

    const oldParentDep = db.db
      .prepare('SELECT status FROM artifact_revision_deps WHERE artifact_id = ? AND revision = ? AND rel_path = ?')
      .get(oldParent.id, afterOldParent.revision, 'old-logo.png') as { status: string };
    expect(oldParentDep.status).toBe('missing');

    const newParentDep = db.db
      .prepare('SELECT status FROM artifact_revision_deps WHERE artifact_id = ? AND revision = ? AND rel_path = ?')
      .get(newParent.id, afterNewParent.revision, 'new-logo.png') as { status: string };
    expect(newParentDep.status).toBe('present');

    // Conflict when target already exists
    const conflictRes = await client.request('PATCH', `/api/projects/${projectId}/files/${imgFile.id}`, {
      relPath: 'doc-old.md',
    });
    expect(conflictRes.status).toBe(409);

    // AI actor forbidden
    await expect(
      artifactService.renameProjectFile({
        userId,
        projectId,
        fileId: imgFile.id,
        newFilename: 'ai-attempt.png',
        actorKind: 'ai',
      })
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it('A02: normalizes root-level relative refs (assets/../logo.png) and parses srcset candidates with mixed data: URLs', () => {
    expect(resolveRelativeFrom('index.html', 'assets/../logo.png')).toBe('logo.png');
    expect(resolveRelativeFrom('index.html', './sub/../logo.png')).toBe('logo.png');
    expect(resolveRelativeFrom('index.html', '../escape.png')).toBeNull();
    expect(resolveRelativeFrom('docs/report.md', '../logo.png')).toBe('logo.png');
    expect(resolveRelativeFrom('docs/report.md', '../../escape.png')).toBeNull();

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-a02-'));
    cleanups.push(async () => fs.rmSync(tmp, { recursive: true, force: true }));
    fs.writeFileSync(path.join(tmp, 'logo.png'), Buffer.from('LOGO_BYTES'));
    fs.writeFileSync(path.join(tmp, 'hero@2x.png'), Buffer.from('HERO_2X_BYTES'));

    const html = `<!doctype html><html><body>
      <img src="assets/../logo.png" srcset="data:image/png;base64,iVBORw0KGgo= 1x, ./hero@2x.png 2x">
    </body></html>`;
    const scan = scanArtifactDependencies({
      rootDir: tmp,
      relPath: 'index.html',
      previewKind: 'html',
      contentBuffer: Buffer.from(html, 'utf8'),
    });
    const rels = scan.deps.map((d) => `${d.relPath}:${d.status}`);
    expect(rels).toContain('logo.png:present');
    expect(rels).toContain('hero@2x.png:present');
  });

  it('A03: records real >25MiB dependencies as present instead of missing and does not swallow non-ENOENT errors as missing', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-a03-'));
    cleanups.push(async () => fs.rmSync(tmp, { recursive: true, force: true }));

    // Create a 26MiB file (> old 25MiB cap)
    const bigBuf = Buffer.alloc(26 * 1024 * 1024, 0x41);
    fs.writeFileSync(path.join(tmp, 'big.png'), bigBuf);
    const scan = scanArtifactDependencies({
      rootDir: tmp,
      relPath: 'report.md',
      previewKind: 'markdown',
      contentBuffer: Buffer.from('![big](big.png)\n![absent](missing.png)\n', 'utf8'),
    });
    const bigDep = scan.deps.find((d) => d.relPath === 'big.png');
    const missingDep = scan.deps.find((d) => d.relPath === 'missing.png');
    expect(bigDep?.status).toBe('present');
    expect(bigDep?.sizeBytes).toBe(26 * 1024 * 1024);
    expect(bigDep?.sha256).toBe(crypto.createHash('sha256').update(bigBuf).digest('hex'));
    expect(missingDep?.status).toBe('missing');

    // Symlink escape must throw (not silently become missing)
    const outside = path.join(os.tmpdir(), `agy-outside-${crypto.randomUUID()}.png`);
    fs.writeFileSync(outside, Buffer.from('SECRET'));
    cleanups.push(async () => fs.rmSync(outside, { force: true }));
    fs.symlinkSync(outside, path.join(tmp, 'sym.png'));
    expect(() =>
      scanArtifactDependencies({
        rootDir: tmp,
        relPath: 'report.md',
        previewKind: 'markdown',
        contentBuffer: Buffer.from('![sym](sym.png)\n', 'utf8'),
      })
    ).toThrow();
  });

  it('A04: deleting the last row of CSV/TSV saves an empty 0-row file instead of reviving an empty row', () => {
    const adapter = new CsvAdapter();
    const meta = { filename: 'data.csv', relPath: 'data.csv', mimeType: 'text/csv' };
    const initial = Buffer.from('a,b\n', 'utf8');
    const edited = adapter.applyOperations(initial, [{ op: 'delete_row', index: 0 }], meta);
    expect(edited.buffer.toString('utf8')).toBe('');
    expect(parseCsvRows(edited.buffer.toString('utf8'), ',')).toEqual([]);
    const struct = adapter.getStructure(edited.buffer, meta);
    expect(struct.rowCount).toBe(0);
    const range = adapter.readRange(edited.buffer, { startRow: 0, endRow: 10 }, meta);
    expect(range.totalRows).toBe(0);
    expect(range.rows).toEqual([]);

    // Distinct from a 1-row table with an empty cell
    expect(parseCsvRows('\n', ',')).toEqual([['']]);
  });

  it('A05: literal search_replace does not expand $&/$$/$1 and replace_range preserves CRLF outside target range across all source adapters', () => {
    const adapters = [
      { adapter: new CodeAdapter(), meta: { filename: 'a.ts', relPath: 'a.ts', mimeType: 'text/plain' }, hasRange: true },
      { adapter: new MarkdownAdapter(), meta: { filename: 'a.md', relPath: 'a.md', mimeType: 'text/markdown' }, hasRange: true },
      { adapter: new HtmlAdapter(), meta: { filename: 'a.html', relPath: 'a.html', mimeType: 'text/html' }, hasRange: true },
      { adapter: new MermaidAdapter(), meta: { filename: 'a.mmd', relPath: 'a.mmd', mimeType: 'text/plain' }, hasRange: true },
      { adapter: new SvgAdapter(), meta: { filename: 'a.svg', relPath: 'a.svg', mimeType: 'image/svg+xml' }, hasRange: false },
      { adapter: new DiffAdapter(), meta: { filename: 'a.diff', relPath: 'a.diff', mimeType: 'text/plain' }, hasRange: false },
    ];

    for (const { adapter, meta, hasRange } of adapters) {
      const src = Buffer.from('hello TOKEN world TOKEN', 'utf8');
      const single = adapter.applyOperations(src, [{ op: 'search_replace', search: 'TOKEN', replace: '$&$$$1' }], meta);
      expect(single.buffer.toString('utf8')).toBe('hello $&$$$1 world TOKEN');
      const all = adapter.applyOperations(src, [{ op: 'search_replace', search: 'TOKEN', replace: '$&$$$1', all: true }], meta);
      expect(all.buffer.toString('utf8')).toBe('hello $&$$$1 world $&$$$1');

      if (hasRange) {
        const crlf = Buffer.from('line1\r\nline2\r\nline3\r\n', 'utf8');
        const ranged = adapter.applyOperations(
          crlf,
          [{ op: 'replace_range', startLine: 2, endLine: 2, content: 'EDITED' }],
          meta
        );
        expect(ranged.buffer.toString('utf8')).toBe('line1\r\nEDITED\r\nline3\r\n');
      }
    }
  });

  it('A06: reflectWorkingCopyToProject returns 409 ARTIFACT_CONFLICT and does not recreate an externally deleted project original', async () => {
    const { srv, client, userId, chatId } = await setupUserAndChat();
    const { artifactService, db } = srv.ctx;

    const projRes = await client.request<{ project: { id: string } }>('POST', '/api/projects', {
      name: 'ReflectProj',
      instructions: '',
    });
    const projectId = projRes.data.project.id;
    const { artifact: origArt } = await artifactService.uploadProjectFile({
      userId,
      projectId,
      filename: 'spec.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# Original\n'),
    });

    const { artifact: workingCopy } = await artifactService.createProjectWorkingCopyInChat({
      userId,
      projectId,
      projectArtifactId: origArt.id,
      chatId,
    });
    await artifactService.editArtifact({
      userId,
      artifactId: workingCopy.id,
      expectedRevision: workingCopy.revision,
      operations: [{ op: 'replace_source', content: '# Edited Working Copy\n' }],
      actorKind: 'user',
      actorId: userId,
    });

    // Externally delete the project original file on disk without updating DB
    const storageDir = db.getProject(userId, projectId)!.storageDir;
    const origPath = path.join(storageDir, origArt.relPath);
    fs.unlinkSync(origPath);
    expect(fs.existsSync(origPath)).toBe(false);

    await expect(
      artifactService.reflectWorkingCopyToProject({
        userId,
        workingCopyArtifactId: workingCopy.id,
        actorKind: 'user',
        actorId: userId,
      })
    ).rejects.toMatchObject({
      code: 'ARTIFACT_CONFLICT',
      statusCode: 409,
    });
    // Must NOT recreate deleted original
    expect(fs.existsSync(origPath)).toBe(false);
  });

  it('A07: rich save-as-artifact REST endpoint re-verifies live session authorization', async () => {
    const { srv, client, userId, chatId } = await setupUserAndChat();
    const doc: RichDocumentV1 = {
      schemaVersion: 1,
      root: { id: 'root', type: 'text', content: 'hello' },
    };
    const { block } = srv.ctx.richContentService.createBlock({
      userId,
      chatId,
      document: doc,
      actorKind: 'user',
      actorId: userId,
    });

    // Intercept createArtifact to revoke session mid-flight right before T3 reverifyAuth
    const origCreate = srv.ctx.artifactService.createArtifact.bind(srv.ctx.artifactService);
    vi.spyOn(srv.ctx.artifactService, 'createArtifact').mockImplementation(async (params) => {
      srv.ctx.db.db.prepare('DELETE FROM web_sessions WHERE user_id = ?').run(userId);
      return origCreate(params);
    });

    const res = await client.request('POST', `/api/chats/${chatId}/rich-blocks/${block.id}/save-as-artifact`, {
      filename: 'saved.json',
      format: 'json',
    });
    expect(res.status).toBe(401);
  });

  it('A08: prepared create journal recovery ingests externally created file without duplicating on repeated recovery', async () => {
    const { srv, userId, chatId, workspaceDir } = await setupUserAndChat();
    const { artifactService, db } = srv.ctx;

    const extContent = Buffer.from('# External File\n', 'utf8');
    fs.writeFileSync(path.join(workspaceDir, 'external-created.md'), extContent);

    const pendingArtId = crypto.randomUUID();
    const commitId = crypto.randomUUID();
    const now = Date.now();
    db.db
      .prepare(
        `INSERT INTO artifacts (
           id, user_id, scope_kind, chat_id, project_id, rel_path, filename, mime_type,
           size_bytes, sha256, source, preview_kind, revision, lifecycle_state, deleted_on_disk, created_at, updated_at
         ) VALUES (?, ?, 'chat', ?, NULL, 'external-created.md', 'external-created.md', 'text/markdown', 0, '', 'user_edit', 'markdown', 0, 'pending_create', 0, ?, ?)`
      )
      .run(pendingArtId, userId, chatId, now, now);

    db.db
      .prepare(
        `INSERT INTO artifact_commit_journal (
           commit_id, user_id, scope_kind, chat_id, project_id, artifact_id, rel_path,
           is_create, parent_revision, target_revision, expected_prev_sha256, new_sha256,
           new_size_bytes, new_blob_sha256, new_dependency_manifest_hash, new_deps_json,
           private_stage_path, stage_ino, staging_isolation_mode, state,
           actor_kind, actor_id, operation_type, operation_summary, created_at, updated_at
         ) VALUES (?, ?, 'chat', ?, NULL, ?, 'external-created.md', 1, NULL, 1, NULL, ?, 5, ?, NULL, '[]', '', NULL, 'non_isolated_same_uid', 'prepared', 'user', ?, 'create', 'test', ?, ?)`
      )
      .run(commitId, userId, chatId, pendingArtId, crypto.randomUUID(), crypto.randomUUID(), userId, now, now);

    const report1 = await artifactService.recoverOnStartup();
    expect(report1.commits.quarantined).toBeGreaterThanOrEqual(1);

    // Pending create row deleted, external file ingested as independent active artifact
    expect(db.getArtifact(userId, pendingArtId)).toBeNull();
    const ingested = db.findArtifactByRelPath(userId, chatId, 'external-created.md');
    expect(ingested).toBeTruthy();
    expect(ingested!.id).not.toBe(pendingArtId);
    expect(ingested!.sha256).toBe(crypto.createHash('sha256').update(extContent).digest('hex'));

    // Re-running startup recovery does not duplicate
    await artifactService.recoverOnStartup();
    const allAtPath = db.db
      .prepare("SELECT id FROM artifacts WHERE user_id = ? AND chat_id = ? AND rel_path = 'external-created.md' AND lifecycle_state = 'active'")
      .all(userId, chatId);
    expect(allAtPath).toHaveLength(1);
  });

  it('A09: parseProcRssKb reads Rss (not Pss) from smaps_rollup and falls back to VmRSS without truncating MB', () => {
    const smaps = 'Rss:              524800 kB\nPss:              200000 kB\n';
    expect(parseProcRssKb(smaps, null)).toBe(524800); // 512.5 MiB -> exceeds 512 MiB (524288 kB)
    const status = 'Name:\tpython3\nVmRSS:\t  524300 kB\n';
    expect(parseProcRssKb(null, status)).toBe(524300); // > 524288 kB even though Math.floor(524300/1024) === 512
  });

  it('B01: exportArtifact scopes idempotency to artifact:<id> before conversion so replay succeeds even after source updates', async () => {
    const { srv, userId, chatId } = await setupUserAndChat();
    const { artifactService } = srv.ctx;

    const { artifact: src } = await artifactService.createArtifact({
      userId,
      scopeKind: 'chat',
      chatId,
      relPath: 'table.csv',
      content: Buffer.from('a,b\n1,2\n', 'utf8'),
      actorKind: 'user',
      actorId: userId,
    });

    const exp1 = await artifactService.exportArtifact({
      userId,
      artifactId: src.id,
      targetFormat: 'json',
      outputRelPath: 'out.json',
      actorKind: 'user',
      actorId: userId,
      idempotencyKey: 'exp-key-1',
    });

    // Update source artifact after first export
    await artifactService.editArtifact({
      userId,
      artifactId: src.id,
      expectedRevision: src.revision,
      operations: [{ op: 'set_cell', row: 1, col: 0, value: '999' }],
      actorKind: 'user',
      actorId: userId,
    });

    // Re-sending identical export request must replay committed output (NOT 409)
    const exp2 = await artifactService.exportArtifact({
      userId,
      artifactId: src.id,
      targetFormat: 'json',
      outputRelPath: 'out.json',
      actorKind: 'user',
      actorId: userId,
      idempotencyKey: 'exp-key-1',
    });
    expect(exp2.artifact.id).toBe(exp1.artifact.id);

    // Re-using same key on same artifact with different outputRelPath -> 409
    await expect(
      artifactService.exportArtifact({
        userId,
        artifactId: src.id,
        targetFormat: 'json',
        outputRelPath: 'different.json',
        actorKind: 'user',
        actorId: userId,
        idempotencyKey: 'exp-key-1',
      })
    ).rejects.toMatchObject({ statusCode: 409, code: 'IDEMPOTENCY_KEY_REUSE_MISMATCH' });

    // Re-using same key string on a DIFFERENT artifact succeeds
    const { artifact: src2 } = await artifactService.createArtifact({
      userId,
      scopeKind: 'chat',
      chatId,
      relPath: 'table2.csv',
      content: Buffer.from('x,y\n3,4\n', 'utf8'),
      actorKind: 'user',
      actorId: userId,
    });
    const expOther = await artifactService.exportArtifact({
      userId,
      artifactId: src2.id,
      targetFormat: 'json',
      outputRelPath: 'out2.json',
      actorKind: 'user',
      actorId: userId,
      idempotencyKey: 'exp-key-1',
    });
    expect(expOther.artifact.relPath).toBe('out2.json');
  });

  it('B02: MCP structured code edits validate final JSON/YAML/XML syntax before commit while allowing multi-op valid batches and user edits', async () => {
    const { srv, userId, chatId } = await setupUserAndChat();
    const { artifactService, db } = srv.ctx;

    const { artifact: jsonArt } = await artifactService.createArtifact({
      userId,
      scopeKind: 'chat',
      chatId,
      relPath: 'config.json',
      content: Buffer.from('{"ok": true}\n', 'utf8'),
      actorKind: 'user',
      actorId: userId,
    });

    // Invalid JSON from MCP (actorKind: 'ai') must fail with 422 and NOT commit
    await expect(
      artifactService.editArtifact({
        userId,
        artifactId: jsonArt.id,
        expectedRevision: jsonArt.revision,
        operations: [{ op: 'replace_source', content: '{"ok": ' }],
        actorKind: 'ai',
      })
    ).rejects.toMatchObject({ statusCode: 422, code: 'STRUCTURAL_VALIDATION_FAILED' });
    expect(db.getArtifact(userId, jsonArt.id)!.revision).toBe(1);

    // Multi-op batch where step 1 is invalid JSON but step 2 closes it validly MUST succeed
    const batchOk = await artifactService.editArtifact({
      userId,
      artifactId: jsonArt.id,
      expectedRevision: 1,
      operations: [
        { op: 'replace_source', content: '{"ok": false' },
        { op: 'search_replace', search: 'false', replace: 'false}' },
      ],
      actorKind: 'ai',
    });
    expect(batchOk.artifact.revision).toBe(2);

    // User UI edit saving an incomplete draft is NOT blocked
    const userDraft = await artifactService.editArtifact({
      userId,
      artifactId: jsonArt.id,
      expectedRevision: 2,
      operations: [{ op: 'replace_source', content: '{"wip": ' }],
      actorKind: 'user',
      actorId: userId,
    });
    expect(userDraft.artifact.revision).toBe(3);
  });

  const hasPythonLxml = (() => {
    const pyBin = process.env.ARTIFACT_DOC_PYTHON || (fs.existsSync('/usr/bin/python3') ? '/usr/bin/python3' : 'python3');
    try {
      execFileSync(pyBin, ['-c', 'import lxml'], { stdio: 'ignore', timeout: 5_000 });
      return true;
    } catch {
      return false;
    }
  })();

  it.skipIf(!hasPythonLxml)('B03 & B04: Python worker selectively invalidates only downstream XLSX formulas and allows grid mutation when unrelated drawings/charts exist on another sheet', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-xlsx-'));
    cleanups.push(async () => fs.rmSync(tmp, { recursive: true, force: true }));
    const workerPath = path.resolve(process.cwd(), 'scripts/artifact_doc_worker.py');

    // Run an inline Python test script against real OOXML zip workbooks using artifact_doc_worker.py directly
    const pyScript = `
import io, sys, zipfile
from pathlib import Path
import importlib.util

spec = importlib.util.spec_from_file_location("worker", ${JSON.stringify(workerPath)})
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)

def make_xlsx(include_sheet2_chart=False, chart_refs_sheet1=False):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        ct = '''<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  <Override PartName="/xl/calcChain.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.calcChain+xml"/>
</Types>'''
        z.writestr("[Content_Types].xml", ct)
        z.writestr("_rels/.rels", '''<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>''')
        z.writestr("xl/workbook.xml", '''<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Sheet1" sheetId="1" r:id="rId1"/>
    <sheet name="Sheet2" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>''')
        z.writestr("xl/_rels/workbook.xml.rels", '''<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/calcChain" Target="calcChain.xml"/>
</Relationships>''')
        z.writestr("xl/styles.xml", '''<?xml version="1.0" encoding="UTF-8"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>''')
        z.writestr("xl/calcChain.xml", '''<?xml version="1.0" encoding="UTF-8"?>
<calcChain xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><c r="A2" i="1"/><c r="C1" i="1"/></calcChain>''')
        # Sheet1: A1=10, A2=A1+1 (cached 11), B1=5, C1=B1*2 (cached 10, unrelated to A1!)
        z.writestr("xl/worksheets/sheet1.xml", '''<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1"><v>10</v></c>
      <c r="B1"><v>5</v></c>
      <c r="C1"><f>B1*2</f><v>10</v></c>
    </row>
    <row r="2">
      <c r="A2"><f>A1+1</f><v>11</v></c>
    </row>
  </sheetData>
</worksheet>''')
        s2_drawing = '<drawing r:id="rId1"/>' if include_sheet2_chart else ''
        z.writestr("xl/worksheets/sheet2.xml", f'''<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheetData>
    <row r="1"><c r="A1"><f>Sheet1!A2</f><v>11</v></c><c r="B1"><v>99</v></c></row>
  </sheetData>
  {s2_drawing}
</worksheet>''')
        if include_sheet2_chart:
            z.writestr("xl/worksheets/_rels/sheet2.xml.rels", '''<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/>
</Relationships>''')
            z.writestr("xl/drawings/drawing1.xml", '''<?xml version="1.0" encoding="UTF-8"?>
<wsDr xmlns="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"/>''')
            ref = "Sheet1!$A$1:$A$2" if chart_refs_sheet1 else "Sheet2!$B$1:$B$1"
            z.writestr("xl/charts/chart1.xml", f'''<?xml version="1.0" encoding="UTF-8"?>
<chartSpace xmlns="http://schemas.openxmlformats.org/drawingml/2006/chart"><chart><plotArea><barChart><ser><val><numRef><f>{ref}</f></numRef></val></ser></barChart></plotArea></chart></chartSpace>''')
    return buf.getvalue()

# --- B03: Edit Sheet1!A1 -> A2 and Sheet2!A1 invalidated, but Sheet1!C1 keeps cached value 10! ---
b03_in = Path(${JSON.stringify(tmp)}) / "b03_in.xlsx"
b03_out = Path(${JSON.stringify(tmp)}) / "b03_out.xlsx"
b03_in.write_bytes(make_xlsx())
with zipfile.ZipFile(b03_in) as pkg:
    worker.edit_workbook(pkg, [{"op": "xlsx.set_cell", "sheetPart": "xl/worksheets/sheet1.xml", "address": "A1", "value": 20}], b03_out)
with zipfile.ZipFile(b03_out) as pkg:
    assert "xl/calcChain.xml" not in pkg.namelist(), "calcChain should be removed"
    s1 = worker.read_workbook_range(pkg, {"sheetId": "1", "rangeA1": "A1:C2"})
    by_addr = {c["address"]: c for c in s1["cells"]}
    assert by_addr["A2"]["formulaStatus"] == "unevaluated_unsupported", f"A2 should be invalidated: {by_addr['A2']}"
    assert by_addr["C1"]["formulaStatus"] == "cached_existing" and by_addr["C1"]["value"] == "10", f"C1 must keep cached_existing=10: {by_addr['C1']}"
    s2 = worker.read_workbook_range(pkg, {"sheetId": "2", "rangeA1": "A1:B1"})
    s2_by = {c["address"]: c for c in s2["cells"]}
    assert s2_by["A1"]["formulaStatus"] == "unevaluated_unsupported", f"Sheet2!A1 depends on Sheet1!A2: {s2_by['A1']}"

# --- B04: Unrelated chart on Sheet2 does NOT block row insertion on Sheet1, and preserves drawing/chart ---
b04_ok_in = Path(${JSON.stringify(tmp)}) / "b04_ok_in.xlsx"
b04_ok_out = Path(${JSON.stringify(tmp)}) / "b04_ok_out.xlsx"
b04_ok_in.write_bytes(make_xlsx(include_sheet2_chart=True, chart_refs_sheet1=False))
with zipfile.ZipFile(b04_ok_in) as pkg:
    worker.edit_workbook(pkg, [{"op": "xlsx.mutate_rows", "sheetId": "1", "mode": "insert", "index": 1, "count": 1}], b04_ok_out)
with zipfile.ZipFile(b04_ok_out) as pkg:
    assert "xl/drawings/drawing1.xml" in pkg.namelist()
    assert "xl/charts/chart1.xml" in pkg.namelist()
    s2 = worker.read_workbook_range(pkg, {"sheetId": "2", "rangeA1": "A1:A1"})
    assert s2["cells"][0]["formula"] == "Sheet1!A3", f"Cross-sheet formula should shift to Sheet1!A3: {s2['cells'][0]}"

# --- B04 negative: Chart referencing Sheet1 MUST still reject row mutation on Sheet1 ---
b04_rej_in = Path(${JSON.stringify(tmp)}) / "b04_rej_in.xlsx"
b04_rej_out = Path(${JSON.stringify(tmp)}) / "b04_rej_out.xlsx"
b04_rej_in.write_bytes(make_xlsx(include_sheet2_chart=True, chart_refs_sheet1=True))
rejected = False
with zipfile.ZipFile(b04_rej_in) as pkg:
    try:
        worker.edit_workbook(pkg, [{"op": "xlsx.mutate_rows", "sheetId": "1", "mode": "insert", "index": 1, "count": 1}], b04_rej_out)
    except worker.UnsupportedStructuralMutation:
        rejected = True
assert rejected, "Chart referencing target sheet must still raise UnsupportedStructuralMutation"

# --- Item 01(a): 3D sheet range SUM(Sheet1:Sheet3!A1) expands Sheet2!A1 and unparseable refs return fully_parsed=False ---
deps_3d, ok_3d, is_3d = worker._extract_formula_dependencies("SUM(Sheet1:Sheet3!A1)", "summary", ["sheet1", "sheet2", "sheet3", "summary"])
assert ok_3d and is_3d, f"3D ref should parse cleanly: {(deps_3d, ok_3d, is_3d)}"
assert set(deps_3d) == {("sheet1", 1, 1, 1, 1), ("sheet2", 1, 1, 1, 1), ("sheet3", 1, 1, 1, 1)}, f"Unexpected 3D deps: {deps_3d}"

_, ok_ext, _ = worker._extract_formula_dependencies("[1]Sheet1!A1", "sheet1", ["sheet1"])
assert not ok_ext, "External ref must not be marked fully_parsed=True"
_, ok_struct, _ = worker._extract_formula_dependencies("SUM(Table1[Amount])", "sheet1", ["sheet1"])
assert not ok_struct, "Structured table ref must not be marked fully_parsed=True"
_, ok_dyn_colon, _ = worker._extract_formula_dependencies("SUM(A1:INDEX(B1:B5,2))", "sheet1", ["sheet1"])
assert not ok_dyn_colon, "Dynamic range colon operator must not be marked fully_parsed=True"

def make_3d_and_struct_xlsx(include_3d=True, with_table_on_s1=False, with_drawing_on_s1=False, with_array_on_s2=False, with_array_on_s1=False):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        ct_extra = ""
        if with_table_on_s1:
            ct_extra += '<Override PartName="/xl/tables/table1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml"/>'
        if with_drawing_on_s1:
            ct_extra += '<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>'
        z.writestr("[Content_Types].xml", f"""<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet4.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  {ct_extra}
</Types>""")
        z.writestr("_rels/.rels", """<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>""")
        z.writestr("xl/workbook.xml", """<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Sheet1" sheetId="1" r:id="rId1"/>
    <sheet name="Sheet2" sheetId="2" r:id="rId2"/>
    <sheet name="Sheet3" sheetId="3" r:id="rId3"/>
    <sheet name="Summary" sheetId="4" r:id="rId4"/>
  </sheets>
</workbook>""")
        z.writestr("xl/_rels/workbook.xml.rels", """<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet4.xml"/>
</Relationships>""")
        s1_extra = ""
        s1_rels = []
        if with_table_on_s1:
            s1_extra += '<tableParts count="1"><tablePart r:id="rIdTbl1"/></tableParts>'
            s1_rels.append('<Relationship Id="rIdTbl1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/table" Target="../tables/table1.xml"/>')
            z.writestr("xl/tables/table1.xml", """<?xml version="1.0" encoding="UTF-8"?>
<table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" id="1" name="Table1" displayName="Table1" ref="A1:C3">
  <tableColumns count="3"><tableColumn id="1" name="A"/><tableColumn id="2" name="B"/><tableColumn id="3" name="C"/></tableColumns>
</table>""")
        if with_drawing_on_s1:
            s1_extra += '<drawing r:id="rIdDrw1"/>'
            s1_rels.append('<Relationship Id="rIdDrw1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/>')
            z.writestr("xl/drawings/drawing1.xml", """<?xml version="1.0" encoding="UTF-8"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing">
  <xdr:twoCellAnchor>
    <xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
    <xdr:to><xdr:col>2</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>2</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>
    <xdr:clientData/>
  </xdr:twoCellAnchor>
</xdr:wsDr>""")
        if s1_rels:
            z.writestr("xl/worksheets/_rels/sheet1.xml.rels", f"""<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{"".join(s1_rels)}</Relationships>""")
        s1_arr = '<row r="2"><c r="A2"><f t="array" ref="A2:A2">B1:B1*2</f><v>10</v></c></row>' if with_array_on_s1 else ''
        z.writestr("xl/worksheets/sheet1.xml", f"""<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheetData>
    <row r="1"><c r="A1"><v>10</v></c><c r="B1"><v>5</v></c></row>
    {s1_arr}
    <row r="10"><c r="A10"><v>99</v></c></row>
  </sheetData>
  {s1_extra}
</worksheet>""")
        s2_arr = '<row r="2"><c r="A2"><f t="array" ref="A2:A2">B1:B1*3</f><v>21</v></c></row>' if with_array_on_s2 else ''
        z.writestr("xl/worksheets/sheet2.xml", f"""<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1"><v>20</v></c><c r="B1"><v>7</v></c></row>
    {s2_arr}
  </sheetData>
</worksheet>""")
        z.writestr("xl/worksheets/sheet3.xml", """<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1"><v>30</v></c><c r="B1"><f>A1*2</f><v>60</v></c></row>
  </sheetData>
</worksheet>""")
        summary_a1 = '<c r="A1"><f>SUM(Sheet1:Sheet3!A1)</f><v>60</v></c>' if include_3d else '<c r="A1"><f>SUM(Sheet1!A1:A15)</f><v>109</v></c>'
        z.writestr("xl/worksheets/sheet4.xml", f"""<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      {summary_a1}
      <c r="B1"><f>Sheet3!A1*10</f><v>300</v></c>
    </row>
  </sheetData>
</worksheet>""")
    return buf.getvalue()

# Item 01(a): Edit Sheet2!A1 -> Summary!A1 (3D ref SUM(Sheet1:Sheet3!A1)) MUST be invalidated, Summary!B1 MUST stay cached_existing=300
f3d_in = Path(${JSON.stringify(tmp)}) / "item01_3d_in.xlsx"
f3d_out = Path(${JSON.stringify(tmp)}) / "item01_3d_out.xlsx"
f3d_in.write_bytes(make_3d_and_struct_xlsx(include_3d=True))
with zipfile.ZipFile(f3d_in) as pkg:
    worker.edit_workbook(pkg, [{"op": "xlsx.set_cell", "sheetPart": "xl/worksheets/sheet2.xml", "address": "A1", "value": 999}], f3d_out)
with zipfile.ZipFile(f3d_out) as pkg:
    summary = {c["address"]: c for c in worker.read_workbook_range(pkg, {"sheetId": "4", "rangeA1": "A1:B1"})["cells"]}
    assert summary["A1"]["formulaStatus"] == "unevaluated_unsupported", f"3D SUM must be invalidated on Sheet2!A1 edit: {summary['A1']}"
    assert summary["B1"]["formulaStatus"] == "cached_existing" and summary["B1"]["value"] == "300", f"Unrelated Summary!B1 must stay cached: {summary['B1']}"

# Item 01(b): Row mutation on Sheet1 at row 10 MUST invalidate dependent Summary!A1 (=SUM(Sheet1!A1:A15)) while preserving unrelated Sheet3!B1 (60) and Summary!B1 (300)
f01b_in = Path(${JSON.stringify(tmp)}) / "item01_b_in.xlsx"
f01b_out = Path(${JSON.stringify(tmp)}) / "item01_b_out.xlsx"
f01b_in.write_bytes(make_3d_and_struct_xlsx(include_3d=False))
with zipfile.ZipFile(f01b_in) as pkg:
    worker.edit_workbook(pkg, [{"op": "xlsx.mutate_rows", "sheetId": "1", "mode": "insert", "index": 10, "count": 1}], f01b_out)
with zipfile.ZipFile(f01b_out) as pkg:
    s3 = {c["address"]: c for c in worker.read_workbook_range(pkg, {"sheetId": "3", "rangeA1": "A1:B1"})["cells"]}
    assert s3["B1"]["formulaStatus"] == "cached_existing" and s3["B1"]["value"] == "60", f"Unrelated Sheet3!B1 must keep cached value on Sheet1 row edit: {s3['B1']}"
    summary = {c["address"]: c for c in worker.read_workbook_range(pkg, {"sheetId": "4", "rangeA1": "A1:B1"})["cells"]}
    assert summary["A1"]["formulaStatus"] == "unevaluated_unsupported", f"Affected Summary!A1 must be invalidated: {summary['A1']}"
    assert summary["B1"]["formulaStatus"] == "cached_existing" and summary["B1"]["value"] == "300", f"Unrelated Summary!B1 must keep cached value on Sheet1 row edit: {summary['B1']}"

# Item 02(a): Independent array formula on Sheet2 MUST NOT block row mutation on Sheet1
f02a_in = Path(${JSON.stringify(tmp)}) / "item02_arr_s2_in.xlsx"
f02a_out = Path(${JSON.stringify(tmp)}) / "item02_arr_s2_out.xlsx"
f02a_in.write_bytes(make_3d_and_struct_xlsx(include_3d=False, with_array_on_s2=True))
with zipfile.ZipFile(f02a_in) as pkg:
    worker.edit_workbook(pkg, [{"op": "xlsx.mutate_rows", "sheetId": "1", "mode": "insert", "index": 10, "count": 1}], f02a_out)

# Item 02(b): Table (A1:C3) and Drawing (rows 1..3) and Array formula (A2:A2) on Sheet1 allow row edit at row 10, reject at row 2
for label, kwargs in [
    ("table", {"with_table_on_s1": True}),
    ("drawing", {"with_drawing_on_s1": True}),
    ("array_s1", {"with_array_on_s1": True}),
]:
    f_in = Path(${JSON.stringify(tmp)}) / f"item02_{label}_in.xlsx"
    f_ok = Path(${JSON.stringify(tmp)}) / f"item02_{label}_ok.xlsx"
    f_bad = Path(${JSON.stringify(tmp)}) / f"item02_{label}_bad.xlsx"
    f_in.write_bytes(make_3d_and_struct_xlsx(include_3d=False, **kwargs))
    # Row 10 is strictly below rows 1..3 -> MUST succeed
    with zipfile.ZipFile(f_in) as pkg:
        worker.edit_workbook(pkg, [{"op": "xlsx.mutate_rows", "sheetId": "1", "mode": "insert", "index": 10, "count": 1}], f_ok)
    # Row 2 intersects rows 1..3 -> MUST raise UnsupportedStructuralMutation
    rej = False
    with zipfile.ZipFile(f_in) as pkg:
        try:
            worker.edit_workbook(pkg, [{"op": "xlsx.mutate_rows", "sheetId": "1", "mode": "insert", "index": 2, "count": 1}], f_bad)
        except worker.UnsupportedStructuralMutation:
            rej = True
    assert rej, f"Intersecting {label} at row 2 must raise UnsupportedStructuralMutation"

# --- Batch rename_sheet + cell/grid edit invalidation (stable sheet identity) ---
f_ren_in = Path(${JSON.stringify(tmp)}) / "item_rename_batch_in.xlsx"
f_ren_out = Path(${JSON.stringify(tmp)}) / "item_rename_batch_out.xlsx"
f_ren_in.write_bytes(make_3d_and_struct_xlsx(include_3d=False))
with zipfile.ZipFile(f_ren_in) as pkg:
    worker.edit_workbook(
        pkg,
        [
            {"op": "xlsx.set_cell", "sheetPart": "xl/worksheets/sheet1.xml", "address": "A1", "value": 555},
            {"op": "xlsx.rename_sheet", "sheetId": "1", "name": "Data"},
        ],
        f_ren_out,
    )
with zipfile.ZipFile(f_ren_out) as pkg:
    summary = {c["address"]: c for c in worker.read_workbook_range(pkg, {"sheetId": "4", "rangeA1": "A1:B1"})["cells"]}
    assert summary["A1"]["formula"] in ("SUM(Data!A1:A15)", "SUM('Data'!A1:A15)"), f"Formula should be rewritten to Data: {summary['A1']}"
    assert summary["A1"]["formulaStatus"] == "unevaluated_unsupported", f"Downstream formula must be invalidated after set_cell+rename_sheet batch: {summary['A1']}"
    assert summary["B1"]["formulaStatus"] == "cached_existing" and summary["B1"]["value"] == "300", f"Unrelated Summary!B1 must stay cached: {summary['B1']}"
    s3 = {c["address"]: c for c in worker.read_workbook_range(pkg, {"sheetId": "3", "rangeA1": "A1:B1"})["cells"]}
    assert s3["B1"]["formulaStatus"] == "cached_existing" and s3["B1"]["value"] == "60", f"Unrelated Sheet3!B1 must stay cached: {s3['B1']}"

# --- Non-interfering 3D ref allows grid mutation on unrelated sheet or non-intersecting row, rejects intersecting row ---
f_3d_mut_in = Path(${JSON.stringify(tmp)}) / "item_3d_mut_in.xlsx"
f_3d_mut_s4 = Path(${JSON.stringify(tmp)}) / "item_3d_mut_s4.xlsx"
f_3d_mut_s2_r10 = Path(${JSON.stringify(tmp)}) / "item_3d_mut_s2_r10.xlsx"
f_3d_mut_s2_r1 = Path(${JSON.stringify(tmp)}) / "item_3d_mut_s2_r1.xlsx"
f_3d_mut_in.write_bytes(make_3d_and_struct_xlsx(include_3d=True))
# Summary (sheetId=4) is outside Sheet1:Sheet3 -> row insert at row 2 MUST succeed
with zipfile.ZipFile(f_3d_mut_in) as pkg:
    worker.edit_workbook(pkg, [{"op": "xlsx.mutate_rows", "sheetId": "4", "mode": "insert", "index": 2, "count": 1}], f_3d_mut_s4)
with zipfile.ZipFile(f_3d_mut_s4) as pkg:
    summary = {c["address"]: c for c in worker.read_workbook_range(pkg, {"sheetId": "4", "rangeA1": "A1:B1"})["cells"]}
    assert summary["A1"]["formula"] == "SUM(Sheet1:Sheet3!A1)"
    assert summary["A1"]["formulaStatus"] == "cached_existing" and summary["A1"]["value"] == "60"
# Sheet2 (in Sheet1:Sheet3) row insert at row 10 (does not shift A1) -> MUST succeed
with zipfile.ZipFile(f_3d_mut_in) as pkg:
    worker.edit_workbook(pkg, [{"op": "xlsx.mutate_rows", "sheetId": "2", "mode": "insert", "index": 10, "count": 1}], f_3d_mut_s2_r10)
# Sheet2 (in Sheet1:Sheet3) row insert at row 1 (would shift A1!) -> MUST reject
rej_3d = False
with zipfile.ZipFile(f_3d_mut_in) as pkg:
    try:
        worker.edit_workbook(pkg, [{"op": "xlsx.mutate_rows", "sheetId": "2", "mode": "insert", "index": 1, "count": 1}], f_3d_mut_s2_r1)
    except worker.UnsupportedStructuralMutation:
        rej_3d = True
assert rej_3d, "Interfering 3D ref shift at row 1 on Sheet2 must raise UnsupportedStructuralMutation"

# --- Batch set_cell + duplicate_sheet: duplicated sheet MUST invalidate downstream formulas of edited cell while keeping unrelated caches ---
f_dup_in = Path(${JSON.stringify(tmp)}) / "item_dup_batch_in.xlsx"
f_dup_out = Path(${JSON.stringify(tmp)}) / "item_dup_batch_out.xlsx"
f_dup_in.write_bytes(make_xlsx())
with zipfile.ZipFile(f_dup_in) as pkg:
    worker.edit_workbook(
        pkg,
        [
            {"op": "xlsx.set_cell", "sheetPart": "xl/worksheets/sheet1.xml", "address": "A1", "value": 99},
            {"op": "xlsx.duplicate_sheet", "sheetId": "1", "name": "Sheet1Copy"},
        ],
        f_dup_out,
    )
with zipfile.ZipFile(f_dup_out) as pkg:
    sheets_after = worker.workbook_sheets(pkg, {}, {})
    copy_sheet = next(s for s in sheets_after if s["name"] == "Sheet1Copy")
    copy_cells = {c["address"]: c for c in worker.read_workbook_range(pkg, {"sheetId": copy_sheet["id"], "rangeA1": "A1:C2"})["cells"]}
    assert copy_cells["A1"]["value"] == "99", f"Copied A1 should have new value 99: {copy_cells['A1']}"
    assert copy_cells["A2"]["formulaStatus"] == "unevaluated_unsupported", f"Copied A2 (=A1*2) must be invalidated after set_cell+duplicate_sheet: {copy_cells['A2']}"
    assert copy_cells["C1"]["formulaStatus"] == "cached_existing" and copy_cells["C1"]["value"] == "10", f"Unrelated copied C1 (=B1+5) must keep cached value 10: {copy_cells['C1']}"
    orig_cells = {c["address"]: c for c in worker.read_workbook_range(pkg, {"sheetId": "1", "rangeA1": "A1:C2"})["cells"]}
    assert orig_cells["A2"]["formulaStatus"] == "unevaluated_unsupported"
    assert orig_cells["C1"]["formulaStatus"] == "cached_existing" and orig_cells["C1"]["value"] == "10"

print("XLSX_B03_B04_OK")
`;
    const pyBin = process.env.ARTIFACT_DOC_PYTHON || (fs.existsSync('/usr/bin/python3') ? '/usr/bin/python3' : 'python3');
    const out = execFileSync(pyBin, ['-c', pyScript], { encoding: 'utf8' });
    expect(out.trim()).toBe('XLSX_B03_B04_OK');
  });

  it('B05: resolveUnambiguousTurnForMcp binds sole active turn even when settled historical cancelled runs exist', async () => {
    const { srv, userId, chatId } = await setupUserAndChat();
    const { db, acp: acpManager } = srv.ctx;

    const oldRunId = crypto.randomUUID();
    const activeRunId = crypto.randomUUID();
    const oldAsstId = crypto.randomUUID();
    const activeMsgId = crypto.randomUUID();
    const now = Date.now();
    const msg1 = db.createMessage({ id: crypto.randomUUID(), chatId, userId, role: 'user', content: 'old', status: 'completed' });
    const msg2 = db.createMessage({ id: crypto.randomUUID(), chatId, userId, role: 'user', content: 'new', status: 'completed' });
    db.createMessage({ id: oldAsstId, chatId, userId, role: 'assistant', content: '', status: 'cancelled' });
    db.createMessage({ id: activeMsgId, chatId, userId, role: 'assistant', content: '', status: 'streaming' });
    db.db
      .prepare(
        `INSERT INTO runs (id, chat_id, user_id, user_message_id, assistant_message_id, status, created_at, started_at, finished_at)
         VALUES (?, ?, ?, ?, ?, 'cancelled', ?, ?, ?)`
      )
      .run(oldRunId, chatId, userId, msg1.id, oldAsstId, now - 10_000, now - 10_000, now - 9_000);
    db.db
      .prepare(
        `INSERT INTO runs (id, chat_id, user_id, user_message_id, assistant_message_id, status, created_at, started_at)
         VALUES (?, ?, ?, ?, ?, 'running', ?, ?)`
      )
      .run(activeRunId, chatId, userId, msg2.id, activeMsgId, now, now);

    const oldSettledBridge = {
      runId: oldRunId,
      assistantMessageId: crypto.randomUUID(),
      initialPromptDone: true,
      parentState: 'completed',
      backgroundWorkCount: 0,
      pendingResolvers: new Map(),
      pendingElicitationResolvers: new Map(),
      subagents: new Map(),
      toolCalls: [],
      asyncSubagentToolIds: new Set(),
    };
    const activeBridge = {
      runId: activeRunId,
      assistantMessageId: activeMsgId,
      initialPromptDone: false,
      parentState: 'running',
      backgroundWorkCount: 0,
      pendingResolvers: new Map(),
      pendingElicitationResolvers: new Map(),
      subagents: new Map(),
      toolCalls: [],
      asyncSubagentToolIds: new Set(),
    };

    const key = `${userId}:${chatId}`;
    const workers = (acpManager as unknown as { workers: Map<string, unknown> }).workers;
    workers.set(key, {
      userId,
      chatId,
      activeTurn: activeBridge,
      backgroundBridge: null,
      turnBridges: new Map([
        [oldRunId, oldSettledBridge],
        [activeRunId, activeBridge],
      ]),
    });

    // Settled cancelled historical bridge must NOT block sole active turn
    expect(acpManager.resolveUnambiguousTurnForMcp(key)).toEqual({
      assistantMessageId: activeMsgId,
      runId: activeRunId,
    });

    // If old cancelled bridge still has an in-progress tool call (residual work), MUST return null
    (oldSettledBridge.toolCalls as Array<{ status: string }>).push({ status: 'in_progress' });
    expect(acpManager.resolveUnambiguousTurnForMcp(key)).toBeNull();
  });

  it('B06: GIF animation scanner detects frames past 4MiB as animated, single-frame as static, and truncated as indeterminate', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-gif-'));
    cleanups.push(async () => fs.rmSync(tmp, { recursive: true, force: true }));

    // 2-frame GIF where frame 2 starts past 4.2MiB
    const largeAnimatedGif = buildMinimalGif(2, 4.2 * 1024 * 1024);
    const largePath = path.join(tmp, 'large-anim.gif');
    fs.writeFileSync(largePath, largeAnimatedGif);
    const fd1 = fs.openSync(largePath, fs.constants.O_RDONLY);
    try {
      expect(inspectGifAnimationFd(fd1)).toBe('animated');
    } finally {
      fs.closeSync(fd1);
    }

    // Truncated 4MiB prefix must be 'indeterminate' (NEVER 'static'!)
    expect(inspectImageAnimationFromBuffer(largeAnimatedGif.subarray(0, 4 * 1024 * 1024), true)).toBe('indeterminate');

    // Valid single-frame GIF is 'static'
    const staticGif = buildMinimalGif(1, 0);
    const staticPath = path.join(tmp, 'static.gif');
    fs.writeFileSync(staticPath, staticGif);
    const fd2 = fs.openSync(staticPath, fs.constants.O_RDONLY);
    try {
      expect(inspectGifAnimationFd(fd2)).toBe('static');
    } finally {
      fs.closeSync(fd2);
    }

    // Verify getCapabilities reflects animated >4MiB GIF as edit-unsupported
    const { srv, userId, chatId } = await setupUserAndChat();
    const { artifact: gifArt } = await srv.ctx.artifactService.createArtifact({
      userId,
      scopeKind: 'chat',
      chatId,
      relPath: 'large-anim.gif',
      mimeType: 'image/gif',
      content: largeAnimatedGif,
      actorKind: 'user',
      actorId: userId,
    });
    const caps = srv.ctx.artifactService.getCapabilities(userId, gifArt.id);
    expect(caps.directEditUiSupported).toBe(false);
    const cropCap = caps.operations.find((o) => o.operation === 'image.crop');
    expect(cropCap?.availability).toBe('unsupported_by_format');
  });

  it('C02 & C03: counts svg_scene tooltip <title> elements and enforces unified strict Markdown/Mermaid validation on server', () => {
    // C02a: tooltip generates a <title> element (2 elements vs 1)
    expect(countSvgSceneElement({ tooltip: 'Tip' })).toBe(2);
    expect(countSvgSceneElement({})).toBe(1);

    // 2,501 elements with tooltips = 5,002 SVG elements -> exceeds 5,000 static SVG limit!
    const sceneDoc: RichDocumentV1 = {
      schemaVersion: 1,
      root: {
        id: 'scene',
        type: 'svg_scene',
        viewBox: '0 0 100 100',
        elements: Array.from({ length: 2501 }, (_, i) => ({
          id: `r${i}`,
          tag: 'rect',
          attrs: { x: 0, y: 0, width: 1, height: 1 },
          tooltip: `tip ${i}`,
        })),
      },
    };
    const sceneRes = validateRichDocument(sceneDoc);
    expect(sceneRes.valid).toBe(false);

    // C03: reference-style external image rejected identically to inline external image
    expect(validateRichMarkdownContent('![alt](https://evil.example/a.png)')).not.toBeNull();
    expect(validateRichMarkdownContent('![alt][img]\n\n[img]: https://evil.example/a.png')).not.toBeNull();
    expect(validateRichMarkdownContent('![img]\n\n[img]: https://evil.example/a.png')).not.toBeNull();
    // Normal external links (inline and reference-style) remain allowed!
    expect(validateRichMarkdownContent('[docs](https://example.com)')).toBeNull();
    expect(validateRichMarkdownContent('[docs][ref]\n\n[ref]: https://example.com')).toBeNull();

    // C03: Mermaid v11 external image/icon/click/front-matter rejected on server identically to browser
    expect(validateRichMermaidCode('flowchart LR\nA@{ img: "https://evil.example/x.png" } --> B')).not.toBeNull();
    expect(validateRichMermaidCode('flowchart LR\nA --> B\nclick A "https://evil.example"')).not.toBeNull();
    expect(validateRichMermaidCode('flowchart LR\nA[Start] --> B[End]')).toBeNull();
  });

  it('C04 (server): serves pinned revision dependency blobs via /api/files/:id/revisions/:rev/dep even without standalone image artifact', async () => {
    const { srv, client, userId, chatId, workspaceDir } = await setupUserAndChat();
    const { artifactService } = srv.ctx;

    fs.mkdirSync(path.join(workspaceDir, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(workspaceDir, 'figure.png'), Buffer.from('ROOT_IMAGE_WRONG'));
    fs.writeFileSync(path.join(workspaceDir, 'docs', 'figure.png'), Buffer.from('DOCS_IMAGE_V1'));

    const { artifact: mdArt } = await artifactService.createArtifact({
      userId,
      scopeKind: 'chat',
      chatId,
      relPath: 'docs/report.md',
      content: Buffer.from('# Report\n\n![fig](figure.png)\n', 'utf8'),
      actorKind: 'user',
      actorId: userId,
    });
    expect(mdArt.revision).toBe(1);

    // Update docs/figure.png on disk and trigger new parent revision
    fs.writeFileSync(path.join(workspaceDir, 'docs', 'figure.png'), Buffer.from('DOCS_IMAGE_V2'));
    await artifactService.editArtifact({
      userId,
      artifactId: mdArt.id,
      expectedRevision: 1,
      operations: [{ op: 'replace_source', content: '# Report v2\n\n![fig](figure.png)\n' }],
      actorKind: 'user',
      actorId: userId,
    });

    // Fetch rev 1 pinned dep -> MUST return DOCS_IMAGE_V1 (not V2, not ROOT_IMAGE_WRONG!)
    const r1 = await fetch(`${srv.baseUrl}/api/files/${mdArt.id}/revisions/1/dep?path=${encodeURIComponent('docs/figure.png')}`, {
      headers: { cookie: client.cookieHeader },
    });
    expect(r1.status).toBe(200);
    expect(await r1.text()).toBe('DOCS_IMAGE_V1');

    // Fetch rev 2 pinned dep -> MUST return DOCS_IMAGE_V2
    const r2 = await fetch(`${srv.baseUrl}/api/files/${mdArt.id}/revisions/2/dep?path=${encodeURIComponent('docs/figure.png')}`, {
      headers: { cookie: client.cookieHeader },
    });
    expect(r2.status).toBe(200);
    expect(await r2.text()).toBe('DOCS_IMAGE_V2');
  });
});
