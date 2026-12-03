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
import { buildBuiltinUiRulesMarkdown, BUILTIN_UI_RULE_FILENAME } from '../src/rich/builtin-ui-rules.js';
import { writeProfileDisabledBuiltins } from '../src/skills/builtin-skills.js';
import { createTestServer, registerAndSeedAgy } from './helpers/test-harness.js';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

describe('Transparent Delivery & User Request Preservation', () => {
  it('exposes built-in, custom global, project, and workspace same-name skills plus updated rules inside real bwrap and per-chat HOME', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-transparent-bwrap-'));
    cleanups.push(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

    const expectedUiRule = buildBuiltinUiRulesMarkdown();
    const profileDir = path.join(tmpRoot, 'profile');
    const workspaceDir = path.join(tmpRoot, 'workspaces', 'chat-1');
    const builtinSkillsDir = path.join(tmpRoot, 'builtin-skills');
    const projectSkillsDir = path.join(tmpRoot, 'projects', 'p1', 'skills');

    // Seed built-in skill `xlsx` v1
    fs.mkdirSync(path.join(builtinSkillsDir, 'xlsx'), { recursive: true });
    fs.writeFileSync(
      path.join(builtinSkillsDir, 'xlsx', 'SKILL.md'),
      '---\nname: "XLSX Builtin"\ndescription: "Builtin xlsx v1"\n---\nBUILTIN_XLSX_V1\n',
      'utf8',
    );

    // Seed same-name custom global skill `xlsx`
    fs.mkdirSync(path.join(profileDir, '.gemini', 'config', 'skills', 'xlsx'), { recursive: true });
    fs.writeFileSync(
      path.join(profileDir, '.gemini', 'config', 'skills', 'xlsx', 'SKILL.md'),
      '---\nname: "XLSX Custom"\ndescription: "Custom global xlsx"\n---\nCUSTOM_GLOBAL_XLSX\n',
      'utf8',
    );

    // Seed outdated UI rule on existing profile
    fs.mkdirSync(path.join(profileDir, '.gemini', 'config', 'rules'), { recursive: true });
    fs.writeFileSync(
      path.join(profileDir, '.gemini', 'config', 'rules', BUILTIN_UI_RULE_FILENAME),
      '# OUTDATED RULE\n',
      'utf8',
    );

    // Seed same-name project skill `deploy` and workspace skill `deploy`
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

    // 1. Per-chat HOME exposes all four skills in their separate native discovery roots without overwriting any original
    const chatHome = ensurePerChatHomeDir(profileDir, workspaceDir, builtinSkillsDir, projectSkillsDir);
    expect(fs.readFileSync(path.join(chatHome, '.gemini', 'config', 'skills', 'xlsx', 'SKILL.md'), 'utf8')).toContain(
      'BUILTIN_XLSX_V1',
    );
    expect(
      fs.readFileSync(path.join(chatHome, '.gemini', 'antigravity', 'skills', 'xlsx', 'SKILL.md'), 'utf8'),
    ).toContain('CUSTOM_GLOBAL_XLSX');
    expect(fs.readFileSync(path.join(chatHome, '.gemini', 'skills', 'deploy', 'SKILL.md'), 'utf8')).toContain(
      'PROJECT_DEPLOY_ORIGINAL',
    );
    expect(fs.readFileSync(path.join(workspaceDir, '.agents', 'skills', 'deploy', 'SKILL.md'), 'utf8')).toContain(
      'WORKSPACE_DEPLOY_ORIGINAL',
    );
    expect(
      fs.readFileSync(path.join(chatHome, '.gemini', 'config', 'rules', BUILTIN_UI_RULE_FILENAME), 'utf8'),
    ).toBe(expectedUiRule);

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
        `  projectDeploy: fs.readFileSync("${SANDBOX_HOME_MOUNT}/.gemini/skills/deploy/SKILL.md", "utf8").trim(),`,
        `  workspaceDeploy: fs.readFileSync("${SANDBOX_WORKSPACE_MOUNT}/.agents/skills/deploy/SKILL.md", "utf8").trim(),`,
        `  uiRuleLen: fs.readFileSync("${SANDBOX_HOME_MOUNT}/.gemini/config/rules/${BUILTIN_UI_RULE_FILENAME}", "utf8").length,`,
        '  builtinReadOnly: false,',
        '};',
        'try {',
        `  fs.writeFileSync("${SANDBOX_HOME_MOUNT}/.gemini/config/skills/xlsx/pwn.txt", "x");`,
        '} catch (e) {',
        '  out.builtinReadOnly = e && (e.code === "EROFS" || e.code === "EACCES");',
        '}',
        'console.log(JSON.stringify(out));',
      ].join('\n');

      const spec = buildAgyCommandSpec({
        config: cfg,
        subcommandArgs: ['-e', inspectScript],
        profileDir,
        workspaceDir,
        projectSkillsDir,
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
        projectDeploy: string;
        workspaceDeploy: string;
        uiRuleLen: number;
        builtinReadOnly: boolean;
      };
      expect(parsed.builtinXlsx).toContain('BUILTIN_XLSX_V2');
      expect(parsed.customXlsx).toContain('CUSTOM_GLOBAL_XLSX');
      expect(parsed.projectDeploy).toContain('PROJECT_DEPLOY_ORIGINAL');
      expect(parsed.workspaceDeploy).toContain('WORKSPACE_DEPLOY_ORIGINAL');
      expect(parsed.uiRuleLen).toBe(expectedUiRule.length);
      expect(parsed.builtinReadOnly).toBe(true);
    }

    // 3. Explicit user disablement hides built-in `xlsx` while keeping custom `xlsx` visible
    writeProfileDisabledBuiltins(profileDir, new Set(['xlsx']));
    const chatHomeDisabled = ensurePerChatHomeDir(profileDir, workspaceDir, builtinSkillsDir, projectSkillsDir);
    expect(fs.existsSync(path.join(chatHomeDisabled, '.gemini', 'config', 'skills', 'xlsx'))).toBe(false);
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
      scope: 'profile',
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
    expect(failRetry.data.message).toContain('simulated loopback bind failure');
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

    // Create a local global skill with the exact same name as ACP's `/compact` command after session creation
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
    const resetRes = await alice.request<{ chat: { acpSessionId: string | null } }>(
      'POST',
      `/api/chats/${chatId}/session/reset`,
      {},
    );
    expect(resetRes.status).toBe(200);
    expect(resetRes.data.chat.acpSessionId).not.toBe('missing-session');
  });
});
