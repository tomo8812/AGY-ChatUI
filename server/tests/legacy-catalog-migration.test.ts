import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it, vi } from 'vitest';
import { createApp, type AppContext } from '../src/app.js';
import { AppDatabase } from '../src/db/database.js';
import { removeLegacyCatalogs } from '../src/skills/legacy-catalog-migration.js';
import os from 'node:os';
import { getAgyPermissionRules, updateAgyPermissionRules } from '../src/acp/profile-settings.js';
import { createTestServer, registerAndSeedAgy } from './helpers/test-harness.js';

function fileBytes(dir: string): number {
  if (!fs.existsSync(dir)) return 0;
  return fs.readdirSync(dir, { withFileTypes: true }).reduce((total, item) => {
    const child = path.join(dir, item.name);
    return total + (item.isDirectory() ? fileBytes(child) : item.isFile() ? fs.statSync(child).size : 0);
  }, 0);
}

function sqliteCapacity(file: string) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return {
      bytes: fs.statSync(file).size,
      freePages: Number(db.prepare('PRAGMA freelist_count').get()?.freelist_count),
      pageSize: Number(db.prepare('PRAGMA page_size').get()?.page_size),
    };
  } finally {
    db.close();
  }
}

function skill(parent: string, slug: string) {
  const root = path.join(parent, slug);
  fs.mkdirSync(path.join(root, 'resources'), { recursive: true });
  fs.writeFileSync(path.join(root, 'SKILL.md'), '---\nname: ' + slug + '\ndescription: test\n---\ntext\n');
  fs.writeFileSync(path.join(root, 'resources', 'attached.txt'), 'skill-owned bytes');
  return root;
}

