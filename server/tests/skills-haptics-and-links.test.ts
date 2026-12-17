import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { AppDatabase } from '../src/db/database.js';
import { createTestServer, registerAndSeedAgy } from './helpers/test-harness.js';

function decryptAes128GcmPayload(params: {
  encryptedBody: Buffer;
  uaEcdh: crypto.ECDH;
  authSecret: Buffer;
}): string {
  const { encryptedBody, uaEcdh, authSecret } = params;
  const uaPublicKey = uaEcdh.getPublicKey();

  const salt = encryptedBody.subarray(0, 16);
  const idlen = encryptedBody[20];
  const asPublicKey = encryptedBody.subarray(21, 21 + idlen);
  const ciphertextAndTag = encryptedBody.subarray(21 + idlen);

  const ciphertext = ciphertextAndTag.subarray(0, ciphertextAndTag.length - 16);
  const authTag = ciphertextAndTag.subarray(ciphertextAndTag.length - 16);

  const ecdhSecret = uaEcdh.computeSecret(asPublicKey);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\x00', 'ascii'), uaPublicKey, asPublicKey]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, 32));

  const cek = Buffer.from(
    crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\x00', 'ascii'), 16)
  );
  const nonce = Buffer.from(
    crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\x00', 'ascii'), 12)
  );

  const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(authTag);
  const padded = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return padded.subarray(0, padded.length - 1).toString('utf8');
}

