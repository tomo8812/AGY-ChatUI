import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { temporaryMcpPermissionResponse } from '../src/acp/temporary-mcp-permission-compat.js';
import { updateAgyPermissionRules } from '../src/acp/profile-settings.js';
import type { ToolCallItem } from '../src/types.js';
import { createTestServer, registerAndBindAgy } from './helpers/test-harness.js';

const env = 'AGY_MCP_PERMISSION_COMPAT';
const tool: ToolCallItem = {
  toolCallId: 'tc-1', title: 'MCP call', name: 'mcp_known_mcp_safe_fetch', status: 'pending',
};
const options = [
  { optionId: 'real-allow', kind: 'allow_once', name: 'Allow' },
  { optionId: 'real-reject', kind: 'reject_once', name: 'Reject' },
];
const rule = 'mcp(known_mcp/safe_fetch)';
const selected = (optionId: string) => ({ outcome: { outcome: 'selected', optionId } });

describe('temporary MCP permission compatibility', () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    vi.stubEnv(env, '1');
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-permission-compat-'));
    file = path.join(dir, '.gemini', 'antigravity-cli', 'settings.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const write = (permissions: unknown) => fs.writeFileSync(file, JSON.stringify({ permissions }));
  const decide = (call = tool, names = ['known_mcp'], choices = options) =>
    temporaryMcpPermissionResponse(dir, call, choices, names);

  it('rereads the settings on every request and does not modify them', () => {
    expect(decide()).toBeNull();
    expect(fs.existsSync(file)).toBe(false);
    write({ allow: [rule] });
    const original = fs.readFileSync(file);
    expect(decide()).toEqual(selected('real-allow'));
    expect(fs.readFileSync(file)).toEqual(original);
    write({ allow: ['mcp(*)'], ask: [rule] });
    expect(decide()).toBeNull();
    write({ allow: [rule], ask: ['mcp(*)'], deny: ['mcp(known_mcp/*)'] });
    expect(decide()).toEqual(selected('real-reject'));
    write({ allow: ['mcp(known_mcp/*)'] });
    expect(decide()).toEqual(selected('real-allow'));
    write({ allow: [] });
    expect(decide()).toBeNull();
  });

  it('uses one rule path for any registered MCP, including the built-in', () => {
    write({ allow: ['mcp(agy_artifact/rich_create)'] });
    expect(decide({ ...tool, name: 'mcp__agy_artifact__rich_create' }, ['agy_artifact']))
      .toEqual(selected('real-allow'));
    write({ deny: ['mcp(*)'] });
    expect(decide({ ...tool, name: 'call_mcp_tool', rawInput: { ServerName: 'known_mcp', ToolName: 'safe_fetch' } }))
      .toEqual(selected('real-reject'));
  });

  it('does not guess identity or override unrelated requests', () => {
    write({ allow: ['mcp(*)'] });
    expect(decide(tool, ['known', 'known_mcp'])).toBeNull();
    expect(decide(tool, ['unregistered'])).toBeNull();
    expect(decide({ ...tool, name: 'run_command', rawInput: { ServerName: 'known_mcp', ToolName: 'safe_fetch' } })).toBeNull();
    expect(decide({ ...tool, toolCallId: 'interaction_1' })).toBeNull();
    expect(decide({ ...tool, name: 'call_mcp_tool', rawInput: { ServerName: 'known_mcp', serverName: 'other', ToolName: 'safe_fetch' } })).toBeNull();
    expect(decide(tool, ['known_mcp'], options.slice(0, 1))).toBeNull();
    expect(decide(tool, ['known_mcp'], [...options, { ...options[0]! }])).toBeNull();
    vi.stubEnv(env, '0');
    expect(decide()).toBeNull();
  });

  it('relays malformed or unsupported policy instead of auto-allowing', () => {
    fs.writeFileSync(file, '{');
    expect(decide()).toBeNull();
    write({ allow: [rule], deny: 'mcp(*)' });
    expect(decide()).toBeNull();
    write({ allow: [rule], ask: ['mcp(known_mcp/safe_*)'] });
    expect(decide()).toBeNull();
  });

  it('replies to real ACP mock requests before creating pending permissions and preserves the manual path', async () => {
    const srv = await createTestServer({ allowPrivateMcpUrls: true });
    try {
      const { client, userId } = await registerAndBindAgy(srv.baseUrl, 'alice', 'user:alice@gmail.com');
      await client.connectWs();
      const mcp = await client.request<{ server: { id: string } }>('POST', '/api/mcp/servers', {
        name: 'known_mcp', scope: 'profile', transport: 'http', url: 'http://127.0.0.1:4999/mcp',
      });
      expect(mcp.status).toBe(201);
      srv.ctx.db.updateMcpServer(mcp.data.server.id, {
        discoveredToolsJson: JSON.stringify([{ name: 'safe_fetch', description: 'Safe fetch' }]),
      });
      const { data: { chat } } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', {});
      const profile = srv.ctx.db.getAgyProfile(userId)!;
      const url = `/api/chats/${chat.id}`;
      const send = async () => {
        const response = await client.request<{ run: { id: string } }>('POST', `${url}/messages`, { text: '[MCP_PERMISSION]' });
        return response.data.run.id;
      };
      const forRun = (type: string, runId: string) => (frame: { kind: string; [key: string]: unknown }) => {
        const event = frame.event as { type?: string; runId?: string; payload?: { run?: { id: string } } } | undefined;
        return frame.kind === 'event' && event?.type === type && (event.runId === runId || event.payload?.run?.id === runId);
      };
      for (const [policy, expected] of [
        [{ allow: [rule], ask: [], deny: [] }, 'allow_once'],
        [{ allow: [rule], ask: [], deny: [rule] }, 'reject_once'],
      ] as const) {
        updateAgyPermissionRules(profile.profileDir, () => ({
          allow: [...policy.allow], ask: [...policy.ask], deny: [...policy.deny],
        }));
        const runId = await send();
        await client.waitForFrame(forRun('run.finished', runId));
        expect(client.wsFrames.some(forRun('permission.requested', runId))).toBe(false);
        const detail = await client.request<{ messages: Array<{ contentText: string }> }>('GET', url);
        expect(detail.data.messages.at(-1)?.contentText).toContain(`MCP許可応答: optionId=${expected}`);
        expect(srv.ctx.db.listPendingPermissionsForChat(userId, chat.id)).toHaveLength(0);
        expect(JSON.parse(srv.ctx.db.getMcpServerById(mcp.data.server.id)!.alwaysAllowToolsJson)).toEqual([]);
      }
      updateAgyPermissionRules(profile.profileDir, () => ({ allow: [rule], ask: [rule], deny: [] }));
      const runId = await send();
      const frame = await client.waitForFrame(forRun('permission.requested', runId));
      const permission = (frame.event as { payload: { permission: { id: string } } }).payload.permission;
      expect((await client.request('POST', `${url}/permissions/${permission.id}`, { optionId: 'reject_once' })).status).toBe(200);
      await client.waitForFrame(forRun('run.finished', runId));
      client.closeWs();
    } finally {
      await srv.cleanup();
    }
  });
});
