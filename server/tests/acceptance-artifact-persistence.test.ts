import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/auth/password.js';
import { createTestServer, registerAndSeedAgy, seedAuthenticatedMockProfile, TestApiClient } from './helpers/test-harness.js';

const password = 'password123';
type Artifact = { id: string; revision: number; sourceArtifactId?: string; sourceBaseRevision?: number };
type History = { revisions: Array<{ revision: number; blobAvailable: boolean; actorKind: string }> };
const editBody = (expectedRevision: number, content: string, idempotencyKey?: string) => ({
  expectedRevision, operations: [{ op: 'replace_source', content }], idempotencyKey,
});
const fileRoute = (id: string) => '/api/files/' + id;

async function login(baseUrl: string, username: string) {
  const client = new TestApiClient(baseUrl);
  expect((await client.request('POST', '/api/auth/login', { username, password })).status).toBe(200);
  return client;
}

async function expectContent(client: TestApiClient, id: string, content: string, suffix = '/content') {
  const result = await client.request('GET', fileRoute(id) + suffix);
  expect(result.status).toBe(200);
  expect(result.data).toBe(content);
}

async function startPersistentApp(root: string, historyMaxMb = 512) {
  const ctx = await createApp({
    nodeEnv: 'test', dataRoot: root, host: '127.0.0.1', port: 0, agyMode: 'mock',
    builtinSkillsDir: path.join(root, 'empty-skills'), installDocRuntime: '0',
    artifactHistoryMaxMb: historyMaxMb, allowPublicSignup: true, secureCookies: 'never',
  });
  try {
    const baseUrl = await ctx.app.listen({ host: '127.0.0.1', port: 0 });
    return { ctx, baseUrl };
  } catch (e) {
    await ctx.shutdown();
    throw e;
  }
}

it('[A04] owner copies a project file, agy edits the copy, and another owner tab changes the original before explicit reflection', async () => {
  const srv = await createTestServer({ installDocRuntime: '0' });
  let mcp: Client | undefined;
  let revoke: (() => void) | undefined;
  try {
    const { client: owner, userId } = await registerAndSeedAgy(srv, 'projectowner', 'user:projectowner');
    const secondTab = await login(srv.baseUrl, 'projectowner');
    const outsider = new TestApiClient(srv.baseUrl);
    expect((await outsider.request('POST', '/api/auth/register', {
      username: 'projectoutsider', displayName: 'Other owner', password,
    })).status).toBe(201);
    const created = await owner.request<{ project: { id: string } }>('POST', '/api/projects', { name: 'Planning' });
    expect(created.status).toBe(201);
    const { id: projectId } = created.data.project;
    const data = new FormData();
    data.append('files', new Blob(['Original v1\n'], { type: 'text/markdown' }), 'plan.md');
    const uploaded = await owner.request<{ project: { files: Array<{ id: string; artifactId: string }> } }>(
      'POST', '/api/projects/' + projectId + '/files', data,
    );
    expect(uploaded.status).toBe(201);
    const [original] = uploaded.data.project.files;
    const chat = await owner.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Editing', projectId });
    expect(chat.status).toBe(201);
    const { id: chatId } = chat.data.chat;
    const copy = await owner.request<{ artifact: Artifact }>(
      'POST', '/api/projects/' + projectId + '/files/' + original.id + '/working-copy', { chatId },
    );
    expect(copy.status).toBe(201);
    expect(copy.data.artifact).toMatchObject({ revision: 1, sourceArtifactId: original.artifactId, sourceBaseRevision: 1 });
    const copyId = copy.data.artifact.id;
    await expectContent(owner, copyId, 'Original v1\n');

    // Connect at the native MCP boundary, as agy does; no direct ArtifactService mutation.
    const binding = await srv.ctx.mcpService.bindBuiltinArtifactServer({ userId, chatId });
    if (!binding) throw new Error('Expected the built-in MCP binding');
    revoke = binding.revoke;
    const { url, headers } = binding.server;
    mcp = new Client({ name: 'acceptance-agy-client', version: '1.0.0' });
    await mcp.connect(new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: Object.fromEntries(headers.map(({ name, value }) => [name, value])) },
    }));
    const op = { op: 'replace_source', content: 'Working copy edited by agy\n' };
    const denied = await mcp.callTool({
      name: 'artifact_edit', arguments: { artifactId: original.artifactId, expectedRevision: 1, operation: op, idempotencyKey: 'reject-project-edit' },
    });
    expect(denied.isError).toBe(true);
    const error = (denied.content as Array<{ type: string; text: string }>)[0];
    expect(JSON.parse(error.text)).toMatchObject({ code: 'FORBIDDEN', status: 403 });
    const modified = await mcp.callTool({
      name: 'artifact_edit', arguments: { artifactId: copyId, expectedRevision: 1, operation: op, idempotencyKey: 'edit-working-copy' },
    });
    expect(modified.isError ?? false, JSON.stringify(modified.content)).toBe(false);
    await expectContent(owner, copyId, op.content);
    await expectContent(secondTab, original.artifactId, 'Original v1\n');
    const copyHistory = await owner.request<History>('GET', fileRoute(copyId) + '/history');
    expect(copyHistory.data.revisions).toContainEqual(expect.objectContaining({ revision: 2, actorKind: 'ai' }));

    const otherEdit = await secondTab.request('POST', fileRoute(original.artifactId) + '/edit', editBody(1, 'Owner tab v2\n'));
    expect(otherEdit.status).toBe(200);
    const reflect = fileRoute(copyId) + '/reflect-to-project';
    const conflict = await owner.request('POST', reflect, {});
    expect(conflict).toMatchObject({ status: 409, data: { error: 'ARTIFACT_CONFLICT' } });
    await expectContent(secondTab, original.artifactId, 'Owner tab v2\n');
    await expectContent(owner, copyId, op.content);
    for (const id of [original.artifactId, copyId]) {
      const unavailable = await outsider.request('GET', fileRoute(id) + '/content');
      expect(unavailable).toMatchObject({ status: 404, data: { error: 'NOT_FOUND' } });
    }

    const confirmed = await owner.request('POST', reflect, { expectedProjectRevision: 2 });
    expect(confirmed).toMatchObject({ status: 200, data: {
      projectArtifact: { id: original.artifactId, revision: 3 }, workingCopy: { id: copyId, sourceBaseRevision: 3 },
    } });
    await expectContent(secondTab, original.artifactId, op.content);
    await expectContent(owner, original.artifactId, 'Owner tab v2\n', '/revisions/2/content');
  } finally {
    try {
      await mcp?.close();
    } finally {
      revoke?.();
      await srv.cleanup();
    }
  }
});

