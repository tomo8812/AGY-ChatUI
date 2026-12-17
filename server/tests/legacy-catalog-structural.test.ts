import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { createApp, type AppContext } from '../src/app.js';
import { computeSkillDirectoryDigest } from '../src/skills/builtin-skills.js';
import { createTestServer, registerAndSeedAgy } from './helpers/test-harness.js';

const manifest = '---\nname: Test fixture\ndescription: Only a synthetic storage sample\n---\n\nSynthetic instruction.\n';

function makeSkill(root: string, slug: string, size = 257): string {
  const dir = path.join(root, slug);
  fs.mkdirSync(path.join(dir, 'resources'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), manifest);
  fs.writeFileSync(path.join(dir, 'resources', 'fixture.bin'), Buffer.alloc(size, 1));
  return dir;
}

function storedBytes(dir: string): number {
  if (!fs.existsSync(dir)) return 0;
  return fs.readdirSync(dir, { withFileTypes: true }).reduce((sum, entry) => {
    const name = path.join(dir, entry.name);
    return sum + (entry.isDirectory() ? storedBytes(name) : entry.isFile() ? fs.statSync(name).size : 0);
  }, 0);
}

it('retires structurally identified legacy skills and scoped MCP without historical events across two startups', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-structural-synthetic-'));
  let app: AppContext | undefined;
  try {
    const builtinSkillsDir = path.join(root, 'packaged-skills');
    const builtins = Object.fromEntries(['docx', 'pdf', 'pptx', 'xlsx'].map(slug => {
      const packaged = makeSkill(builtinSkillsDir, slug);
      return [slug, { sha256: computeSkillDirectoryDigest(packaged) }];
    }));
    fs.writeFileSync(path.join(builtinSkillsDir, '.builtin-skills-manifest.json'), JSON.stringify({ skills: builtins }));
    const server = await createTestServer({ installDocRuntime: 'off', dataRoot: root, builtinSkillsDir });
    app = server.ctx;
    const { client, userId } = await registerAndSeedAgy(server, 'structural-owner');
    const { client: guest, userId: guestId } = await registerAndSeedAgy(server, 'structural-guest');
    const { config, db } = app;
    const profile = db.getAgyProfile(userId)!.profileDir;
    const guestProfile = db.getAgyProfile(guestId)!.profileDir;
    const project = await client.request<{ project: { id: string } }>('POST', '/api/projects', { name: 'fixture-project' });
    const foreignProject = await guest.request<{ project: { id: string } }>('POST', '/api/projects', { name: 'fixture-foreign' });
    expect(project.status).toBe(201);
    expect(foreignProject.status).toBe(201);
    const projectId = project.data.project.id;
    const storage = db.getProject(userId, projectId)!.storageDir;
    const projectRoot = path.dirname(storage);
    const foreignRoot = path.dirname(db.getProject(guestId, foreignProject.data.project.id)!.storageDir);

    async function createChat() {
      const made = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { projectId });
      expect(made.status).toBe(201);
      return db.getChat(userId, made.data.chat.id)!;
    }
    const chat = await createChat();
    const otherChat = await createChat();
    fs.writeFileSync(path.join(otherChat.workspaceDir, '.git'), 'gitdir: /synthetic-external-worktree');

    const profileDisabled = path.join(profile, '.gemini', 'config', 'skills-disabled');
    const projectDisabled = path.join(projectRoot, 'skills-disabled');
    const chatDisabled = path.join(chat.workspaceDir, '.agents', 'skills-disabled');
    const projectEnabled = path.join(projectRoot, 'skills');
    const projectedOriginal = makeSkill(projectEnabled, 'projected-example', 2048);
    const projectedProfile = makeSkill(path.join(profile, '.gemini', 'config', 'skills'), 'profile-projected', 1024);
    const markerlessDisabled = [
      makeSkill(profileDisabled, 'docx', 32768),
      makeSkill(projectDisabled, 'docx', 16384),
      makeSkill(chatDisabled, 'docx', 8192),
      makeSkill(path.join(guestProfile, '.gemini', 'config', 'skills-disabled'), 'guest-example', 4096),
    ];

    // Identical slug and exact same bytes in other ownership lanes do not make those
    // directories retired. No events authorize either the candidates or these controls.
    const provenKeep = [
      path.join(builtinSkillsDir, 'docx'),
      makeSkill(path.join(config.dataRoot, 'global', 'skills'), 'docx'),
      makeSkill(storage, 'docx'),
      makeSkill(path.join(chat.workspaceDir, 'notes'), 'docx'),
      makeSkill(path.join(chat.workspaceDir, '.agents', 'skills'), 'docx'),
      makeSkill(path.join(chat.workspaceDir, '.agent', 'skills'), 'docx'),
      makeSkill(path.join(otherChat.workspaceDir, '.agents', 'skills-disabled'), 'docx'),
      makeSkill(path.join(profile, '.gemini', 'antigravity', 'skills'), 'native-profile'),
      makeSkill(path.join(profile, '.gemini', 'config', 'skills'), 'unconfirmed-profile'),
      makeSkill(path.join(foreignRoot, 'skills'), 'foreign-project'),
      makeSkill(projectEnabled, 'unprojected-example'),
      makeSkill(path.join(config.dataRoot, 'unrelated'), 'unrelated'),
    ];
    const normal = path.join(projectDisabled, 'ordinary.txt');
    fs.writeFileSync(normal, 'not a skill');
    const brokenEntry = path.join(projectDisabled, 'without-manifest');
    fs.mkdirSync(brokenEntry);
    fs.writeFileSync(path.join(brokenEntry, 'ordinary.txt'), 'preserve invalid entry');
    const outsideAlias = path.join(profileDisabled, 'outside');
    fs.symlinkSync(provenKeep.at(-1)!, outsideAlias);
    const builtinMark = makeSkill(profileDisabled, 'builtin-old-marker');
    fs.writeFileSync(path.join(builtinMark, '.agy-builtin-skill'), 'preserve-marker\n');
    provenKeep.push(builtinMark);

    const projection = path.join(profile, '.chat-homes', chat.id, '.gemini', 'skills');
    fs.mkdirSync(projection, { recursive: true });
    const projectAlias = path.join(projection, 'projected-example');
    fs.symlinkSync(projectedOriginal, projectAlias);
    const vendorProjection = path.join(profile, '.chat-homes', chat.id, '.gemini', 'antigravity', 'skills');
    fs.mkdirSync(vendorProjection, { recursive: true });
    const profileAlias = path.join(vendorProjection, 'profile-projected');
    fs.symlinkSync(projectedProfile, profileAlias);
    fs.symlinkSync(path.join(profile, '.gemini', 'antigravity', 'skills', 'native-profile'),
      path.join(vendorProjection, 'native-profile'));
    const foreignAlias = path.join(projection, 'foreign-project');
    fs.symlinkSync(path.join(foreignRoot, 'skills', 'foreign-project'), foreignAlias);
    const changedAfterAlias = makeSkill(projectEnabled, 'changed-after-alias');
    const changedLink = path.join(projection, 'changed-after-alias');
    fs.symlinkSync(changedAfterAlias, changedLink);
    const future = Date.now() / 1000 + 20;
    fs.utimesSync(path.join(changedAfterAlias, 'SKILL.md'), future, future);
    provenKeep.push(changedAfterAlias);

    const artifactSkill = makeSkill(chatDisabled, 'registered-artifact');
    await app.artifactService.ingestWorkspaceFile({
      userId, chatId: chat.id, workspaceDir: chat.workspaceDir,
      relPath: '.agents/skills-disabled/registered-artifact/resources/fixture.bin',
    });
    const artifactPath = path.join(artifactSkill, 'resources', 'fixture.bin');

    const sharedMcp = await client.request<{ server: { id: string } }>('POST', '/api/mcp/servers', {
      scope: 'shared', name: 'same-mcp', transport: 'stdio', command: 'node', args: ['--version'],
    });
    expect(sharedMcp.status).toBe(201);
    const sharedRow = db.getMcpServerById(sharedMcp.data.server.id)!;
    for (const scope of ['profile', 'project', 'chat'] as const) {
      db.createMcpServer({
        ...sharedRow, id: 'fixture-legacy-' + scope, scope, ownerUserId: userId,
        projectId: scope === 'project' ? projectId : null, chatId: scope === 'chat' ? chat.id : null,
      });
      db.setBuiltinMcpSettings(scope + ':' + (scope === 'profile' ? userId : scope === 'project' ? projectId : chat.id),
        { enabled: false, disabledTools: ['fixture-old'] });
    }
    db.setBuiltinMcpSettings('shared', { enabled: true, disabledTools: ['fixture-shared'] });
    expect(db.db.prepare("SELECT count(*) AS n FROM sync_events WHERE event_type = 'skills.updated'").get()?.n).toBe(0);
    await app.shutdown();
    app = undefined;
    const fixture = new DatabaseSync(config.dbPath);
    try {
      fixture.exec("DELETE FROM applied_app_migrations WHERE name GLOB 'remove-legacy-catalogs-v*';");
      fixture.prepare('INSERT INTO applied_app_migrations (name) VALUES (?)').run('remove-legacy-catalogs-v3');
    } finally { fixture.close(); }

    const expectedRemoved = [...markerlessDisabled, projectedOriginal, projectedProfile];
    const before = expectedRemoved.reduce((total, dir) => total + storedBytes(dir), 0);
    expect(before).toBeGreaterThan(60_000);
    for (let restart = 0; restart < 2; restart++) {
      app = await createApp(config);
      for (const dir of expectedRemoved) expect(fs.lstatSync(dir, { throwIfNoEntry: false }), dir).toBeUndefined();
      for (const dir of provenKeep) {
        expect(fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8'), dir).toBe(manifest);
        expect(storedBytes(dir), dir).toBeGreaterThan(manifest.length);
      }
      expect(fs.readFileSync(normal, 'utf8')).toBe('not a skill');
      expect(fs.existsSync(path.join(brokenEntry, 'ordinary.txt'))).toBe(true);
      expect(fs.lstatSync(outsideAlias).isSymbolicLink()).toBe(true);
      expect(fs.lstatSync(foreignAlias).isSymbolicLink()).toBe(true);
      expect(fs.lstatSync(projectAlias, { throwIfNoEntry: false })).toBeUndefined();
      expect(fs.lstatSync(profileAlias, { throwIfNoEntry: false })).toBeUndefined();
      expect(fs.statSync(artifactPath).size).toBe(257);
      expect(app.db.getMcpServerById(sharedRow.id)).toEqual(sharedRow);
      expect(app.db.getBuiltinMcpSettings('shared').disabledTools).toEqual(['fixture-shared']);
      for (const scope of ['profile', 'project', 'chat'] as const) {
        expect(app.db.getMcpServerById('fixture-legacy-' + scope)).toBeNull();
        expect(app.db.getBuiltinMcpSettings(scope + ':' + (scope === 'profile' ? userId : scope === 'project' ? projectId : chat.id)).disabledTools).toBeNull();
      }
      await app.shutdown();
      app = undefined;
    }
    console.info('Structurally verified synthetic Skill bytes:', { before, after: 0, restarts: 2 });
  } finally {
    await app?.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