it('on startup purges old scoped registrations and identified skills only, then never repeats the migration', async () => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  let app: AppContext | undefined = server.ctx;
  try {
    const { client, userId } = await registerAndSeedAgy(server, 'catalog-admin');
    const { userId: memberId } = await registerAndSeedAgy(server, 'catalog-member');
    const { config, db } = server.ctx;
    const profile = db.getAgyProfile(userId)!.profileDir;
    const memberProfile = db.getAgyProfile(memberId)!.profileDir;
    const projectMade = await client.request<{ project: { id: string } }>('POST', '/api/projects', { name: 'Preserve project' });
    const projectId = projectMade.data.project.id;
    const projectStorage = db.getProject(userId, projectId)!.storageDir;
    const projectRoot = path.dirname(projectStorage);
    async function makeChat() {
      const made = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { projectId });
      return db.getChat(userId, made.data.chat.id)!;
    }
    const chat = await makeChat();
    const gitChat = await makeChat();
    const noWorkspaceChat = await makeChat();
    fs.rmdirSync(noWorkspaceChat.workspaceDir);
    const chatSkills = path.join(chat.workspaceDir, '.agents', 'skills');
    const profileSkills = path.join(profile, '.gemini', 'config', 'skills');
    const projectSkills = path.join(projectRoot, 'skills');

    const privateActive = skill(profileSkills, 'private-active');
    fs.writeFileSync(path.join(privateActive, 'resources', 'legacy-attachment.bin'), Buffer.alloc(64 * 1024, 1));
    const privateDisabled = skill(path.join(memberProfile, '.gemini', 'config', 'skills-disabled'), 'private-member');
    const privateLegacy = skill(path.join(profile, '.gemini', 'antigravity', 'skills'), 'private-legacy');
    const unknownInCanonical = skill(profileSkills, 'unknown-canonical');
    const projectSkill = skill(projectSkills, 'project-skill');
    const projectDisabled = skill(path.join(projectRoot, 'skills-disabled'), 'project-disabled');
    const chatRecorded = skill(chatSkills, 'chat-recorded');
    const chatDisabled = skill(path.join(chat.workspaceDir, '.agents', 'skills-disabled'), 'chat-disabled');
    const chatCopy = skill(chatSkills, 'chat-synced');
    fs.writeFileSync(path.join(chatCopy, '.agy-project-skill'), '');
    const nativeUnknown = skill(chatSkills, 'native-retained');
    const nativeProfile = skill(path.join(profile, '.gemini', 'skills'), 'native-profile');
    const sameNameCanonical = skill(chatSkills, 'same-name');
    const sameNameNative = skill(path.join(chat.workspaceDir, '.agent', 'skills'), 'same-name');
    const nativeAfterEvent = skill(chatSkills, 'native-replaced');
    const gitSkill = skill(path.join(gitChat.workspaceDir, '.agents', 'skills'), 'git-retained');
    fs.writeFileSync(path.join(gitChat.workspaceDir, '.git'), 'gitdir: /separately-managed');
    const artifactSkill = skill(chatSkills, 'artifact-retained');
    const movedActive = skill(chatSkills, 'project-changed');
    const movedDeleted = skill(chatSkills, 'project-deleted');
    const markedDuplicate = skill(chatSkills, 'projected-duplicate');
    fs.writeFileSync(path.join(markedDuplicate, '.agy-project-skill'), '');
    const nativeDuplicate = skill(path.join(chat.workspaceDir, '.agent', 'skills'), 'projected-duplicate');
    // Scope identity is per chat and must survive project reassignment.
    for (const [slug, older, newer] of [
      ['project-changed', { enabled: false }, { enabled: true }],
      ['project-deleted', {}, { deleted: true }],
      ['projected-duplicate', {}, {}],
    ] as const) {
      for (const [projectId, payload] of [['z-previous', older], ['a-current', newer]] as const) {
        db.appendSyncEvent({ userId, chatId: chat.id, projectId, eventId: projectId + '-' + slug,
          type: 'skills.updated', payload: { scope: 'workspace', slug, ...payload } });
      }
    }
    const recreated = skill(chatSkills, 'formerly-deleted');

    for (const [scope, owner, oldProjectId, slug] of [
      ['global', userId, null, 'private-active'],
      ['global', memberId, null, 'private-member'],
      ['project', userId, projectId, 'project-skill'],
      ['project', userId, projectId, 'project-disabled'],
    ] as const) {
      db.appendSyncEvent({ userId: owner, projectId: oldProjectId, eventId: 'old-config-' + slug,
        type: 'skills.updated', payload: { scope, slug } });
    }
    // Record old UI operations, including a different owner's event that must not authorize a file deletion.
    for (const [target, owner, slug] of [
      [chat, userId, 'chat-recorded'], [chat, userId, 'chat-disabled'],
      [chat, memberId, 'native-retained'], [gitChat, userId, 'git-retained'], [chat, userId, 'artifact-retained'],
      [chat, userId, 'same-name'], [chat, userId, 'native-replaced'],
    ] as const) {
      db.appendSyncEvent({
        userId: owner, chatId: target.id, eventId: 'old-' + slug, type: 'skills.updated',
        payload: { scope: 'workspace', slug },
      });
    }
    const now = Date.now() / 1000 + 60;
    fs.utimesSync(path.join(nativeAfterEvent, 'SKILL.md'), now, now);
    for (const isDeleted of [false, true]) {
      db.appendSyncEvent({
        userId, chatId: chat.id, eventId: 'recreated-' + isDeleted, type: 'skills.updated',
        payload: { scope: 'workspace', slug: 'formerly-deleted', deleted: isDeleted },
      });
    }
    await app.artifactService.ingestWorkspaceFile({
      userId, chatId: chat.id, workspaceDir: chat.workspaceDir, relPath: '.agents/skills/artifact-retained/resources/attached.txt',
    });
    const projectFile = skill(projectStorage, 'normal-project-data');
    const global = skill(path.join(config.dataRoot, 'global', 'skills'), 'global-active');
    const outerSkill = skill(path.join(config.dataRoot, 'test-neighbor'), 'outside-legacy');
    fs.symlinkSync(outerSkill, path.join(projectSkills, 'symlink-to-outside'));
    fs.writeFileSync(path.join(projectSkills, 'not-a-skill.txt'), 'keep');
    const projectProjection = path.join(profile, '.chat-homes', chat.id, '.gemini', 'skills');
    fs.mkdirSync(projectProjection, { recursive: true });
    fs.symlinkSync(projectSkill, path.join(projectProjection, 'project-skill'));
    const projectionToKeep = skill(projectProjection, 'other-native');
    const absentWorkspaceProjection = path.join(profile, '.chat-homes', noWorkspaceChat.id, '.gemini', 'skills');
    fs.mkdirSync(absentWorkspaceProjection, { recursive: true });
    const danglingOwnAlias = path.join(absentWorkspaceProjection, 'old');
    fs.symlinkSync(path.join(config.projectsRoot, userId, 'deleted-project', 'skills', 'old'), danglingOwnAlias);
    const deletedChatId = 'confirmed-deleted-chat';
    const deletedProjection = path.join(profile, '.chat-homes', deletedChatId, '.gemini', 'skills');
    fs.mkdirSync(deletedProjection, { recursive: true });
    const deletedAlias = path.join(deletedProjection, 'old');
    fs.symlinkSync(path.join(config.projectsRoot, userId, 'deleted-project', 'skills', 'old'), deletedAlias);
    db.appendSyncEvent({ userId, chatId: deletedChatId, eventId: 'chat-deleted-fixture', type: 'chat.deleted', payload: {} });
    const foreignAlias = path.join(absentWorkspaceProjection, 'foreign');
    fs.symlinkSync(path.join(config.projectsRoot, memberId, 'deleted-project', 'skills', 'foreign'), foreignAlias);

    const made = await client.request<{ server: { id: string } }>('POST', '/api/mcp/servers', {
      name: 'shared-mcp', scope: 'shared', transport: 'stdio', command: 'node', args: [], alwaysAllowTools: ['kept-shared'],
    });
    expect(made.status).toBe(201);
    const shared = db.getMcpServerById(made.data.server.id)!;
    for (const scope of ['profile', 'project', 'chat'] as const) {
      db.createMcpServer({
        ...shared, id: 'legacy-' + scope, scope, ownerUserId: userId, name: 'legacy-' + scope,
        projectId: scope === 'project' ? projectId : null, chatId: scope === 'chat' ? chat.id : null,
        alwaysAllowToolsJson: '["export"]', encryptedEnvJson: JSON.stringify({ fake: 'x'.repeat(128 * 1024) }),
      });
    }
    db.createMcpServer({ ...shared, id: 'legacy-colliding', scope: 'profile', ownerUserId: userId,
      alwaysAllowToolsJson: '["export","kept-shared"]' });
    db.createMcpServer({ ...shared, id: 'legacy-builtin', scope: 'profile', ownerUserId: userId, name: 'agy_artifact',
      alwaysAllowToolsJson: '["export","artifact_export"]' });
    for (const key of ['shared', 'other', 'profile:' + userId, 'project:' + projectId, 'chat:' + chat.id]) {
      db.setBuiltinMcpSettings(key, { enabled: false, disabledTools: ['legacy-setting'] });
    }
    updateAgyPermissionRules(profile, current => ({ ...current, allow: [...current.allow,
      'mcp(legacy-profile/export)', 'mcp(legacy-profile/keep-manual)', 'mcp(shared-mcp/export)',
      'mcp(shared-mcp/kept-shared)', 'mcp(agy_artifact/export)', 'mcp(agy_artifact/artifact_export)'],
      ask: ['mcp(legacy-profile/review)'], deny: ['mcp(legacy-profile/block)'],
    }));
    const syncBefore = db.getLatestUserSyncSeq(userId);
    const oldSession = fs.readFileSync(path.join(profile, '.mock-agy-auth.json'));
    await app.shutdown();
    app = undefined;
    // The initial fixture server creates the marker; an installation of the old release has no such marker.
    const fixture = new DatabaseSync(config.dbPath);
    try {
      fixture.prepare('DELETE FROM applied_app_migrations WHERE name = ?').run('remove-legacy-catalogs-v4');
      for (const version of ['remove-legacy-catalogs-v1', 'remove-legacy-catalogs-v2', 'remove-legacy-catalogs-v3']) {
        fixture.prepare('INSERT OR IGNORE INTO applied_app_migrations (name) VALUES (?)').run(version);
      }
    } finally {
      fixture.close();
    }
    const filesToRemove = [privateActive, privateDisabled, projectSkill, projectDisabled, chatRecorded, chatDisabled, chatCopy, movedActive, markedDuplicate];
    const legacyBytesBefore = filesToRemove.reduce((total, dir) => total + fileBytes(dir), 0);
    const sqliteBefore = sqliteCapacity(config.dbPath);
    expect(legacyBytesBefore).toBeGreaterThan(0);
    app = await createApp(config);
    expect(filesToRemove.reduce((total, dir) => total + fileBytes(dir), 0)).toBe(0);
    for (const removed of [...filesToRemove, path.join(projectProjection, 'project-skill'), danglingOwnAlias, deletedAlias]) {
      expect(fs.lstatSync(removed, { throwIfNoEntry: false }), removed).toBeUndefined();
    }
    for (const kept of [global, projectFile, nativeUnknown, gitSkill, artifactSkill, outerSkill, projectionToKeep, recreated,
      nativeProfile, privateLegacy, sameNameCanonical, sameNameNative, nativeAfterEvent, unknownInCanonical,
      movedDeleted, nativeDuplicate]) {
      expect(fs.existsSync(path.join(kept, 'resources', 'attached.txt')), kept).toBe(true);
    }
    expect(fs.existsSync(path.join(artifactSkill, 'SKILL.md'))).toBe(false);
    expect(fs.lstatSync(foreignAlias).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(path.join(projectSkills, 'not-a-skill.txt'))).toBe(true);
    expect(fs.readFileSync(path.join(profile, '.mock-agy-auth.json'))).toEqual(oldSession);
    expect(app.db.getProject(userId, projectId)?.storageDir).toBe(projectStorage);
    expect(app.db.getChat(userId, chat.id)?.workspaceDir).toBe(chat.workspaceDir);
    expect(app.db.getLatestUserSyncSeq(userId)).toBe(syncBefore);
    expect(app.db.getMcpServerById(shared.id)).toEqual(shared);
    for (const key of ['shared', 'other']) {
      expect(app.db.getBuiltinMcpSettings(key).disabledTools).toEqual(['legacy-setting']);
    }
    for (const key of ['profile:' + userId, 'project:' + projectId, 'chat:' + chat.id]) {
      expect(app.db.getBuiltinMcpSettings(key).disabledTools).toBeNull();
    }
    for (const rowId of ['legacy-profile', 'legacy-project', 'legacy-chat', 'legacy-colliding', 'legacy-builtin']) {
      expect(app.db.getMcpServerById(rowId)).toBeNull();
    }
    expect(getAgyPermissionRules(profile)).toMatchObject({
      allow: expect.arrayContaining(['mcp(legacy-profile/keep-manual)', 'mcp(shared-mcp/kept-shared)', 'mcp(agy_artifact/artifact_export)']),
      ask: expect.arrayContaining(['mcp(legacy-profile/review)']),
      deny: expect.arrayContaining(['mcp(legacy-profile/block)']),
    });
    for (const retired of ['mcp(legacy-profile/export)', 'mcp(shared-mcp/export)', 'mcp(agy_artifact/export)']) {
      expect(getAgyPermissionRules(profile).allow).not.toContain(retired);
    }

    const createdAfter = skill(profileSkills, 'new-native-after-upgrade');
    await app.shutdown();
    app = undefined;
    const sqliteAfter = sqliteCapacity(config.dbPath);
    expect(sqliteAfter.freePages).toBeGreaterThan(sqliteBefore.freePages);
    expect(sqliteAfter.bytes).toBe(sqliteBefore.bytes);
    console.info('Legacy catalog fixture capacity:', {
      skillBytesBefore: legacyBytesBefore, skillBytesAfter: 0, sqliteBefore, sqliteAfter,
    });
    app = await createApp(config);
    expect(fs.existsSync(path.join(createdAfter, 'SKILL.md'))).toBe(true);
  } finally {
    await app?.shutdown();
    fs.rmSync(server.dataRoot, { recursive: true, force: true });
  }
}, 30000);

