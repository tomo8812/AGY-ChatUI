import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildAgyCommandSpec,
  ensurePerChatHomeDir,
  probeBwrapSandbox,
  SANDBOX_HOME_MOUNT,
  SANDBOX_WORKSPACE_MOUNT,
} from '../src/acp/env-isolation.js';
import type { AppConfig } from '../src/config.js';
import { BUILTIN_ARTIFACT_MCP_NAME } from '../src/mcp/builtin-artifact-mcp.js';
import { getBuiltinUiRuleFiles } from '../src/rich/builtin-ui-rules.js';
import { computeSkillDirectoryDigest, writeProfileDisabledBuiltins } from '../src/skills/builtin-skills.js';
import { globalSkillRoot } from '../src/skills/global-skill-root.js';
import { createTestServer, registerAndSeedAgy, TestApiClient } from './helpers/test-harness.js';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

describe('Transparent Delivery & User Request Preservation', () => {
  it('exposes packaged and global custom skills without projecting legacy project skills, preserving workspace and updated rules', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-transparent-bwrap-'));
    cleanups.push(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

    const expectedUiRules = getBuiltinUiRuleFiles();
    const profileDir = path.join(tmpRoot, 'profile');
    const workspaceDir = path.join(tmpRoot, 'workspaces', 'chat-1');
    const builtinSkillsDir = path.join(tmpRoot, 'builtin-skills');
    const projectSkillsDir = path.join(tmpRoot, 'projects', 'p1', 'skills');
    const sharedSkillsDir = globalSkillRoot({ dataRoot: tmpRoot });

    // Seed built-in skill `xlsx` v1
    fs.mkdirSync(path.join(builtinSkillsDir, 'xlsx'), { recursive: true });
    fs.writeFileSync(
      path.join(builtinSkillsDir, 'xlsx', 'SKILL.md'),
      '---\nname: "XLSX Builtin"\ndescription: "Builtin xlsx v1"\n---\nBUILTIN_XLSX_V1\n',
      'utf8',
    );

    // Seed same-name custom global skill `xlsx`
    fs.mkdirSync(path.join(sharedSkillsDir, 'xlsx'), { recursive: true });
    fs.writeFileSync(
      path.join(sharedSkillsDir, 'xlsx', 'SKILL.md'),
      '---\nname: "XLSX Custom"\ndescription: "Custom global xlsx"\n---\nCUSTOM_GLOBAL_XLSX\n',
      'utf8',
    );

    // Seed outdated reserved UI rules on an existing profile.
    fs.mkdirSync(path.join(profileDir, '.gemini', 'config', 'rules'), { recursive: true });
    for (const {filename, ownershipMarker} of expectedUiRules) {
      // Mark newer built-ins as owned, so this tests updating an old managed
      // version rather than clobbering an unrelated user rule of the same name.
      fs.writeFileSync(path.join(profileDir, '.gemini', 'config', 'rules', filename),
        (ownershipMarker ? ownershipMarker + '\n' : '') + '# OUTDATED RULE\n', 'utf8');
    }

    // Seed old project registration and ordinary owner workspace files with the same slug.
    fs.mkdirSync(path.join(projectSkillsDir, 'deploy'), { recursive: true });
    fs.writeFileSync(
      path.join(projectSkillsDir, 'deploy', 'SKILL.md'),
      '---\nname: "Deploy Project"\ndescription: "Project deploy"\n---\nPROJECT_DEPLOY_ORIGINAL\n',
      'utf8',
    );
    fs.mkdirSync(path.join(workspaceDir, '.agents', 'skills', 'deploy'), { recursive: true });
    fs.writeFileSync(
      path.join(workspaceDir, '.agents', 'skills', 'deploy', 'SKILL.md'),
      '---\nname: "Deploy Workspace"\ndescription: "Workspace deploy"\n---\nWORKSPACE_DEPLOY_ORIGINAL\n',
      'utf8',
    );

    // Simulate a stale projection left by a prior version, not a second source of global skills.
    const oldProjection = path.join(profileDir, '.chat-homes', 'chat-1', '.gemini', 'skills');
    fs.mkdirSync(oldProjection, { recursive: true });
    fs.symlinkSync(path.join(projectSkillsDir, 'deploy'), path.join(oldProjection, 'deploy'));

    // Per-chat HOME exposes only packaged and global managed skills without changing originals.
    const chatHome = ensurePerChatHomeDir(profileDir, workspaceDir, builtinSkillsDir, sharedSkillsDir);
    expect(fs.readFileSync(path.join(chatHome, '.gemini', 'config', 'skills', 'xlsx', 'SKILL.md'), 'utf8')).toContain(
      'BUILTIN_XLSX_V1',
    );
    expect(
      fs.readFileSync(path.join(chatHome, '.gemini', 'antigravity', 'skills', 'xlsx', 'SKILL.md'), 'utf8'),
    ).toContain('CUSTOM_GLOBAL_XLSX');
    // Runtime setup is not a provenance-aware cleanup. Only the one-time
    // migration may unlink a confirmed retired projection.
    expect(fs.readlinkSync(path.join(chatHome, '.gemini', 'skills', 'deploy'))).toBe(path.join(projectSkillsDir, 'deploy'));
    expect(fs.readFileSync(path.join(projectSkillsDir, 'deploy', 'SKILL.md'), 'utf8')).toContain(
      'PROJECT_DEPLOY_ORIGINAL',
    );
    expect(fs.readFileSync(path.join(workspaceDir, '.agents', 'skills', 'deploy', 'SKILL.md'), 'utf8')).toContain(
      'WORKSPACE_DEPLOY_ORIGINAL',
    );
    for (const {filename, markdown} of expectedUiRules) {
      expect(fs.readFileSync(path.join(chatHome, '.gemini', 'config', 'rules', filename), 'utf8')).toBe(markdown);
    }

    // Update built-in v1 -> v2 reflects automatically without touching custom original
    fs.writeFileSync(
      path.join(builtinSkillsDir, 'xlsx', 'SKILL.md'),
      '---\nname: "XLSX Builtin"\ndescription: "Builtin xlsx v2"\n---\nBUILTIN_XLSX_V2\n',
      'utf8',
    );
    expect(fs.readFileSync(path.join(chatHome, '.gemini', 'config', 'skills', 'xlsx', 'SKILL.md'), 'utf8')).toContain(
      'BUILTIN_XLSX_V2',
    );
    expect(
      fs.readFileSync(path.join(chatHome, '.gemini', 'antigravity', 'skills', 'xlsx', 'SKILL.md'), 'utf8'),
    ).toContain('CUSTOM_GLOBAL_XLSX');

    // 2. Real Linux bwrap verification (executes actual bubblewrap process when available on host)
    const cfg: AppConfig = {
      nodeEnv: 'test',
      host: '127.0.0.1',
      port: 0,
      dataRoot: tmpRoot,
      sessionSecret: 'test-secret',
      agyMode: 'cli',
      agyBin: process.execPath,
      mockAgentPath: '',
      builtinSkillsDir,
      docRuntimeDir: null,
      maxConcurrentAcp: 2,
      maxAcpPerUser: 1,
      idleWorkerMs: 60_000,
      allowPublicSignup: true,
      secureCookies: 'never',
      sandboxMode: 'bwrap',
      bwrapBin: 'bwrap',
      libreOfficeBin: null,
      artifactsCacheRoot: path.join(tmpRoot, 'cache'),
    };
    const bwrapProbe = probeBwrapSandbox(cfg, false);
    if (bwrapProbe.active) {
      const inspectScript = [
        'const fs = require("node:fs");',
        'const out = {',
        `  builtinXlsx: fs.readFileSync("${SANDBOX_HOME_MOUNT}/.gemini/config/skills/xlsx/SKILL.md", "utf8").trim(),`,
        `  customXlsx: fs.readFileSync("${SANDBOX_HOME_MOUNT}/.gemini/antigravity/skills/xlsx/SKILL.md", "utf8").trim(),`,
        `  projectVisible: fs.existsSync("${SANDBOX_HOME_MOUNT}/.gemini/skills/deploy/SKILL.md"),`,
        `  workspaceDeploy: fs.readFileSync("${SANDBOX_WORKSPACE_MOUNT}/.agents/skills/deploy/SKILL.md", "utf8").trim(),`,
        '  uiRules: {',
        ...expectedUiRules.map(({filename}) => `    ${JSON.stringify(filename)}: fs.readFileSync("${SANDBOX_HOME_MOUNT}/.gemini/config/rules/${filename}", "utf8"),`),
        '  },',
        '  builtinReadOnly: false,',
        '  customReadOnly: false,',
        '};',
        'try {',
        `  fs.writeFileSync("${SANDBOX_HOME_MOUNT}/.gemini/config/skills/xlsx/pwn.txt", "x");`,
        '} catch (e) {',
        '  out.builtinReadOnly = e && (e.code === "EROFS" || e.code === "EACCES");',
        '}',
        'try {',
        `  fs.writeFileSync("${SANDBOX_HOME_MOUNT}/.gemini/antigravity/skills/xlsx/runtime-created.txt", "x");`,
        '} catch (e) {',
        '  out.customReadOnly = e && (e.code === "EROFS" || e.code === "EACCES");',
        '}',
        'console.log(JSON.stringify(out));',
      ].join('\n');

      const spec = buildAgyCommandSpec({
        config: cfg,
        subcommandArgs: ['-e', inspectScript],
        profileDir,
        workspaceDir,
        enableSandboxBwrap: true,
      });

      const rawOut = execFileSync(spec.command, spec.args, {
        cwd: spec.cwd,
        env: spec.env,
        encoding: 'utf8',
      });
      const parsed = JSON.parse(rawOut.trim()) as {
        builtinXlsx: string;
        customXlsx: string;
        projectVisible: boolean;
        workspaceDeploy: string;
        uiRules: Record<string, string>;
        builtinReadOnly: boolean;
        customReadOnly: boolean;
      };
      expect(parsed.builtinXlsx).toContain('BUILTIN_XLSX_V2');
      expect(parsed.customXlsx).toContain('CUSTOM_GLOBAL_XLSX');
      expect(parsed.projectVisible).toBe(false);
      expect(parsed.workspaceDeploy).toContain('WORKSPACE_DEPLOY_ORIGINAL');
      expect(parsed.uiRules).toEqual(Object.fromEntries(expectedUiRules.map(({filename, markdown}) => [filename, markdown])));
      expect(parsed.builtinReadOnly).toBe(true);
      expect(parsed.customReadOnly).toBe(true);
    }

    // A stale legacy disable flag cannot hide the managed built-in or the global same-name skill.
    writeProfileDisabledBuiltins(profileDir, new Set(['xlsx']));
    const chatHomeDisabled = ensurePerChatHomeDir(profileDir, workspaceDir, builtinSkillsDir, sharedSkillsDir);
    expect(fs.readFileSync(path.join(chatHomeDisabled, '.gemini', 'config', 'skills', 'xlsx', 'SKILL.md'), 'utf8')).toContain('BUILTIN_XLSX_V2');
    expect(
      fs.readFileSync(path.join(chatHomeDisabled, '.gemini', 'antigravity', 'skills', 'xlsx', 'SKILL.md'), 'utf8'),
    ).toContain('CUSTOM_GLOBAL_XLSX');
  });

  it('passes built-in agy_artifact first alongside same-name external MCP and fails loudly when enabled built-in MCP cannot start', async () => {
    const srv = await createTestServer({ allowPrivateMcpUrls: true });
    cleanups.push(srv.cleanup);
    const { client: admin, userId: adminUserId } = await registerAndSeedAgy(
      srv,
      'mcpadmin',
      'user:mcpadmin@gmail.com',
    );
    await admin.connectWs();

    // Register an external MCP with the exact same name as built-in `agy_artifact`
    const extRes = await admin.request('POST', '/api/mcp/servers', {
      name: BUILTIN_ARTIFACT_MCP_NAME,
      scope: 'shared',
      transport: 'http',
      url: 'https://93.184.216.34/external-agy-artifact',
    });
    expect(extRes.status).toBe(201);

    const chatRes = await admin.request<{ chat: { id: string } }>('POST', '/api/chats', {
      title: 'MCP Same-Name Check',
    });
    expect(chatRes.status).toBe(201);
    const chatId = chatRes.data.chat.id;

    // Inspect ALL MCP servers actually passed to ACP session/new (including built-in agy_artifact)
    const sendRes = await admin.request<{ run: { id: string } }>('POST', `/api/chats/${chatId}/messages`, {
      text: '[MCP_INSPECT_ALL]',
    });
    expect(sendRes.status).toBe(202);
    await admin.waitForFrame(
      (f) => f.kind === 'event' && (f.event as { type?: string })?.type === 'run.finished',
      15_000,
      false,
    );
    const detail = await admin.request<{ messages: Array<{ role: string; contentText: string }> }>(
      'GET',
      `/api/chats/${chatId}`,
    );
    expect(detail.status).toBe(200);
    const assistantMessages = detail.data.messages.filter((m) => m.role === 'assistant');
    const msgContent = (assistantMessages[assistantMessages.length - 1]?.contentText ?? '').trim();
    const prefix = 'MCP_SERVERS_ALL:';
    const idx = msgContent.indexOf(prefix);
    expect(idx).toBeGreaterThanOrEqual(0);
    const mcpServers = JSON.parse(msgContent.slice(idx + prefix.length)) as Array<{ name: string; url?: string }>;

    // Built-in `agy_artifact` must be first (index 0) and external `agy_artifact` must NOT be dropped or renamed
    expect(mcpServers.length).toBeGreaterThanOrEqual(2);
    expect(mcpServers[0].name).toBe(BUILTIN_ARTIFACT_MCP_NAME);
    expect(mcpServers[0].url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    expect(
      mcpServers.some(
        (s) => s.name === BUILTIN_ARTIFACT_MCP_NAME && s.url === 'https://93.184.216.34/external-agy-artifact',
      ),
    ).toBe(true);

    // When enabled built-in MCP fails to start, ChatUI must fail instead of silently continuing with external MCPs
    const chat2Res = await admin.request<{ chat: { id: string } }>('POST', '/api/chats', {
      title: 'Builtin Startup Failure Chat',
    });
    expect(chat2Res.status).toBe(201);
    const chat2Id = chat2Res.data.chat.id;
    await srv.ctx.acp.stopChatWorkerIfIdle(adminUserId, chat2Id);

    vi.spyOn(srv.ctx.mcpService, 'bindBuiltinArtifactServer').mockRejectedValueOnce(
      new Error('EADDRINUSE: simulated loopback bind failure'),
    );

    const failRetry = await admin.request<{ error: string; message: string }>(
      'POST',
      `/api/chats/${chat2Id}/session/retry`,
      {},
    );
    expect(failRetry.status).toBe(503);
    expect(failRetry.data.error).toBe('BUILTIN_MCP_STARTUP_FAILED');
    expect(failRetry.data.message).toContain('同じチャットで再試行');
    expect(failRetry.data.message).not.toContain('simulated loopback bind failure');
  });

  it('preserves sessionId on restore failure, stops before sending on missing attachment, and never overwrites ACP commands with same-name local skills', async () => {
    const srv = await createTestServer();
    cleanups.push(srv.cleanup);
    const { client: alice, userId } = await registerAndSeedAgy(srv, 'alice', 'user:alice@gmail.com');
    await alice.connectWs();

    const chatRes = await alice.request<{
      chat: { id: string; workspaceDir: string };
      sessionOptions: { availableCommands?: Array<{ name: string; description: string; inputHint?: string | null }> };
    }>('POST', '/api/chats', { title: 'Request Preservation Chat' });
    expect(chatRes.status).toBe(201);
    const chatId = chatRes.data.chat.id;

    // Create a global custom skill with the exact same name as ACP's `/compact` command after session creation
    const skillRes = await alice.request('POST', '/api/skills', {
      scope: 'global',
      slug: 'compact',
      name: 'Local Compact Skill',
      description: 'LOCAL_SKILL_DESCRIPTION_SHOULD_NOT_OVERWRITE_ACP',
      instructions: 'Do local compact',
    });
    expect(skillRes.status).toBe(201);

    // 1. ACP command `/compact` must keep ACP's description & arguments, NOT overwritten by local Skill `compact`
    const chatDetail = await alice.request<{
      sessionOptions: { availableCommands?: Array<{ name: string; description: string; inputHint?: string | null }> };
    }>('GET', `/api/chats/${chatId}`);
    const compactCmd = (chatDetail.data.sessionOptions.availableCommands ?? []).find((c) => c.name === 'compact');
    expect(compactCmd).toBeDefined();
    expect(compactCmd!.description).toBe('会話履歴を圧縮してコンテキストを節約');

    // 2. Attachment preparation failure must stop BEFORE sending and create 0 messages
    const missingAttSend = await alice.request<{
      error: string;
      message: string;
      failedAttachments: Array<{ artifactId: string; filename: string | null; reason: string }>;
    }>('POST', `/api/chats/${chatId}/messages`, {
      text: 'Important draft text',
      attachmentIds: ['nonexistent-artifact-id'],
    });
    expect(missingAttSend.status).toBe(422);
    expect(missingAttSend.data.error).toBe('ATTACHMENT_PREPARE_FAILED');
    expect(missingAttSend.data.failedAttachments).toHaveLength(1);
    expect(missingAttSend.data.failedAttachments[0].artifactId).toBe('nonexistent-artifact-id');
    expect(srv.ctx.db.listMessages(userId, chatId)).toHaveLength(0);

    // 3. Session restore failure must NOT replace with new session, must preserve original acpSessionId, and create 0 messages
    await srv.ctx.acp.stopChatWorkerIfIdle(userId, chatId);
    srv.ctx.db.updateChat(userId, chatId, { acpSessionId: 'missing-session' });

    const sendRestoreFail = await alice.request<{ error: string; sessionId: string; message: string }>(
      'POST',
      `/api/chats/${chatId}/messages`,
      { text: 'Unsent message during restore failure' },
    );
    expect(sendRestoreFail.status).toBe(502);
    expect(sendRestoreFail.data.error).toBe('SESSION_RESTORE_FAILED');
    expect(sendRestoreFail.data.sessionId).toBe('missing-session');
    expect(srv.ctx.db.getChat(userId, chatId)?.acpSessionId).toBe('missing-session');
    expect(srv.ctx.db.listMessages(userId, chatId)).toHaveLength(0);

    // Retry still reports SESSION_RESTORE_FAILED and preserves original sessionId
    const retryRes = await alice.request<{ error: string; sessionId: string }>(
      'POST',
      `/api/chats/${chatId}/session/retry`,
      {},
    );
    expect(retryRes.status).toBe(502);
    expect(retryRes.data.error).toBe('SESSION_RESTORE_FAILED');
    expect(retryRes.data.sessionId).toBe('missing-session');
    expect(srv.ctx.db.getChat(userId, chatId)?.acpSessionId).toBe('missing-session');

    // Explicit reset switches to a new session
    const resetRes = await alice.request<{ sessionReset: boolean; chat: { acpSessionId: string | null } }>(
      'POST',
      `/api/chats/${chatId}/session/reset`,
      { expectedSessionId: 'missing-session' },
    );
    expect(resetRes.status).toBe(200);
    expect(resetRes.data.sessionReset).toBe(true);
    expect(resetRes.data.chat.acpSessionId).not.toBe('missing-session');
  });

  it('does not project or change same-slug legacy profile skills when a global skill of the same name exists', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-same-slug-custom-'));
    cleanups.push(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

    const profileDir = path.join(tmpRoot, 'profile');
    const workspaceDir = path.join(tmpRoot, 'workspace');
    const sharedSkillsDir = globalSkillRoot({ dataRoot: tmpRoot });
    const builtinSkillsDir = path.join(tmpRoot, 'builtins');
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.mkdirSync(builtinSkillsDir, { recursive: true });

    // Place distinct historical originals with the same slug in two private profile roots.
    const srcConfig = path.join(profileDir, '.gemini', 'config', 'skills', 'dual-skill');
    const srcAntigravity = path.join(profileDir, '.gemini', 'antigravity', 'skills', 'dual-skill');
    fs.mkdirSync(srcConfig, { recursive: true });
    fs.mkdirSync(srcAntigravity, { recursive: true });
    fs.writeFileSync(path.join(srcConfig, 'SKILL.md'), '---\nname: "Dual A"\n---\nORIGINAL_FROM_CONFIG\n', 'utf8');
    fs.writeFileSync(
      path.join(srcAntigravity, 'SKILL.md'),
      '---\nname: "Dual B"\n---\nORIGINAL_FROM_ANTIGRAVITY\n',
      'utf8',
    );

    const sharedOriginal = path.join(sharedSkillsDir, 'dual-skill');
    fs.mkdirSync(sharedOriginal, { recursive: true });
    fs.writeFileSync(path.join(sharedOriginal, 'SKILL.md'), '---\nname: "Shared skill"\n---\nSHARED_ORIGINAL\n');
    const chatHome = ensurePerChatHomeDir(profileDir, workspaceDir, builtinSkillsDir, sharedSkillsDir);
    const copy = path.join(chatHome, '.gemini', 'antigravity', 'skills', 'dual-skill', 'SKILL.md');
    expect(fs.readFileSync(copy, 'utf8')).toContain('SHARED_ORIGINAL');
    expect(fs.existsSync(path.join(chatHome, '.gemini', 'antigravity-cli', 'skills', 'dual-skill'))).toBe(false);
    expect(fs.readFileSync(path.join(srcConfig, 'SKILL.md'), 'utf8')).toContain('ORIGINAL_FROM_CONFIG');
    expect(fs.readFileSync(path.join(srcAntigravity, 'SKILL.md'), 'utf8')).toContain('ORIGINAL_FROM_ANTIGRAVITY');

    // Strict bwrap mounts only the authoritative global skill, read-only.
    const fakeBwrap = path.join(tmpRoot, 'fake-bwrap');
    const fakeAgy = path.join(tmpRoot, 'fake-agy');
    fs.writeFileSync(fakeBwrap, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    fs.writeFileSync(fakeAgy, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const cfg: AppConfig = {
      nodeEnv: 'test',
      host: '127.0.0.1',
      port: 0,
      dataRoot: tmpRoot,
      sessionSecret: 'test-secret',
      agyMode: 'cli',
      agyBin: fakeAgy,
      mockAgentPath: '',
      builtinSkillsDir,
      docRuntimeDir: null,
      maxConcurrentAcp: 2,
      maxAcpPerUser: 1,
      idleWorkerMs: 60_000,
      allowPublicSignup: true,
      secureCookies: 'never',
      sandboxMode: 'bwrap',
      bwrapBin: fakeBwrap,
      libreOfficeBin: null,
      artifactsCacheRoot: path.join(tmpRoot, 'cache'),
    };
    const spec = buildAgyCommandSpec({
      config: cfg,
      subcommandArgs: ['acp'],
      profileDir,
      workspaceDir,
      enableSandboxBwrap: true,
    });
    const argsStr = spec.args.join('\n');
    expect(argsStr).toContain(
      `--ro-bind\n${fs.realpathSync(sharedOriginal)}\n${SANDBOX_HOME_MOUNT}/.gemini/antigravity/skills/dual-skill`,
    );
    expect(argsStr).not.toContain(fs.realpathSync(srcConfig));
    expect(argsStr).not.toContain(fs.realpathSync(srcAntigravity));
  });

  it('[B01] refuses a chat without native HTTP MCP support until the runtime can supply all built-ins', async () => {
    const prevEnv = process.env.MOCK_ACP_DISABLE_HTTP_MCP;
    process.env.MOCK_ACP_DISABLE_HTTP_MCP = '1';
    cleanups.push(() => {
      if (prevEnv === undefined) delete process.env.MOCK_ACP_DISABLE_HTTP_MCP;
      else process.env.MOCK_ACP_DISABLE_HTTP_MCP = prevEnv;
    });

    const srv = await createTestServer({ allowPrivateMcpUrls: true });
    cleanups.push(() => srv.cleanup());
    const { client: alice, userId } = await registerAndSeedAgy(srv, 'no_http_mcp', 'user:no-http@gmail.com');

    const chatRes = await alice.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'No HTTP MCP' });
    const chatId = chatRes.data.chat.id;

    // Built-in MCP is enabled by default -> must fail explicitly with BUILTIN_MCP_STARTUP_FAILED (503)
    const retryEnabled = await alice.request<{ error: string; message: string }>(
      'POST',
      `/api/chats/${chatId}/session/retry`,
      {},
    );
    expect(retryEnabled.status).toBe(503);
    expect(retryEnabled.data.error).toBe('BUILTIN_MCP_STARTUP_FAILED');

    // An older client's off switch must not convert missing support into readiness.
    const cannotDisable = await alice.request('PUT', '/api/mcp/builtin-artifact', {
      scope: 'chat', id: chatId, enabled: false, disabledTools: null,
    });
    expect(cannotDisable.status).toBeGreaterThanOrEqual(400);
    const failedAgain = await alice.request('POST', `/api/chats/${chatId}/session/retry`, {});
    expect(failedAgain.status).toBe(503);
    delete process.env.MOCK_ACP_DISABLE_HTTP_MCP;
    const retryDisabled = await alice.request<{ chat: { acpSessionId: string | null } }>(
      'POST',
      `/api/chats/${chatId}/session/retry`,
      {},
    );
    expect(retryDisabled.status).toBe(200);
    expect(retryDisabled.data.chat.acpSessionId).toBeTruthy();
  });

  it('[B01] reports missing packaged skills at creation and reload, and admits the same chat after repair', async () => {
    const skills = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-expected-skills-'));
    cleanups.push(() => fs.rmSync(skills, { recursive: true, force: true }));
    const docx = path.join(skills, 'docx');
    fs.mkdirSync(docx);
    fs.writeFileSync(path.join(docx, 'SKILL.md'), '---\nname: docx\ndescription: Document editing\n---\n');
    const resource = path.join(docx, 'reference.md');
    fs.writeFileSync(resource, 'Known packed resource');
    fs.writeFileSync(path.join(skills, '.builtin-skills-manifest.json'), JSON.stringify({
      skills: { docx: { sha256: computeSkillDirectoryDigest(docx) } },
    }));
    const srv = await createTestServer({ builtinSkillsDir: skills });
    cleanups.push(() => srv.cleanup());
    const { client: alice } = await registerAndSeedAgy(srv, 'builtin_skills', 'user:builtin-skills@gmail.com');
    fs.unlinkSync(resource);
    type Startup = { chat: { id: string; acpSessionId: string | null }; builtinReadinessError: { code: string; message: string } | undefined };
    const created = await alice.request<Startup>('POST', '/api/chats', { title: 'Packaged skills' });
    expect(created.status).toBe(503);
    expect(created.data.chat.acpSessionId).toBeNull();
    expect(created.data.builtinReadinessError).toMatchObject({ code: 'BUILTIN_SKILLS_UNAVAILABLE', message: expect.stringContaining('再試行') });
    const chatPath = `/api/chats/${created.data.chat.id}`;
    const opened = await alice.request<Startup>('GET', chatPath);
    expect(opened.data.builtinReadinessError?.code).toBe('BUILTIN_SKILLS_UNAVAILABLE');
    fs.writeFileSync(resource, 'Known packed resource');
    const repaired = await alice.request<Startup>('POST', `${chatPath}/session/retry`, {});
    expect(repaired.status).toBe(200);
    expect(repaired.data.chat).toMatchObject({ id: created.data.chat.id, acpSessionId: expect.any(String) });
    expect(repaired.data.builtinReadinessError).toBeUndefined();
  });

  it('[B01] does not launch with an invisible rule or overwrite neighboring rules; retry restores the same native session', async () => {
    const srv = await createTestServer();
    cleanups.push(() => srv.cleanup());
    const { client: alice, userId } = await registerAndSeedAgy(srv, 'builtin_rules', 'user:builtin-rules@gmail.com');
    const created = await alice.request<{ chat: { id: string; acpSessionId: string; workspaceDir: string } }>('POST', '/api/chats', {});
    const { id, acpSessionId } = created.data.chat;
    expect(acpSessionId).toBeTruthy();
    await srv.ctx.acp.stopChatWorkerIfIdle(userId, id);
    const profile = srv.ctx.db.getAgyProfile(userId)!;
    const root = path.join(profile.profileDir, '.chat-homes', id, '.gemini', 'config', 'rules');
    const original = fs.readlinkSync(root);
    fs.unlinkSync(root);
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(root, 'custom.md'), '# User rule');
    const failed = await alice.request<{ error: string; message: string }>('POST', `/api/chats/${id}/session/retry`, {});
    expect(failed.status).toBe(503);
    expect(failed.data).toMatchObject({ error: 'BUILTIN_RULES_UNAVAILABLE', message: expect.stringContaining('再試行') });
    expect(srv.ctx.db.getChat(userId, id)?.acpSessionId).toBe(acpSessionId);
    expect(fs.readFileSync(path.join(root, 'custom.md'), 'utf8')).toBe('# User rule');
    fs.renameSync(root, root + '.retained');
    fs.symlinkSync(original, root);
    const recovered = await alice.request<{ chat: { acpSessionId: string } }>('POST', `/api/chats/${id}/session/retry`, {});
    expect(recovered.status).toBe(200);
    expect(recovered.data.chat.acpSessionId).toBe(acpSessionId);
  });

  it('[B01] returns unsent input when the queued first turn cannot assemble the built-in MCP', async () => {
    const srv = await createTestServer();
    cleanups.push(() => srv.cleanup());
    const { client: alice, userId } = await registerAndSeedAgy(srv, 'builtin_send', 'user:builtin-send@gmail.com');
    await alice.connectWs();
    const binding = vi.spyOn(srv.ctx.mcpService, 'bindBuiltinArtifactServer')
      .mockRejectedValue(new Error('Internal MCP bind detail'));
    const created = await alice.request<{ chat: { id: string; acpSessionId: string | null }; builtinReadinessError: { code: string } }>(
      'POST', '/api/chats', {},
    );
    expect(created.data.builtinReadinessError.code).toBe('BUILTIN_MCP_STARTUP_FAILED');
    const chatId = created.data.chat.id;
    const content = 'Preserve this unsubmitted user request';
    const queued = await alice.request<{ run: { id: string } }>('POST', `/api/chats/${chatId}/messages`, { text: content });
    expect(queued.status).toBe(202);
    const finished = await alice.waitForFrame((frame) => {
      const evt = frame.event as { type?: string; runId?: string } | undefined;
      return frame.kind === 'event' && evt?.type === 'run.finished' && evt.runId === queued.data.run.id;
    }, 15_000, false);
    expect(finished.event).toMatchObject({
      payload: {
        errorCode: 'BUILTIN_MCP_STARTUP_FAILED',
        run: { status: 'error', errorMessage: expect.stringContaining('再試行') },
        unsentInput: { text: content, attachments: [] },
      },
    });
    expect(JSON.stringify(finished.event)).not.toContain('Internal MCP bind detail');
    expect(srv.ctx.db.listMessages(userId, chatId).find((m) => m.role === 'user')).toMatchObject({
      status: 'error', contentText: content,
    });
    expect(srv.ctx.db.getChat(userId, chatId)?.acpSessionId).toBeNull();
    binding.mockRestore();
    const retried = await alice.request('POST', `/api/chats/${chatId}/session/retry`, {});
    expect(retried.status).toBe(200);
  });

  it('[B01] a second tab can read native approval while changed external MCP settings wait for idle', async () => {
    const srv = await createTestServer();
    cleanups.push(() => srv.cleanup());
    const { client: alice, userId } = await registerAndSeedAgy(srv, 'builtin_hot', 'user:builtin-hot@gmail.com');
    const other = new TestApiClient(srv.baseUrl);
    await alice.connectWs();
    expect((await other.request('POST', '/api/auth/login', { username: 'builtin_hot', password: 'password123' })).status).toBe(200);
    const result = await alice.request<{ chat: { id: string; acpSessionId: string } }>('POST', '/api/chats', {});
    const { id, acpSessionId } = result.data.chat;
    const url = `/api/chats/${id}`;
    const queued = await alice.request<{ run: { id: string } }>('POST', `${url}/messages`, { text: 'Keep native approval [PERMISSION]' });
    const waitEvent = (type: string) => alice.waitForFrame((frame) =>
      frame.kind === 'event' && frame.event?.type === type && frame.event?.runId === queued.data.run.id);
    await waitEvent('permission.requested');
    let initialReload: Awaited<ReturnType<typeof other.request<{ pendingPermissions: Array<{ id: string }> }>>> | undefined;
    let pendingReload: Promise<unknown> | undefined;
    try {
      const registered = await alice.request('POST', '/api/mcp/servers', {
        scope: 'shared', name: 'external_pending', transport: 'stdio', command: 'node', args: [],
      });
      expect(registered.status).toBe(201);
      pendingReload = other.request<{ pendingPermissions: Array<{ id: string }> }>('GET', url).then((res) => { initialReload = res; });
      // The UI must be able to obtain approval controls before the native run ends.
      await vi.waitFor(() => expect(initialReload?.data.pendingPermissions).toHaveLength(1));
      expect(srv.ctx.db.getChat(userId, id)?.acpSessionId).toBe(acpSessionId);
    } finally {
      await alice.request('POST', `${url}/runs/${queued.data.run.id}/cancel`, {});
      await waitEvent('run.finished');
      await pendingReload;
    }
    const ready = await other.request<{ chat: { acpSessionId: string }; builtinReadinessError?: unknown }>(
      'POST', `${url}/session/retry`, {},
    );
    expect(ready.status).toBe(200);
    expect(ready.data.chat.acpSessionId).toBe(acpSessionId);
    expect(ready.data.builtinReadinessError).toBeUndefined();
  });

  it('[B01] rechecks the registration generation immediately before sending to native ACP', async () => {
    const srv = await createTestServer();
    cleanups.push(() => srv.cleanup());
    const { client: alice, userId } = await registerAndSeedAgy(srv, 'dispatch_generation');
    await alice.connectWs();
    const { data: { chat } } = await alice.request<{ chat: { id: string; workspaceDir: string; acpSessionId: string } }>(
      'POST', '/api/chats', {},
    );
    const url = `/api/chats/${chat.id}`;
    const first = await alice.request<{ run: { id: string } }>('POST', `${url}/messages`, {
      text: 'Keep earlier native child active [MULTI_TURN_BG] [GATED_CHILD]',
    });
    const finished = (runId: string) => alice.waitForFrame((frame) => frame.kind === 'event' &&
      frame.event?.type === 'run.finished' && frame.event?.runId === runId);
    await finished(first.data.run.id);
    expect(srv.ctx.acp.hasChatWorkerActivity(userId, chat.id)).toBe(true);

    const selected = Promise.withResolvers<void>();
    const dispatch = Promise.withResolvers<void>();
    const manager = srv.ctx.acp as unknown as {
      getOrStartWorker(user: string, id: string, signal?: AbortSignal): Promise<unknown>;
    };
    const getWorker = manager.getOrStartWorker.bind(manager);
    vi.spyOn(manager, 'getOrStartWorker').mockImplementationOnce(async (...args) => {
      const worker = await getWorker(...args);
      selected.resolve();
      await dispatch.promise;
      return worker;
    });

    try {
      const second = await alice.request<{ run: { id: string } }>('POST', `${url}/messages`, {
        text: 'Inspect actual delivered registrations [MCP_INSPECT_ALL]',
      });
      expect(second.status).toBe(202);
      await selected.promise;
      const added = await alice.request('POST', '/api/mcp/servers', {
        scope: 'shared', name: 'external_current', transport: 'stdio', command: 'node', args: [],
      });
      expect(added.status).toBe(201);
      expect(srv.ctx.acp.hasChatWorkerActivity(userId, chat.id)).toBe(true);
      dispatch.resolve();
      fs.writeFileSync(path.join(chat.workspaceDir, '.acceptance-child-release'), '');
      const completion = (await finished(second.data.run.id)).event!.payload as { message: { contentText: string } };
      const inventory = JSON.parse(completion.message.contentText.split('MCP_SERVERS_ALL:')[1]) as Array<{ name: string }>;
      expect(inventory.map((entry) => entry.name)).toEqual(['agy_artifact', 'external_current']);
      expect(srv.ctx.db.getChat(userId, chat.id)?.acpSessionId).toBe(chat.acpSessionId);
    } finally {
      dispatch.resolve();
      fs.writeFileSync(path.join(chat.workspaceDir, '.acceptance-child-release'), '');
      alice.closeWs();
    }
  });

  it('does not evict valid HTML draft preview tokens on GET when preview cache is at exact capacity (64)', async () => {
    const srv = await createTestServer();
    cleanups.push(() => srv.cleanup());

    // Create 8 users x 8 HTML artifacts = 64 valid draft preview entries (exact global cap)
    const tokens: Array<{ client: Awaited<ReturnType<typeof registerAndSeedAgy>>['client']; artifactId: string; token: string }> = [];
    for (let u = 0; u < 8; u++) {
      const { client, userId } = await registerAndSeedAgy(srv, `prev_u${u}`, `user:prev${u}@gmail.com`);
      const chatRes = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: `Prev ${u}` });
      const chatId = chatRes.data.chat.id;
      const chat = srv.ctx.db.getChat(userId, chatId)!;
      for (let i = 0; i < 8; i++) {
        const rel = `page-${i}.html`;
        const html = `<html><body>u${u}-i${i}</body></html>`;
        fs.writeFileSync(path.join(chat.workspaceDir, rel), html, 'utf8');
        const art = srv.ctx.db.upsertArtifact({
          id: `art-prev-${u}-${i}`,
          chatId,
          userId,
          messageId: null,
          runId: null,
          relPath: rel,
          filename: rel,
          mimeType: 'text/html',
          sizeBytes: Buffer.byteLength(html),
          previewKind: 'html',
          source: 'generated',
          sha256: `sha-${u}-${i}`,
          diffPatch: null,
        });
        const postRes = await client.request<{ previewToken: string }>(
          'POST',
          `/api/files/${art.id}/sandbox-preview`,
          { html },
        );
        expect(postRes.status).toBe(200);
        tokens.push({ client, artifactId: art.id, token: postRes.data.previewToken });
      }
    }
    expect(tokens).toHaveLength(64);

    // GET on the oldest token (index 0) and newest token (index 63) must both succeed without evicting anything
    const oldest = tokens[0];
    const newest = tokens[63];
    const getOldest = await oldest.client.request<string>(
      'GET',
      `/api/files/${oldest.artifactId}/sandbox?draftToken=${encodeURIComponent(oldest.token)}`,
    );
    expect(getOldest.status).toBe(200);
    expect(String(getOldest.data)).toContain('u0-i0');

    const getSecond = await tokens[1].client.request<string>(
      'GET',
      `/api/files/${tokens[1].artifactId}/sandbox?draftToken=${encodeURIComponent(tokens[1].token)}`,
    );
    expect(getSecond.status).toBe(200);

    const getNewest = await newest.client.request<string>(
      'GET',
      `/api/files/${newest.artifactId}/sandbox?draftToken=${encodeURIComponent(newest.token)}`,
    );
    expect(getNewest.status).toBe(200);
    expect(String(getNewest.data)).toContain('u7-i7');
  });

  it('[B01] guards session reset against stale session IDs and retains the old ID on failed replacement', async () => {
    const srv = await createTestServer({ allowPrivateMcpUrls: true });
    cleanups.push(() => srv.cleanup());
    const { client: alice, userId } = await registerAndSeedAgy(srv, 'reset_guard', 'user:reset-guard@gmail.com');

    const chatRes = await alice.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Reset Guard' });
    const chatId = chatRes.data.chat.id;

    // Start a live session
    const initRes = await alice.request<{ chat: { acpSessionId: string | null } }>(
      'POST',
      `/api/chats/${chatId}/session/retry`,
      {},
    );
    expect(initRes.status).toBe(200);
    const liveSessionId = initRes.data.chat.acpSessionId!;
    expect(liveSessionId).toBeTruthy();

    // 0. Missing / null / empty expectedSessionId -> 400 INVALID_INPUT without touching live session
    for (const badBody of [{}, { expectedSessionId: null }, { expectedSessionId: '   ' }]) {
      const badRes = await alice.request<{ error: string }>(
        'POST',
        `/api/chats/${chatId}/session/reset`,
        badBody,
      );
      expect(badRes.status).toBe(400);
      expect(badRes.data.error).toBe('INVALID_INPUT');
      expect(srv.ctx.db.getChat(userId, chatId)?.acpSessionId).toBe(liveSessionId);
      expect(srv.ctx.acp.hasLiveWorker(userId, chatId)).toBe(true);
    }

    // 1. Stale expectedSessionId (different from current) -> 409 conflict, live session untouched
    const staleIdRes = await alice.request<{ error: string; reason: string; sessionReset: boolean }>(
      'POST',
      `/api/chats/${chatId}/session/reset`,
      { expectedSessionId: 'stale-old-session-id' },
    );
    expect(staleIdRes.status).toBe(409);
    expect(staleIdRes.data.error).toBe('SESSION_RESET_CONFLICT');
    expect(staleIdRes.data.reason).toBe('session_changed');
    expect(staleIdRes.data.sessionReset).toBe(false);
    expect(srv.ctx.db.getChat(userId, chatId)?.acpSessionId).toBe(liveSessionId);
    expect(srv.ctx.acp.hasLiveWorker(userId, chatId)).toBe(true);

    // 2. Same expectedSessionId while another tab already restored a live worker -> 409 session_restored
    const alreadyRestoredRes = await alice.request<{ error: string; reason: string; sessionReset: boolean }>(
      'POST',
      `/api/chats/${chatId}/session/reset`,
      { expectedSessionId: liveSessionId },
    );
    expect(alreadyRestoredRes.status).toBe(409);
    expect(alreadyRestoredRes.data.error).toBe('SESSION_RESET_CONFLICT');
    expect(alreadyRestoredRes.data.reason).toBe('session_restored');
    expect(srv.ctx.acp.hasLiveWorker(userId, chatId)).toBe(true);

    // 2b. Expired/missing AGY auth -> 403 AGY_AUTH_REQUIRED BEFORE mutating acpSessionId
    await srv.ctx.acp.stopChatWorkerIfIdle(userId, chatId);
    srv.ctx.db.updateAgyProfile(userId, { authStatus: 'unauthenticated' });
    const unauthReset = await alice.request<{ error: string }>(
      'POST',
      `/api/chats/${chatId}/session/reset`,
      { expectedSessionId: liveSessionId },
    );
    expect(unauthReset.status).toBe(403);
    expect(unauthReset.data.error).toBe('AGY_AUTH_REQUIRED');
    expect(srv.ctx.db.getChat(userId, chatId)?.acpSessionId).toBe(liveSessionId);
    srv.ctx.db.updateAgyProfile(userId, { authStatus: 'authenticated' });

    // 3. A failed replacement must leave the previous native session selectable.
    vi.spyOn(srv.ctx.mcpService, 'bindBuiltinArtifactServer').mockRejectedValueOnce(new Error('EADDRINUSE'));
    const failStartupRes = await alice.request<{
      error: string;
      sessionReset: boolean;
      chat: { acpSessionId: string | null };
    }>('POST', `/api/chats/${chatId}/session/reset`, { expectedSessionId: liveSessionId });
    expect(failStartupRes.status).toBe(503);
    expect(failStartupRes.data.error).toBe('BUILTIN_MCP_STARTUP_FAILED');
    expect(failStartupRes.data.sessionReset).toBe(false);
    expect(failStartupRes.data.chat.acpSessionId).toBe(liveSessionId);
    const recovered = await alice.request<{ chat: { acpSessionId: string } }>(
      'POST', `/api/chats/${chatId}/session/retry`, {},
    );
    expect(recovered.status).toBe(200);
    expect(recovered.data.chat.acpSessionId).toBe(liveSessionId);
  });

  it('preserves distinct-case ACP commands (e.g. Foo vs foo) by exact name without collapsing them', async () => {
    const srv = await createTestServer();
    cleanups.push(() => srv.cleanup());
    const { userId } = await registerAndSeedAgy(srv, 'case_cmds', 'user:case-cmds@gmail.com');

    const acpAny = srv.ctx.acp as unknown as {
      mergeAvailableCommands: (
        u: string,
        cmds: Array<{ name: string; description: string; inputHint: string | null; source?: 'acp' | 'skill' }>,
        ctx: { projectId?: string | null; chatId?: string | null }
      ) => Array<{ name: string; description: string; inputHint: string | null; source?: 'acp' | 'skill' }>;
    };
    const merged = acpAny.mergeAvailableCommands(
      userId,
      [
        { name: 'Foo', description: 'Upper Foo command', inputHint: 'upper-arg', source: 'acp' },
        { name: 'foo', description: 'Lower foo command', inputHint: 'lower-arg', source: 'acp' },
      ],
      {},
    );
    expect(merged.map((c) => c.name)).toContain('Foo');
    expect(merged.map((c) => c.name)).toContain('foo');
    expect(merged.find((c) => c.name === 'Foo')?.description).toBe('Upper Foo command');
    expect(merged.find((c) => c.name === 'foo')?.description).toBe('Lower foo command');
  });

  it('returns deduplicated 200 for resent clientMessageId even after the original attachment is deleted', async () => {
    const srv = await createTestServer();
    cleanups.push(() => srv.cleanup());
    const { client: alice, userId } = await registerAndSeedAgy(srv, 'dedup_att', 'user:dedup-att@gmail.com');

    const chatRes = await alice.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Dedup Attachment' });
    const chatId = chatRes.data.chat.id;
    const chat = srv.ctx.db.getChat(userId, chatId)!;

    const rel = 'uploads/note.txt';
    fs.mkdirSync(path.join(chat.workspaceDir, 'uploads'), { recursive: true });
    fs.writeFileSync(path.join(chat.workspaceDir, rel), 'hello attachment', 'utf8');
    const art = srv.ctx.db.upsertArtifact({
      id: 'art-dedup-note-1',
      chatId,
      userId,
      messageId: null,
      runId: null,
      relPath: rel,
      filename: 'note.txt',
      mimeType: 'text/plain',
      sizeBytes: 16,
      previewKind: 'text',
      source: 'upload',
      sha256: 'sha-dedup-note',
      diffPatch: null,
    });

    const clientMessageId = 'dedup-msg-with-deleted-attachment';
    const firstSend = await alice.request<{ deduplicated: boolean; userMessage: { id: string } }>(
      'POST',
      `/api/chats/${chatId}/messages`,
      { text: 'Check this file', attachmentIds: [art.id], clientMessageId },
    );
    expect(firstSend.status).toBe(202);
    expect(firstSend.data.deduplicated).toBe(false);

    // Delete the attachment from disk after the message was already accepted
    fs.rmSync(path.join(chat.workspaceDir, rel), { force: true });

    // Re-sending the exact same clientMessageId must return 200 deduplicated (NOT 422)
    const resend = await alice.request<{ deduplicated: boolean; userMessage: { id: string } }>(
      'POST',
      `/api/chats/${chatId}/messages`,
      { text: 'Check this file', attachmentIds: [art.id], clientMessageId },
    );
    expect(resend.status).toBe(200);
    expect(resend.data.deduplicated).toBe(true);
    expect(resend.data.userMessage.id).toBe(firstSend.data.userMessage.id);
  });

  it('reads data.error in workspaceApi.render so SANDBOX_REQUIRED/UNSUPPORTED_CROSS_FS_STORAGE fail on 1st attempt while transient 503 retries', async () => {
    const { workspaceApi } = await import('../../web/src/api/workspace.js');
    const artifact = {
      id: 'art-render-1',
      chatId: 'chat-1',
      userId: 'user-1',
      relPath: 'doc.pdf',
      filename: 'doc.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 100,
      previewKind: 'pdf' as const,
      source: 'generated' as const,
      revision: 1,
      sha256: 'abc',
      createdAt: 1,
      updatedAt: 1,
    };

    // 1. SANDBOX_REQUIRED -> 1 fetch call, preserves original error code
    const sandboxFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: 'SANDBOX_REQUIRED', message: 'Sandbox required' }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', sandboxFetch);
    await expect(workspaceApi.render(artifact, { page: 1 })).rejects.toMatchObject({
      status: 503,
      code: 'SANDBOX_REQUIRED',
    });
    expect(sandboxFetch).toHaveBeenCalledTimes(1);

    // 2. UNSUPPORTED_CROSS_FS_STORAGE -> 1 fetch call, preserves original error code
    const crossFsFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: 'UNSUPPORTED_CROSS_FS_STORAGE', message: 'Cross FS' }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', crossFsFetch);
    await expect(workspaceApi.render(artifact, { page: 1 })).rejects.toMatchObject({
      status: 503,
      code: 'UNSUPPORTED_CROSS_FS_STORAGE',
    });
    expect(crossFsFetch).toHaveBeenCalledTimes(1);

    // 3. Transient 503 (PREVIEW_BUSY) -> retries and succeeds on 2nd attempt
    const retryFetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'PREVIEW_BUSY' }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array([137, 80, 78, 71]), {
          status: 200,
          headers: {
            'content-type': 'image/png',
            'X-Artifact-Revision': '1',
            'X-Artifact-Sha256': 'abc',
          },
        }),
      );
    vi.stubGlobal('fetch', retryFetch);
    const blob = await workspaceApi.render(artifact, { page: 1 });
    expect(blob.size).toBe(4);
    expect(retryFetch).toHaveBeenCalledTimes(2);
    vi.unstubAllGlobals();
  });
});
