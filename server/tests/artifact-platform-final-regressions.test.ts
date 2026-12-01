import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { loadConfig } from '../src/config.js';
import { RenderCacheManager } from '../src/artifacts/render-cache.js';
import { ResourceGovernor } from '../src/artifacts/resource-governor.js';
import { DocWorkerSandbox } from '../src/artifacts/sandbox-worker.js';
import { BUILTIN_ARTIFACT_TOOLS } from '../src/mcp/builtin-artifact-mcp.js';
import { createTestServer, registerAndSeedAgy } from './helpers/test-harness.js';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

describe('Artifact Platform Final Review Regressions (A02, A03, A04, A08, A15, A16, A18)', () => {
  it('A02 & A04: RenderCache uses /work/in & /work/out under bwrap, protects newly rendered entry from self-eviction, and rejects single outputs exceeding cache budget without ENOENT', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-render-cache-reg-'));
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const cfg = loadConfig({ dataRoot: tmp, artifactCacheMaxMb: 1 });
    const gov = new ResourceGovernor(cfg, () => 2048);
    const sandbox = new DocWorkerSandbox(cfg, gov);
    vi.spyOn(sandbox, 'getIsolationStatus').mockReturnValue('bwrap');
    const runSpy = vi.spyOn(sandbox, 'run').mockResolvedValue({
      exitCode: 0,
      signal: null,
      stdout: '',
      stderr: '',
      outputBuffer: Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n'),
      isolation: 'bwrap',
    });

    const cache = new RenderCacheManager(cfg, sandbox);
    const srcPptx = path.join(tmp, 'deck.pptx');
    fs.writeFileSync(srcPptx, Buffer.from('PK\x03\x04dummy-pptx'));

    const pdfPath = await cache.renderPresentationToPdf({
      artifactId: 'art-pptx',
      revision: 1,
      sourceAbsPath: srcPptx,
      sourceFilename: 'deck.pptx',
      sourceSha256: 'abc123',
    });
    expect(pdfPath).toBeTruthy();
    expect(fs.existsSync(pdfPath!)).toBe(true);
    expect(runSpy).toHaveBeenCalledTimes(1);
    const callArg = runSpy.mock.calls[0][0];
    expect(callArg.args).toContain('/work/out');
    expect(callArg.args).toContain('/work/in/deck.pptx');
    expect(callArg.args).not.toContain('/out');
    expect(callArg.args).not.toContain('/in/deck.pptx');

    // A04: Single output exceeding artifactCacheMaxMb (1MB) must fail cleanly instead of self-evicting and returning ENOENT
    const oversized = await cache.getOrRender({
      keyInput: { artifactId: 'art-big', revision: 1, sha256: 'big1', dependencyManifestHash: null, variant: 'big' },
      ext: '.png',
      produce: async (tmpTarget) => {
        fs.writeFileSync(tmpTarget, Buffer.alloc(1_200_000, 0x41));
        return true;
      },
    });
    expect(oversized).toBeNull();

    // A04: Output within budget (600KB) evicts older entries if needed, but NEVER self-evicts
    const within1 = await cache.getOrRender({
      keyInput: { artifactId: 'art-fit-1', revision: 1, sha256: 'f1', dependencyManifestHash: null, variant: 'v1' },
      ext: '.png',
      produce: async (tmpTarget) => {
        fs.writeFileSync(tmpTarget, Buffer.alloc(600_000, 0x42));
        return true;
      },
    });
    expect(within1 && fs.existsSync(within1)).toBe(true);
    const within2 = await cache.getOrRender({
      keyInput: { artifactId: 'art-fit-2', revision: 1, sha256: 'f2', dependencyManifestHash: null, variant: 'v1' },
      ext: '.png',
      produce: async (tmpTarget) => {
        fs.writeFileSync(tmpTarget, Buffer.alloc(600_000, 0x43));
        return true;
      },
    });
    expect(within2 && fs.existsSync(within2)).toBe(true);
  });

  it('A03: rejects cross-FS destination sub-mounts with 503 UNSUPPORTED_CROSS_FS_STORAGE and aborts journal cleanly', async () => {
    const srv = await createTestServer({ sandboxMode: 'off', installDocRuntime: '0' });
    cleanups.push(srv.cleanup);
    const { client, userId } = await registerAndSeedAgy(srv, 'crossfs_user', 'crossfs-code');
    const chatRes = await client.request<{ chat: { id: string; workspaceDir: string } }>('POST', '/api/chats', { title: 'CrossFS Chat' });
    const chatId = chatRes.data.chat.id;
    const subDir = path.join(chatRes.data.chat.workspaceDir, 'mounted-sub');
    fs.mkdirSync(subDir, { recursive: true });

    // Simulate rootDir on same FS as staging, but nested sub-mount on a different FS
    srv.ctx.artifactService.setSameFsCheckOverride((_stage, target) => !target.endsWith('mounted-sub'));
    await expect(
      srv.ctx.artifactService.createArtifact({
        userId,
        scopeKind: 'chat',
        chatId,
        relPath: 'mounted-sub/report.md',
        content: Buffer.from('# report\n'),
        actorKind: 'user',
        actorId: userId,
      })
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_CROSS_FS_STORAGE', statusCode: 503 });

    // No unresolved journal left behind
    const pendingJournals = srv.ctx.db.db
      .prepare("SELECT * FROM artifact_commit_journal WHERE state NOT IN ('aborted', 'db_committed')")
      .all();
    expect(pendingJournals).toEqual([]);
  });

  it('A08: live permission revocation during edit_request_get leaves zero persistent DB or sync mutations', async () => {
    const srv = await createTestServer({ sandboxMode: 'off', installDocRuntime: '0' });
    cleanups.push(srv.cleanup);
    const { client, userId } = await registerAndSeedAgy(srv, 'revoke_user', 'revoke-code');
    const chatId = (await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Revoke Chat' })).data.chat.id;
    const { artifact } = await srv.ctx.artifactService.createArtifact({
      userId,
      scopeKind: 'chat',
      chatId,
      relPath: 'doc.md',
      content: Buffer.from('# Title\n\nTarget paragraph.\n'),
      actorKind: 'user',
      actorId: userId,
    });
    const rangeRes = await client.request<{
      expectedSnippetHash: string;
      contextBeforeHash: string;
      contextAfterHash: string;
      occurrenceIndex: number;
    }>('GET', `/api/files/${artifact.id}/range?startLine=3&endLine=3&targetHashes=true`);
    const createdReq = await client.request<{ request: { id: string } }>('POST', `/api/chats/${chatId}/edit-requests`, {
      targetKind: 'artifact',
      artifactId: artifact.id,
      selector: {
        kind: 'md_text_range',
        baseRevision: 1,
        startLine: 3,
        endLine: 3,
        expectedSnippetHash: rangeRes.data.expectedSnippetHash,
        contextBeforeHash: rangeRes.data.contextBeforeHash,
        contextAfterHash: rangeRes.data.contextAfterHash,
        occurrenceIndex: rangeRes.data.occurrenceIndex,
      },
      instruction: 'Rewrite paragraph',
    });
    const sendRes = await client.request('POST', `/api/chats/${chatId}/edit-requests/send-batch`, {
      requestIds: [createdReq.data.request.id],
      clientMessageId: crypto.randomUUID(),
    });
    expect(sendRes.status).toBe(200);

    await expect.poll(() => srv.ctx.db.getActiveRunForChat(userId, chatId), { timeout: 12_000 }).toBeNull();

    const syncCountBefore = (
      srv.ctx.db.db
        .prepare("SELECT COUNT(*) as c FROM sync_events WHERE user_id = ? AND event_type LIKE 'edit_request.%'")
        .get(userId) as { c: number }
    ).c;
    let authCalls = 0;
    await expect(
      srv.ctx.editRequestService.getForAgent(userId, chatId, createdReq.data.request.id, () => {
        authCalls += 1;
        if (authCalls >= 2) {
          throw new Error('REVOKED_MID_FLIGHT');
        }
      })
    ).rejects.toThrow('REVOKED_MID_FLIGHT');

    const row = srv.ctx.db.db
      .prepare('SELECT status, agent_base_revision FROM ai_edit_requests WHERE id = ?')
      .get(createdReq.data.request.id) as { status: string; agent_base_revision: number | null };
    expect(row.status).toBe('sent');
    expect(row.agent_base_revision).toBeNull();
    const syncCountAfter = (
      srv.ctx.db.db
        .prepare("SELECT COUNT(*) as c FROM sync_events WHERE user_id = ? AND event_type LIKE 'edit_request.%'")
        .get(userId) as { c: number }
    ).c;
    expect(syncCountAfter).toBe(syncCountBefore);
  });

  it('A15: saveArtifactAs honors idempotency before existence check and leaves no unedited orphan copy when structured edit fails', async () => {
    const srv = await createTestServer({ sandboxMode: 'off', installDocRuntime: '0' });
    cleanups.push(srv.cleanup);
    const { client, userId } = await registerAndSeedAgy(srv, 'saveas_user', 'saveas-code');
    const chatId = (await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'SaveAs Chat' })).data.chat.id;
    const { artifact: src } = await srv.ctx.artifactService.createArtifact({
      userId,
      scopeKind: 'chat',
      chatId,
      relPath: 'orig.md',
      content: Buffer.from('# Original\n\nLine 3\n'),
      actorKind: 'user',
      actorId: userId,
    });

    // 1) Structured edit failure leaves NO unedited copy on disk or DB
    await expect(
      srv.ctx.artifactService.saveArtifactAs({
        userId,
        artifactId: src.id,
        filename: 'failed-copy.md',
        operations: [{ op: 'nonexistent_op_should_fail' }],
        idempotencyKey: 'saveas-fail-1',
      })
    ).rejects.toThrow();
    expect(srv.ctx.db.findArtifactByRelPath(userId, chatId, 'failed-copy.md')).toBeNull();

    // 2) Completed saveArtifactAs retry with same idempotencyKey returns committed artifact (not 409 filename_exists)
    const first = await srv.ctx.artifactService.saveArtifactAs({
      userId,
      artifactId: src.id,
      filename: 'copied.md',
      operations: [{ op: 'replace_source', content: '# Copied\n' }],
      idempotencyKey: 'saveas-ok-1',
    });
    const retry = await srv.ctx.artifactService.saveArtifactAs({
      userId,
      artifactId: src.id,
      filename: 'copied.md',
      operations: [{ op: 'replace_source', content: '# Copied\n' }],
      idempotencyKey: 'saveas-ok-1',
    });
    expect(retry.artifact.id).toBe(first.artifact.id);
    expect(retry.artifact.revision).toBe(1);

    // 3) Reusing same idempotencyKey with different payload throws 409 IDEMPOTENCY_KEY_REUSE_MISMATCH
    await expect(
      srv.ctx.artifactService.saveArtifactAs({
        userId,
        artifactId: src.id,
        filename: 'copied.md',
        operations: [{ op: 'replace_source', content: '# Different\n' }],
        idempotencyKey: 'saveas-ok-1',
      })
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSE_MISMATCH', statusCode: 409 });
  });

  it('A16: built-in MCP exposes all 21 tools within eager budget, marks rich_create alwaysLoad with complete schema/guidance, and shares contract with rich_capabilities', async () => {
    const srv = await createTestServer({ sandboxMode: 'off', installDocRuntime: '0' });
    cleanups.push(srv.cleanup);
    const { client, userId } = await registerAndSeedAgy(srv, 'mcp_contract_user', 'mcp-code');
    const chatId = (await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'MCP Contract Chat' })).data.chat.id;

    const bound = await srv.ctx.mcpService.bindBuiltinArtifactServer(
      { userId, chatId, tentativeTurn: () => null },
      []
    );
    expect(bound).toBeTruthy();
    cleanups.push(() => bound!.revoke());

    const headers: Record<string, string> = {};
    for (const h of bound!.server.headers) headers[h.name] = h.value;
    const mcpClient = new Client({ name: 'test-client', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(bound!.server.url), {
      requestInit: { headers },
    });
    await mcpClient.connect(transport);
    cleanups.push(async () => {
      await mcpClient.close();
    });

    // Server instructions present for native MCP initialization
    const instructions = mcpClient.getInstructions() ?? '';
    expect(instructions).toContain('rich_create');
    expect(instructions).toContain('Design & quality');
    expect(instructions).toContain('Honesty & embedding');

    const listed = await mcpClient.listTools();
    const names = listed.tools.map((t) => t.name).sort();
    expect(names).toEqual(Object.keys(BUILTIN_ARTIFACT_TOOLS).sort());
    expect(names.length).toBe(21);

    // Total tools/list payload stays within agy acp's ~16KB eager budget so zero tools are evicted
    const totalToolJsonBytes = Buffer.byteLength(JSON.stringify(listed.tools), 'utf8');
    expect(totalToolJsonBytes).toBeLessThan(16_000);

    const richCreate = listed.tools.find((t) => t.name === 'rich_create')!;
    const richValidate = listed.tools.find((t) => t.name === 'rich_validate')!;
    expect(richCreate._meta?.['antigravity/alwaysLoad']).toBe(true);
    expect(richValidate._meta?.['antigravity/alwaysLoad']).toBeUndefined();
    expect(richCreate.description).toContain('DOC:');
    expect(richCreate.description).toContain('NODES:');
    expect(richCreate.description).toContain('ACTIONS:');
    expect(richCreate.description).toContain('LIMITS:');
    expect(richCreate.description).toContain('responsive_box');
    expect(richCreate.description).toContain('save_to_artifact');
    expect(richValidate.description!.length).toBeLessThan(300);

    // Schema exposes structured RichDocumentV1 properties (including sources array and root)
    const docSchema = (richCreate.inputSchema as { properties?: Record<string, Record<string, unknown>> }).properties?.document;
    expect(docSchema?.type).toBe('object');
    const docProps = docSchema?.properties as Record<string, Record<string, unknown>>;
    expect(docProps?.schemaVersion).toBeTruthy();
    expect(docProps?.sources?.type).toBe('array');
    expect(docProps?.state).toBeTruthy();
    expect(docProps?.computed).toBeTruthy();
    expect(docProps?.root).toBeTruthy();

    // rich_capabilities matches shared/rich-schema.ts contract
    const capsRes = await mcpClient.callTool({ name: 'rich_capabilities', arguments: {} });
    const capsJson = JSON.parse((capsRes.content as Array<{ text: string }>)[0].text);
    expect(capsJson.documentContract.nodeContracts.responsive_box).toBeTruthy();
    expect(capsJson.documentContract.nodeContracts.node_edge_diagram.diagramLayout).toContain('manual');
    expect(capsJson.documentContract.expressionContract.contextVariables).toContain('$state');
  });

  it('A18: returns 503 SANDBOX_REQUIRED (not 422 UNSUPPORTED_OPERATION) when external runtime is installed but bwrap is unavailable without explicit unsandboxed allowance', async () => {
    const fakeRuntime = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-fake-rt-'));
    cleanups.push(() => fs.rmSync(fakeRuntime, { recursive: true, force: true }));
    fs.mkdirSync(path.join(fakeRuntime, 'venv', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(fakeRuntime, 'venv', 'bin', 'python3'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });

    const srv = await createTestServer({
      docRuntimeDir: fakeRuntime,
      installDocRuntime: 'compact',
      sandboxMode: 'strict',
      allowUnsandboxedDocWorkers: false,
      bwrapBin: '/nonexistent/bwrap-missing',
    });
    cleanups.push(srv.cleanup);
    const { client, userId } = await registerAndSeedAgy(srv, 'sandbox_req_user', 'sandbox-code');
    const chatId = (await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Sandbox Req Chat' })).data.chat.id;

    expect(srv.ctx.artifactService.governor.getRuntimeProfile()).toBe('compact_doc_runtime');
    expect(srv.ctx.artifactService.sandboxWorker.getIsolationStatus()).toBe('sandbox_required_blocked');

    await expect(
      srv.ctx.artifactService.createArtifact({
        userId,
        scopeKind: 'chat',
        chatId,
        relPath: 'deck.pptx',
        createParams: { title: 'Test' },
        enforceCreateCapability: true,
        actorKind: 'ai',
        actorId: userId,
      })
    ).rejects.toMatchObject({ code: 'SANDBOX_REQUIRED', statusCode: 503 });
  });
});
