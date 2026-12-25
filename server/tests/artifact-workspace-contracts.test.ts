import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { scanArtifactDependencies } from '../src/artifacts/dependency-manifest.js';
import { RenderCacheManager } from '../src/artifacts/render-cache.js';
import type { DocWorkerSandbox } from '../src/artifacts/sandbox-worker.js';
import { captureWorkspaceSnapshot, syncWorkspaceChangesAsArtifacts } from '../src/files/artifacts.js';
import * as workspaceMod from '../src/files/workspace.js';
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
    username: `audit_${crypto.randomUUID().slice(0, 6)}`,
    displayName: 'Audit User',
    password: 'password123',
  });
  const userId = reg.data.user.id;
  seedAuthenticatedMockProfile(srv.ctx, userId);
  const chatRes = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Audit Chat' });
  const chatId = chatRes.data.chat.id;
  const workspaceDir = srv.ctx.db.getChat(userId, chatId)!.workspaceDir;
  return { srv, client, userId, chatId, workspaceDir };
}

describe('Artifact GC, dependency propagation, bundle restore, and render cache contracts', () => {
  it('runs synchronous GC in normal commits, protects journal dep blobs, reclaims orphans first, and tracks deduplicated physical bytes', async () => {
    const { srv, userId, chatId } = await setupUserAndChat();
    const { artifactService, db } = srv.ctx;

    // 1. Journal new_deps_json dependency blob protection
    const depBlob = Buffer.from('journal-dep-blob-' + crypto.randomUUID(), 'utf8');
    const depLease = artifactService.blobManager.putBlobWithLease(userId, depBlob);
    const mainBlob = Buffer.from('journal-main-blob-' + crypto.randomUUID(), 'utf8');
    const mainLease = artifactService.blobManager.putBlobWithLease(userId, mainBlob);
    depLease.release();
    mainLease.release();

    const now = Date.now();
    db.db
      .prepare(
        `INSERT INTO artifact_commit_journal (
           commit_id, artifact_id, user_id, chat_id, project_id, scope_kind, rel_path,
           is_create, target_revision, parent_revision, expected_prev_sha256, expected_prev_ino,
           new_sha256, new_dependency_manifest_hash, new_deps_json, new_size_bytes,
           prev_blob_sha256, new_blob_sha256, private_stage_path, stage_ino,
           actor_kind, actor_id, operation_type, operation_summary, operation_payload_json,
           batch_id, batch_seq, staging_isolation_mode,
           idempotency_scope_key, idempotency_key, request_fingerprint, diff_patch,
           state, audit_note, sync_event_seq, created_at, updated_at, finalization_json
         ) VALUES (?, ?, ?, ?, NULL, 'chat', 'j.html', 1, 1, NULL, NULL, NULL, ?, NULL, ?, ?, NULL, ?, '/tmp/stage', NULL,
           'user', ?, 'create', 'test', NULL, NULL, NULL, 'non_isolated_same_uid', NULL, NULL, NULL, NULL,
           'ambiguous_quarantined', 'test', NULL, ?, ?, NULL)`
      )
      .run(
        crypto.randomUUID(),
        crypto.randomUUID(),
        userId,
        chatId,
        mainLease.sha256,
        JSON.stringify([{ relPath: 'style.css', status: 'present', sha256: depLease.sha256, blobSha256: depLease.sha256, sizeBytes: depBlob.length, mimeType: 'text/css' }]),
        mainBlob.length,
        mainLease.sha256,
        userId,
        now,
        now
      );

    artifactService.blobManager.runGcForUser(userId, db);
    expect(artifactService.blobManager.hasBlob(userId, depLease.sha256)).toBe(true);
    expect(artifactService.blobManager.hasBlob(userId, mainLease.sha256)).toBe(true);

    // Clean up journal so budget test is deterministic
    db.db.prepare('DELETE FROM artifact_commit_journal WHERE user_id = ?').run(userId);
    artifactService.blobManager.runGcForUser(userId, db);

    // 2. Normal commits automatically prune revisions beyond 50
    const created = await artifactService.createArtifact({
      userId,
      chatId,
      scopeKind: 'chat',
      relPath: 'gc-auto.txt',
      actorKind: 'user',
      actorId: userId,
      content: Buffer.from('rev-1', 'utf8'),
    });
    let rev = created.artifact.revision;
    for (let i = 2; i <= 52; i++) {
      const updated = await artifactService.replaceArtifactBytes({
        userId,
        artifactId: created.artifact.id,
        expectedRevision: rev,
        newBuffer: Buffer.from(`rev-${i}`, 'utf8'),
        actorKind: 'user',
        actorId: userId,
        operationType: 'edit',
        operationSummary: `rev ${i}`,
      });
      rev = updated.artifact.revision;
    }
    const availableCount = (
      db.db
        .prepare('SELECT COUNT(*) AS cnt FROM artifact_revisions WHERE artifact_id = ? AND blob_available = 1')
        .get(created.artifact.id) as { cnt: number }
    ).cnt;
    expect(availableCount).toBe(50);

    // 3. Deduplicated physical byte accounting + orphan reclamation before history pruning
    const { artifact: art2 } = await artifactService.createArtifact({
      userId,
      chatId,
      scopeKind: 'chat',
      relPath: 'budget.txt',
      actorKind: 'user',
      actorId: userId,
      content: Buffer.alloc(4000, 'A'), // rev 1 (will be shared with rev 3!)
    });
    await artifactService.replaceArtifactBytes({
      userId,
      artifactId: art2.id,
      expectedRevision: 1,
      newBuffer: Buffer.alloc(4000, 'B'), // rev 2 (unique old blob)
      actorKind: 'user',
      actorId: userId,
      operationType: 'edit',
      operationSummary: 'rev 2',
    });
    await artifactService.replaceArtifactBytes({
      userId,
      artifactId: art2.id,
      expectedRevision: 2,
      newBuffer: Buffer.alloc(4000, 'A'), // rev 3 (same SHA as rev 1)
      actorKind: 'user',
      actorId: userId,
      operationType: 'edit',
      operationSummary: 'rev 3',
    });

    // Add a large unreferenced orphan blob; GC must reclaim orphan first without pruning rev 2
    const orphanLease = artifactService.blobManager.putBlobWithLease(userId, Buffer.alloc(50_000, 'Z'));
    orphanLease.release();
    const gcOrphanOnly = artifactService.blobManager.runGcForUser(userId, db, { maxBytesOverride: 20_000 });
    expect(gcOrphanOnly.deletedBlobs).toBeGreaterThanOrEqual(1);
    const rev2AfterOrphanGc = db.db
      .prepare('SELECT blob_available FROM artifact_revisions WHERE artifact_id = ? AND revision = 2')
      .get(art2.id) as { blob_available: number };
    expect(rev2AfterOrphanGc.blob_available).toBe(1);

    // Now set tight budget (5000 bytes): rev 1 shares SHA with latest rev 3 (frees 0 bytes),
    // so GC must continue to rev 2 (unique 4000B blob) and reclaim it instead of stopping early!
    artifactService.blobManager.runGcForUser(userId, db, { maxBytesOverride: 5000 });
    const rev2AfterTightGc = db.db
      .prepare('SELECT blob_available FROM artifact_revisions WHERE artifact_id = ? AND revision = 2')
      .get(art2.id) as { blob_available: number };
    expect(rev2AfterTightGc.blob_available).toBe(0);
  });

  it('extracts unquoted HTML attrs, Markdown reference images, and traverses CSS at shallower depth', async () => {
    const { workspaceDir } = await setupUserAndChat();

    // Unquoted HTML attributes & poster
    fs.writeFileSync(path.join(workspaceDir, 'app.js'), 'console.log(1);');
    fs.writeFileSync(path.join(workspaceDir, 'thumb.png'), 'png');
    fs.writeFileSync(path.join(workspaceDir, 'pic.jpg'), 'jpg');
    const htmlBuf = Buffer.from(
      '<script src=app.js></script><img src=pic.jpg><video poster=thumb.png></video>',
      'utf8'
    );
    const htmlScan = scanArtifactDependencies({
      rootDir: workspaceDir,
      relPath: 'index.html',
      previewKind: 'html',
      contentBuffer: htmlBuf,
    });
    expect(htmlScan.deps.map((d) => d.relPath)).toEqual(['app.js', 'pic.jpg', 'thumb.png']);

    // Markdown reference-style images (full, collapsed, shortcut)
    fs.writeFileSync(path.join(workspaceDir, 'a.png'), 'a');
    fs.writeFileSync(path.join(workspaceDir, 'b.png'), 'b');
    fs.writeFileSync(path.join(workspaceDir, 'c.png'), 'c');
    const mdBuf = Buffer.from(
      '![alt][img1]\n![img2][]\n![img3]\n\n[img1]: a.png\n[img2]: b.png\n[img3]: c.png\n',
      'utf8'
    );
    const mdScan = scanArtifactDependencies({
      rootDir: workspaceDir,
      relPath: 'doc.md',
      previewKind: 'markdown',
      contentBuffer: mdBuf,
    });
    expect(mdScan.deps.map((d) => d.relPath)).toEqual(['a.png', 'b.png', 'c.png']);

    // CSS chain of 20 levels: d1..d20 are traversed (at-depth-20.png is included),
    // while shared.css reached at depth 20 is NOT recursed (leaf.png excluded) unless reached at shallower depth 1.
    for (let i = 1; i <= 19; i += 1) {
      fs.writeFileSync(path.join(workspaceDir, `d${i}.css`), `@import "d${i + 1}.css";`);
    }
    fs.writeFileSync(
      path.join(workspaceDir, 'd20.css'),
      '@import "shared.css"; .d20 { background: url(at-depth-20.png); }'
    );
    fs.writeFileSync(path.join(workspaceDir, 'at-depth-20.png'), 'd20');
    fs.writeFileSync(path.join(workspaceDir, 'shared.css'), '.bg { background: url(leaf.png); }');
    fs.writeFileSync(path.join(workspaceDir, 'leaf.png'), 'leaf');

    const deepOnlyScan = scanArtifactDependencies({
      rootDir: workspaceDir,
      relPath: 'deep-only.html',
      previewKind: 'html',
      contentBuffer: Buffer.from('<link rel="stylesheet" href="d1.css">', 'utf8'),
    });
    const deepOnlyPaths = deepOnlyScan.deps.map((d) => d.relPath);
    expect(deepOnlyPaths).toContain('at-depth-20.png');
    expect(deepOnlyPaths).toContain('shared.css');
    expect(deepOnlyPaths).not.toContain('leaf.png');

    const cssRootHtml = Buffer.from(
      '<link rel="stylesheet" href="d1.css"><link rel="stylesheet" href="shared.css">',
      'utf8'
    );
    const cssScan = scanArtifactDependencies({
      rootDir: workspaceDir,
      relPath: 'page.html',
      previewKind: 'html',
      contentBuffer: cssRootHtml,
    });
    expect(cssScan.deps.map((d) => d.relPath)).toContain('leaf.png');
  });

  it('propagates vanished workspace dependency as missing and revalidates applied_unverified edit requests on dependency_sync', async () => {
    const { srv, userId, chatId, workspaceDir } = await setupUserAndChat();
    const { artifactService, db, editRequestService } = srv.ctx;

    const css = await artifactService.createArtifact({
      userId,
      chatId,
      scopeKind: 'chat',
      relPath: 'theme.css',
      actorKind: 'user',
      actorId: userId,
      content: Buffer.from('body { color: red; }\n', 'utf8'),
    });
    const html = await artifactService.createArtifact({
      userId,
      chatId,
      scopeKind: 'chat',
      relPath: 'index.html',
      actorKind: 'user',
      actorId: userId,
      content: Buffer.from('<link rel="stylesheet" href="theme.css"><p>Hello</p>\n', 'utf8'),
    });

    // Create an edit request on index.html and mark it applied_unverified at current revision
    const req = await editRequestService.createRequest({
      userId,
      chatId,
      targetKind: 'artifact',
      artifactId: html.artifact.id,
      baseRevision: html.artifact.revision,
      selector: {
        kind: 'html_source_range',
        baseRevision: html.artifact.revision,
        startLine: 1,
        endLine: 1,
        expectedSnippetHash: crypto.createHash('sha256').update('<link rel="stylesheet" href="theme.css"><p>Hello</p>').digest('hex'),
        contextBeforeHash: crypto.createHash('sha256').update('').digest('hex'),
        contextAfterHash: crypto.createHash('sha256').update('').digest('hex'),
        occurrenceIndex: 0,
      },
      instruction: 'Check styling',
      targetSummary: 'Line 1',
      selectedContentSnapshot: '<link rel="stylesheet" href="theme.css"><p>Hello</p>',
    });
    db.db
      .prepare("UPDATE ai_edit_requests SET status = 'applied_unverified', applied_revision = ? WHERE id = ?")
      .run(html.artifact.revision, req.id);

    // Simulate normal ACP deleting theme.css on disk and running syncWorkspaceChangesAsArtifacts
    const beforeSnap = captureWorkspaceSnapshot(workspaceDir);
    fs.unlinkSync(path.join(workspaceDir, 'theme.css'));
    await syncWorkspaceChangesAsArtifacts({
      artifactService,
      db,
      userId,
      chatId,
      workspaceDir,
      messageId: null,
      runId: null,
      before: beforeSnap,
    });

    const updatedCss = db.getArtifact(userId, css.artifact.id)!;
    expect(updatedCss.deletedOnDisk).toBe(true);

    const updatedHtml = db.getArtifact(userId, html.artifact.id)!;
    expect(updatedHtml.revision).toBe(html.artifact.revision + 1);
    const depRow = db.db
      .prepare('SELECT status FROM artifact_revision_deps WHERE artifact_id = ? AND revision = ? AND rel_path = ?')
      .get(updatedHtml.id, updatedHtml.revision, 'theme.css') as { status: string } | undefined;
    expect(depRow?.status).toBe('missing');

    // A05: applied_unverified request must transition to needs_review after dependency_sync
    await new Promise((r) => setTimeout(r, 30));
    const revalidated = editRequestService.getRequest(userId, chatId, req.id)!;
    expect(revalidated.status).toBe('needs_review');

    // A03 conflict path: external disk change + conflicting edit rejection still drains dependency propagation
    fs.writeFileSync(path.join(workspaceDir, 'theme.css'), 'body { color: blue; }\n');
    await expect(
      artifactService.replaceArtifactBytes({
        userId,
        artifactId: css.artifact.id,
        expectedRevision: 999,
        newBuffer: Buffer.from('ignored', 'utf8'),
        actorKind: 'user',
        actorId: userId,
        operationType: 'edit',
        operationSummary: 'conflict test',
      })
    ).rejects.toMatchObject({ statusCode: 409 });

    const htmlAfterConflict = db.getArtifact(userId, html.artifact.id)!;
    expect(htmlAfterConflict.revision).toBe(updatedHtml.revision + 1);
  });

  it('syncs project_files and projects.context_version on project-scope dependency_sync', async () => {
    const { srv, client, userId } = await setupUserAndChat();
    const { artifactService, db } = srv.ctx;

    const projRes = await client.request<{ project: { id: string } }>('POST', '/api/projects', { name: 'DepProj' });
    const projectId = projRes.data.project.id;

    const css = await artifactService.createArtifact({
      userId,
      projectId,
      scopeKind: 'project',
      relPath: 'base.css',
      actorKind: 'user',
      actorId: userId,
      content: Buffer.from('h1 { color: black; }\n', 'utf8'),
    });
    const html = await artifactService.createArtifact({
      userId,
      projectId,
      scopeKind: 'project',
      relPath: 'doc.html',
      actorKind: 'user',
      actorId: userId,
      content: Buffer.from('<link rel="stylesheet" href="base.css"><h1>Hi</h1>\n', 'utf8'),
    });

    const ctxBefore = db.getProject(userId, projectId)!.contextVersion;
    await artifactService.replaceArtifactBytes({
      userId,
      artifactId: css.artifact.id,
      expectedRevision: css.artifact.revision,
      newBuffer: Buffer.from('h1 { color: green; }\n', 'utf8'),
      actorKind: 'user',
      actorId: userId,
      operationType: 'edit',
      operationSummary: 'update css',
    });

    const htmlAfter = db.getArtifact(userId, html.artifact.id)!;
    expect(htmlAfter.revision).toBe(html.artifact.revision + 1);
    const projAfter = db.getProject(userId, projectId)!;
    expect(projAfter.contextVersion).toBeGreaterThan(ctxBefore + 1);
    const pf = db.listProjectFiles(userId, projectId).find((f) => f.relPath === 'doc.html')!;
    expect(pf.sha256).toBe(htmlAfter.sha256);
    expect(pf.sizeBytes).toBe(htmlAfter.sizeBytes);
  });

  it('restoreBundle restores deleted/unregistered dependency blobs directly from parent manifest', async () => {
    const { srv, userId, chatId, workspaceDir } = await setupUserAndChat();
    const { artifactService, db } = srv.ctx;

    // Create dependency file on disk WITHOUT registering its own artifact row
    fs.writeFileSync(path.join(workspaceDir, 'untracked.css'), 'body { margin: 10px; }\n');
    const html = await artifactService.createArtifact({
      userId,
      chatId,
      scopeKind: 'chat',
      relPath: 'bundle.html',
      actorKind: 'user',
      actorId: userId,
      content: Buffer.from('<link rel="stylesheet" href="untracked.css"><p>v1</p>\n', 'utf8'),
    });

    // Delete the untracked dependency on disk and update HTML to rev 2
    fs.unlinkSync(path.join(workspaceDir, 'untracked.css'));
    await artifactService.replaceArtifactBytes({
      userId,
      artifactId: html.artifact.id,
      expectedRevision: 1,
      newBuffer: Buffer.from('<link rel="stylesheet" href="untracked.css"><p>v2</p>\n', 'utf8'),
      actorKind: 'user',
      actorId: userId,
      operationType: 'edit',
      operationSummary: 'v2',
    });
    expect(fs.existsSync(path.join(workspaceDir, 'untracked.css'))).toBe(false);

    // Bundle-restore rev 1 -> untracked.css MUST be restored from parent rev 1 manifest blob!
    const batch = await artifactService.restoreBundle({
      userId,
      parentArtifactId: html.artifact.id,
      targetRevision: 1,
      sharedPolicy: 'overwrite_shared',
      actorKind: 'user',
      actorId: userId,
    });
    expect(batch.state).toBe('completed');
    expect(fs.readFileSync(path.join(workspaceDir, 'untracked.css'), 'utf8')).toBe('body { margin: 10px; }\n');
    expect(fs.readFileSync(path.join(workspaceDir, 'bundle.html'), 'utf8')).toContain('<p>v1</p>');
    expect(db.findArtifactByRelPath(userId, chatId, 'untracked.css')).not.toBeNull();
  });

  it('restoreBundle registers existing identical dependency through common contract (deps, project_files, context_version, Outbox)', async () => {
    const { srv, client, userId } = await setupUserAndChat();
    const { artifactService, db } = srv.ctx;

    const projRes = await client.request<{ project: { id: string } }>('POST', '/api/projects', { name: 'BundleNoOpProj' });
    const projectId = projRes.data.project.id;
    const projectDir = db.getProject(userId, projectId)!.storageDir;

    // Place unregistered dependency CSS (which itself depends on bg.png) on disk in project storageDir
    fs.writeFileSync(path.join(projectDir, 'bg.png'), 'PNG_DATA');
    fs.writeFileSync(path.join(projectDir, 'existing.css'), '.hero { background: url(bg.png); }\n');

    const html = await artifactService.createArtifact({
      userId,
      projectId,
      scopeKind: 'project',
      relPath: 'page.html',
      actorKind: 'user',
      actorId: userId,
      content: Buffer.from('<link rel="stylesheet" href="existing.css"><h1>v1</h1>\n', 'utf8'),
    });
    await artifactService.replaceArtifactBytes({
      userId,
      artifactId: html.artifact.id,
      expectedRevision: 1,
      newBuffer: Buffer.from('<link rel="stylesheet" href="existing.css"><h1>v2</h1>\n', 'utf8'),
      actorKind: 'user',
      actorId: userId,
      operationType: 'edit',
      operationSummary: 'v2',
    });

    // existing.css is STILL on disk with IDENTICAL bytes, and NOT registered in artifacts or project_files
    expect(db.findProjectArtifactByRelPath(userId, projectId, 'existing.css')).toBeNull();
    expect(db.listProjectFiles(userId, projectId).some((f) => f.relPath === 'existing.css')).toBe(false);
    const ctxBefore = db.getProject(userId, projectId)!.contextVersion;
    const maxSeqBefore = (
      db.db.prepare('SELECT COALESCE(MAX(user_seq), 0) AS m FROM sync_events WHERE user_id = ?').get(userId) as { m: number }
    ).m;

    // Bundle-restore rev 1 -> existing.css matches target bytes (subsequent replaceArtifactBytes is No-Op),
    // yet initial registration MUST establish dependency manifest, project_files, context_version, and Outbox events!
    const batch = await artifactService.restoreBundle({
      userId,
      parentArtifactId: html.artifact.id,
      targetRevision: 1,
      sharedPolicy: 'overwrite_shared',
      actorKind: 'user',
      actorId: userId,
    });
    expect(batch.state).toBe('completed');

    const cssArt = db.findProjectArtifactByRelPath(userId, projectId, 'existing.css');
    expect(cssArt).not.toBeNull();
    expect(cssArt!.revision).toBe(1); // No-Op after initial registration
    expect(cssArt!.dependencyManifestHash).not.toBeNull();

    const cssDeps = db.db
      .prepare('SELECT rel_path, status FROM artifact_revision_deps WHERE artifact_id = ? AND revision = 1')
      .all(cssArt!.id) as Array<{ rel_path: string; status: string }>;
    expect(cssDeps).toEqual([{ rel_path: 'bg.png', status: 'present' }]);

    const pf = db.listProjectFiles(userId, projectId).find((f) => f.relPath === 'existing.css');
    expect(pf).toBeDefined();
    expect(pf!.sha256).toBe(cssArt!.sha256);
    expect(pf!.sizeBytes).toBe(cssArt!.sizeBytes);
    expect(db.getProject(userId, projectId)!.contextVersion).toBeGreaterThan(ctxBefore);

    const newEvents = db.db
      .prepare('SELECT event_type, payload_json FROM sync_events WHERE user_id = ? AND user_seq > ? ORDER BY user_seq ASC')
      .all(userId, maxSeqBefore) as Array<{ event_type: string; payload_json: string }>;
    const createdCssEvent = newEvents.find((e) => {
      if (e.event_type !== 'artifact.created') return false;
      const payload = JSON.parse(e.payload_json) as { artifact?: { id?: string } };
      return payload.artifact?.id === cssArt!.id;
    });
    expect(createdCssEvent).toBeDefined();
    expect(newEvents.some((e) => e.event_type === 'project.updated')).toBe(true);
  });

  it('restoreRevision idempotency replays committed response including dependencyDiff even after revision advances and GC', async () => {
    const { srv, userId, chatId } = await setupUserAndChat();
    const { artifactService, db } = srv.ctx;

    const css = await artifactService.createArtifact({
      userId,
      chatId,
      scopeKind: 'chat',
      relPath: 'r.css',
      actorKind: 'user',
      actorId: userId,
      content: Buffer.from('a { color: red; }\n', 'utf8'),
    });
    const html = await artifactService.createArtifact({
      userId,
      chatId,
      scopeKind: 'chat',
      relPath: 'r.html',
      actorKind: 'user',
      actorId: userId,
      content: Buffer.from('<link rel="stylesheet" href="r.css"><p>v1</p>\n', 'utf8'),
    });
    await artifactService.replaceArtifactBytes({
      userId,
      artifactId: css.artifact.id,
      expectedRevision: css.artifact.revision,
      newBuffer: Buffer.from('a { color: blue; }\n', 'utf8'),
      actorKind: 'user',
      actorId: userId,
      operationType: 'edit',
      operationSummary: 'css v2',
    });
    const htmlRev2 = db.getArtifact(userId, html.artifact.id)!;
    await artifactService.replaceArtifactBytes({
      userId,
      artifactId: html.artifact.id,
      expectedRevision: htmlRev2.revision,
      newBuffer: Buffer.from('<link rel="stylesheet" href="r.css"><p>v2</p>\n', 'utf8'),
      actorKind: 'user',
      actorId: userId,
      operationType: 'edit',
      operationSummary: 'html v2',
    });

    const key = 'restore-idem-' + crypto.randomUUID();
    const first = await artifactService.restoreRevision({
      userId,
      artifactId: html.artifact.id,
      targetRevision: 1,
      actorKind: 'user',
      actorId: userId,
      idempotencyKey: key,
    });
    expect(first.dependencyDiff.length).toBe(1);
    expect(first.dependencyDiff[0].relPath).toBe('r.css');

    // Prune revision 1 blob from DB to simulate GC before retry
    db.db
      .prepare('UPDATE artifact_revisions SET blob_sha256 = NULL, blob_available = 0 WHERE artifact_id = ? AND revision = 1')
      .run(html.artifact.id);

    // Exact same retry MUST replay committed result with dependencyDiff (NOT 409 and NOT 422!)
    const replay = await artifactService.restoreRevision({
      userId,
      artifactId: html.artifact.id,
      targetRevision: 1,
      actorKind: 'user',
      actorId: userId,
      idempotencyKey: key,
    });
    expect(replay.artifact.revision).toBe(first.artifact.revision);
    expect(replay.dependencyDiff).toEqual(first.dependencyDiff);

    // Reusing same key with different targetRevision MUST return 409 IDEMPOTENCY_KEY_REUSE_MISMATCH
    await expect(
      artifactService.restoreRevision({
        userId,
        artifactId: html.artifact.id,
        targetRevision: 2,
        actorKind: 'user',
        actorId: userId,
        idempotencyKey: key,
      })
    ).rejects.toMatchObject({ statusCode: 409, code: 'IDEMPOTENCY_KEY_REUSE_MISMATCH' });
  });

  it('/api/chats/:chatId/resolve-link uses single-FD stable read and returns 409 EXTERNAL_CONCURRENT_WRITE on concurrent write', async () => {
    const { client, chatId, workspaceDir } = await setupUserAndChat();
    fs.writeFileSync(path.join(workspaceDir, 'concurrent.txt'), 'hello');

    vi.spyOn(workspaceMod, 'readContainedRegularFileNoFollowStable').mockImplementationOnce(() => {
      throw new workspaceMod.ExternalConcurrentWriteError('simulated concurrent write');
    });

    const res = await client.request<{ error: string }>('POST', `/api/chats/${chatId}/resolve-link`, {
      reference: 'concurrent.txt',
    });
    expect(res.status).toBe(409);
    expect(res.data.error).toBe('EXTERNAL_CONCURRENT_WRITE');
  });

  it('legacy /content, /sandbox, and PPTX conversion serve committed immutable revision snapshots without cache pollution', async () => {
    const { srv, client, userId, chatId, workspaceDir } = await setupUserAndChat();
    const { artifactService } = srv.ctx;

    const html = await artifactService.createArtifact({
      userId,
      chatId,
      scopeKind: 'chat',
      relPath: 'view.html',
      actorKind: 'user',
      actorId: userId,
      content: Buffer.from('<h1>Committed Rev 1</h1>', 'utf8'),
    });
    await artifactService.replaceArtifactBytes({
      userId,
      artifactId: html.artifact.id,
      expectedRevision: 1,
      newBuffer: Buffer.from('<h1>Committed Rev 2</h1>', 'utf8'),
      actorKind: 'user',
      actorId: userId,
      operationType: 'edit',
      operationSummary: 'rev 2',
    });

    // Overwrite file on disk WITHOUT ingesting into DB
    const driftHtml = '<h1>Unsynced Disk Drift</h1>';
    const driftSha = crypto.createHash('sha256').update(driftHtml).digest('hex');
    fs.writeFileSync(path.join(workspaceDir, 'view.html'), driftHtml);

    // Legacy unpinned /content syncs external change into rev 3 so headers & body strictly match rev 3
    const legacyContent = await client.request<string>('GET', `/api/files/${html.artifact.id}/content`);
    expect(legacyContent.status).toBe(200);
    expect(legacyContent.headers.get('x-artifact-revision')).toBe('3');
    expect(legacyContent.headers.get('x-artifact-sha256')).toBe(driftSha);
    expect(legacyContent.headers.get('content-location')).toBe(`/api/files/${html.artifact.id}/revisions/3/content`);
    expect(legacyContent.data).toBe(driftHtml);

    // Pinned /revisions/2/content still serves immutable rev 2
    const pinnedRev2 = await client.request<string>('GET', `/api/files/${html.artifact.id}/revisions/2/content`);
    expect(pinnedRev2.status).toBe(200);
    expect(pinnedRev2.headers.get('x-artifact-revision')).toBe('2');
    expect(pinnedRev2.data).toBe('<h1>Committed Rev 2</h1>');

    // Sandbox pinned ?rev=1 must serve historical rev 1 HTML
    const sandboxRev1 = await client.request<string>('GET', `/api/files/${html.artifact.id}/sandbox?rev=1`);
    expect(sandboxRev1.status).toBe(200);
    expect(sandboxRev1.headers.get('x-artifact-revision')).toBe('1');
    expect(sandboxRev1.data).toContain('Committed Rev 1');

    // Legacy PPTX->PDF conversion must sync disk drift to rev 2 and NEVER pollute pinned rev 1 cache
    const pptx = await artifactService.createArtifact({
      userId,
      chatId,
      scopeKind: 'chat',
      relPath: 'deck.pptx',
      actorKind: 'user',
      actorId: userId,
      content: Buffer.from('COMMITTED_PPTX_REV1', 'utf8'),
    });
    fs.writeFileSync(path.join(workspaceDir, 'deck.pptx'), 'UNSYNCED_DISK_PPTX_DRIFT');

    const observedConversions: Array<{ rev: number; content: string; cacheKey: string }> = [];
    artifactService.renderCache.setPptxConverterOverrideForTest(async ({ revision, stagedInputPath, cacheKey, tmpTargetPath }) => {
      observedConversions.push({ rev: revision, content: fs.readFileSync(stagedInputPath, 'utf8'), cacheKey });
      fs.writeFileSync(tmpTargetPath, Buffer.from(`%PDF-1.4\n%REV-${revision}\n%%EOF\n`));
      return true;
    });

    const legacyPdfRes = await client.request<string>('GET', `/api/files/${pptx.artifact.id}/content?converted=pdf`);
    expect(legacyPdfRes.status).toBe(200);
    expect(legacyPdfRes.headers.get('x-artifact-revision')).toBe('2');

    const pinnedRev1PdfRes = await client.request<string>('GET', `/api/files/${pptx.artifact.id}/revisions/1/content?converted=pdf`);
    expect(pinnedRev1PdfRes.status).toBe(200);
    expect(pinnedRev1PdfRes.headers.get('x-artifact-revision')).toBe('1');

    expect(observedConversions).toHaveLength(2);
    expect(observedConversions[0]).toMatchObject({ rev: 2, content: 'UNSYNCED_DISK_PPTX_DRIFT' });
    expect(observedConversions[1]).toMatchObject({ rev: 1, content: 'COMMITTED_PPTX_REV1' });
    expect(observedConversions[0].cacheKey).not.toBe(observedConversions[1].cacheKey);
  });

  it('RenderCacheManager routes PPTX->PDF through DocWorkerSandbox when bwrap is available', async () => {
    const { srv, workspaceDir } = await setupUserAndChat();
    const pptxPath = path.join(workspaceDir, 'slide.pptx');
    fs.writeFileSync(pptxPath, 'FAKE_PPTX');

    const runSpy = vi.fn().mockResolvedValue({
      exitCode: 0,
      signal: null,
      stdout: '',
      stderr: '',
      outputBuffer: Buffer.from('%PDF-1.4\n%%EOF\n'),
      isolation: 'bwrap',
      appliedRlimits: { cpuSeconds: 30, fsizeBytes: 1024, nofile: 64, nproc: 64 },
    });
    const fakeSandbox = {
      getIsolationStatus: () => 'bwrap',
      run: runSpy,
    } as unknown as DocWorkerSandbox;

    const cache = new RenderCacheManager(srv.ctx.config, fakeSandbox);
    const outPath = await cache.renderPresentationToPdf({
      artifactId: 'art-a10',
      revision: 1,
      sourceAbsPath: pptxPath,
      sourceFilename: 'slide.pptx',
      sourceSha256: crypto.createHash('sha256').update('FAKE_PPTX').digest('hex'),
    });
    expect(outPath).not.toBeNull();
    expect(runSpy).toHaveBeenCalledTimes(1);
    expect(runSpy.mock.calls[0][0].kind).toBe('libreoffice');
  });

  it('ArtifactService.renderPng caches PNG outputs in RenderCacheManager across repeated calls', async () => {
    const { srv, userId, chatId } = await setupUserAndChat();
    const { artifactService } = srv.ctx;

    // Minimal valid 1x1 PNG
    const validPng = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
      'hex'
    );
    const created = await artifactService.createArtifact({
      userId,
      chatId,
      scopeKind: 'chat',
      relPath: 'img.png',
      actorKind: 'user',
      actorId: userId,
      content: validPng,
    });

    const getOrRenderSpy = vi.spyOn(artifactService.renderCache, 'getOrRender');
    const first = await artifactService.renderPng(userId, created.artifact.id, {});
    const second = await artifactService.renderPng(userId, created.artifact.id, {});
    expect(first.png.equals(validPng)).toBe(true);
    expect(second.png.equals(validPng)).toBe(true);
    expect(getOrRenderSpy).toHaveBeenCalledTimes(2);
    // Verify the cached PNG file exists on disk
    const cacheKey = artifactService.renderCache.computeCacheKey(getOrRenderSpy.mock.calls[0][0].keyInput);
    expect(fs.existsSync(artifactService.renderCache.getCacheEntryPath(cacheKey, '.png'))).toBe(true);
  });
});