it.each(['after_T2', 'after_T4'] as const)(
  '[A05] an ordinary HTTP save interrupted %s restarts, retries exactly once, and restores history',
  async (faultStage) => {
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-acceptance-restart-'));
    let app: Awaited<ReturnType<typeof startPersistentApp>> | undefined;
    try {
      app = await startPersistentApp(dataRoot);
      const { client } = await registerAndSeedAgy({ ...app, dataRoot, cleanup: async () => undefined }, 'saveowner', 'user:saveowner');
      const chat = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Recovery' });
      expect(chat.status).toBe(201);
      const created = await client.request<{ artifact: Artifact }>('POST', '/api/chats/' + chat.data.chat.id + '/artifacts', {
        relPath: 'notes.md', declaredFormat: 'md', content: 'Saved v1\n',
      });
      expect(created.status).toBe(201);
      const { id } = created.data.artifact;
      const url = fileRoute(id) + '/edit';
      const payload = editBody(1, 'Saved v2\n', 'recover-same-save');
      let interruptions = 0;
      app.ctx.artifactService.commitFaultHook = (stage) => {
        if (stage === faultStage) {
          interruptions++;
          throw new Error('injected interruption at ' + faultStage);
        }
      };
      const interrupted = await client.request('POST', url, payload);
      expect(interrupted).toMatchObject({ status: 500, data: { message: 'injected interruption at ' + faultStage } });
      expect(interruptions).toBe(1);
      await app.ctx.shutdown();
      app = undefined;

      // Reopen the database through application startup, not a direct recovery-helper call.
      app = await startPersistentApp(dataRoot);
      const restored = await login(app.baseUrl, 'saveowner');
      const placed = faultStage === 'after_T4';
      await expectContent(restored, id, placed ? 'Saved v2\n' : 'Saved v1\n');
      expect((await restored.request('GET', fileRoute(id))).data).toMatchObject({ artifact: { id, revision: placed ? 2 : 1 } });
      for (let n = 0; n < 2; n++) {
        const replay = await restored.request('POST', url, payload);
        expect(replay).toMatchObject({ status: 200, data: { artifact: { id, revision: 2 } } });
      }
      const history = await restored.request<History>('GET', fileRoute(id) + '/history');
      expect(history.data.revisions.map((r) => r.revision).sort()).toEqual([1, 2]);
      await expectContent(restored, id, 'Saved v2\n');
      await expectContent(restored, id, 'Saved v1\n', '/revisions/1/content');
      const restoredV1 = await restored.request('POST', fileRoute(id) + '/restore', { targetRevision: 1 });
      expect(restoredV1).toMatchObject({ status: 200, data: { artifact: { id, revision: 3 } } });
      await expectContent(restored, id, 'Saved v1\n');
    } finally {
      await app?.ctx.shutdown();
      fs.rmSync(dataRoot, { recursive: true, force: true });
    }
  },
);

