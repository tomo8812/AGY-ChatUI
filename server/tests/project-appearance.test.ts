import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { AppDatabase } from '../src/db/database.js';
import type { ProjectFileRecord, ProjectRecord } from '../src/types.js';
import { createTestServer, registerAndSeedAgy, TestApiClient } from './helpers/test-harness.js';

type Project = ProjectRecord & { files: ProjectFileRecord[] };

it('persists and synchronizes the owner’s project appearance without changing shared context or artifact files', async () => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const own = await registerAndSeedAgy(app, 'appearance_owner');
    const other = await registerAndSeedAgy(app, 'appearance_other');
    const db = app.ctx.db;
    const original = { glyph: 'writing', tone: 'violet' };
    const response = await own.client.request<{ project: Project }>('POST', '/api/projects', {
      name: '研究計画', description: '保存する説明', instructions: 'CONSISTENT_CONTEXT', appearance: original,
    });
    expect(response.status).toBe(201);
    const projectId = response.data.project.id;
    const endpoint = '/api/projects/' + projectId;
    expect(response.data.project.appearance).toEqual(original);
    const selected = await own.client.request<{ projects: Project[] }>('GET', '/api/projects');
    expect(selected.data.projects.find(item => item.id === projectId)?.appearance).toEqual(original);
    expect((await other.client.request('GET', endpoint)).status).toBe(404);
    expect((await new TestApiClient(app.baseUrl).request('GET', endpoint)).status).toBe(401);
    expect((await other.client.request('PATCH', endpoint, { appearance: null })).status).toBe(404);
    expect((await own.client.request('PATCH', endpoint, { appearance: null }, { omitCsrf: true })).status).toBe(403);
    for (const appearance of [
      { glyph: 'writing' }, { glyph: 'folder', tone: 'blue', extra: true },
      { glyph: 'unsupported', tone: 'green' }, { glyph: 'folder', tone: '#ff0000' },
      { glyph: 'folder', tone: 4 }, ['folder', 'blue'], false, 'folder',
    ]) {
      expect((await own.client.request('PATCH', endpoint, { appearance })).status).toBe(400);
      expect((await own.client.request('POST', '/api/projects', { name: '無効', appearance })).status).toBe(400);
    }
    expect(db.listProjects(own.userId)).toHaveLength(1);

    const queuedFile = new FormData();
    queuedFile.append('files', new Blob(['既存のプロジェクト資料\n']), 'notes.txt');
    expect((await own.client.request('POST', endpoint + '/files', queuedFile)).status).toBe(201);
    const madeChat = await own.client.request<{ chat: { id: string } }>('POST', '/api/chats', {
      title: '計画内の会話', projectId,
    });
    expect(madeChat.status).toBe(201);
    const chat = db.getChat(own.userId, madeChat.data.chat.id)!;
    const files = db.listProjectFiles(own.userId, projectId);
    const before = db.getProject(own.userId, projectId)!;
    const contentPath = path.join(before.storageDir, 'notes.txt');
    const fileBefore = fs.readFileSync(contentPath);
    const cursor = db.getLatestSyncSeq(own.userId);
    const ensure = vi.spyOn(app.ctx.acp, 'ensureSessionOptions');
    const stopIdle = vi.spyOn(app.ctx.acp, 'stopIdleWorkersForChats');
    const prepare = vi.spyOn(app.ctx.acp, 'executeTurn');

    const changed = { glyph: 'terminal', tone: 'green' };
    const update = (payload: object) => own.client.request<{ project: Project }>('PATCH', endpoint, payload);
    const paint = await update({ appearance: changed });
    expect(paint.status).toBe(200);
    expect(paint.data.project).toEqual({ ...before, updatedAt: paint.data.project.updatedAt, appearance: changed, files });
    expect(paint.data.project.updatedAt).toBeGreaterThan(before.updatedAt);
    const events = db.getSyncEventsSince(own.userId, cursor).events;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ userId: own.userId, projectId, type: 'project.updated', payload: { project: paint.data.project } });
    expect(db.getSyncEventsSince(other.userId, cursor).events).toEqual([]);
    expect((await own.client.request<{ project: Project }>('GET', endpoint)).data.project.appearance).toEqual(changed);
    expect((await update({ description: '説明の更新だけ' })).data.project.appearance).toEqual(changed);
    const clear = await update({ appearance: null });
    expect(clear.data.project.appearance).toBeNull();
    expect(clear.data.project.contextVersion).toBe(before.contextVersion);
    expect(db.getChat(own.userId, chat.id)).toEqual(chat);
    expect(db.listProjectFiles(own.userId, projectId)).toEqual(files);
    expect(fs.readFileSync(contentPath)).toEqual(fileBefore);
    expect(ensure).not.toHaveBeenCalled();
    expect(stopIdle).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();

    const realContextUpdate = await update({ instructions: 'UPDATED_CONTEXT', appearance: original });
    expect(realContextUpdate.data.project.contextVersion).toBe(before.contextVersion + 1);
    expect(realContextUpdate.data.project.appearance).toEqual(original);
  } finally {
    await app.cleanup();
  }
});

it('keeps legacy project metadata intact and uses default appearance for absent or unknown values', () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'project-appearance-upgrade-'));
  const file = path.join(workspace, 'agy.sqlite');
  let legacy: AppDatabase | undefined;
  let upgraded: AppDatabase | undefined;
  try {
    legacy = new AppDatabase(file);
    const user = legacy.createUser({ id: 'appearance-legacy', username: 'appearance-old', displayName: '旧アカウント',
      passwordHash: 'unused', role: 'user', profileDir: workspace });
    const project = legacy.createProject({ id: 'legacy-project', userId: user.id, name: '残すプロジェクト',
      description: '以前の説明', instructions: '以前の指示', storageDir: workspace });
    legacy.db.exec('ALTER TABLE projects DROP COLUMN appearance_glyph; ALTER TABLE projects DROP COLUMN appearance_tone;');
    legacy.close();
    legacy = undefined;

    upgraded = new AppDatabase(file);
    expect(upgraded.getProject(user.id, project.id)).toEqual({ ...project, appearance: null });
    upgraded.db.prepare('UPDATE projects SET appearance_glyph = ?, appearance_tone = ? WHERE id = ?')
      .run('terminal', 'unsupported', project.id);
    expect(upgraded.getProject(user.id, project.id)?.appearance).toBeNull();
    expect(upgraded.updateProject(user.id, project.id, { appearance: { glyph: 'document', tone: 'blue' } })?.appearance)
      .toEqual({ glyph: 'document', tone: 'blue' });
  } finally {
    legacy?.close();
    upgraded?.close();
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});