describe('Workspace viewer module and zoom-shell contracts', () => {
  const webRoot = path.resolve(process.cwd(), '../web/src');
  const readWeb = (rel: string) => fs.readFileSync(path.join(webRoot, rel), 'utf8');

  it('PdfModule never falls back to client-side PDF.js hashing or swallows inspectTarget errors', () => {
    const src = readWeb('components/ArtifactWorkspace/modules/PdfModule.tsx');
    expect(src).not.toContain('sha256Hex');
    expect(src).not.toContain('readPage()');
    expect(src).toContain('pin.inspectTarget');
    expect(src).toContain('if (!regionDigest)');
    expect(src).toContain('pin.setPinError');
  });

  it('WorkspaceShell clears jumpTarget on new selection, useRegisteredPinModes syncs mode on jump, and GridModule preserves whole-sheet jump', () => {
    const shell = readWeb('components/ArtifactWorkspace/WorkspaceShell.tsx');
    expect(shell).toContain('onTarget={next=>{setJumpTarget(null);setTarget(next)}}');

    const hook = readWeb('components/shared-ui/pin/useTargetSelection.ts');
    expect(hook).toContain('resolveRegisteredModeForJump');
    expect(hook).toContain('jumpTarget?: JumpTargetModeHint');

    const grid = readWeb('components/ArtifactWorkspace/modules/GridModule.tsx');
    expect(grid).toContain("jumpTarget?.selector.kind==='xlsx_sheet'?{row:Math.max(0,rowCount-1),col:Math.max(0,colCount-1)}");
    expect(grid).toContain('jumpTarget,');

    const pdfCore = readWeb('components/shared-ui/document/PdfCanvasCore.tsx');
    expect(pdfCore).toContain('!selectionMode && highlightedArea');
  });

  it('PdfCanvasViewer separates original downloadUrl from converted preview url across PptxModule, DocxModule, and PdfModule (and legacy ArtifactViewerModal is removed)', () => {
    const pdfCore = readWeb('components/shared-ui/document/PdfCanvasCore.tsx');
    expect(pdfCore).toContain('downloadUrl?: string;');
    expect(pdfCore).toContain('downloadUrl={downloadUrl ?? url}');

    const pptx = readWeb('components/ArtifactWorkspace/modules/PptxModule.tsx');
    expect(pptx).toContain('downloadUrl={downloadUrl}');

    const legacyModalPath = path.resolve(import.meta.dirname, '../../web/src/components/ArtifactViewerModal.tsx');
    expect(fs.existsSync(legacyModalPath)).toBe(false);
  });

  it('DocxModule keeps revision-specific page renderers without a secondary reading view', () => {
    const docx = readWeb('components/ArtifactWorkspace/modules/DocxModule.tsx');
    expect(docx).toContain('documentKey={artifact.id}');
    expect(docx).toContain('buildArtifactContentUrl(artifact,{convertedPdf:true})');
    expect(docx).toContain('<WordPages key={revisionKey}');
    expect(docx).toContain('downloadUrl={downloadUrl}');
    expect(docx).toContain("fallback={local}");
    expect(docx).not.toMatch(/setReading|docxHtmlCache|loadDocxPreview|読取表示/);
    const pages = readWeb('components/ArtifactWorkspace/WordPages.tsx');
    expect(pages).toContain('PreviewUnavailableFallback');
    expect(pages).not.toMatch(/onRead|本文を開く/);
  });

  it('DocxModule tracks revision-scoped subsequent chunk errors and renders TargetInspectionErrorBanner with retry', () => {
    const docx = readWeb('components/ArtifactWorkspace/modules/DocxModule.tsx');
    expect(docx).not.toContain('.catch(()=>{})');
    expect(docx).toContain('setChunkErrors');
    expect(docx).toContain('retryChunk');
    expect(docx).toContain('error?<TargetInspectionErrorBanner message={error} onRetry={onRetry}/>');
  });
});