it('[A05] saving normally triggers retention while the current artifact stays readable', async () => {
  const srv = await createTestServer({ installDocRuntime: '0', artifactHistoryMaxMb: 1 });
  try {
    const { client } = await registerAndSeedAgy(srv, 'retentionowner', 'user:retentionowner');
    const chat = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Retention' });
    expect(chat.status).toBe(201);
    const revision = (i: number) => 'Revision ' + i + '\n' + String(i).repeat(410_000) + '\n';
    const created = await client.request<{ artifact: Artifact }>('POST', '/api/chats/' + chat.data.chat.id + '/artifacts', {
      relPath: 'retention.md', declaredFormat: 'md', content: revision(1),
    });
    expect(created.status).toBe(201);
    const { id } = created.data.artifact;
    for (let v = 2; v <= 4; v++) {
      const saved = await client.request('POST', fileRoute(id) + '/edit', editBody(v - 1, revision(v)));
      expect(saved).toMatchObject({ status: 200, data: { artifact: { id, revision: v } } });
    }
    const history = await client.request<History>('GET', fileRoute(id) + '/history');
    expect(history.data.revisions).toContainEqual(expect.objectContaining({ revision: 1, blobAvailable: false }));
    expect(history.data.revisions).toContainEqual(expect.objectContaining({ revision: 4, blobAvailable: true }));
    const pruned = await client.request('POST', fileRoute(id) + '/restore', { targetRevision: 1 });
    expect(pruned).toMatchObject({ status: 422, data: { error: 'REVISION_SNAPSHOT_UNAVAILABLE' } });
    await expectContent(client, id, revision(4));
  } finally {
    await srv.cleanup();
  }
});

