import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { buildSyntheticPng } from '../../e2e/fixtures/syntheticAssets.js';
import { getAgyPermissionRules, updateAgyPermissionRules } from '../src/acp/profile-settings.js';
import { BUILTIN_ARTIFACT_MCP_NAME } from '../src/mcp/builtin-artifact-mcp.js';
import { createTestServer, registerAndSeedAgy, type TestApiClient } from './helpers/test-harness.js';

async function createChat(client: TestApiClient, title: string) {
  const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title });
  expect(created.status).toBe(201);
  return created.data.chat.id;
}

async function sendAndWait(client: TestApiClient, chatId: string, text: string) {
  const sent = await client.request<{ run: { id: string } }>('POST', `/api/chats/${chatId}/messages`, { text });
  expect(sent.status).toBe(202);
  const completion = await client.waitForFrame(
    (frame) => {
      const event = frame.event as { type?: string; runId?: string } | undefined;
      return frame.kind === 'event' && event?.type === 'run.finished' && event.runId === sent.data.run.id;
    },
    15_000,
  );
  const completed = completion.event as { payload?: { run?: { status: string } } };
  expect(completed.payload?.run?.status).toBe('completed');
  const detail = await client.request<{
    chat: { acpSessionId: string | null };
    messages: Array<{ role: string; contentText: string; status: string }>;
  }>('GET', `/api/chats/${chatId}`);
  expect(detail.status).toBe(200);
  const answer = detail.data.messages.filter((message) => message.role === 'assistant').at(-1);
  expect(answer?.status).toBe('completed');
  return { sessionId: detail.data.chat.acpSessionId, answer: answer!.contentText };
}

async function inspectMcp(client: TestApiClient, chatId: string) {
  const result = await sendAndWait(client, chatId, '[MCP_INSPECT_ALL]');
  const prefix = 'MCP_SERVERS_ALL:';
  expect(result.answer).toMatch(/^MCP_SERVERS_ALL:/);
  const servers = JSON.parse(result.answer.trim().slice(prefix.length)) as Array<{ name: string; url: string }>;
  return { sessionId: result.sessionId, servers };
}

it('[M01] fresh and restored chats keep required MCP first despite legacy toggles and preserve native permission choices', async () => {
  const srv = await createTestServer({ installDocRuntime: '0' });
  const clients: TestApiClient[] = [];
  try {
    const { client: admin } = await registerAndSeedAgy(srv, 'runtime_admin');
    const { client: user, userId } = await registerAndSeedAgy(srv, 'runtime_user');
    clients.push(admin, user);
    await user.connectWs();

    const external = { name: BUILTIN_ARTIFACT_MCP_NAME, url: 'https://93.184.216.34/fixture-mcp' };
    const registered = await admin.request('POST', '/api/mcp/servers', {
      ...external, scope: 'shared', transport: 'http', enabled: true,
    });
    expect(registered.status).toBe(201);
    const profileDir = srv.ctx.db.getAgyProfile(userId)!.profileDir;
    expect(getAgyPermissionRules(profileDir)).toEqual({ allow: [], ask: [], deny: [] });

    const requireBoth = (result: Awaited<ReturnType<typeof inspectMcp>>) => {
      expect(result.servers).toHaveLength(2);
      expect(result.servers[0]).toMatchObject({
        name: BUILTIN_ARTIFACT_MCP_NAME,
        url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/),
      });
      expect(result.servers[1]).toMatchObject(external);
    };
    const existingChat = await createChat(user, 'Session to restore');
    const initial = await inspectMcp(user, existingChat);
    expect(initial.sessionId).toBeTruthy();
    requireBoth(initial);

    // Fixtures represent pre-upgrade state, including real native allow/ask/deny choices.
    const native = updateAgyPermissionRules(profileDir, () => ({
      allow: [`mcp(${BUILTIN_ARTIFACT_MCP_NAME}/artifact_list)`],
      ask: [`mcp(${BUILTIN_ARTIFACT_MCP_NAME}/artifact_create)`],
      deny: [`mcp(${BUILTIN_ARTIFACT_MCP_NAME}/artifact_restore_bundle)`],
    }));
    const settings = path.join(profileDir, '.gemini', 'antigravity-cli', 'settings.json');
    const original = fs.readFileSync(settings, 'utf8');
    const stale = { enabled: false, disabledTools: ['artifact_list', 'artifact_restore_bundle'] };
    srv.ctx.db.setBuiltinMcpSettings('shared', stale);
    srv.ctx.db.setBuiltinMcpSettings(`profile:${userId}`, stale);
    srv.ctx.db.setBuiltinMcpSettings(`chat:${existingChat}`, stale);

    expect(await admin.request('PUT', '/api/mcp/builtin-artifact', { scope: 'shared', ...stale }))
      .toMatchObject({ status: 405, data: { error: 'BUILTIN_MCP_READONLY', message: expect.stringContaining('Antigravity') } });
    expect(await admin.request('GET', '/api/mcp/builtin-artifact'))
      .toMatchObject({ status: 200, data: { required: true } });

    await srv.ctx.acp.stopAllForUser(userId);
    const restored = await inspectMcp(user, existingChat);
    expect(restored.sessionId).toBe(initial.sessionId);
    requireBoth(restored);

    const freshChat = await createChat(user, 'Required tools in a fresh chat');
    const fresh = await inspectMcp(user, freshChat);
    expect(fresh.sessionId).not.toBe(initial.sessionId);
    requireBoth(fresh);
    expect(fs.readFileSync(settings, 'utf8')).toBe(original);
    expect(getAgyPermissionRules(profileDir)).toEqual(native);
  } finally {
    clients.forEach((client) => client.closeWs());
    await srv.cleanup();
  }
});