it('does not mark the upgrade complete when the filesystem step fails, and can retry', () => {
  // Opening an in-memory DB cannot touch a user's installation.
  const db = new AppDatabase(':memory:');
  try {
    expect(() => db.runLegacyCatalogPurge(() => { throw new Error('test filesystem failure'); }))
      .toThrow('test filesystem failure');
    let applied = 0;
    db.runLegacyCatalogPurge(() => { applied++; });
    db.runLegacyCatalogPurge(() => { applied++; });
    expect(applied).toBe(1);
  } finally {
    db.close();
  }
});

it('keeps the manifest when resource cleanup is interrupted, then removes the complete skill on retry', async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-retired-partial-'));
  const server = await createTestServer({ installDocRuntime: 'off', dataRoot });
  try {
    const { client, userId } = await registerAndSeedAgy(server, 'partial-retire');
    const { config, db } = server.ctx;
    const projectMade = await client.request<{ project: { id: string } }>('POST', '/api/projects', { name: 'Retry project' });
    const projectId = projectMade.data.project.id;
    const projectDir = path.dirname(db.getProject(userId, projectId)!.storageDir);
    const root = skill(path.join(projectDir, 'skills'), 'interrupted');
    const chatMade = await client.request<{ chat: { id: string } }>('POST', '/api/chats', {});
    const chat = db.getChat(userId, chatMade.data.chat.id)!;
    const brokenCopy = skill(path.join(chat.workspaceDir, '.agents', 'skills'), 'marked-partial');
    fs.writeFileSync(path.join(brokenCopy, '.agy-project-skill'), '');
    fs.unlinkSync(path.join(brokenCopy, 'SKILL.md')); // a prior process stopped after the old ordering removed SKILL.md

    db.appendSyncEvent({ userId, projectId, eventId: 'retry-old-skill', type: 'skills.updated', payload: { scope: 'project', slug: 'interrupted' } });
    const fixture = new DatabaseSync(config.dbPath);
    try {
      fixture.prepare("DELETE FROM applied_app_migrations WHERE name = 'remove-legacy-catalogs-v4'").run();
    } finally {
      fixture.close();
    }
    const unlink = fs.unlinkSync;
    const broken = vi.spyOn(fs, 'unlinkSync').mockImplementation(file => {
      if (String(file).endsWith('/attached.txt')) throw new Error('simulated unsafe resource');
      return unlink(file);
    });
    try {
      expect(() => removeLegacyCatalogs(config, db)).toThrow('simulated unsafe resource');
      expect(fs.existsSync(path.join(root, 'SKILL.md'))).toBe(true);
      expect(fs.existsSync(path.join(root, 'resources', 'attached.txt'))).toBe(true);
    } finally {
      broken.mockRestore();
    }
    removeLegacyCatalogs(config, db);
    expect(fs.existsSync(root)).toBe(false);
    expect(fs.existsSync(brokenCopy)).toBe(false);
  } finally {
    await server.cleanup();
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
});