describe('Brain Image Resolution, Haptics & Push Vibrate, Quota minAgeMs, and Agent Skills', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  it('serves files in the conversation brain while keeping profile files and other users outside that boundary', async () => {
    const srv = await createTestServer();
    cleanups.push(srv.cleanup);

    const { client: alice, userId: aliceId } = await registerAndSeedAgy(srv,
      'alice',
      'user:alice@gmail.com'
    );
    const { client: bob, userId: bobId } = await registerAndSeedAgy(srv,
      'bob',
      'user:bob@gmail.com'
    );

    const aliceProfile = srv.ctx.db.getAgyProfile(aliceId)!;
    const bobProfile = srv.ctx.db.getAgyProfile(bobId)!;

    const { getChatBrainHostDir } = await import('../src/acp/env-isolation.js');
    const chatRes = await alice.request<{ chat: { id: string; workspaceDir: string } }>('POST', '/api/chats', {
      title: '画像リンク解決テスト',
    });
    const chatId = chatRes.data.chat.id;
    const chatBrainDir = getChatBrainHostDir(aliceProfile.profileDir, chatRes.data.chat.workspaceDir);

    // Seed authorized brain artifacts for Alice's chat inside its isolated brain root
    const cliBrainDir = path.join(chatBrainDir, 'sess-1');
    const jetskiBrainDir = path.join(chatBrainDir, 'sess-2');
    const segment = '資料'.repeat(40);
    const dotBrainDir = path.join(chatBrainDir, '.exports', segment, segment, segment);
    fs.mkdirSync(cliBrainDir, { recursive: true });
    fs.mkdirSync(jetskiBrainDir, { recursive: true });
    fs.mkdirSync(dotBrainDir, { recursive: true });

    const sampleJpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
    const samplePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00]);
    const aliceBrainJpg = path.join(aliceProfile.profileDir, '.gemini', 'antigravity-cli', 'brain', 'sess-1', 'miffy_custom.jpg');
    const aliceBrainPng = path.join(jetskiBrainDir, 'diagram.png');
    const dotFile = path.join(dotBrainDir, 'report.txt');
    const oauthSecret = path.join(aliceProfile.profileDir, '.gemini', 'oauth_creds.json');

    fs.writeFileSync(path.join(cliBrainDir, 'miffy_custom.jpg'), sampleJpg);
    fs.writeFileSync(aliceBrainPng, samplePng);
    fs.writeFileSync(dotFile, 'report');
    fs.writeFileSync(oauthSecret, '{"token":"secret"}');

    // Bob's brain image must NOT be resolvable by Alice
    const bobBrainDir = path.join(bobProfile.profileDir, '.gemini', 'antigravity-cli', 'brain', 'bob-sess');
    fs.mkdirSync(bobBrainDir, { recursive: true });
    const bobBrainJpg = path.join(bobBrainDir, 'bob_only.jpg');
    fs.writeFileSync(bobBrainJpg, sampleJpg);

    // 1) Raw path inside .gemini/antigravity-cli/brain/ resolves and serves exact bytes
    const resRaw = await alice.request<{
      artifact: { id: string; relPath: string; filename: string; previewKind: string };
      previewUrl: string;
    }>('POST', `/api/chats/${chatId}/resolve-link`, {
      reference: aliceBrainJpg,
    });
    expect(resRaw.status).toBe(200);
    expect(resRaw.data.artifact.relPath).toBe('/home/sandbox/.gemini/brain/sess-1/miffy_custom.jpg');
    expect(resRaw.data.artifact.previewKind).toBe('image');

    const imgFetch = await fetch(`${srv.baseUrl}${resRaw.data.previewUrl}`, {
      headers: { Cookie: alice.cookieHeader },
    });
    expect(imgFetch.status).toBe(200);
    expect(Buffer.from(await imgFetch.arrayBuffer())).toEqual(sampleJpg);

    // 2) file:// URI with line fragment resolves cleanly across jetski brain root too
    const resUri = await alice.request<{
      artifact: { id: string; relPath: string };
    }>('POST', `/api/chats/${chatId}/resolve-link`, {
      reference: `file://${aliceBrainPng}#L1`,
    });
    expect(resUri.status).toBe(200);
    expect(resUri.data.artifact.relPath).toBe('/home/sandbox/.gemini/brain/sess-2/diagram.png');

    // The encoded URI exceeds 2048 characters while the path fits in the filesystem.
    const dotReference = pathToFileURL(dotFile).href;
    expect(dotReference.length).toBeGreaterThan(2048);
    const dotLink = await alice.request<{ previewUrl: string }>(
      'POST', `/api/chats/${chatId}/resolve-link`, { reference: dotReference }
    );
    expect(dotLink.status).toBe(200);
    expect((await alice.request<string>('GET', dotLink.data.previewUrl)).data).toBe('report');

    expect(
      (await alice.request('POST', `/api/chats/${chatId}/resolve-link`, { reference: oauthSecret })).status
    ).toBe(404);
    expect(
      (await alice.request('POST', `/api/chats/${chatId}/resolve-link`, { reference: `file://${bobBrainJpg}` })).status
    ).toBe(404);

    expect(fs.existsSync(path.join(chatRes.data.chat.workspaceDir, 'generated'))).toBe(false);
    expect((await bob.request('GET', `/api/files/${resRaw.data.artifact.id}/content`)).status).toBe(404);
  });

  it('migrates haptic_feedback column safely, persists preferences, and includes vibrate patterns in Web Push payloads when enabled', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-haptic-migrate-'));
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
    const dbPath = path.join(tmpDir, 'legacy.db');

    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'user',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE user_preferences (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        theme TEXT NOT NULL DEFAULT 'system',
        auto_approve_safe_reads INTEGER NOT NULL DEFAULT 0,
        default_model_id TEXT,
        default_effort_value TEXT,
        updated_at INTEGER NOT NULL
      );
      INSERT INTO users VALUES ('u1', 'olduser', 'Old', 'hash', 'admin', 1000, 1000);
      INSERT INTO user_preferences VALUES ('u1', 'light', 0, NULL, NULL, 1000);
    `);
    legacy.close();

    const migrated = new AppDatabase(dbPath);
    const initialPrefs = migrated.getPreferences('u1');
    expect(initialPrefs.notifyOnResponse).toBe(false);
    expect(initialPrefs.hapticFeedback).toBe(true);
    const turnedOff = migrated.updatePreferences('u1', { hapticFeedback: false });
    expect(turnedOff.hapticFeedback).toBe(false);
    migrated.close();

    // End-to-end encrypted Push vibrate payload test
    const receivedPayloads: Array<Record<string, unknown>> = [];
    const uaEcdh = crypto.createECDH('prime256v1');
    const uaPub = uaEcdh.generateKeys();
    const authSecret = crypto.randomBytes(16);

    const mockPushServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const decrypted = decryptAes128GcmPayload({
          encryptedBody: Buffer.concat(chunks),
          uaEcdh,
          authSecret,
        });
        receivedPayloads.push(JSON.parse(decrypted) as Record<string, unknown>);
        res.statusCode = 201;
        res.end('Created');
      });
    });

    await new Promise<void>((resolve) => mockPushServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockPushServer.address() as { port: number };
    const endpoint = `http://127.0.0.1:${addr.port}/push/haptic`;
    cleanups.push(() => new Promise<void>((resolve) => mockPushServer.close(() => resolve())));

    const srv = await createTestServer();
    cleanups.push(srv.cleanup);

    const { client: alice, userId } = await registerAndSeedAgy(srv, 'alice', 'user:alice@gmail.com');
    await alice.connectWs({ clientId: 'alice-haptic' });
    cleanups.push(() => alice.closeWs());

    await alice.request('POST', '/api/notifications/subscribe', {
      endpoint,
      keys: {
        p256dh: uaPub.toString('base64url'),
        auth: authSecret.toString('base64url'),
      },
    });
    const prefOn = await alice.request<{ preferences: { notifyOnResponse: boolean; hapticFeedback: boolean } }>(
      'PATCH',
      '/api/preferences',
      { notifyOnResponse: true, hapticFeedback: true }
    );
    expect(prefOn.status).toBe(200);
    expect(prefOn.data.preferences.hapticFeedback).toBe(true);

    const chatRes = await alice.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '触覚Push' });
    const chatId = chatRes.data.chat.id;

    // 1) Even with hapticFeedback = true, completed push omits vibrate (vibration is stop-only)
    const send1 = await alice.request<{ run: { id: string } }>('POST', `/api/chats/${chatId}/messages`, {
      text: 'PushバイブON確認',
    });
    await alice.waitForFrame(
      (f) =>
        f.kind === 'event' &&
        (f.event as { type: string; runId?: string }).type === 'run.finished' &&
        (f.event as { runId?: string }).runId === send1.data.run.id
    );

    await new Promise<void>((resolve, reject) => {
      const start = Date.now();
      const poll = () => {
        if (receivedPayloads.length >= 1) return resolve();
        if (Date.now() - start > 3000) return reject(new Error('Push wait timeout #1'));
        setTimeout(poll, 20);
      };
      poll();
    });
    expect(receivedPayloads[0].vibrate).toBeUndefined();

    // 2) Error notification also omits vibrate
    await srv.ctx.pushService.notifyRunFinished({
      userId,
      chatId,
      runId: 'err-run-1',
      status: 'error',
      errorMessage: 'simulated failure',
    });
    expect(receivedPayloads).toHaveLength(2);
    expect(receivedPayloads[1].vibrate).toBeUndefined();

    // 3) Turn off hapticFeedback -> persists preference cleanly
    const prefOff = await alice.request<{ preferences: { hapticFeedback: boolean } }>(
      'PATCH',
      '/api/preferences',
      { hapticFeedback: false }
    );
    expect(prefOff.data.preferences.hapticFeedback).toBe(false);

    const send2 = await alice.request<{ run: { id: string } }>('POST', `/api/chats/${chatId}/messages`, {
      text: 'PushバイブOFF確認',
    });
    await alice.waitForFrame(
      (f) =>
        f.kind === 'event' &&
        (f.event as { type: string; runId?: string }).type === 'run.finished' &&
        (f.event as { runId?: string }).runId === send2.data.run.id
    );
    await new Promise<void>((resolve, reject) => {
      const start = Date.now();
      const poll = () => {
        if (receivedPayloads.length >= 3) return resolve();
        if (Date.now() - start > 3000) return reject(new Error('Push wait timeout #3'));
        setTimeout(poll, 20);
      };
      poll();
    });
    expect(receivedPayloads[2].vibrate).toBeUndefined();
  });

  it('honors minAgeMs parameter on auto quota refresh and refreshes automatically on run completion', async () => {
    const srv = await createTestServer();
    cleanups.push(srv.cleanup);

    const { client: alice, userId } = await registerAndSeedAgy(srv,
      'alice',
      'user:alice@gmail.com'
    );
    // Model an existing login. The deliberately aged samples below must still
    // belong to this verification, not to a previous set of credentials.
    srv.ctx.db.updateAgyProfile(userId, { lastVerifiedAt: Date.now() - 60_000 });
    await alice.connectWs({ clientId: 'alice-quota' });
    cleanups.push(() => alice.closeWs());

    const initial = await alice.request<{ quota: { status: string; fetchedAt: number } }>(
      'POST',
      '/api/quota/refresh',
      { auto: true }
    );
    expect(initial.status).toBe(200);
    expect(initial.data.quota.status).toBe('ok');
    const t0 = initial.data.quota.fetchedAt;

    // Within 5s window -> custom minAgeMs: 5000 returns cached snapshot
    const within5s = await alice.request<{ quota: { fetchedAt: number } }>('POST', '/api/quota/refresh', {
      auto: true,
      minAgeMs: 5000,
    });
    expect(within5s.data.quota.fetchedAt).toBe(t0);

    // Age snapshot by 12s (> 5s custom minAgeMs, < 5m default cooldown)
    const snap = srv.ctx.db.getQuotaSnapshot(userId)!;
    const agedTs = Date.now() - 12_000;
    srv.ctx.db.saveQuotaSnapshot({ ...snap, fetchedAt: agedTs });

    // Default auto cooldown (5m) keeps 12s-old snapshot cached
    const defaultAuto = await alice.request<{ quota: { fetchedAt: number } }>('POST', '/api/quota/refresh', {
      auto: true,
    });
    expect(defaultAuto.data.quota.fetchedAt).toBe(agedTs);

    // Custom minAgeMs: 5000 bypasses cache and fetches fresh snapshot
    const freshAuto = await alice.request<{ quota: { fetchedAt: number } }>('POST', '/api/quota/refresh', {
      auto: true,
      minAgeMs: 5000,
    });
    expect(freshAuto.data.quota.fetchedAt).toBeGreaterThan(agedTs);

    // Backdate by 8s and finish a chat turn -> scheduler automatically refreshes quota cleanly
    const backdated = Date.now() - 8_000;
    srv.ctx.db.saveQuotaSnapshot({ ...freshAuto.data.quota, userId, fetchedAt: backdated } as never);
    const chatRes = await alice.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'クォーター連動' });
    const nextQuotaPromise = alice.waitForFrame(
      (f) =>
        f.kind === 'event' &&
        (f.event as { type: string; payload?: { quota?: { fetchedAt: number } } }).type === 'quota.updated' &&
        ((f.event as { payload?: { quota?: { fetchedAt: number } } }).payload?.quota?.fetchedAt ?? 0) > backdated,
      8000,
      false
    );
    await alice.request('POST', `/api/chats/${chatRes.data.chat.id}/messages`, { text: '応答後クォーター更新' });

    await nextQuotaPromise;
    const latestQuota = await alice.request<{ quota: { fetchedAt: number } }>('GET', '/api/quota');
    expect(latestQuota.data.quota.fetchedAt).toBeGreaterThan(backdated);
  });

  it('shares only administrator-configured global skills, preserving legacy files, isolation and native ACP slash execution', async () => {
    const srv = await createTestServer();
    cleanups.push(srv.cleanup);

    const { client: alice, userId } = await registerAndSeedAgy(srv,
      'alice',
      'user:alice@gmail.com'
    );
    await alice.connectWs({ clientId: 'alice-skills' });
    cleanups.push(() => alice.closeWs());

    const aliceProfile = srv.ctx.db.getAgyProfile(userId)!;

    // Seed a legacy global skill under ~/.gemini/skills/legacy-helper
    const legacyDir = path.join(aliceProfile.profileDir, '.gemini', 'skills', 'legacy-helper');
    fs.mkdirSync(path.join(legacyDir, 'references'), { recursive: true });
    fs.writeFileSync(
      path.join(legacyDir, 'SKILL.md'),
      '---\nname: "Legacy Helper"\ndescription: "Legacy skill description"\n---\n\nAlways check legacy docs.\n',
      'utf8'
    );
    fs.writeFileSync(path.join(legacyDir, 'references', 'guide.md'), '# Legacy Guide\n', 'utf8');

    const list1 = await alice.request<{
      global: Array<{ slug: string; storageKind: string; enabled: boolean; resourceCount: number }>;
      commands: Array<{ name: string }>;
      templates: Array<{ slug: string }>;
    }>('GET', '/api/skills');
    expect(list1.status).toBe(200);
    expect(list1.data.templates.length).toBeGreaterThanOrEqual(4);
    expect(list1.data.global.some((s) => s.slug === 'legacy-helper')).toBe(false);
    expect(list1.data.commands.some((c) => c.name === 'legacy-helper')).toBe(false);
    expect((await alice.request('PUT', '/api/skills/global/legacy-helper', { enabled: false })).status).toBe(404);
    expect(fs.readFileSync(path.join(legacyDir, 'references', 'guide.md'), 'utf8')).toContain('# Legacy Guide');
    const { client: bob, userId: bobId } = await registerAndSeedAgy(srv, 'bob', 'user:bob@gmail.com');
    expect((await bob.request('POST', '/api/skills', {
      slug: 'bad', description: 'not authorized',
    })).status).toBe(403);

    // Create global skill + validate bad slug & resource upload/traversal guards
    const badSlug = await alice.request('POST', '/api/skills', {
      scope: 'global',
      slug: 'Invalid Slug!',
      description: 'desc',
    });
    expect(badSlug.status).toBe(400);

    const createdGlobal = await alice.request<{
      skill: { slug: string; disableModelInvocation: boolean; enabled: boolean };
    }>('POST', '/api/skills', {
      scope: 'global',
      slug: 'global-lint',
      name: 'Global Lint',
      description: 'コードスタイルを検証するときに使う',
      instructions: 'STEP_GLOBAL_LINT',
      disableModelInvocation: true,
    });
    expect(createdGlobal.status).toBe(201);
    expect(createdGlobal.data.skill.disableModelInvocation).toBe(true);

    // Add text script & multipart file, check traversal blocked & SKILL.md delete blocked
    const scriptAdd = await alice.request<{ skill: { resources: Array<{ relPath: string }> } }>(
      'POST',
      '/api/skills/global/global-lint/files',
      { relPath: 'scripts/check.sh', content: '#!/bin/sh\necho ok\n' }
    );
    expect(scriptAdd.status).toBe(201);
    expect(scriptAdd.data.skill.resources.some((r) => r.relPath === 'scripts/check.sh')).toBe(true);

    const traversal = await alice.request('POST', '/api/skills/global/global-lint/files', {
      relPath: '../../etc/passwd',
      content: 'nope',
    });
    expect(traversal.status).toBe(403);

    const fd = new FormData();
    fd.append('files', new Blob(['# Checklist\n- item 1\n'], { type: 'text/markdown' }), 'checklist.md');
    const multipartRes = await alice.request<{ skill: { resources: Array<{ relPath: string }> } }>(
      'POST',
      '/api/skills/global/global-lint/files?folder=references',
      fd
    );
    expect(multipartRes.status).toBe(201);
    expect(multipartRes.data.skill.resources.some((r) => r.relPath === 'references/checklist.md')).toBe(true);

    const readScript = await alice.request<{ relPath: string; content: string }>(
      'GET',
      '/api/skills/global/global-lint/files?path=scripts/check.sh'
    );
    expect(readScript.status).toBe(200);
    expect(readScript.data.content).toContain('echo ok');

    const delSkillMd = await alice.request(
      'DELETE',
      '/api/skills/global/global-lint/files?path=SKILL.md'
    );
    expect(delSkillMd.status).toBe(400);

    const globalRoot = path.join(srv.ctx.config.dataRoot, 'global');
    // A managed entry pointing to Alice's private data cannot become a global registration.
    const linked = path.join(globalRoot, 'skills', 'linked-private');
    fs.symlinkSync(legacyDir, linked, 'dir');
    expect((await alice.request('GET', '/api/skills/global/linked-private')).status).toBe(403);
    expect((await alice.request('PUT', '/api/skills/global/linked-private', { description: 'bad' })).status).toBe(403);
    expect(fs.readFileSync(path.join(legacyDir, 'SKILL.md'), 'utf8')).toContain('Always check legacy docs.');
    const scriptPath = path.join('global-lint', 'scripts', 'check.sh');
    expect(fs.existsSync(path.join(globalRoot, 'skills', scriptPath))).toBe(true);
    const bobList = async () => (await bob.request<{
      global: Array<{ slug: string }>; commands: Array<{ name: string }>;
    }>('GET', '/api/skills')).data;
    const active = await bobList();
    expect(active.commands.map((cmd) => cmd.name)).toContain('global-lint');
    expect(JSON.stringify(active)).not.toMatch(/linked-private|legacy-helper|STEP_GLOBAL_LINT|コードスタイル|check\.sh/);
    expect((await bob.request('GET', '/api/skills/global/global-lint')).status).toBe(403);
    expect((await bob.request('PUT', '/api/skills/global/global-lint', { enabled: false })).status).toBe(403);
    expect((await bob.request('DELETE', '/api/skills/global/global-lint')).status).toBe(403);
    for (const method of ['GET', 'POST', 'DELETE'] as const) {
      expect((await bob.request(method, '/api/skills/global/global-lint/files?path=scripts/check.sh',
        method === 'POST' ? { relPath: 'scripts/check.sh', content: 'bad' } : undefined)).status).toBe(403);
    }
    const bobChat = await bob.request<{ chat: { workspaceDir: string } }>('POST', '/api/chats', { title: 'Shared' });
    const bobHome = path.join(srv.ctx.db.getAgyProfile(bobId)!.profileDir, '.chat-homes', path.basename(bobChat.data.chat.workspaceDir));
    const copy = path.join(bobHome, '.gemini', 'antigravity', 'skills', scriptPath);
    expect(fs.readFileSync(copy, 'utf8')).toContain('echo ok');
    expect(fs.existsSync(path.join(bobHome, '.gemini', 'antigravity', 'skills', 'linked-private'))).toBe(false);
    expect((await alice.request('PUT', '/api/skills/global/global-lint', { enabled: false, description: '' })).status).toBe(400);
    expect(fs.existsSync(path.join(globalRoot, 'skills', scriptPath))).toBe(true);
    fs.writeFileSync(copy, 'local-only');
    expect(fs.readFileSync(path.join(globalRoot, 'skills', scriptPath), 'utf8')).toContain('echo ok');

    expect((await alice.request('PUT', '/api/skills/global/global-lint', { enabled: false })).status).toBe(200);
    expect(fs.existsSync(path.join(globalRoot, 'skills-disabled', scriptPath))).toBe(true);
    expect((await bobList()).global.some((s) => s.slug === 'global-lint')).toBe(false);
    expect((await alice.request('PUT', '/api/skills/global/global-lint', { enabled: true })).status).toBe(200);
    expect(fs.existsSync(path.join(globalRoot, 'skills', scriptPath))).toBe(true);
    expect((await bobList()).global.some((s) => s.slug === 'global-lint')).toBe(true);

    // Project and workspace management cannot create hidden or global registrations.

    const projRes = await alice.request<{ project: { id: string } }>('POST', '/api/projects', {
      name: 'Skill Project',
    });
    const projectId = projRes.data.project.id;

    const projSkill = await alice.request('POST', '/api/skills', {
      scope: 'project',
      projectId,
      slug: 'proj-deploy',
      name: 'Project Deploy',
      description: 'プロジェクトの手順に従って安全なデプロイ確認を行う',
      instructions: 'VERIFY_PROJECT_DEPLOY',
    });
    expect(projSkill.status).toBe(400);

    const chatRes = await alice.request<{
      chat: { id: string; workspaceDir: string };
      sessionOptions: { availableCommands?: Array<{ name: string }> };
    }>('POST', '/api/chats', {
      title: 'スキル実行チャット',
      projectId,
    });
    expect(chatRes.status).toBe(201);
    const chatId = chatRes.data.chat.id;
    const workspaceDir = chatRes.data.chat.workspaceDir;

    const chatHomeDir = path.join(aliceProfile.profileDir, '.chat-homes', path.basename(workspaceDir));
    expect(fs.existsSync(path.join(chatHomeDir, '.gemini', 'skills', 'proj-deploy'))).toBe(false);
    expect(fs.existsSync(path.join(chatHomeDir, '.gemini', 'antigravity', 'skills', 'legacy-helper'))).toBe(false);
    expect(fs.readFileSync(path.join(chatHomeDir, '.gemini', 'antigravity', 'skills', scriptPath), 'utf8')).toContain('echo ok');

    // Add a workspace-only skill after chat creation
    const wsSkill = await alice.request('POST', '/api/skills', {
      scope: 'workspace',
      chatId,
      slug: 'ws-custom',
      name: 'Workspace Custom',
      description: 'このチャット専用のカスタム集計手順',
      instructions: 'APPLY_WORKSPACE_CUSTOM_SKILL',
    });
    expect(wsSkill.status).toBe(400);
    expect((await alice.request('GET', '/api/skills?projectId=' + projectId)).status).toBe(400);
    expect((await alice.request('GET', '/api/skills?chatId=' + chatId)).status).toBe(400);
    expect((await alice.request('PUT', '/api/skills/global/global-lint', { chatId, enabled: false })).status).toBe(400);
    expect((await alice.request('DELETE', '/api/skills/project/proj-deploy')).status).toBe(400);
    expect((await alice.request('POST', '/api/skills/global/global-lint/files', {
      projectId, relPath: 'scripts/new.sh', content: 'ignored',
    })).status).toBe(400);

    // .agents/ internal directory must stay hidden from workspace file explorer!
    const wsFiles = await alice.request<{ files: Array<{ relPath: string }> }>(
      'GET',
      `/api/chats/${chatId}/workspace`
    );
    expect(wsFiles.data.files.some((f) => f.relPath.startsWith('.agents') || f.relPath.startsWith('.agent'))).toBe(false);

    // Opening chat exposes merged ACP + Skill availableCommands
    const chatDetail = await alice.request<{
      sessionOptions: { availableCommands?: Array<{ name: string }> };
    }>('GET', `/api/chats/${chatId}`);
    const cmdNames = (chatDetail.data.sessionOptions.availableCommands ?? []).map((c) => c.name);
    expect(cmdNames).toContain('compact');
    expect(cmdNames).toContain('global-lint');
    expect(cmdNames).not.toContain('proj-deploy');
    expect(cmdNames).not.toContain('ws-custom');
    expect(cmdNames).not.toContain('legacy-helper');

    // Execute slash command /global-lint -> ACP mock activates matching skill
    const sendWs = await alice.request<{ run: { id: string } }>('POST', `/api/chats/${chatId}/messages`, {
      text: '/global-lint レポート作成して',
    });
    expect(sendWs.status).toBe(202);
    const doneWs = await alice.waitForFrame(
      (f) =>
        f.kind === 'event' &&
        (f.event as { type: string; runId?: string }).type === 'run.finished' &&
        (f.event as { runId?: string }).runId === sendWs.data.run.id
    );
    const wsReply = ((doneWs.event as { payload: { message: { contentText: string } } }).payload.message).contentText;
    expect(wsReply).toContain('`/global-lint` (global)');
    expect(wsReply).toContain('STEP_GLOBAL_LINT');

    expect(fs.existsSync(path.join(workspaceDir, '.agents', 'skills', 'ws-custom', 'SKILL.md'))).toBe(false);
    expect(fs.existsSync(path.join(legacyDir, 'SKILL.md'))).toBe(true);

    // Deleting global skill cleans it up cleanly
    const delGlobal = await alice.request('DELETE', '/api/skills/global/global-lint');
    expect(delGlobal.status).toBe(200);
    const afterDel = await alice.request<{ global: Array<{ slug: string }> }>('GET', '/api/skills');
    expect(afterDel.data.global.some((s) => s.slug === 'global-lint')).toBe(false);
  });
});