it('[P01] rejects a document rendition at the HTTP boundary while chat and existing viewer reads remain available, then accepts retry', async () => {
  const runtime = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-p01-worker-'));
  const venvBin = path.join(runtime, 'venv', 'bin');
  fs.mkdirSync(venvBin, { recursive: true });
  // Stub only the external worker executable. Use the real DocumentWorker,
  // sandbox runner, resource governor, rendering/cache route, ACP and viewer APIs.
  fs.writeFileSync(path.join(venvBin, 'python3'), '#!/bin/sh\nset -eu\ncp "$AGY_WORKER_IN_DIR/document" "$AGY_WORKER_OUT_DIR/result"\n', { mode: 0o700 });
  const srv = await createTestServer({
    docRuntimeDir: runtime,
    installDocRuntime: 'compact',
    docWorkerBudget: 1,
    sandboxMode: 'off',
    allowUnsandboxedDocWorkers: true,
  });
  let client: TestApiClient | undefined;
  try {
    ({ client } = await registerAndSeedAgy(srv, 'resource_user'));
    await client.connectWs();
    const chatId = await createChat(client, 'Chat still available during document work');
    const createFile = async (relPath: string, bytes: Uint8Array) => {
      const res = await client!.request<{ artifact: { id: string } }>('POST', `/api/chats/${chatId}/artifacts`, {
        relPath, contentBase64: Buffer.from(bytes).toString('base64'),
      });
      expect(res.status).toBe(201);
      return res.data.artifact.id;
    };
    const markdown = '# Resource isolation fixture\n';
    const sourceId = await createFile('notes.md', Buffer.from(markdown));
    const image = buildSyntheticPng(8, 8);
    const pngId = await createFile('snapshot.png', image);
    const render = `/api/files/${pngId}/render?regionX=0&regionY=0&regionWidth=1&regionHeight=1&regionUnit=norm`;

    const governor = srv.ctx.artifactService.governor;
    const holding = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const worker = governor.runWithBudget('python', async () => {
      holding.resolve();
      await release.promise;
    });
    try {
      await holding.promise;
      const [denied, viewer, turn] = await Promise.all([
        client.request<{ error: string }>('GET', render),
        client.request<string>('GET', `/api/files/${sourceId}/content`),
        sendAndWait(client, chatId, 'Still chatting while the rendition slot is occupied'),
      ]);
      expect(denied.status).toBe(503);
      expect(denied.data.error).toBe('RESOURCE_BUSY');
      expect(viewer.status).toBe(200);
      expect(viewer.data).toBe(markdown);
      expect(turn.answer).toContain('Still chatting while the rendition slot is occupied');
      expect(governor.getUsedWeight()).toBe(1);
    } finally {
      release.resolve();
      await worker;
    }
    expect(governor.getUsedWeight()).toBe(0);

    const rendering = await fetch(srv.baseUrl + render, {
      headers: { Cookie: client.cookieHeader },
    });
    expect(rendering.status).toBe(200);
    expect(rendering.headers.get('content-type')).toBe('image/png');
    expect(rendering.headers.get('x-artifact-revision')).toBe('1');
    expect(rendering.headers.get('x-artifact-sha256')).toMatch(/^[a-f0-9]{64}$/);
    expect(Buffer.from(await rendering.arrayBuffer())).toEqual(image);
    expect(governor.getUsedWeight()).toBe(0);
  } finally {
    client?.closeWs();
    try {
      await srv.cleanup();
    } finally {
      fs.rmSync(runtime, { recursive: true, force: true });
    }
  }
}, 30_000);