it('[U01] a released v1.11.0 user reopens original chat and project data, edits, and reopens again under preserved IDs', async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-acceptance-legacy-'));
  let app: Awaited<ReturnType<typeof startPersistentApp>> | undefined;
  try {
    const userId = 'release-user';
    const chatId = 'release-chat';
    const projectId = 'release-project';
    const artifactId = 'release-artifact';
    const fileId = 'release-project-file';
    const chatBytes = 'Public release saved note\n';
    const projectBytes = 'Public release project source\n';
    const digest = (s: string) => createHash('sha256').update(s).digest('hex');
    const workspaceDir = path.join(dataRoot, 'workspaces', userId, chatId);
    const projectDir = path.join(dataRoot, 'projects', userId, projectId, 'files');
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.mkdirSync(projectDir, { recursive: true });
    fs.writeFileSync(path.join(workspaceDir, 'note.md'), chatBytes);
    fs.writeFileSync(path.join(projectDir, 'source.md'), projectBytes);
    const hash = await hashPassword(password);
    const db = new DatabaseSync(path.join(dataRoot, 'antigravity-chat.db'));
    try {
      db.exec(fs.readFileSync(new URL('./fixtures/v1.11.0-artifact-schema.sql', import.meta.url), 'utf8'));
      expect(db.prepare(
        "SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN ('artifact_commit_journal', 'ai_edit_requests', 'task_wakes')",
      ).all()).toEqual([]);
      db.prepare("INSERT INTO users (id, username, display_name, password_hash, created_at, updated_at) VALUES (?, ?, 'Released user', ?, 1, 1)")
        .run(userId, 'releaseowner', hash);
      db.prepare("INSERT INTO projects (id, user_id, name, storage_dir, created_at, updated_at) VALUES (?, ?, 'Released project', ?, 1, 1)")
        .run(projectId, userId, projectDir);
      db.prepare("INSERT INTO chats (id, user_id, project_id, title, workspace_dir, created_at, updated_at, last_message_at) VALUES (?, ?, ?, 'Released chat', ?, 1, 1, 1)")
        .run(chatId, userId, projectId, workspaceDir);
      db.prepare("INSERT INTO messages (id, chat_id, user_id, role, content_text, created_at, updated_at) VALUES ('release-msg', ?, ?, 'assistant', 'Here is note.md', 1, 1)")
        .run(chatId, userId);
      db.prepare("INSERT INTO artifacts (id, user_id, chat_id, message_id, rel_path, filename, mime_type, size_bytes, sha256, source, preview_kind, created_at, updated_at) VALUES (?, ?, ?, 'release-msg', 'note.md', 'note.md', 'text/markdown', ?, ?, 'generated', 'markdown', 1, 1)")
        .run(artifactId, userId, chatId, Buffer.byteLength(chatBytes), digest(chatBytes));
      db.prepare("INSERT INTO project_files (id, project_id, user_id, rel_path, filename, mime_type, size_bytes, sha256, created_at) VALUES (?, ?, ?, 'source.md', 'source.md', 'text/markdown', ?, ?, 1)")
        .run(fileId, projectId, userId, Buffer.byteLength(projectBytes), digest(projectBytes));
    } finally {
      db.close();
    }

    app = await startPersistentApp(dataRoot);
    expect(app.ctx.db.db.prepare('PRAGMA table_info(artifact_commit_journal)').all())
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ name: 'batch_seq' }),
        expect.objectContaining({ name: 'staging_isolation_mode' }),
        expect.objectContaining({ name: 'finalization_json' }),
      ]));
    expect(app.ctx.db.db.prepare('PRAGMA table_info(ai_edit_requests)').all())
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ name: 'agent_base_revision' }),
        expect.objectContaining({ name: 'sort_order' }),
      ]));
    let client = await login(app.baseUrl, 'releaseowner');
    const opened = await client.request('GET', '/api/chats/' + chatId);
    expect(opened).toMatchObject({ status: 200, data: {
      chat: { id: chatId, projectId }, messages: [{ id: 'release-msg', contentText: 'Here is note.md' }],
      artifacts: [{ id: artifactId, revision: 1, messageId: 'release-msg' }],
    } });
    await expectContent(client, artifactId, chatBytes);
    const projectUrl = '/api/projects/' + projectId;
    const project = await client.request<{ project: { files: Array<{ id: string; artifactId: string }> } }>('GET', projectUrl);
    expect(project.status).toBe(200);
    expect(project.data.project.files).toEqual([expect.objectContaining({ id: fileId, artifactId: expect.any(String) })]);
    const [projectFile] = project.data.project.files;
    await expectContent(client, projectFile.artifactId, projectBytes);
    const edited = await client.request('POST', fileRoute(artifactId) + '/edit', editBody(1, 'Edited after upgrade\n'));
    expect(edited).toMatchObject({ status: 200, data: { artifact: { id: artifactId, revision: 2 } } });
    // The released artifact fixture omits AGY auth; install only a fixture profile.
    app.ctx.db.db.prepare('INSERT INTO agy_profiles(user_id,profile_dir,updated_at) VALUES (?,?,?)')
      .run(userId, path.join(dataRoot, 'profiles', userId), Date.now());
    seedAuthenticatedMockProfile(app.ctx, userId);
    const taskId = randomUUID();
    const scheduled = {clientTaskId:taskId, chatId, executeAt:Date.now()+10*60_000, text:'編集結果を確認してください。'};
    expect(await client.request('POST', '/api/task-wakes', scheduled)).toMatchObject({
      status:201, data:{task:{id:taskId,chatId,status:'pending'}},
    });
    await app.ctx.shutdown();
    app = undefined;

    app = await startPersistentApp(dataRoot);
    client = await login(app.baseUrl, 'releaseowner');
    await expectContent(client, artifactId, 'Edited after upgrade\n');
    await expectContent(client, artifactId, chatBytes, '/revisions/1/content');
    expect((await client.request('GET', projectUrl)).data).toMatchObject({
      project: { id: projectId, files: [{ id: fileId, artifactId: projectFile.artifactId }] },
    });
    await expectContent(client, projectFile.artifactId, projectBytes);
    expect(await client.request('GET', '/api/task-wakes')).toMatchObject({
      status:200, data:{tasks:[{id:taskId,chatId,status:'pending',executeAt:scheduled.executeAt}]},
    });
    expect(await client.request('POST', '/api/task-wakes/'+taskId+'/cancel')).toMatchObject({
      status:200, data:{task:{id:taskId,chatId,status:'cancelled'}},
    });
  } finally {
    await app?.ctx.shutdown();
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
});
