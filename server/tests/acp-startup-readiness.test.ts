import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { createTestServer, registerAndSeedAgy } from './helpers/test-harness.js';

type ChatStart = {
  chat: { id: string; acpSessionId: string | null };
  sessionOptions: unknown;
  sessionRestoreError?: unknown;
  builtinReadinessError?: { code: string; message: string };
};

function processExited(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (cause) {
    return (cause as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

for (const phase of ['initialize', 'session/new', 'session/load', 'session/resume', 'session/set_config_option'] as const) {
  it(`[B01] bounds a stalled ${phase}, releases the child, and allows retry without discarding the saved session`, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-readiness-fixture-'));
    const phaseFile = path.join(dir, 'phase');
    const pausedFile = path.join(dir, 'paused');
    const mockAgentPath = path.join(dir, 'test-agent.cjs');
    fs.writeFileSync(phaseFile, '');
    fs.writeFileSync(mockAgentPath, `
      const fs = require('node:fs');
      const rl = require('node:readline').createInterface({ input: process.stdin });
      const phaseFile = ${JSON.stringify(phaseFile)};
      const pausedFile = ${JSON.stringify(pausedFile)};
      const capabilities = { loadSession: ${phase !== 'session/resume'}, sessionCapabilities: { resume: {} }, mcpCapabilities: { http: true } };
      const model = { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'original',
        options: [{ value: 'original', name: 'Original' }, { value: 'requested', name: 'Requested' }] };
      let startingInteraction;
      rl.on('line', (line) => {
        const request = JSON.parse(line);
        if (request.id === undefined) return;
        const phase = fs.readFileSync(phaseFile, 'utf8');
        if (request.id === 'early-human' && startingInteraction !== undefined) {
          // Even a client that replies to the native human interaction must
          // not let premature startup appear ready to its HTTP caller.
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: startingInteraction,
            result: { configOptions: [model] } }) + '\\n');
          return;
        }
        const humanKind = ['permission', 'elicitation'].find(kind => request.method + ':early-' + kind === phase);
        if (humanKind) {
          startingInteraction = request.id;
          const sessionId = request.params.sessionId;
          const params = humanKind === 'permission'
            ? { sessionId, toolCall: { toolCallId: 'native-early', title: 'Native startup approval' },
                options: [{ optionId: 'accept-native', name: 'Approve', kind: 'allow_once' }] }
            : { sessionId, mode: 'form', message: 'Native startup question', requestedSchema: { type: 'object', properties: {} } };
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 'early-human',
            method: humanKind === 'permission' ? 'session/request_permission' : 'elicitation/create', params }) + '\\n');
          return;
        }
        if (request.method + ':mcp-unavailable' === phase) {
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id,
            error: { code: -32002, message: 'MCP session not found' } }) + '\\n');
          return;
        }
        if (request.method + ':auth-required' === phase) {
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id,
            error: { code: -32000, message: 'Authentication required' } }) + '\\n');
          return;
        }
        if (request.method === phase) {
          fs.writeFileSync(pausedFile, String(process.pid));
          return;
        }
        let result;
        switch (request.method) {
          case 'initialize': result = { protocolVersion: request.params.protocolVersion, agentCapabilities: capabilities }; break;
          case 'session/new': result = { sessionId: 'test-session-' + process.pid, configOptions: [model] }; break;
          case 'session/load':
          case 'session/resume': result = { configOptions: [model] }; break;
          case 'session/set_config_option': result = { configOptions: [{ ...model, currentValue: request.params.value }] }; break;
          default: result = {};
        }
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\\n');
      });
    `);
    const server = await createTestServer({ mockAgentPath, installDocRuntime: 'off' });
    // A short per-fixture deadline; product sessions use their normal deadline.
    (server.ctx.acp as unknown as { startupTimeoutMs: number }).startupTimeoutMs = 1_250;
    const { client, userId } = await registerAndSeedAgy(server, 'startup_timeout');
    const actualBind = server.ctx.mcpService.bindBuiltinArtifactServer.bind(server.ctx.mcpService);
    const revoked = vi.fn();
    const bindProbe = vi.spyOn(server.ctx.mcpService, 'bindBuiltinArtifactServer').mockImplementation(async (...args) => {
      const binding = await actualBind(...args);
      return binding && { ...binding, revoke: () => { revoked(); binding.revoke(); } };
    });
    try {
      const restore = phase === 'session/load' || phase === 'session/resume';
      if (!restore) fs.writeFileSync(phaseFile, phase);
      const created = await client.request<ChatStart>('POST', '/api/chats', phase === 'session/set_config_option'
        ? { modelId: 'requested' } : {});
      expect(created.status).toBe(restore ? 201 : 503);
      const chatId = created.data.chat.id;
      const url = `/api/chats/${chatId}`;
      const previousId = created.data.chat.acpSessionId;
      if (restore) {
        expect(previousId).toBeTruthy();
        await server.ctx.acp.stopChatWorker(userId, chatId);
        revoked.mockClear();
        fs.writeFileSync(phaseFile, phase);
        const failure = await client.request<ChatStart>('GET', url);
        expect(failure.data).not.toHaveProperty('sessionRestoreError');
        expect(failure.data.builtinReadinessError?.code).toBe('ACP_STARTUP_UNAVAILABLE');
        expect(failure.data.builtinReadinessError?.message).toMatch(/同じチャットで再試行/);
      } else {
        expect(previousId).toBeNull();
        expect(created.data.sessionOptions).toBeNull();
        expect(created.data.builtinReadinessError?.code).toBe('ACP_STARTUP_UNAVAILABLE');
      }
      const pausedPid = Number(fs.readFileSync(pausedFile, 'utf8'));
      expect(server.ctx.db.getChat(userId, chatId)?.acpSessionId).toBe(previousId);
      expect(server.ctx.acp.hasLiveWorker(userId, chatId)).toBe(false);
      if (phase !== 'initialize') expect(revoked).toHaveBeenCalled();
      await vi.waitFor(() => expect(processExited(pausedPid)).toBe(true), { timeout: 2500 });
      if (phase === 'session/load') {
        fs.writeFileSync(phaseFile, phase + ':mcp-unavailable');
        const transient = await client.request<ChatStart>('GET', url);
        expect(transient.data).not.toHaveProperty('sessionRestoreError');
        expect(transient.data.builtinReadinessError?.code).toBe('ACP_STARTUP_UNAVAILABLE');
        expect(server.ctx.db.getChat(userId, chatId)?.acpSessionId).toBe(previousId);
        for (const kind of ['permission', 'elicitation']) {
          fs.writeFileSync(phaseFile, phase + ':early-' + kind);
          const early = await client.request<{ error: string; message: string }>('POST', url + '/session/retry', {});
          expect(early.status, kind).toBe(503);
          expect(early.data.message, kind).toContain('公式 Antigravity 側で確認');
          expect(server.ctx.db.getChat(userId, chatId)?.acpSessionId).toBe(previousId);
          expect(server.ctx.db.listPendingPermissionsForChat(userId, chatId)).toEqual([]);
          expect(server.ctx.db.listPendingElicitationsForChat(userId, chatId)).toEqual([]);
        }
      }
      fs.writeFileSync(phaseFile, '');
      const retry = await client.request<ChatStart>('POST', url + '/session/retry', {});
      expect(retry.status).toBe(200);
      expect(retry.data.sessionOptions).toBeTruthy();
      if (restore) expect(retry.data.chat.acpSessionId).toBe(previousId);
      else expect(retry.data.chat.acpSessionId).toBeTruthy();
      if (phase === 'session/load') {
        await server.ctx.acp.stopChatWorker(userId, chatId);
        fs.writeFileSync(phaseFile, phase + ':auth-required');
        const expired = await client.request<ChatStart>('GET', url);
        expect(expired.data).not.toHaveProperty('sessionRestoreError');
        expect(expired.data.builtinReadinessError?.message).toContain('公式認証');
        expect(server.ctx.db.getAgyProfile(userId)?.authStatus).toBe('unauthenticated');
        expect(server.ctx.db.getChat(userId, chatId)?.acpSessionId).toBe(previousId);
      } else if (phase === 'session/set_config_option') {
        fs.writeFileSync(phaseFile, phase + ':auth-required');
        const expired = await client.request<ChatStart>('POST', '/api/chats', { modelId: 'requested' });
        expect(expired.data.chat.acpSessionId).toBeNull();
        expect(expired.data.builtinReadinessError?.message).toContain('公式認証');
        expect(server.ctx.db.getAgyProfile(userId)?.authStatus).toBe('unauthenticated');
      }
    } finally {
      bindProbe.mockRestore();
      await server.cleanup();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 12_000);
}
