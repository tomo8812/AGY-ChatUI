/**
 * ACP-compliant mock agent powered strictly by official @agentclientprotocol/sdk (`agent()`).
 * Used ONLY when `AGY_MODE=mock` for integration tests & offline UI verification.
 * Simulates unmodified `agy`:
 *   - `--login`: outputs unbroken Google OAuth URL in terminal and reads pasted code from stdin
 *   - `auth logout`: clears its own internal `$HOME/.mock-agy-auth.json`
 *   - `-p /usage --output-format json`: emits per-profile JSON usage info
 *   - `acp`: runs stdio JSON-RPC ACP agent enforcing auth via `-32000`, configOptions, streaming chunks,
 *            tool calls, `session/request_permission`, `session/cancel`, and file creation inside `cwd`.
 */

import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { mockArtifactBytes } from './mock-artifact-fixtures.js';
import {
  OPENUI_ACP_STREAM_CHUNKS, OPENUI_ACP_STREAM_GATES, OPENUI_ACP_STREAM_PROMPT,
  OPENUI_HEAVY_STREAM_CHUNKS, OPENUI_HEAVY_STREAM_GATES, OPENUI_HEAVY_STREAM_PROMPT,
} from './fixtures/openui-acp-stream.js';
import readline from 'node:readline';
import { Readable, Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import {
  agent,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
  RequestError,
  type AgentContext,
  type ContentBlock,
  type SessionConfigOption,
} from '@agentclientprotocol/sdk';

const args = process.argv.slice(2);
const homeDir = process.env.HOME || process.cwd();
const authMarkerFile = path.join(homeDir, '.mock-agy-auth.json');

// Test-only native session data used when a new mock process restores a session.
const mockSessionPromptDir = path.join(homeDir, '.mock-agy-session-prompts');
function restoreMockNativePrompt(sessionId: string): string | null {
  if (!/^mock-sess-\d+-\d+$/.test(sessionId)) return null;
  try {
    return fs.readFileSync(path.join(mockSessionPromptDir, sessionId), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    return null;
  }
}

function readMockAuth(): { authenticated: boolean; label: string; method: string } | null {
  if (process.env.GEMINI_API_KEY) {
    return { authenticated: true, label: 'api-key-user', method: 'gemini-api-key' };
  }
  if (!fs.existsSync(authMarkerFile)) {
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(authMarkerFile, 'utf8'));
  } catch {
    return null;
  }
}

async function runCliLogin(): Promise<number> {
  const stateToken = Buffer.from(homeDir).toString('base64url').slice(0, 12);
  process.stdout.write(
    `\nPlease visit the following URL to authorize Antigravity:\n` +
      `https://accounts.google.com/o/oauth2/v2/auth?client_id=antigravity-cli-mock&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code&scope=openid+email&state=${stateToken}\n\n` +
      `Enter the authorization code: `
  );

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const code = await new Promise<string>((resolve) => {
    rl.once('line', (line) => {
      rl.close();
      resolve(line.trim());
    });
  });

  if (!code || code.toLowerCase() === 'invalid') {
    process.stderr.write('\nAuthorization failed: invalid code.\n');
    return 1;
  }

  fs.mkdirSync(homeDir, { recursive: true });
  const label = code.startsWith('user:') ? code.slice(5) : `mock-account-${stateToken}`;
  fs.writeFileSync(
    authMarkerFile,
    JSON.stringify({ authenticated: true, label, method: 'oauth-personal', codeSuffix: code.slice(-4) }),
    'utf8'
  );
  process.stdout.write(`\nSuccessfully authenticated as ${label}.\n`);
  return 0;
}

function runCliLogout(): number {
  if (fs.existsSync(authMarkerFile)) {
    fs.unlinkSync(authMarkerFile);
  }
  process.stdout.write('Logged out of Antigravity CLI.\n');
  return 0;
}

function runCliUsage(): number {
  const auth = readMockAuth();
  if (!auth) {
    process.stderr.write('Authentication required.\n');
    return 1;
  }
  // agy normalizes the user's settings on headless startup.
  const settingsFile = path.join(homeDir, '.gemini', 'antigravity-cli', 'settings.json');
  if (fs.existsSync(settingsFile)) {
    const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    if (settings.agentMode === 'auto') {
      delete settings.agentMode;
      const temporary = `${settingsFile}.${randomUUID()}.tmp`;
      fs.writeFileSync(temporary, JSON.stringify(settings));
      fs.renameSync(temporary, settingsFile);
    }
  }
  const isRealCatalog = isRealV2Catalog(homeDir);
  const suffix = auth.label.includes('b') ? 42 : 84;
  const payload = isRealCatalog
    ? {
        account: auth.label,
        buckets: [
          {
            model: 'gemini-4-neon',
            group: 'Gemini models',
            windowLabel: '5-hour',
            remainingPercent: suffix,
            usedPercent: 100 - suffix,
            resetAt: new Date(Date.now() + 3600_000).toISOString(),
            status: 'ok',
          },
          {
            model: 'gemini-4-neon',
            group: 'Gemini models',
            windowLabel: 'Weekly',
            remainingPercent: 76,
            usedPercent: 24,
            resetAt: new Date(Date.now() + 86_400_000 * 3).toISOString(),
            status: 'ok',
          },
          {
            model: 'claude-opus-5-5',
            group: 'Claude and GPT models',
            windowLabel: '5-hour',
            remainingPercent: 91,
            usedPercent: 9,
            resetAt: new Date(Date.now() + 3600_000).toISOString(),
            status: 'ok',
          },
          {
            model: 'claude-opus-5-5',
            group: 'Claude and GPT models',
            windowLabel: 'Weekly',
            remainingPercent: 64,
            usedPercent: 36,
            resetAt: new Date(Date.now() + 86_400_000 * 3).toISOString(),
            status: 'ok',
          },
        ],
      }
    : {
        account: auth.label,
        buckets: [
          {
            model: 'gemini-2.5-pro',
            remainingPercent: suffix,
            usedPercent: 100 - suffix,
            resetAt: new Date(Date.now() + 3600_000).toISOString(),
            status: 'ok',
          },
          {
            model: 'gemini-2.5-flash',
            remainingPercent: 95,
            usedPercent: 5,
            resetAt: new Date(Date.now() + 3600_000).toISOString(),
            status: 'ok',
          },
        ],
      };
  process.stdout.write(JSON.stringify(payload) + '\n');
  return 0;
}

interface SessionState {
  id: string;
  cwd: string;
  modelId: string;
  effortValue: string;
  mode: string;
  systemPromptText: string | null;
  mcpServers: unknown[];
  history: string[];
  cancelled: boolean;
  restoreMethod?: 'load' | 'resume';
  pendingMcpReceipt?: { toolCallId: string; name: string; rawOutput: unknown };
}

const REAL_V2_MODELS = [
  { value: 'gemini-4-neon-high', name: 'Gemini Neon (High)', description: 'Gemini Neon high reasoning' },
  { value: 'gemini-4-neon-xhigh', name: 'Gemini Neon (XHigh)', description: 'Gemini Neon extra-high reasoning' },
  { value: 'gemini-4-neon-medium', name: 'Gemini Neon (Medium)', description: 'Gemini Neon medium reasoning' },
  { value: 'gemini-4-neon-low', name: 'Gemini Neon (Low)', description: 'Gemini Neon low reasoning' },
  { value: 'gemini-4-carbon-medium', name: 'Gemini Carbon (Medium)', description: 'Gemini Carbon medium reasoning' },
  { value: 'gemini-4-carbon-high', name: 'Gemini Carbon (High)', description: 'Gemini Carbon high reasoning' },
  { value: 'gemini-4-carbon-low', name: 'Gemini Carbon (Low)', description: 'Gemini Carbon low reasoning' },
  { value: 'gemini-helium-high', name: 'Gemini Helium (High)', description: 'Gemini Helium high reasoning' },
  { value: 'gemini-helium-xhigh', name: 'Gemini Helium (XHigh)', description: 'Gemini Helium extra-high reasoning' },
  { value: 'gemini-helium-medium', name: 'Gemini Helium (Medium)', description: 'Gemini Helium medium reasoning' },
  { value: 'gemini-helium-low', name: 'Gemini Helium (Low)', description: 'Gemini Helium low reasoning' },
  { value: 'gemini-4-hydrogen-high', name: 'Gemini Hydrogen (High)', description: 'Gemini Hydrogen high reasoning' },
  { value: 'gemini-4-hydrogen-xhigh', name: 'Gemini Hydrogen (XHigh)', description: 'Gemini Hydrogen extra-high reasoning' },
  { value: 'gemini-4-hydrogen-medium', name: 'Gemini Hydrogen (Medium)', description: 'Gemini Hydrogen medium reasoning' },
  { value: 'gemini-4-hydrogen-low', name: 'Gemini Hydrogen (Low)', description: 'Gemini Hydrogen low reasoning' },
  { value: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)', description: 'Orchestrator Neon' },
  { value: 'gemini-pro-orchestrator', name: 'Orchestrator (Carbon)', description: 'Orchestrator Carbon' },
  { value: 'claude-opus-5-5-low', name: 'Claude Opus 5.5 (Low)', description: 'Claude Opus 5.5 low reasoning' },
  { value: 'claude-opus-5-5-medium', name: 'Claude Opus 5.5 (Medium)', description: 'Claude Opus 5.5 medium reasoning' },
  { value: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)', description: 'Claude Opus 5.5 high reasoning' },
  { value: 'claude-sonnet-5-5-low', name: 'Claude Sonnet 5.5 (Low)', description: 'Claude Sonnet 5.5 low reasoning' },
  { value: 'claude-sonnet-5-5-medium', name: 'Claude Sonnet 5.5 (Medium)', description: 'Claude Sonnet 5.5 medium reasoning' },
  { value: 'claude-sonnet-5-5-high', name: 'Claude Sonnet 5.5 (High)', description: 'Claude Sonnet 5.5 high reasoning' },
] as const;

const LEGACY_MOCK_MODELS = [
  { value: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', description: '高度な推論・分析・構成向け' },
  { value: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', description: '高速レスポンス向け' },
  { value: 'gemini-3-pro-preview', name: 'Gemini 3 Pro Preview', description: '最新プレビューモデル' },
] as const;

// Test-only catalog with enough distinct model groups to exercise the SDK's
// real searchable Select. The normal mock and real-v2 catalogs stay unchanged.
const KEYBOARD_LONG_CATALOG = [
  ...LEGACY_MOCK_MODELS,
  ...Array.from({length:18},(_,i)=>({value:'keyboard-test-model-'+(i+1),name:'Keyboard Test Model '+(i+1),description:'Local keyboard focus fixture'})),
];
function legacyMockCatalog(){
  return readMockAuth()?.label?.includes('keyboard-long-catalog') ? KEYBOARD_LONG_CATALOG : LEGACY_MOCK_MODELS;
}

function isRealV2Catalog(homeDir: string): boolean {
  return (
    process.env.MOCK_AGY_CATALOG === 'real-v2' ||
    fs.existsSync(path.join(homeDir, '.mock-agy-catalog-real-v2')) ||
    Boolean(readMockAuth()?.label?.includes('real-v2'))
  );
}

function defaultMockModelId(homeDir: string): string {
  return isRealV2Catalog(homeDir) ? 'gemini-4-neon-high' : 'gemini-2.5-pro';
}

function buildModelsState(homeDir: string, { modelId }: SessionState) {
  const catalog = isRealV2Catalog(homeDir) ? REAL_V2_MODELS : legacyMockCatalog();
  return {
    currentModelId: modelId,
    availableModels: catalog.map((m) => ({
      modelId: m.value,
      name: m.name,
      description: m.description,
    })),
  };
}

function buildConfigOptions(homeDir: string, { modelId, effortValue, mode }: SessionState): SessionConfigOption[] {
  const modeOption: SessionConfigOption = {
    id: 'mode',
    name: 'Agent Mode',
    category: 'mode',
    type: 'select',
    currentValue: mode,
    options: [
      { value: 'default', name: 'Default' },
      { value: 'accept-edits', name: 'Accept Edits' },
      { value: 'auto', name: 'Auto' },
      { value: 'plan', name: 'Plan' },
    ],
  };

  if (isRealV2Catalog(homeDir)) {
    return [
      modeOption,
      {
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        currentValue: modelId,
        options: REAL_V2_MODELS.map((m) => ({ ...m })),
      },
    ];
  }

  const isFlash = modelId === 'gemini-2.5-flash';
  const effortOptions = isFlash
    ? [
        { value: 'low', name: 'Low', description: '高速応答' },
        { value: 'medium', name: 'Medium', description: '標準バランス' },
      ]
    : [
        { value: 'low', name: 'Low', description: '軽量推論' },
        { value: 'medium', name: 'Medium', description: '標準推論' },
        { value: 'high', name: 'High', description: '深い推論' },
      ];
  const validEffort = effortOptions.some((o) => o.value === effortValue) ? effortValue : effortOptions[0].value;

  return [
    modeOption,
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: modelId,
      options: legacyMockCatalog().map((m) => ({ ...m })),
    },
    {
      id: 'reasoning_effort',
      name: 'Reasoning Effort',
      category: 'thought_level',
      type: 'select',
      currentValue: validEffort,
      options: effortOptions,
    },
  ];
}

interface MockDiscoveredSkill {
  slug: string;
  name: string;
  description: string;
  instructions: string;
  scope: 'global' | 'workspace';
}

function parseMockSkillFile(raw: string, fallbackSlug: string): { name: string; description: string; instructions: string } {
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const match = /^---\n([\s\S]*?)\n---(?:\n([\s\S]*))?$/.exec(normalized);
  if (!match) {
    return { name: fallbackSlug, description: fallbackSlug, instructions: normalized.trim() };
  }
  const fm = match[1];
  const body = (match[2] ?? '').trim();
  const nameMatch = /^name\s*:\s*(.+)$/m.exec(fm);
  const descMatch = /^description\s*:\s*(.+)$/m.exec(fm);
  const unquote = (s: string) => s.trim().replace(/^["']|["']$/g, '');
  return {
    name: nameMatch ? unquote(nameMatch[1]) : fallbackSlug,
    description: descMatch ? unquote(descMatch[1]) : fallbackSlug,
    instructions: body,
  };
}

function discoverMockActiveSkills(home: string, cwd: string): MockDiscoveredSkill[] {
  const bySlug = new Map<string, MockDiscoveredSkill>();
  const scanRoots: Array<{ dir: string; scope: 'global' | 'workspace' }> = [
    { dir: path.join(home, '.gemini', 'skills'), scope: 'global' },
    { dir: path.join(home, '.gemini', 'antigravity', 'skills'), scope: 'global' },
    { dir: path.join(home, '.gemini', 'config', 'skills'), scope: 'global' },
    { dir: path.join(cwd, '.agent', 'skills'), scope: 'workspace' },
    { dir: path.join(cwd, '.agents', 'skills'), scope: 'workspace' },
  ];

  for (const root of scanRoots) {
    if (!fs.existsSync(root.dir)) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(root.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const skillMd = path.join(root.dir, entry.name, 'SKILL.md');
      if (!fs.existsSync(skillMd)) continue;
      try {
        const parsed = parseMockSkillFile(fs.readFileSync(skillMd, 'utf8'), entry.name);
        bySlug.set(entry.name, {
          slug: entry.name,
          name: parsed.name,
          description: parsed.description,
          instructions: parsed.instructions,
          scope: root.scope,
        });
      } catch {
        // ignore unreadable skill
      }
    }
  }
  return [...bySlug.values()].sort((a, b) => a.slug.localeCompare(b.slug));
}

function buildAvailableCommandsForSession(home: string, cwd: string) {
  const skills = discoverMockActiveSkills(home, cwd);
  const cmds: Array<{ name: string; description: string }> = [
    { name: 'compact', description: '会話履歴を圧縮してコンテキストを節約' },
  ];
  for (const s of skills) {
    cmds.push({ name: s.slug, description: s.description || s.name });
  }
  return cmds;
}

function runAcpServer(): void {
  const sessions = new Map<string, SessionState>();
  let seqCounter = 0;
  let advertisedCapabilities: Record<string, unknown> | undefined;

  const requireAuthenticated = () => {
    const auth = readMockAuth();
    if (!auth && process.env.MOCK_ALLOW_UNAUTH !== '1') {
      throw new RequestError(-32000, 'Authentication required: run agy acp --login');
    }
    return auth;
  };

  const app = agent({ name: 'mock-agy-acp' })
    .onRequest(methods.agent.initialize, async ({ params }) => {
      advertisedCapabilities = params.clientCapabilities as Record<string, unknown> | undefined;
      if (process.env.MOCK_CLIENT_INFO_PATH) {
        try {
          fs.writeFileSync(
            process.env.MOCK_CLIENT_INFO_PATH,
            JSON.stringify(params.clientInfo ?? null),
            'utf8'
          );
        } catch {
          // ignore
        }
      }
      return {
        protocolVersion: Math.min(params.protocolVersion, PROTOCOL_VERSION),
        agentCapabilities: {
          loadSession: process.env.MOCK_ACP_RESTORE_METHOD !== 'resume',
          mcpCapabilities: {
            http: process.env.MOCK_ACP_DISABLE_HTTP_MCP !== '1',
            sse: true,
          },
          promptCapabilities: {
            image: true,
            audio: false,
            embeddedContext: true,
          },
          sessionCapabilities: {
            list: {},
            resume: {},
            close: {},
            systemPrompt: {
              mode: { override: {} },
            },
          },
          auth: { logout: {} },
        },
        authMethods: [
          { id: 'oauth-personal', name: 'Login with Google', description: 'Google OAuth authorization code' },
          { id: 'gemini-api-key', name: 'Gemini API Key', description: 'Use GEMINI_API_KEY env' },
        ],
        agentInfo: {
          name: 'mock-agy-acp',
          title: 'Mock Antigravity ACP',
          version: '1.5.9-mock',
        },
      };
    })
    .onRequest(methods.agent.logout, async () => {
      if (fs.existsSync(authMarkerFile)) fs.unlinkSync(authMarkerFile);
      return {};
    })
    .onRequest(methods.agent.session.new, async ({ params, client }) => {
      requireAuthenticated();
      // Shutdown actor: gate the real native session startup across the application's
      // close request, and retain the worker's real PID for exit verification.
      const shutdownGate = path.join(params.cwd, '.acceptance-shutdown-startup-hold');
      if (fs.existsSync(path.join(params.cwd, '.acceptance-shutdown-track'))) {
        fs.writeFileSync(path.join(params.cwd, '.acceptance-shutdown-pid'), String(process.pid));
      }
      if (fs.existsSync(shutdownGate)) {
        fs.writeFileSync(shutdownGate + '.entered', '');
        const deadline = Date.now() + 15_000;
        while (fs.existsSync(shutdownGate)) {
          if (Date.now() >= deadline) throw new Error('Shutdown actor startup gate was not released');
          await delay(20);
        }
      }

      if (fs.existsSync(path.join(params.cwd, '.acceptance-reject-session-new'))) {
        throw new RequestError(-32002, 'Mock ACP refused project context replacement');
      }
      seqCounter += 1;
      const id = `mock-sess-${seqCounter}-${Date.now()}`;
      const sysText =
        params.systemPrompt?.content
          ?.filter((b): b is { type: 'text'; text: string } => b.type === 'text')
          .map((b) => b.text)
          .join('\n') ?? null;

      if (sysText !== null) {
        fs.mkdirSync(mockSessionPromptDir, { recursive: true, mode: 0o700 });
        fs.writeFileSync(path.join(mockSessionPromptDir, id), sysText, { mode: 0o600 });
      }
      const state: SessionState = {
        id,
        cwd: params.cwd,
        modelId: defaultMockModelId(homeDir),
        effortValue: 'medium',
        mode: 'default',
        systemPromptText: sysText,
        mcpServers: Array.isArray(params.mcpServers) ? params.mcpServers : [],
        history: [],
        cancelled: false,
      };
      sessions.set(id, state);
      await client.notify(methods.client.session.update, {
        sessionId: id,
        update: {
          sessionUpdate: 'available_commands_update',
          availableCommands: buildAvailableCommandsForSession(homeDir, state.cwd),
        },
      });
      return {
        sessionId: id,
        models: buildModelsState(homeDir, state),
        configOptions: buildConfigOptions(homeDir, state),
      };
    })
    .onRequest(methods.agent.session.load, async ({ params, client }) => {
      requireAuthenticated();
      let state = sessions.get(params.sessionId);
      if (!state) {
        // Persist across simulated ACP restarts if sessionId starts with mock-sess-
        if (!params.sessionId.startsWith('mock-sess-')) {
          throw new RequestError(-32002, 'Session not found');
        }
        state = {
          id: params.sessionId,
          cwd: params.cwd,
          modelId: defaultMockModelId(homeDir),
          effortValue: 'medium',
          mode: 'default',
          systemPromptText: restoreMockNativePrompt(params.sessionId),
          mcpServers: Array.isArray(params.mcpServers) ? params.mcpServers : [],
          history: [],
          cancelled: false,
        };
        sessions.set(params.sessionId, state);
      } else {
        state.mcpServers = Array.isArray(params.mcpServers) ? params.mcpServers : [];
      }
      state.restoreMethod = 'load';
      await client.notify(methods.client.session.update, {
        sessionId: state.id,
        update: {
          sessionUpdate: 'available_commands_update',
          availableCommands: buildAvailableCommandsForSession(homeDir, state.cwd),
        },
      });
      return {
        models: buildModelsState(homeDir, state),
        configOptions: buildConfigOptions(homeDir, state),
      };
    })
    .onRequest(methods.agent.session.resume, async ({ params, client }) => {
      requireAuthenticated();
      let state = sessions.get(params.sessionId);
      if (!state) {
        if (!params.sessionId.startsWith('mock-sess-')) {
          throw new RequestError(-32002, 'Session not found');
        }
        state = {
          id: params.sessionId,
          cwd: params.cwd,
          modelId: defaultMockModelId(homeDir),
          effortValue: 'medium',
          mode: 'default',
          systemPromptText: restoreMockNativePrompt(params.sessionId),
          mcpServers: Array.isArray(params.mcpServers) ? params.mcpServers : [],
          history: [],
          cancelled: false,
        };
        sessions.set(params.sessionId, state);
      } else {
        state.mcpServers = Array.isArray(params.mcpServers) ? params.mcpServers : [];
      }
      state.restoreMethod = 'resume';
      await client.notify(methods.client.session.update, {
        sessionId: state.id,
        update: {
          sessionUpdate: 'available_commands_update',
          availableCommands: buildAvailableCommandsForSession(homeDir, state.cwd),
        },
      });
      return {
        models: buildModelsState(homeDir, state),
        configOptions: buildConfigOptions(homeDir, state),
      };
    })
    .onRequest(methods.agent.session.setConfigOption, async ({ params, client }) => {
      requireAuthenticated();
      const state = sessions.get(params.sessionId);
      if (!state) throw new RequestError(-32002, 'Session not found');
      if (params.configId === 'model' && typeof params.value === 'string') {
        state.modelId = params.value;
      } else if (params.configId === 'reasoning_effort' && typeof params.value === 'string') {
        state.effortValue = params.value;
      } else if (params.configId === 'mode' && typeof params.value === 'string') {
        state.mode = params.value;
      }
      const configOptions = buildConfigOptions(homeDir, state);
      const effortOpt = configOptions.find((c) => c.id === 'reasoning_effort');
      if (effortOpt && effortOpt.type === 'select') {
        state.effortValue = effortOpt.currentValue;
      }
      await client.notify(methods.client.session.update, {
        sessionId: state.id,
        update: {
          sessionUpdate: 'config_option_update',
          configOptions,
        },
      });
      return { configOptions };
    })
    .onRequest(methods.agent.session.close, async ({ params }) => {
      sessions.delete(params.sessionId);
      return {};
    })
    .onNotification(methods.agent.session.cancel, async ({ params }) => {
      const state = sessions.get(params.sessionId);
      if (state) {
        if (state.history.at(-1)?.includes('[ACCEPTANCE_COUNT_STOP]')) {
          fs.appendFileSync(path.join(state.cwd, '.native-stop-notifications'), 'cancel\n');
        }
        state.cancelled = true;
      }
    })
    .onRequest(methods.agent.session.prompt, async (ctx) => {
      const auth = requireAuthenticated();
      const state = sessions.get(ctx.params.sessionId);
      if (!state) throw new RequestError(-32002, 'Session not found');
      state.cancelled = false;

      const textParts: string[] = [];
      for (const block of ctx.params.prompt) {
        if (block.type === 'text') textParts.push(block.text);
        else if (block.type === 'resource_link') textParts.push(`[添付: ${block.name}]`);
        else if (block.type === 'image') textParts.push(`[画像: ${block.mimeType}]`);
      }
      const promptText = textParts.join('\n').trim();
      state.history.push(promptText);

      const sendUpdate = async (update: Parameters<AgentContext['notify']>[1]) => {
        await ctx.client.notify(methods.client.session.update, update as never);
      };

      if (promptText.includes('[MOCK_CHILD_CONFIG]')) {
        await sendUpdate({
          sessionId: state.id + '-child',
          update: { sessionUpdate: 'config_option_update', configOptions: buildConfigOptions(homeDir, {
            ...state, modelId: 'gemini-2.5-flash', effortValue: 'low',
          }) },
        });
      }
      if (promptText.includes('[MOCK_NATIVE_EFFORT_HIGH]')) {
        state.effortValue = 'high';
        await sendUpdate({
          sessionId: state.id,
          update: { sessionUpdate: 'config_option_update', configOptions: buildConfigOptions(homeDir, state) },
        });
      }

      const activeSkills = discoverMockActiveSkills(homeDir, state.cwd);
      const slashMatch = /^\/([a-z0-9][a-z0-9-]{0,63})(?:\s+([\s\S]*))?$/i.exec(promptText);
      const matchedSkill = slashMatch
        ? activeSkills.find((s) => s.slug === slashMatch[1].toLowerCase()) ?? null
        : null;

      // Emit thought chunk
      await sendUpdate({
        sessionId: state.id,
        update: {
          sessionUpdate: 'agent_thought_chunk',
          content: {
            type: 'text',
            text: matchedSkill
              ? `[Skill Active: /${matchedSkill.slug} (${matchedSkill.scope})] ${matchedSkill.instructions.slice(0, 120)}\nモデル ${state.modelId} (effort=${state.effortValue}) でリクエストを確認しています...\n`
              : `モデル ${state.modelId} (effort=${state.effortValue}) でリクエストを確認しています...\n`,
          },
        },
      });

      // Sleep support for concurrency / cancellation tests
      const sleepMatch = /\[SLEEP_MS:(\d+)\]/.exec(promptText);
      if (sleepMatch) {
        const total = Math.min(Number(sleepMatch[1]), 15_000);
        const step = 40;
        for (let elapsed = 0; elapsed < total; elapsed += step) {
          if (state.cancelled) {
            return { stopReason: 'cancelled' as const };
          }
          await delay(step);
        }
      }

      if (state.cancelled) {
        return { stopReason: 'cancelled' as const };
      }

      // R01: ordinary ACP response chunks. Per-chat test gates let Playwright
      // verify the incomplete and rendered streaming states deterministically.
      if (['[ACCEPTANCE_RICH_STREAM]', '[ACCEPTANCE_CHART_STREAM]', '[ACCEPTANCE_ACTIVITY_VISIBILITY]', OPENUI_ACP_STREAM_PROMPT, OPENUI_HEAVY_STREAM_PROMPT].includes(promptText)) {
        const sendText = (text: string) => sendUpdate({
          sessionId: state.id,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
        });
        const waitForGate = async (name: string) => {
          const file = path.join(state.cwd, name);
          for (let i = 0; i < 750 && !state.cancelled; i++) {
            if (fs.existsSync(file)) {
              fs.rmSync(file);
              return true;
            }
            await delay(20);
          }
          return false;
        };
        if (promptText === '[ACCEPTANCE_ACTIVITY_VISIBILITY]') {
          const thought=(text:string)=>sendUpdate({sessionId:state.id,update:{sessionUpdate:'agent_thought_chunk',content:{type:'text',text}}});
          const tool=(toolCallId:string,title:string)=>sendUpdate({sessionId:state.id,update:{sessionUpdate:'tool_call',toolCallId,kind:'execute',title,status:'in_progress',rawInput:{command:'fixture'}}});
          const complete=(toolCallId:string)=>sendUpdate({sessionId:state.id,update:{sessionUpdate:'tool_call_update',toolCallId,status:'completed',rawOutput:{result:'fixture output'}}});
          await thought('公開思考甲。');
          await sendText('公開進捗一。');
          if(!await waitForGate('.activity-tool-start'))return {stopReason:'cancelled' as const};
          await tool('visible-tool-one','確認ツール一');
          if(!await waitForGate('.activity-tool-complete'))return {stopReason:'cancelled' as const};
          await complete('visible-tool-one');
          await thought('公開思考乙。');
          await sendText('公開進捗二。');
          if(!await waitForGate('.activity-second-tool'))return {stopReason:'cancelled' as const};
          await tool('visible-tool-two','確認ツール二');
          if(!await waitForGate('.activity-finish'))return {stopReason:'cancelled' as const};
          await complete('visible-tool-two');
          await sendText('最終回答。');
          return {stopReason:'end_turn' as const};
        }
        if (promptText === OPENUI_ACP_STREAM_PROMPT || promptText === OPENUI_HEAVY_STREAM_PROMPT) {
          const heavy = promptText === OPENUI_HEAVY_STREAM_PROMPT;
          const chunks = heavy ? OPENUI_HEAVY_STREAM_CHUNKS : OPENUI_ACP_STREAM_CHUNKS;
          const gates = heavy ? OPENUI_HEAVY_STREAM_GATES : OPENUI_ACP_STREAM_GATES;
          await sendText(chunks[0]);
          if (!await waitForGate(gates[0])) return { stopReason: 'cancelled' as const };
          await sendText(chunks[1]);
          if (!await waitForGate(gates[1])) return { stopReason: 'cancelled' as const };
          return { stopReason: 'end_turn' as const };
        }
        if (promptText === '[ACCEPTANCE_CHART_STREAM]') {
          const chart = (type: string, categories: string[], values: number[]) =>
            '<ui:chart chartType="' + type + '" streamKey="' + type +
            '" categories={' + JSON.stringify(categories) + '} series={[{ key: "visits", label: "来訪", data: ' +
            JSON.stringify(values) + ' }]} />';
          await sendText('確認できた来訪数です。\n\n<u');
          if (!await waitForGate('.chart-first')) return { stopReason: 'cancelled' as const };
          await sendText(chart('bar', ['月', '火'], [10, 30]).slice(2) + '\n\n' + chart('pie', ['月', '火'], [10, 30]) + '\n\n');
          if (!await waitForGate('.chart-partial')) return { stopReason: 'cancelled' as const };
          const revision = chart('bar', ['月', '火', '水'], [20, 15, 30]);
          await sendText(revision.slice(0, -3));
          if (!await waitForGate('.chart-revise')) return { stopReason: 'cancelled' as const };
          await sendText(revision.slice(-3) + '\n\n' + chart('pie', ['月', '火', '水'], [20, 15, 30]));
          if (!await waitForGate('.chart-finish')) return { stopReason: 'cancelled' as const };
          await sendText('\n\n確認できた分は以上です。');
          return { stopReason: 'end_turn' as const };
        }
        await sendText('Review the proposed note.\n\n<ui state={{"draft":"Initial proposal"}}>\n<ui:stack id="r01-root" direction="col">\n');
        if (!await waitForGate('.r01-continue')) return { stopReason: 'cancelled' as const };
        await sendText('<ui:text_input id="r01-draft" bind="draft" label="Proposal" />\n');
        if (!await waitForGate('.r01-close-scope')) return { stopReason: 'cancelled' as const };
        await sendText([
          '<ui:button id="r01-send" label="Send proposal" onClick={[{"type":"submit_to_chat","textExpr":"$state.draft"}]} />',
          '<ui:button id="r01-save" label="Save proposal" onClick={[{"type":"save_to_artifact","filenameExpr":"\\"proposal.md\\"","format":"md","contentExpr":"$state.draft"}]} />',
          '</ui:stack>',
          '</ui>',
          '',
          '\\<ui:button label="Escaped example" />',
          '',
          '```text',
          '<ui:button label="Fenced example" />',
          '```',
          '',
        ].join('\n'));
        if (!await waitForGate('.r01-finish')) return { stopReason: 'cancelled' as const };
        await sendText('End of proposal.');
        return { stopReason: 'end_turn' as const };
      }

      if (promptText.includes('[MCP_ARTIFACT_CREATE]')) {
        const servers = state.mcpServers as Array<{
          name?: string; url?: string; headers?: Array<{ name: string; value: string }>;
        }>;
        const server = servers.find((entry) => entry.name === 'agy_artifact');
        if (!server?.url) throw new Error('Built-in Artifact MCP was not provided');
        const mcp = new McpClient({ name: 'mock-agy', version: '1.0.0' });
        await mcp.connect(new StreamableHTTPClientTransport(new URL(server.url), {
          requestInit: { headers: Object.fromEntries((server.headers ?? []).map(({ name, value }) => [name, value])) },
        }));
        try {
          const { tools } = await mcp.listTools();
          if (tools.length !== 17) throw new Error(`Expected 17 built-in tools, got ${tools.length}`);
          // Verify the definition is present before the lookup; then exercise
          // read-back through the same server received in the ACP session.
          const declared = tools.find(t => t.name === 'ui_component_spec');
          if (!declared?.description?.includes('map-marker:') || !declared.description.includes('grid:'))
            throw new Error('Answer markup definitions not present in the MCP declaration');
          const reference = await mcp.callTool({name:'ui_component_spec', arguments:{key:'map-marker'}});
          const content = reference.content as Array<{type:string; text?:string}>;
          if (reference.isError || JSON.parse(content[0]?.text ?? '{}').tag !== 'map-marker')
            throw new Error('Answer markup reference not reachable from the bound session');
          const toolCallId = randomUUID();
          const name = 'mcp(agy_artifact/artifact_create)';
          await sendUpdate({
            sessionId: state.id,
            update: { sessionUpdate: 'tool_call', toolCallId, name, title: 'Create artifact', status: 'in_progress' },
          });
          const result = await mcp.callTool({
            name: 'artifact_create',
            arguments: {
              relPath: 'mcp-fixture.md',
              content: '# Created via Built-in MCP\n',
              idempotencyKey: `mcp-fixture-${state.id}`,
            },
          });
          if (result.isError) throw new Error(JSON.stringify(result.content));
          await sendUpdate({
            sessionId: state.id,
            update: { sessionUpdate: 'tool_call_update', status: 'completed', toolCallId, name, rawOutput: result },
          });
        } finally {
          await mcp.close();
        }
        return { stopReason: 'end_turn' as const };
      }

      if (promptText.includes('[MCP_INSPECT_ALL]')) {
        await sendUpdate({
          sessionId: state.id,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: {
              type: 'text',
              text: `MCP_SERVERS_ALL:${JSON.stringify(state.mcpServers)}`,
            },
          },
        });
        return { stopReason: 'end_turn' as const };
      }

      if (promptText.includes('[MCP_INSPECT]')) {
        await sendUpdate({
          sessionId: state.id,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: {
              type: 'text',
              text: `MCP_SERVERS:${JSON.stringify(state.mcpServers.filter((server) => {
                const entry = server as { url?: string; name?: string };
                return entry.name !== 'agy_artifact' ||
                  !/^http:\/\/127\.0\.0\.1:[0-9]+\/mcp$/.test(entry.url ?? '');
              }))}`,
            },
          },
        });
        return { stopReason: 'end_turn' as const };
      }

      // Simulate out-of-workspace permission request (must be auto-rejected by client without prompting user)
      let outsidePermissionNotes = '';
      if (promptText.includes('[OUTSIDE_PERMISSION]')) {
        const outsidePath = path.join(homeDir, '.gemini', 'antigravity-cli', 'brain', state.id, 'outside-secret.txt');
        const permRes = await ctx.client.request(methods.client.session.requestPermission, {
          sessionId: state.id,
          toolCall: {
            toolCallId: `tc-outside-${Date.now()}`,
            title: `Read ${outsidePath}`,
            kind: 'read',
            status: 'pending',
            locations: [{ path: outsidePath }],
          },
          options: [
            { optionId: 'allow_once', name: '許可', kind: 'allow_once' },
            { optionId: 'reject_once', name: '拒否', kind: 'reject_once' },
          ],
        });
        const allowed =
          permRes.outcome.outcome === 'selected' && permRes.outcome.optionId.startsWith('allow');
        outsidePermissionNotes = allowed
          ? '\n[OUTSIDE_ALLOWED_UNEXPECTED]'
          : '\n[OUTSIDE_BLOCKED_AUTOMATICALLY] `/workspace` 外へのアクセスは拒否されました。';
      }

      // Simulate native Antigravity invoke_subagent ("完了したらお知らせします" -> end_turn -> background subagent -> reactive wakeup)
      if (promptText.includes('[SUBAGENT_IMAGE]')) {
        const subToolId = `tc-subagent-${Date.now()}`;
        const childSessionId = `${state.id}-subagent-1`;
        await sendUpdate({
          sessionId: state.id,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: subToolId,
            name: 'invoke_subagent', title: 'invoke_subagent',
            kind: 'other',
            status: 'in_progress',
            rawInput: {
              Subagents: [
                {
                  TypeName: 'media',
                  Role: 'Image Generator',
                  Prompt: 'Generate a cute cyber cat',
                },
              ],
            },
          },
        });
        await sendUpdate({
          sessionId: state.id,
          update: {
            sessionUpdate: 'subagent_update',
            sessionId: childSessionId,
            title: 'Image Generator',
            description: 'media',
            state: { state: 'running' },
          },
        });
        // invoke_subagent returns immediately once the background subagent is spawned
        await sendUpdate({
          sessionId: state.id,
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: subToolId,
            status: 'completed',
            rawOutput: { conversationId: childSessionId },
          },
        });
        await sendUpdate({
          sessionId: state.id,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: {
              type: 'text',
              text: '画像生成サブエージェントを起動しました。完了したらお知らせします。',
            },
          },
        });

        // Background subagent runs asynchronously after initial session/prompt returns end_turn,
        // writes image to brain directory, and triggers native Reactive Wakeup on parent session
        void (async () => {
          await delay(80);
          if (state.cancelled) return;
          const brainSessionDir = path.join(homeDir, '.gemini', 'antigravity-cli', 'brain', childSessionId);
          fs.mkdirSync(brainSessionDir, { recursive: true, mode: 0o700 });
          const subagentImgPath = path.join(brainSessionDir, 'subagent-art.png');
          const minimalPng = Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
            'base64'
          );
          fs.writeFileSync(subagentImgPath, minimalPng);

          await sendUpdate({
            sessionId: state.id,
            update: {
              sessionUpdate: 'subagent_update',
              sessionId: childSessionId,
              title: 'Image Generator',
              state: { state: 'idle', stopReason: 'end_turn' },
            },
          });

          // Parent session reactive wakeup starts (`state_update: running`), streams continuation response,
          // and reports `state_update: idle` when done
          await sendUpdate({
            sessionId: state.id,
            update: {
              sessionUpdate: 'state_update',
              state: 'running',
              background: [],
            },
          });

          await sendUpdate({
            sessionId: state.id,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: {
                type: 'text',
                text: `サブエージェントによる画像生成が完了しました！\n\n![生成イラスト](${subagentImgPath})`,
              },
            },
          });

          await sendUpdate({
            sessionId: state.id,
            update: {
              sessionUpdate: 'state_update',
              state: 'idle',
              stopReason: 'end_turn',
              background: [],
            },
          });
        })();

        return { stopReason: 'end_turn' as const };
      }

      // Exercise all file delivery channels after the native foreground turn has ended.
      if (promptText.includes('[SUBAGENT_FILES]')) {
        const childId = `${state.id}-file-worker`;
        const toolId = `${childId}-launch`;
        await sendUpdate({ sessionId: state.id, update: {
          sessionUpdate: 'tool_call', toolCallId: toolId, name: 'invoke_subagent', title: 'invoke_subagent', status: 'completed',
          rawInput: { Subagents: [{ Role: 'File Worker' }] },
        } });
        await sendUpdate({ sessionId: state.id, update: {
          sessionUpdate: 'subagent_update', sessionId: childId, toolCallId: toolId, state: { state: 'running' },
        } });
        void (async () => {
          await delay(80);
          if (state.cancelled) return;
          const dir = path.join(homeDir, '.gemini', 'antigravity-cli', 'brain', childId);
          fs.mkdirSync(dir, { recursive: true });
          await sendUpdate({ sessionId: state.id, update: { sessionUpdate: 'state_update', state: 'running' } });
          for (const ext of ['png', 'svg', 'pdf', 'docx', 'xlsx', 'pptx', 'zip', 'md', 'csv', 'html', 'wav', 'mp4'] as const) {
            const filename = `report (v1) [final] #50%.${ext}`;
            const file = path.join(dir, filename);
            fs.writeFileSync(file, mockArtifactBytes(ext));
            const uri = pathToFileURL(file).href.replace(/[()[\]]/g, c => `%${c.charCodeAt(0).toString(16)}`);
            const text = `[${ext} file](${uri})`;
            const split = text.indexOf('/brain/');
            for (const chunk of [text.slice(0, split), text.slice(split)]) {
              await sendUpdate({ sessionId: childId, update: {
                sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: chunk },
              } });
              await sendUpdate({ sessionId: childId, update: {
                sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: chunk },
              } });
              await sendUpdate({ sessionId: state.id, update: {
                sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: chunk },
              } });
              await sendUpdate({ sessionId: state.id, update: {
                sessionUpdate: 'session_message_chunk', messageId: `file-${ext}`,
                senderSessionId: childId, content: { type: 'text', text: chunk }, done: false,
              } as never });
            }
            await sendUpdate({ sessionId: state.id, update: {
              sessionUpdate: 'session_message', messageId: `file-${ext}`, done: true,
            } as never });
            await sendUpdate({ sessionId: childId, update: {
              sessionUpdate: 'tool_call', toolCallId: `file-tool-${ext}`, title: `Export ${ext}`, status: 'completed',
              locations: [{ path: file }], rawOutput: { path: file },
              content: [
                { type: 'content', content: { type: 'text', text } },
                { type: 'content', content: { type: 'text', text: 'Tool result complete' } },
                { type: 'content', content: { type: 'resource_link', uri: file, name: filename } },
              ],
            } });
            await sendUpdate({ sessionId: childId, update: {
              sessionUpdate: 'agent_message_chunk', content: { type: 'resource_link', uri: file, name: filename },
            } });
          }
          // Deliberately conflicting extension: explicit native image/png must win over .svg.
          const declaredFile = path.join(dir, 'declared-source.svg');
          fs.writeFileSync(declaredFile, mockArtifactBytes('png'));
          const declaredBlock: ContentBlock = {
            type: 'resource_link', uri: pathToFileURL(declaredFile).href,
            name: 'declared image.svg', mimeType: 'image/png',
          };
          await sendUpdate({ sessionId: childId, update: {
            sessionUpdate: 'agent_message_chunk', content: declaredBlock,
          } });
          const inlineBlocks: ContentBlock[] = [
            { type: 'resource', resource: { uri: 'artifact:///inline%20notes.md', mimeType: 'text/markdown', text: '# Inline notes' } },
            { type: 'resource', resource: { uri: 'artifact:///inline%20document.bin', mimeType: 'application/pdf', blob: mockArtifactBytes('pdf').toString('base64') } },
            { type: 'resource', resource: { uri: 'artifact:///empty.txt', mimeType: 'text/plain', text: '' } },
            { type: 'resource', resource: { uri: 'artifact:///shared.bin', mimeType: 'application/octet-stream', blob: mockArtifactBytes('png').toString('base64') } },
            { type: 'resource', resource: { uri: 'artifact:///shared.bin', mimeType: 'image/png', blob: mockArtifactBytes('png').toString('base64') } },
            { type: 'audio', mimeType: 'audio/wav', data: mockArtifactBytes('wav').toString('base64') },
            { type: 'image', mimeType: 'image/png', data: mockArtifactBytes('png').toString('base64') },
            { type: 'image', mimeType: 'image/png', data: mockArtifactBytes('pngAlternate').toString('base64') },
          ];
          for (const [i, block] of inlineBlocks.entries()) {
            await sendUpdate({ sessionId: childId, update: { sessionUpdate: 'agent_message_chunk', content: block } });
            await sendUpdate({ sessionId: state.id, update: { sessionUpdate: 'agent_message_chunk', content: block } });
            await sendUpdate({ sessionId: childId, update: { sessionUpdate: 'agent_thought_chunk', content: block } });
            await sendUpdate({ sessionId: state.id, update: { sessionUpdate: 'agent_thought_chunk', content: block } });
            await sendUpdate({ sessionId: childId, update: {
              sessionUpdate: 'tool_call', toolCallId: `inline-${i}`, title: 'Inline file', status: 'completed',
              content: [{ type: 'content', content: block }],
            } });
            await sendUpdate({ sessionId: state.id, update: {
              sessionUpdate: 'session_message', messageId: `inline-${i}`, content: [block], done: true,
            } as never });
          }
          await sendUpdate({ sessionId: childId, update: { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' } });
          await sendUpdate({ sessionId: state.id, update: {
            sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn', background: [],
          } });
        })();
        return { stopReason: 'end_turn' as const };
      }

      // [DELAYED_SUBAGENT]: invoke_subagent completes BEFORE subagent_update(running) arrives (#18, #5, #6, #13)
      if (promptText.includes('[DELAYED_SUBAGENT]')) {
        const remap = promptText.includes('[REMAP_TOOL]');
        const subToolId = `tc-delayed-sub-${Date.now()}`;
        const childSessionId = `${state.id}-delayed-sub-1`;
        await sendUpdate({
          sessionId: state.id,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: subToolId,
            title: remap ? 'ツール実行' : 'invoke_subagent',
            kind: 'other',
            status: 'in_progress',
            ...(remap ? {} : {
              rawInput: { Subagents: [{ TypeName: 'research', Role: 'Delayed Worker', Prompt: 'Research' }] },
            }),
          },
        });
        if (remap) {
          await sendUpdate({
            sessionId: state.id,
            update: {
              sessionUpdate: 'subagent_update',
              sessionId: childSessionId,
              title: 'Delayed Worker',
              state: { state: 'running' },
            },
          });
        }
        await sendUpdate({
          sessionId: state.id,
          update: {
            sessionUpdate: 'tool_call_update',
            ...(remap ? { name: 'invoke_subagent', title: 'invoke_subagent' } : {}),
            toolCallId: subToolId,
            status: 'completed',
            rawOutput: { conversationId: childSessionId },
          },
        });
        await sendUpdate({
          sessionId: state.id,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: '非同期サブエージェントを起動しました。' },
          },
        });

        void (async () => {
          await delay(60);
          if (state.cancelled) return;
          await sendUpdate({
            sessionId: state.id,
            update: {
              sessionUpdate: 'subagent_update',
              sessionId: childSessionId,
              toolCallId: subToolId,
              title: 'Delayed Worker',
              state: { state: 'running' },
            },
          });
          await sendUpdate({
            sessionId: childSessionId,
            update: {
              sessionUpdate: 'agent_thought_chunk',
              content: { type: 'text', text: '子セッション思考ログ: 詳細解析中...' },
            },
          });
          await sendUpdate({
            sessionId: childSessionId,
            update: {
              sessionUpdate: 'tool_call',
              toolCallId: `${childSessionId}-tc-1`,
              title: 'child_read_file',
              kind: 'read',
              status: 'completed',
            },
          });
          const longChildText = '子セッション出力テスト: ' + 'A'.repeat(350);
          await sendUpdate({
            sessionId: childSessionId,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: longChildText },
            },
          });
          fs.writeFileSync(path.join(state.cwd, 'delayed-output.txt'), 'created in background\n', 'utf8');
          await sendUpdate({
            sessionId: childSessionId,
            update: {
              sessionUpdate: 'state_update',
              state: 'idle',
              stopReason: 'end_turn',
            },
          });
        })();

        return { stopReason: 'end_turn' as const };
      }

      // [BG_PERMISSION]: requestPermission arrives after end_turn (#3)
      if (promptText.includes('[BG_PERMISSION]')) {
        const bgToolId = `tc-bg-perm-${Date.now()}`;
        await sendUpdate({
          sessionId: state.id,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'バックグラウンド処理を開始しました。' },
          },
        });

        void (async () => {
          await delay(50);
          if (state.cancelled) return;
          const permRes = await ctx.client.request(methods.client.session.requestPermission, {
            sessionId: state.id,
            toolCall: {
              toolCallId: bgToolId,
              title: '背景ファイル bg-permitted.txt の作成許可',
              kind: 'edit',
              status: 'pending',
              locations: [{ path: path.join(state.cwd, 'bg-permitted.txt') }],
            },
            options: [
              { optionId: 'allow_once', name: '許可', kind: 'allow_once' },
              { optionId: 'reject_once', name: '拒否', kind: 'reject_once' },
            ],
          });
          if (permRes.outcome.outcome === 'selected') {
            fs.writeFileSync(path.join(state.cwd, 'bg-permitted.txt'), 'bg permitted\n', 'utf8');
            await sendUpdate({
              sessionId: state.id,
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: '背景Permissionが承認され完了しました。' },
              },
            });
          }
        })();

        return { stopReason: 'end_turn' as const };
      }

      // [SESSION_MESSAGE_TEST]: session_message and session_message_chunk (#7)
      if (promptText.includes('[SESSION_MESSAGE_TEST]')) {
        const interId = `inter-msg-${Date.now()}`;
        await sendUpdate({
          sessionId: state.id,
          update: {
            sessionUpdate: 'session_message',
            messageId: interId,
            senderSessionId: `${state.id}-worker-a`,
            recipientSessionId: state.id,
            content: [{ type: 'text', text: '初期本文:' }],
          } as never,
        });
        await sendUpdate({
          sessionId: state.id,
          update: {
            sessionUpdate: 'session_message_chunk',
            messageId: interId,
            content: { type: 'text', text: 'チャンク追記完了' },
            done: true,
          } as never,
        });
        await sendUpdate({
          sessionId: state.id,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'セッション間メッセージを受信しました。' },
          },
        });
        return { stopReason: 'end_turn' as const };
      }

      // [QUESTION_INTERACTION]: simulate agy acp ask_question via session/request_permission with interaction_* toolCallId
      if (promptText.includes('[QUESTION_INTERACTION]')) {
        const questionRes = await ctx.client.request(methods.client.session.requestPermission, {
          sessionId: state.id,
          toolCall: {
            toolCallId: 'interaction_q1',
            title: 'どのフレームワークを使用しますか？',
            status: 'pending',
            ...(promptText.includes('[QUESTION_OPTION_ORDER]') ? {
              content: [
                { type: 'content' as const, content: { type: 'text' as const, text: 'フレームワークはあとから変更できます。', annotations: { audience: ['user' as const] } } },
                { type: 'content' as const, content: { type: 'text' as const, text: 'assistant-only fixture text', annotations: { audience: ['assistant' as const] } } },
                { type: 'terminal' as const, terminalId: 'fixture-opaque-terminal' },
              ],
            } : {}),
          },
          options: [
            { optionId: '1', name: 'React + Vite', kind: 'allow_once' },
            ...(promptText.includes('[QUESTION_OPTION_ORDER]') ? [
              { optionId: 'skip', name: 'キャンセル', kind: 'reject_once' as const },
              { optionId: '2', name: 'Next.js App Router', kind: 'allow_once' as const },
            ] : [
              { optionId: '2', name: 'Next.js App Router', kind: 'allow_once' as const },
              { optionId: 'skip', name: 'スキップ', kind: 'reject_once' as const },
            ]),
          ],
        });
        const text =
          questionRes.outcome.outcome === 'selected'
            ? `質問への回答: optionId=${questionRes.outcome.optionId}`
            : `質問キャンセル: ${questionRes.outcome.outcome}`;
        await sendUpdate({
          sessionId: state.id,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text },
          },
        });
        return { stopReason: 'end_turn' as const };
      }

      // [ELICITATION_FORM]: simulate standard ACP elicitation/create (form mode)
      if (promptText.includes('[ELICITATION_FORM]')) {
        const elicitCap = (advertisedCapabilities?.elicitation ?? null) as
          | { form?: unknown; url?: unknown }
          | null;
        const elicitRes = await ctx.client.request(methods.client.elicitation.create, {
          sessionId: state.id,
          mode: 'form',
          message: 'プロジェクトの初期設定を選択してください。',
          requestedSchema: {
            type: 'object',
            title: 'プロジェクト設定',
            properties: {
              framework: {
                type: 'string',
                title: 'フレームワーク',
                oneOf: [
                  { const: 'react', title: 'React' },
                  { const: 'vue', title: 'Vue' },
                ],
              },
              features: {
                type: 'array',
                title: '追加機能',
                items: {
                  anyOf: [
                    { const: 'ts', title: 'TypeScript' },
                    { const: 'test', title: 'Vitest' },
                  ],
                },
              },
              notes: {
                type: 'string',
                title: '自由記述',
              },
              strictMode: {
                type: 'boolean',
                title: 'Strictモード',
                default: true,
              },
            },
            required: ['framework'],
          },
        });
        await sendUpdate({
          sessionId: state.id,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: {
              type: 'text',
              text: `Elicitation結果: action=${elicitRes.action}, content=${JSON.stringify(
                'content' in elicitRes ? (elicitRes.content ?? null) : null
              )}, capForm=${Boolean(elicitCap?.form)}, capUrl=${Boolean(elicitCap?.url)}`,
            },
          },
        });
        return { stopReason: 'end_turn' as const };
      }

      // [ELICITATION_URL]: simulate standard ACP elicitation/create (url mode) + optional elicitation/complete
      if (promptText.includes('[ELICITATION_URL]')) {
        const externalId = 'ext-elicit-123';
        if (promptText.includes('[AUTO_COMPLETE_URL]')) {
          void (async () => {
            await delay(80);
            if (state.cancelled) return;
            await ctx.client.notify(methods.client.elicitation.complete, {
              elicitationId: externalId,
            });
          })();
        }
        const elicitRes = await ctx.client.request(methods.client.elicitation.create, {
          sessionId: state.id,
          mode: 'url',
          elicitationId: externalId,
          url: 'https://example.com/auth',
          message: '外部認証を完了してください。',
        });
        await sendUpdate({
          sessionId: state.id,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: {
              type: 'text',
              text: `URL Elicitation結果: action=${elicitRes.action}`,
            },
          },
        });
        return { stopReason: 'end_turn' as const };
      }

      // [MULTI_TURN_BG]: Turn A background subagent finishes after Turn B starts (#2)
      if (promptText.includes('[MULTI_TURN_BG]')) {
        const subToolId = `tc-turn-a-${Date.now()}`;
        const childSessionId = `${state.id}-turn-a-sub`;
        await sendUpdate({
          sessionId: state.id,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: subToolId,
            name: 'invoke_subagent', title: 'invoke_subagent',
            kind: 'other',
            status: 'completed',
            rawInput: { Subagents: [{ TypeName: 'research', Role: 'TurnA Worker', Prompt: 'A' }] },
          },
        });
        await sendUpdate({
          sessionId: state.id,
          update: {
            sessionUpdate: 'subagent_update',
            sessionId: childSessionId,
            toolCallId: subToolId,
            title: 'TurnA Worker',
            state: { state: 'running' },
          },
        });
        await sendUpdate({
          sessionId: state.id,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'ターンA初期応答' },
          },
        });

        void (async () => {
          if (promptText.includes('[GATED_CHILD]')) {
            const deadline = Date.now() + 12_000;
            const releaseFile = path.join(state.cwd, '.acceptance-child-release');
            while (!fs.existsSync(releaseFile) && Date.now() < deadline) await delay(10);
            if (!fs.existsSync(releaseFile)) return;
            fs.rmSync(releaseFile);
          } else {
            await delay(150);
          }
          if (state.cancelled) return;
          if (promptText.includes('[ACCEPTANCE_WORKSPACE_A]')) {
            fs.writeFileSync(path.join(state.cwd, 'summary.md'), '# Workspace A\n');
          } else if (promptText.includes('[ACCEPTANCE_LATE_PROJECT_ARTIFACT]')) {
            fs.writeFileSync(path.join(state.cwd, 'late-background-output.md'), 'Late output\n');
          } else if (promptText.includes('[ACCEPTANCE_OVERLAP_PATH_ONLY_CHILD]')) {
            const target = path.join(state.cwd, 'overlap-path-only.md');
            const written = path.join(state.cwd, '.acceptance-child-path-written');
            const overwritten = path.join(state.cwd, '.acceptance-parent-overwrote-path');
            fs.writeFileSync(target, '# Earlier child bytes\n');
            fs.writeFileSync(written, '');
            const deadline = Date.now() + 8_000;
            while (!fs.existsSync(overwritten) && Date.now() < deadline) await delay(10);
            if (!fs.existsSync(overwritten)) return;
            fs.rmSync(overwritten);
            await ctx.client.request(methods.client.fs.writeTextFile, {
              sessionId: childSessionId,
              path: path.join(state.cwd, 'child-write-request.md'),
              content: '# Native child write request\n',
            });
            await sendUpdate({
              sessionId: childSessionId,
              update: {
                sessionUpdate: 'tool_call_update',
                toolCallId: `child-location-${childSessionId}`,
                title: 'Edit by older child (location only)',
                kind: 'edit',
                status: 'completed',
                locations: [{ path: target }],
              },
            });
          } else if (promptText.includes('[ACCEPTANCE_OVERLAP_WORKSPACE]')) {
            const childFile = path.join(state.cwd, 'older-child.md');
            const newText = '# Child A identified output\n';
            fs.writeFileSync(childFile, newText);
            fs.writeFileSync(path.join(state.cwd, 'overlap-unattributed.md'), '# Shared origin is unavailable\n');
            await sendUpdate({
              sessionId: childSessionId,
              update: {
                sessionUpdate: 'tool_call_update',
                toolCallId: `child-edit-${childSessionId}`,
                title: 'Edit older-child.md',
                kind: 'edit',
                status: 'completed',
                locations: [{ path: childFile }],
                content: [{ type: 'diff', path: childFile, newText }],
              },
            });
          }
          await sendUpdate({
            sessionId: childSessionId,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'ターンA子の遅延出力' },
            },
          });
          await sendUpdate({
            sessionId: state.id,
            update: {
              sessionUpdate: 'subagent_update',
              sessionId: childSessionId,
              toolCallId: subToolId,
              title: 'TurnA Worker',
              state: { state: 'idle', stopReason: 'end_turn' },
            },
          });
        })();

        return { stopReason: 'end_turn' as const };
      }

      // [BG_ELICITATION_CONCURRENT]: Turn 1 spawns a background subagent, finishes prompt,
      // then sends an unattributed elicitation/create while Turn 2 is active.
      if (promptText.includes('[BG_ELICITATION_CONCURRENT]')) {
        const subToolId = `tc-bg-elicit-${Date.now()}`;
        const childSessionId = `${state.id}-bg-elicit-sub`;
        await sendUpdate({
          sessionId: state.id,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: subToolId,
            name: 'invoke_subagent', title: 'invoke_subagent',
            kind: 'other',
            status: 'completed',
            rawInput: { Subagents: [{ TypeName: 'research', Role: 'BG Elicit Worker', Prompt: 'BG' }] },
          },
        });
        await sendUpdate({
          sessionId: state.id,
          update: {
            sessionUpdate: 'subagent_update',
            sessionId: childSessionId,
            toolCallId: subToolId,
            title: 'BG Elicit Worker',
            state: { state: 'running' },
          },
        });
        await sendUpdate({
          sessionId: state.id,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: '背景質問テスト開始' },
          },
        });

        void (async () => {
          await delay(150);
          if (state.cancelled) return;
          const bgRes = await ctx.client.request(methods.client.elicitation.create, {
            sessionId: state.id,
            mode: 'form',
            message: '背景タスクからの確認質問',
            requestedSchema: {
              type: 'object',
              properties: {
                answer: { type: 'string', title: '回答' },
              },
              required: ['answer'],
            },
          });
          if (state.cancelled) return;
          await sendUpdate({
            sessionId: childSessionId,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: {
                type: 'text',
                text: `背景Elicitation応答:${bgRes.action}:${JSON.stringify('content' in bgRes ? (bgRes.content ?? null) : null)}`,
              },
            },
          });
          await sendUpdate({
            sessionId: state.id,
            update: {
              sessionUpdate: 'subagent_update',
              sessionId: childSessionId,
              toolCallId: subToolId,
              title: 'BG Elicit Worker',
              state: { state: 'idle', stopReason: 'end_turn' },
            },
          });
        })();

        return { stopReason: 'end_turn' as const };
      }

      // [BG_MCP_RELOAD_TASK]: Turn 1 finishes prompt immediately while leaving a background
      // subagent active for 300ms so callers can test deferred reload across background tasks.
      if (promptText.includes('[BG_MCP_RELOAD_TASK]')) {
        const subToolId = `tc-bg-mcp-${Date.now()}`;
        const childSessionId = `${state.id}-bg-mcp-sub`;
        await sendUpdate({
          sessionId: state.id,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: subToolId,
            name: 'invoke_subagent', title: 'invoke_subagent',
            kind: 'other',
            status: 'completed',
            rawInput: { Subagents: [{ TypeName: 'research', Role: 'BG MCP Worker', Prompt: 'BG' }] },
          },
        });
        await sendUpdate({
          sessionId: state.id,
          update: {
            sessionUpdate: 'subagent_update',
            sessionId: childSessionId,
            toolCallId: subToolId,
            title: 'BG MCP Worker',
            state: { state: 'running' },
          },
        });
        await sendUpdate({
          sessionId: state.id,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: '背景タスク開始' },
          },
        });

        void (async () => {
          await delay(300);
          if (state.cancelled) return;
          await sendUpdate({
            sessionId: childSessionId,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: '背景タスク完了通知' },
            },
          });
          await sendUpdate({
            sessionId: state.id,
            update: {
              sessionUpdate: 'subagent_update',
              sessionId: childSessionId,
              toolCallId: subToolId,
              title: 'BG MCP Worker',
              state: { state: 'idle', stopReason: 'end_turn' },
            },
          });
        })();

        return { stopReason: 'end_turn' as const };
      }

      if (promptText.includes('[ACTIVITY_SEQUENCE]')) {
        const sequenceId = randomUUID();
        for (const [index, title] of ['pwd', 'rg --files'].entries()) {
          const toolCallId = `activity-command-${sequenceId}-${index}`;
          await sendUpdate({
            sessionId: state.id,
            update: { sessionUpdate: 'tool_call', toolCallId, kind: 'execute', title, status: 'in_progress' },
          });
          await sendUpdate({
            sessionId: state.id,
            update: { sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' },
          });
        }
        await sendUpdate({
          sessionId: state.id,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: '作業フォルダを確認しました。レポートを作成します。' },
          },
        });
      }

      if (promptText.includes('[UNTRACKED_CHILD_APPROVAL]')) {
        let received = 'protocol error';
        try {
          const result = await ctx.client.request(methods.client.session.requestPermission, {
            sessionId: 'untracked-native-child',
            toolCall: { toolCallId: 'child-first-notice', title: 'Untracked approval', status: 'pending' },
            options: [{ optionId: 'native-allow', name: '許可', kind: 'allow_once' }],
          });
          received = result.outcome.outcome;
        } catch { /* The client cannot bind this approval to a known native turn. */ }
        await sendUpdate({
          sessionId: state.id,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `Untracked approval: ${received}` } },
        });
        return { stopReason: 'end_turn' as const };
      }

      if (promptText.includes('[ACCEPTANCE_STOP_INTERACTIONS]')) {
        const permission = ctx.client.request(methods.client.session.requestPermission, {
          sessionId: state.id,
          toolCall: { toolCallId: 'stop-approval', title: '停止試験の承認', status: 'pending' },
          options: [{ optionId: 'allow_once', name: '今回のみ許可', kind: 'allow_once' }],
        });
        const question = ctx.client.request(methods.client.elicitation.create, {
          sessionId: state.id,
          mode: 'form',
          message: '停止試験の質問',
          requestedSchema: { type: 'object', properties: { note: { type: 'string', title: '備考' } } },
        });
        const [p, q] = await Promise.all([permission, question]);
        if (p.outcome.outcome !== 'cancelled' || q.action !== 'cancel') throw new Error('Stop sent a decision');
        const startLate = path.join(state.cwd, '.start-late-stop-interactions');
        const deadline = Date.now() + 18_000;
        while ((!fs.existsSync(startLate) || !state.cancelled) && Date.now() < deadline) await delay(20);
        if (!fs.existsSync(startLate) || !state.cancelled) throw new Error('Stop notification or late-request marker missing');
        fs.rmSync(startLate);
        const [latePermission, lateQuestion] = await Promise.all([
          ctx.client.request(methods.client.session.requestPermission, {
            sessionId: state.id,
            toolCall: { toolCallId: 'late-stop-approval', title: '停止後の承認', status: 'pending' },
            options: [{ optionId: 'allow_once', name: '今回のみ許可', kind: 'allow_once' }],
          }),
          ctx.client.request(methods.client.elicitation.create, {
            sessionId: state.id,
            mode: 'form',
            message: '停止後の質問',
            requestedSchema: { type: 'object', properties: { note: { type: 'string', title: '備考' } } },
          }),
        ]);
        fs.writeFileSync(path.join(state.cwd, '.late-stop-interactions-result'),
          latePermission.outcome.outcome + '/' + lateQuestion.action);
        const marker = path.join(state.cwd, '.end-stop-interactions');
        while (!fs.existsSync(marker) && Date.now() < deadline) await delay(20);
        if (!fs.existsSync(marker)) throw new Error('Stop completion marker missing');
        fs.rmSync(marker);
        return { stopReason: 'cancelled' as const };
      }

      if (promptText.includes('[NATIVE_QUESTION_WITHDRAWAL]')) {
        const first = new AbortController();
        const last = new AbortController();
        const question = (label: string, controller: AbortController) =>
          ctx.client.request(methods.client.elicitation.create, {
            sessionId: state.id,
            mode: 'form',
            message: '取り下げ試験の質問 ' + label,
            requestedSchema: { type: 'object', properties: { note: { type: 'string', title: '備考' } } },
          }, { cancellationSignal: controller.signal });
        const a = question('A', first);
        const b = question('B', last);
        const waitMarker = async (name: string) => {
          const marker = path.join(state.cwd, name);
          const deadline = Date.now() + 18_000;
          while (!fs.existsSync(marker) && Date.now() < deadline) await delay(20);
          if (!fs.existsSync(marker)) throw new Error('Question withdrawal fixture marker not received');
          fs.rmSync(marker);
        };
        await waitMarker('.withdraw-question-a');
        first.abort();
        const resultA = await a;
        await waitMarker('.withdraw-question-b');
        last.abort();
        const resultB = await b;
        await waitMarker('.end-question-withdrawal-turn');
        await sendUpdate({
          sessionId: state.id,
          update: { sessionUpdate: 'agent_message_chunk', content: {
            type: 'text', text: '質問の取消結果: ' + resultA.action + ' / ' + resultB.action,
          }},
        });
        return { stopReason: 'end_turn' as const };
      }

      if (promptText.includes('[NATIVE_PERMISSION_WITHDRAWAL]')) {
        const first = new AbortController();
        const last = new AbortController();
        const request = (label: string, controller: AbortController) =>
          ctx.client.request(methods.client.session.requestPermission, {
            sessionId: state.id,
            toolCall: { toolCallId: 'withdraw-' + label, title: '許可 ' + label, status: 'pending' },
            options: [{ optionId: 'allow_once', name: '今回のみ許可', kind: 'allow_once' }],
          }, { cancellationSignal: controller.signal });
        const a = request('A', first);
        const b = request('B', last);
        const waitMarker = async (name: string) => {
          const marker = path.join(state.cwd, name);
          const deadline = Date.now() + 14_000;
          while (!fs.existsSync(marker) && Date.now() < deadline) await delay(20);
          if (!fs.existsSync(marker)) throw new Error('Permission withdrawal fixture marker not received');
          fs.rmSync(marker);
        };
        await waitMarker('.withdraw-permission-a');
        first.abort();
        const resultA = await a;
        await waitMarker('.withdraw-permission-b');
        last.abort();
        const resultB = await b;
        await waitMarker('.end-withdrawal-turn');
        await sendUpdate({
          sessionId: state.id,
          update: { sessionUpdate: 'agent_message_chunk', content: {
            type: 'text', text: '取消結果: ' + resultA.outcome.outcome + ' / ' + resultB.outcome.outcome,
          }},
        });
        return { stopReason: 'end_turn' as const };
      }

      // Native MCP permission choices; the client must relay exactly one supplied ID.
      if (promptText.includes('[APPROVAL_CHILD_CANCEL_SCOPE]')) {
        const survivingId = state.id + '-approval-surviving';
        const withdrawingId = state.id + '-approval-withdrawing';
        const lateId = state.id + '-approval-during-root-stop';
        const announce = (sessionId: string, subState: object) => sendUpdate({
          sessionId: state.id, update: {
            sessionUpdate: 'subagent_update', sessionId, toolCallId: sessionId + '-launch', state: subState,
          } as never,
        });
        for (const sessionId of [survivingId, withdrawingId, lateId]) {
          await sendUpdate({ sessionId: state.id, update: {
            sessionUpdate: 'tool_call', toolCallId: sessionId + '-launch', name: 'invoke_subagent', title: 'invoke_subagent', status: 'completed',
          } });
          await announce(sessionId, { state: 'requires_action' });
        }
        const ask = (sessionId: string, label: string) => ctx.client.request(methods.client.session.requestPermission, {
          sessionId, toolCall: { toolCallId: sessionId + '-operation', title: label, status: 'pending' },
          options: [{ optionId: 'native-allow', name: '今回だけ許可', kind: 'allow_once' }],
        });
        const surviving = ask(survivingId, '続く子セッションの確認');
        const withdrawing = ask(withdrawingId, '取り下げる子セッションの確認');
        const root = await ask(state.id, '親セッションの確認');
        if (root.outcome.outcome !== 'cancelled') throw new Error('Root permission must receive a native cancellation');
        // This child asks while the outer native prompt is still in transit.
        // The actor sees the independent card before releasing the parent response.
        const late = ask(lateId, '停止中に届く子セッションの確認');
        const rootMayFinish = path.join(state.cwd, '.finish-parent-cancel-receipt');
        const finishDeadline = Date.now() + 15_000;
        while (!fs.existsSync(rootMayFinish) && Date.now() < finishDeadline) await delay(20);
        if (!fs.existsSync(rootMayFinish)) throw new Error('Parent cancellation receipt was not released');
        fs.rmSync(rootMayFinish);
        void (async () => {
          const withdrawFlag = path.join(state.cwd, '.cancel-child-approval');
          const outcomeFile = path.join(state.cwd, '.child-approval-outcomes');
          try {
            const deadline = Date.now() + 12_000;
            while (!fs.existsSync(withdrawFlag) && Date.now() < deadline) await delay(20);
            if (!fs.existsSync(withdrawFlag)) return;
            fs.rmSync(withdrawFlag);
            await announce(withdrawingId, { state: 'idle', stopReason: 'cancelled' });
            const [accepted, cancelled, lateAccepted] = await Promise.all([surviving, withdrawing, late]);
            fs.writeFileSync(outcomeFile, JSON.stringify({ accepted: accepted.outcome, cancelled: cancelled.outcome, lateAccepted: lateAccepted.outcome }));
            await announce(survivingId, { state: 'idle', stopReason: 'end_turn' });
            await announce(lateId, { state: 'idle', stopReason: 'end_turn' });
          } catch {
            // Test teardown can close ACP while the mock is independently active.
          }
        })();
        return { stopReason: 'cancelled' as const };
      }

      if (promptText.includes('[APPROVAL_CHILD_SCOPE]')) {
        const childId = `${state.id}-approval-child`;
        const nestedId = `${childId}-nested`;
        const launchId = `${childId}-launch`;
        const toolCallId = 'same-native-tool-id';
        const pathFor = (name: string) => path.join(state.cwd, name + '.txt');
        await sendUpdate({ sessionId: state.id, update: {
          sessionUpdate: 'tool_call', toolCallId: launchId, name: 'invoke_subagent', title: 'invoke_subagent', status: 'completed',
        } });
        await sendUpdate({ sessionId: state.id, update: {
          sessionUpdate: 'subagent_update', sessionId: childId, toolCallId: launchId, state: { state: 'running' },
        } as never });
        const nestedLaunchId = nestedId + '-launch';
        await sendUpdate({ sessionId: childId, update: {
          sessionUpdate: 'tool_call', toolCallId: nestedLaunchId, name: 'invoke_subagent', title: 'invoke_subagent', status: 'completed',
        } });
        await sendUpdate({ sessionId: childId, update: {
          sessionUpdate: 'subagent_update', sessionId: nestedId, toolCallId: nestedLaunchId, state: { state: 'running' },
        } as never });
        for (const [sessionId, label] of [[state.id, 'parent'], [childId, 'child'], [nestedId, 'nested']]) {
          await sendUpdate({sessionId, update: {
            sessionUpdate: 'tool_call', toolCallId, title: label + ' tool identity', kind: 'edit', status: 'pending',
            rawInput: { toolSummary: label + ' tool summary', marker: label + ' tool input' },
            locations: [{ path: pathFor(label) }],
            content: [{ type: 'diff', path: pathFor(label), oldText: label + ' before', newText: label + ' after' }],
          }});
        }
        for (const [sessionId, label] of [[childId, 'child'], [nestedId, 'nested'], [state.id, 'parent']]) {
          const outcome = await ctx.client.request(methods.client.session.requestPermission, {
            sessionId,
            toolCall: { toolCallId, ...(label === 'child' ? { locations: [], content: [] } : {}) },
            options: [{ optionId: label + '-deny', name: '変更しない', kind: 'reject_once' }],
          });
          if (outcome.outcome.outcome !== 'selected' || outcome.outcome.optionId !== label + '-deny') {
            throw new Error('Mock approval did not receive its native option ID');
          }
          await sendUpdate({ sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' } });
        }
        await sendUpdate({ sessionId: childId, update: {
          sessionUpdate: 'subagent_update', sessionId: nestedId, toolCallId: nestedLaunchId, state: null,
        } as never });
        await sendUpdate({ sessionId: state.id, update: {
          sessionUpdate: 'subagent_update', sessionId: childId, toolCallId: launchId, state: null,
        } as never });
        return { stopReason: 'end_turn' as const };
      }

      if (promptText.includes('[APPROVAL_TWO_HUNKS]')) {
        const file = path.join(state.cwd, 'preview-two-hunks.txt');
        const preview = [
          { type: 'diff' as const, path: file, oldText: '件数: 2', newText: '件数: 3' },
          { type: 'diff' as const, path: file, oldText: '表示: 月次', newText: '表示: 週次' },
        ];
        const toolCallId = 'preview-two-hunks';
        const initial = {
          toolCallId, title: 'Edit preview-two-hunks.txt', kind: 'edit' as const, status: 'pending' as const,
          rawInput: { toolSummary: 'レポートの二か所を編集' }, locations: [{ path: file }],
        };
        const sparse = promptText.includes('[APPROVAL_SPARSE]');
        if (sparse) {
          for (const [audience, text] of [
            ['assistant', 'assistant-only session chunk'],
            ['user', '公開セッションメッセージ'],
          ]) {
            await sendUpdate({ sessionId: state.id, update: {
              sessionUpdate: 'session_message_chunk', messageId: 'edit-preview-context',
              senderSessionId: state.id, done: audience === 'user',
              content: { type: 'text', text, annotations: { audience: [audience] } },
            } as never });
          }
          await sendUpdate({ sessionId: state.id, update: { sessionUpdate: 'tool_call', ...initial } });
          await sendUpdate({ sessionId: state.id, update: {
            sessionUpdate: 'tool_call_update', toolCallId, title: null, rawInput: null, locations: null,
            content: [
              ...preview,
              { type: 'content', content: { type: 'text', text: '公開の編集プレビュー', annotations: { audience: ['user'] } } },
              { type: 'content', content: { type: 'text', text: 'assistant-only sparse preview', annotations: { audience: ['assistant'] } } },
              { type: 'content', content: {
                type: 'resource', annotations: { audience: ['assistant'] },
                resource: { uri: 'file:///assistant-sparse-secret.txt', mimeType: 'text/plain', text: 'private resource body' },
              } },
            ],
          } });
        }
        const answer = await ctx.client.request(methods.client.session.requestPermission, {
          sessionId: state.id,
          toolCall: sparse ? { toolCallId } : { ...initial, content: preview },
          options: [
            { optionId: 'no-edit', name: '変更しない', kind: 'reject_once' },
            { optionId: 'allow-edit', name: '今回の編集を許可', kind: 'allow_once' },
          ],
        });
        if (answer.outcome.outcome === 'selected' && answer.outcome.optionId === 'allow-edit') {
          fs.writeFileSync(file, '件数: 3\n表示: 週次\n');
        }
        if (sparse) {
          await sendUpdate({ sessionId: state.id, update: { sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' } });
        }
        return { stopReason: state.cancelled ? 'cancelled' as const : 'end_turn' as const };
      }

      // Shapes observed in the native approval UI; no ACP diff block is assumed from a screenshot.
      const observedNativeCase = /\[NATIVE_APPROVAL_SHAPE_(CREATE|REPLACE|COMMAND)\]/.exec(promptText)?.[1];
      if (observedNativeCase) {
        const file = '/workspace/approval-example.txt';
        const command = observedNativeCase === 'COMMAND';
        await ctx.client.request(methods.client.session.requestPermission, {
          sessionId: state.id,
          toolCall: {
            toolCallId: `observed-native-${randomUUID()}`,
            title: command ? 'pwd' : 'File approval-example.txt',
            kind: command ? 'execute' : 'edit',
            status: 'pending',
            ...(command ? {} : { locations: [{ path: file }] }),
            rawInput: command
              ? { CommandLine: 'pwd', WaitMsBeforeAsync: 5000, toolSummary: '作業ディレクトリの確認' }
              : observedNativeCase === 'CREATE'
                ? { Content: 'line 1: before\nline 2: keep\n', Overwrite: true, Path: file }
                : { Path: file, Replacement: 'line 1: after', Target: 'line 1: before' },
          },
          options: [
            { optionId: 'observed-allow', name: 'Allow', kind: 'allow_once' },
            { optionId: 'observed-deny', name: 'Deny', kind: 'reject_once' },
          ],
        });
        return { stopReason: 'end_turn' as const };
      }

      if (promptText.includes('[COMMAND_APPROVAL]')) {
        const answer = await ctx.client.request(methods.client.session.requestPermission, {
          sessionId: state.id,
          toolCall: {
            toolCallId: `tc-command-${Date.now()}`, title: 'Run command', kind: 'execute', status: 'pending',
            rawInput: {
              ...(promptText.includes('[COMMAND_WITH_SUMMARY]') ? { toolSummary: '作業フォルダの情報を確認' } : {}),
              purpose: '作業フォルダの場所と状態を確認するため',
              command: 'pwd\nprintf "%s\\n" "two  spaces"',
              environment: { LANG: 'ja_JP.UTF-8' },
              urls: { notAUrlList: true },
            },
          },
          options: [
            { optionId: 'command-permit', name: '許可', kind: 'allow_once' },
            { optionId: 'command-deny', name: '拒否', kind: 'reject_once' },
          ],
        });
        const result = answer.outcome.outcome === 'selected' ? answer.outcome.optionId : answer.outcome.outcome;
        await sendUpdate({
          sessionId: state.id,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `選択: ${result}` } },
        });
        return { stopReason: 'end_turn' as const };
      }

      if (promptText.includes('[JAPANESE_FETCH_APPROVAL]')) {
        const answer = await ctx.client.request(methods.client.session.requestPermission, {
          sessionId: state.id,
          toolCall: {
            toolCallId: `tc-japanese-fetch-${Date.now()}`,
            title: 'Run mcp_tinyfish_fetch_content',
            kind: 'fetch',
            status: 'pending',
            rawInput: {
              purpose: '日本語の説明で取得内容を確認するため',
              toolSummary: 'サンプルページの取得',
              urls: ['https://example.com'],
            },
          },
          options: [
            { optionId: 'preview-allow-1', name: '許可', kind: 'allow_once' },
            ...(promptText.includes('[FETCH_OFFER_ALWAYS]') ? [{
              optionId: 'preview-allow-all', name: '常に許可', kind: 'allow_always' as const,
            }] : []),
            { optionId: 'preview-deny-1', name: '拒否', kind: 'reject_once' },
          ],
        });
        const result = answer.outcome.outcome === 'selected' ? answer.outcome.optionId : answer.outcome.outcome;
        await sendUpdate({
          sessionId: state.id,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `選択: ${result}` } },
        });
        return { stopReason: 'end_turn' as const };
      }

      if (promptText.includes('[MCP_PERMISSION]')) {
        const toolCallId = `tc-mcp-${Date.now()}`;
        const permRes = await ctx.client.request(methods.client.session.requestPermission, {
          sessionId: state.id,
          toolCall: {
            toolCallId,
            title: promptText.includes('[APPROVAL_NATIVE_TITLE]') ? '売上レポートの対象行を読み取る' : 'known_mcp: safe_fetch',
            name: 'mcp_known_mcp_safe_fetch',
            status: 'pending',
            rawInput: promptText.includes('[APPROVAL_LAYOUT_INPUT]')
              ? {
                  ServerName: 'known_mcp', ToolName: 'safe_fetch',
                  target: 'reports/' + '長いファイル名'.repeat(12) + '.csv',
                  filters: { columns: ['日付', '数量'], maxRows: 8 },
                  note: '  一行目\n二行目',
                }
              : {
                  ServerName: 'known_mcp',
                  ToolName: promptText.includes('[APPROVAL_UNCERTAIN_LABEL]') ? 'other_operation' : 'safe_fetch',
                },
          } as never,
          options: promptText.includes('[NATIVE_NO_CHOICES]') ? [] : [
            { optionId: 'allow_once', name: '今回のみ許可', kind: 'allow_once' },
            ...(promptText.includes('[NATIVE_ALWAYS]') ? [{
              optionId: 'allow_native_persist', name: '継続許可', kind: 'allow_always' as const,
            }] : []),
            { optionId: 'reject_once', name: '拒否', kind: 'reject_once' },
            ...(promptText.includes('[NATIVE_REJECT_ALWAYS]') ? [{
              optionId: 'reject_native_persist', name: '今後も拒否', kind: 'reject_always' as const,
            }] : []),
          ],
        });
        await sendUpdate({
          sessionId: state.id,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: {
              type: 'text',
              text:
                permRes.outcome.outcome === 'selected'
                  ? `MCP許可応答: optionId=${permRes.outcome.optionId}`
                  : `MCP許可キャンセル: ${permRes.outcome.outcome}`,
            },
          },
        });
        return { stopReason: 'end_turn' as const };
      }

      // Tool call & interactive permission check
      if (promptText.includes('[ACCEPTANCE_OVERLAP_PATH_ONLY_PARENT]')) {
        const written = path.join(state.cwd, '.acceptance-child-path-written');
        const deadline = Date.now() + 8_000;
        while (!fs.existsSync(written) && Date.now() < deadline) await delay(10);
        if (!fs.existsSync(written)) throw new Error('Child did not write the path before parent overwrite');
        fs.rmSync(written);
        fs.writeFileSync(path.join(state.cwd, 'overlap-path-only.md'), '# Newer parent bytes\n');
        fs.writeFileSync(path.join(state.cwd, '.acceptance-parent-overwrote-path'), '');
      }

      if (promptText.includes('[PERMISSION]')) {
        const toolCallId = `tc-${Date.now()}`;
        await sendUpdate({
          sessionId: state.id,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId,
            title: 'ワークスペースへレポートファイル created-by-tool.md を作成',
            kind: 'edit',
            status: 'pending',
            locations: [{ path: path.join(state.cwd, 'created-by-tool.md') }],
          },
        });

        const permRes = await ctx.client.request(methods.client.session.requestPermission, {
          sessionId: state.id,
          toolCall: {
            toolCallId,
            title: 'ファイル created-by-tool.md への書き込み許可',
            kind: 'edit',
            status: 'pending',
            locations: [{ path: path.join(state.cwd, 'created-by-tool.md') }],
          },
          options: [
            { optionId: 'allow_once', name: '今回のみ許可', kind: 'allow_once' },
            ...(promptText.includes('[NATIVE_ALWAYS]') ? [{
              optionId: 'allow_native_persist', name: '継続許可', kind: 'allow_always' as const,
            }] : []),
            { optionId: 'reject_once', name: '拒否', kind: 'reject_once' },
          ],
        });

        if (state.cancelled || permRes.outcome.outcome === 'cancelled') {
          await sendUpdate({
            sessionId: state.id,
            update: { sessionUpdate: 'tool_call_update', toolCallId, status: 'failed' },
          });
          return { stopReason: state.cancelled ? ('cancelled' as const) : ('refusal' as const) };
        }

        if (permRes.outcome.outcome === 'selected' && permRes.outcome.optionId.startsWith('allow')) {
          const targetPath = path.join(state.cwd, 'created-by-tool.md');
          const newText = `# Created with user permission\n\nAccount: ${auth?.label ?? 'anon'}\nModel: ${state.modelId}\n`;
          const created = !fs.existsSync(targetPath);
          await ctx.client.request(methods.client.fs.writeTextFile, {
            sessionId: state.id,
            path: targetPath,
            content: newText,
          });
          await sendUpdate({
            sessionId: state.id,
            update: {
              sessionUpdate: 'tool_call_update',
              toolCallId,
              status: 'completed',
              ...(created ? { content: [{ type: 'diff', path: targetPath, newText }] } : {}),
              rawOutput: { wrote: 'created-by-tool.md' },
            },
          });
        } else {
          await sendUpdate({
            sessionId: state.id,
            update: { sessionUpdate: 'tool_call_update', toolCallId, status: 'failed', rawOutput: { rejected: true } },
          });
          await sendUpdate({
            sessionId: state.id,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: '操作が拒否されたため、ファイルは作成しませんでした。' },
            },
          });
          return { stopReason: 'end_turn' as const };
        }
      }

      if (promptText.includes('[ACCEPTANCE_OVERLAP_PARENT_REWRITES]')) {
        const targetPath = path.join(state.cwd, 'older-child.md');
        const newText = '# Parent B replaced the child path\n';
        fs.writeFileSync(targetPath, newText);
        await sendUpdate({
          sessionId: state.id,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: `parent-overlap-edit-${state.id}`,
            title: 'Edit older-child.md',
            kind: 'edit',
            status: 'completed',
            locations: [{ path: targetPath }],
            content: [{ type: 'diff', path: targetPath, newText }],
          },
        });
      }

      // Generate sample artifacts inside workspace if requested
      if (promptText.includes('[ARTIFACT]')) {
        fs.writeFileSync(
          path.join(state.cwd, 'summary.md'),
          promptText.includes('[ACCEPTANCE_WORKSPACE_A]')
            ? '# Workspace A\n'
            : promptText.includes('[ACCEPTANCE_WORKSPACE_B]')
              ? '# Workspace B\n'
              : `# Summary Report\n\nGenerated by ${auth?.label ?? 'mock'} using \`${state.modelId}\`.\n`,
          'utf8'
        );
        fs.writeFileSync(
          path.join(state.cwd, 'metrics.csv'),
          'metric,value,unit\nlatency_ms,42,ms\nworkers,2,procs\n',
          'utf8'
        );
        fs.writeFileSync(
          path.join(state.cwd, 'widget.html'),
          '<!doctype html><html><body><h1>Isolated Preview</h1><script>document.body.dataset.rendered="ok";</script></body></html>',
          'utf8'
        );
      }

      // Simulate Antigravity CLI generated brain image stored under $HOME/.gemini/antigravity-cli/brain/<session>/
      let brainImageNotes = '';
      if (promptText.includes('[BRAIN_IMAGE]')) {
        const brainSessionDir = path.join(homeDir, '.gemini', 'antigravity-cli', 'brain', state.id);
        fs.mkdirSync(brainSessionDir, { recursive: true, mode: 0o700 });
        const brainImgPath = path.join(brainSessionDir, 'mock-brain-art.jpg');
        const minimalJpeg = Buffer.from([
          0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
          0x01, 0x01, 0x00, 0x48, 0x00, 0x48, 0x00, 0x00, 0xff, 0xd9,
        ]);
        fs.writeFileSync(brainImgPath, minimalJpeg);

        const imgToolId = `tc-img-${Date.now()}`;
        await sendUpdate({
          sessionId: state.id,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: imgToolId,
            title: `File ${brainImgPath}`,
            kind: 'edit',
            status: 'in_progress',
            rawInput: { Path: brainImgPath },
            locations: [{ path: brainImgPath }],
          },
        });
        await sendUpdate({
          sessionId: state.id,
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: imgToolId,
            status: 'completed',
            rawOutput: { path: brainImgPath },
          },
        });

        brainImageNotes = [
          '\nイラストを生成しました！',
          `\n\n![生成イラスト](${brainImgPath})`,
          `\n\n保存先: [mock-brain-art.jpg](file://${brainImgPath})`,
        ].join('');
      }

      // Inspect project context files cleanly if [CONTEXT_CHECK] is requested
      let contextNotes = '';
      if (promptText.includes('[CONTEXT_CHECK]')) {
        const ctxDir = path.join(state.cwd, '.project-context');
        const files = fs.existsSync(ctxDir) ? fs.readdirSync(ctxDir) : [];
        const samples = files.map((f) => `${f}: ${fs.readFileSync(path.join(ctxDir, f), 'utf8').trim()}`);
        contextNotes = `\n\n### プロジェクト共有参照確認\n- Instructions: ${state.systemPromptText ?? '(none)'}\n- Shared files:\n${samples.map((s) => `  - ${s}`).join('\n')}`;
      }

      const skillNote = matchedSkill
        ? `\nスキル \`/${matchedSkill.slug}\` (${matchedSkill.scope}) を適用しました: ${matchedSkill.instructions.split('\n')[0] || matchedSkill.name}`
        : '';

      const reply = [
        `[${auth?.label ?? 'mock'} | ${state.modelId}/${state.effortValue}] 受信メッセージ: "${promptText}"`,
        skillNote,
        promptText.includes('[ARTIFACT]')
          ? '\n生成物を作成しました: [summary.md](summary.md), [metrics.csv](metrics.csv), [widget.html](widget.html)'
          : '',
        promptText.includes('[PERMISSION]')
          ? '\n許可されたファイル [created-by-tool.md](created-by-tool.md) を作成しました。'
          : '',
        outsidePermissionNotes,
        brainImageNotes,
        contextNotes,
        '\n\n```ts\nexport const status = "ok";\n```',
      ].join('');

      // Stream in chunks to test real-time streaming & mid-stream join
      const chunkSize = 18;
      for (let i = 0; i < reply.length; i += chunkSize) {
        if (state.cancelled) return { stopReason: 'cancelled' as const };
        await sendUpdate({
          sessionId: state.id,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: reply.slice(i, i + chunkSize) },
          },
        });
        if (i === 0 && promptText.includes('[ACCEPTANCE_CHAT_STREAM]')) {
          // Keep the mock ACP stream open until a second product tab has joined.
          const releaseFile = path.join(state.cwd, '.acceptance-chat-stream-release');
          const deadline = Date.now() + 15_000;
          while (!fs.existsSync(releaseFile)) {
            if (state.cancelled) return { stopReason: 'cancelled' as const };
            if (Date.now() >= deadline) throw new Error('C01 mock ACP stream was not released');
            await delay(20);
          }
          fs.rmSync(releaseFile, { force: true });
        }
        await delay(15);
      }

      await sendUpdate({
        sessionId: state.id,
        update: {
          sessionUpdate: 'usage_update',
          used: 1200 + state.history.length * 100,
          size: 1_000_000,
        },
      });

      return { stopReason: 'end_turn' as const };
    });

  const stdinWeb = Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>;
  const stdoutWeb = Writable.toWeb(process.stdout) as unknown as WritableStream<Uint8Array>;
  app.connect(ndJsonStream(stdoutWeb, stdinWeb));
}

if (args.includes('--login')) {
  runCliLogin().then((code) => process.exit(code));
} else if (args[0] === 'auth' && args[1] === 'logout') {
  process.exit(runCliLogout());
} else if (args.includes('/usage')) {
  process.exit(runCliUsage());
} else {
  runAcpServer();
}