it('retains the projection marker through interruption before retrying only that copy', async () => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { client, userId } = await registerAndSeedAgy(server, 'marker-retry');
    const { config, db } = server.ctx;
    const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', {});
    const chat = db.getChat(userId, created.data.chat.id)!;
    const projection = skill(path.join(chat.workspaceDir, '.agents', 'skills'), 'marked-copy');
    const marker = path.join(projection, '.agy-project-skill');
    fs.writeFileSync(marker, '');
    const unrelated = skill(path.join(chat.workspaceDir, '.agent', 'skills'), 'marked-copy');
    const fixture = new DatabaseSync(config.dbPath);
    try {
      fixture.prepare("DELETE FROM applied_app_migrations WHERE name = 'remove-legacy-catalogs-v4'").run();
    } finally {
      fixture.close();
    }
    const unlink = fs.unlinkSync;
    const failure = vi.spyOn(fs, 'unlinkSync').mockImplementation(file => {
      if (String(file).endsWith('/attached.txt')) throw new Error('stop before deleting the evidence');
      return unlink(file);
    });
    try {
      expect(() => removeLegacyCatalogs(config, db)).toThrow('stop before deleting the evidence');
      expect(fs.lstatSync(marker).isFile()).toBe(true);
    } finally {
      failure.mockRestore();
    }
    removeLegacyCatalogs(config, db);
    expect(fs.existsSync(projection)).toBe(false);
    expect(fs.existsSync(path.join(unrelated, 'SKILL.md'))).toBe(true);
  } finally {
    await server.cleanup();
  }
});
