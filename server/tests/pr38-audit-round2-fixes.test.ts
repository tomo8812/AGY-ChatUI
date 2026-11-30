import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { scanArtifactDependencies } from '../src/artifacts/dependency-manifest.js';
import { validateRichDocument } from '../src/rich/rich-validator.js';
import type { RichDocumentV1 } from '../../shared/rich-schema.js';
import { createTestServer, seedAuthenticatedMockProfile, TestApiClient } from './helpers/test-harness.js';

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanups.length) {
    await cleanups.pop()!();
  }
});

async function setupUserAndChat(extraEnv: Record<string, string> = {}) {
  const srv = await createTestServer({ INSTALL_DOC_RUNTIME: '0', ...extraEnv });
  cleanups.push(srv.cleanup);
  const client = new TestApiClient(srv.baseUrl);
  const reg = await client.request<{ user: { id: string } }>('POST', '/api/auth/register', {
    username: `audit2_${crypto.randomUUID().slice(0, 6)}`,
    displayName: 'Audit2 User',
    password: 'password123',
  });
  const userId = reg.data.user.id;
  seedAuthenticatedMockProfile(srv.ctx, userId);
  const chatRes = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Audit2 Chat' });
  const chatId = chatRes.data.chat.id;
  const workspaceDir = srv.ctx.db.getChat(userId, chatId)!.workspaceDir;
  return { srv, client, userId, chatId, workspaceDir };
}

async function connectBuiltinMcp(srv: Awaited<ReturnType<typeof createTestServer>>, userId: string, chatId: string) {
  const binding = await srv.ctx.mcpService.bindBuiltinArtifactServer(
    { userId, chatId, tentativeTurn: () => null },
    [{ scopeKind: 'chat', scopeId: chatId }]
  );
  if (!binding) throw new Error('Failed to bind builtin artifact MCP server');
  const { url, headers } = binding.server;
  const auth = Object.fromEntries(headers.map(({ name, value }) => [name, value]));
  const mcp = new Client({ name: 'test-client', version: '1.0.0' });
  await mcp.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: auth } }));
  cleanups.push(async () => {
    await mcp.close();
  });
  return mcp;
}

describe('PR #38 round-2 integrated design conformance fixes (A01-A02, B01-B02, C02-C04)', () => {
  it('A01: extracts HTML actual attributes (ignoring data-src/data-href) and Markdown balanced-paren image URLs with propagation & restore', async () => {
    const { srv, userId, chatId, workspaceDir } = await setupUserAndChat();
    const { artifactService } = srv.ctx;

    fs.mkdirSync(path.join(workspaceDir, 'images'), { recursive: true });
    fs.writeFileSync(path.join(workspaceDir, 'actual.png'), Buffer.from('PNG_ACTUAL_V1'));
    fs.writeFileSync(path.join(workspaceDir, 'other.png'), Buffer.from('PNG_OTHER_V1'));
    fs.writeFileSync(path.join(workspaceDir, 'real.css'), Buffer.from('body { color: black; }'));
    fs.writeFileSync(path.join(workspaceDir, 'fake.css'), Buffer.from('body { color: red; }'));
    fs.writeFileSync(path.join(workspaceDir, 'images', 'photo(1).png'), Buffer.from('PHOTO_1_V1'));
    fs.writeFileSync(path.join(workspaceDir, 'images', 'photo(2).png'), Buffer.from('PHOTO_2_V1'));

    const htmlContent = [
      '<!doctype html><html><head>',
      '<link rel="stylesheet" href="real.css" data-href="fake.css">',
      '</head><body>',
      '<img src="actual.png" data-src="other.png">',
      '</body></html>',
    ].join('\n');

    const htmlScan = scanArtifactDependencies({
      rootDir: workspaceDir,
      relPath: 'index.html',
      previewKind: 'html',
      contentBuffer: Buffer.from(htmlContent, 'utf8'),
    });
    expect(htmlScan.deps.map((d) => d.relPath)).toEqual(['actual.png', 'real.css']);

    const mdContent = [
      '# Gallery',
      '![写真](images/photo(1).png)',
      '![参照画像][p2]',
      '',
      '[p2]: images/photo(2).png "Photo 2"',
    ].join('\n');

    const mdScan = scanArtifactDependencies({
      rootDir: workspaceDir,
      relPath: 'doc.md',
      previewKind: 'markdown',
      contentBuffer: Buffer.from(mdContent, 'utf8'),
    });
    expect(mdScan.deps.map((d) => d.relPath)).toEqual(['images/photo(1).png', 'images/photo(2).png']);

    // Create parent artifacts through ArtifactService so dependency manifest & blobs are persisted
    const htmlArt = (await artifactService.createArtifact({
      userId,
      scopeKind: 'chat',
      chatId,
      relPath: 'index.html',
      content: Buffer.from(htmlContent, 'utf8'),
      actorKind: 'user',
    })).artifact;
    const mdArt = (await artifactService.createArtifact({
      userId,
      scopeKind: 'chat',
      chatId,
      relPath: 'doc.md',
      content: Buffer.from(mdContent, 'utf8'),
      actorKind: 'user',
    })).artifact;

    // Register & update unreferenced other.png: must NOT bump index.html revision
    fs.writeFileSync(path.join(workspaceDir, 'other.png'), Buffer.from('PNG_OTHER_V2'));
    await artifactService.ingestWorkspaceFile({
      userId,
      chatId,
      workspaceDir,
      relPath: 'other.png',
      source: 'user_upload',
    });
    expect(srv.ctx.db.getArtifact(userId, htmlArt.id)!.revision).toBe(1);

    // Update actual.png and ingest: MUST propagate to index.html and bump its revision
    fs.writeFileSync(path.join(workspaceDir, 'actual.png'), Buffer.from('PNG_ACTUAL_V2'));
    await artifactService.ingestWorkspaceFile({
      userId,
      chatId,
      workspaceDir,
      relPath: 'actual.png',
      source: 'user_upload',
    });
    expect(srv.ctx.db.getArtifact(userId, htmlArt.id)!.revision).toBe(2);

    // Restoring index.html back to rev 1 as a bundle must restore actual.png to V1
    await artifactService.restoreBundle({
      userId,
      parentArtifactId: htmlArt.id,
      targetRevision: 1,
      actorKind: 'user',
    });
    expect(fs.readFileSync(path.join(workspaceDir, 'actual.png'), 'utf8')).toBe('PNG_ACTUAL_V1');

    // Update images/photo(1).png and ingest: MUST propagate to doc.md
    fs.writeFileSync(path.join(workspaceDir, 'images', 'photo(1).png'), Buffer.from('PHOTO_1_V2'));
    await artifactService.ingestWorkspaceFile({
      userId,
      chatId,
      workspaceDir,
      relPath: 'images/photo(1).png',
      source: 'user_upload',
    });
    expect(srv.ctx.db.getArtifact(userId, mdArt.id)!.revision).toBe(2);

    // Restoring doc.md back to rev 1 as a bundle must restore images/photo(1).png to V1
    await artifactService.restoreBundle({
      userId,
      parentArtifactId: mdArt.id,
      targetRevision: 1,
      actorKind: 'user',
    });
    expect(fs.readFileSync(path.join(workspaceDir, 'images', 'photo(1).png'), 'utf8')).toBe('PHOTO_1_V1');
  });

  it('A02: serves project file downloads from committed immutable revision blobs with synced headers and ETag', async () => {
    const { srv, client, userId } = await setupUserAndChat();

    const projRes = await client.request<{ project: { id: string; storageDir: string } }>('POST', '/api/projects', {
      name: 'Immutable Proj',
    });
    expect(projRes.status).toBe(201);
    const projectId = projRes.data.project.id;
    const storageDir = srv.ctx.db.getProject(userId, projectId)!.storageDir;

    const fd = new FormData();
    fd.append('file', new Blob(['Project V1\n'], { type: 'text/plain' }), 'spec.txt');
    const up = await client.request<{ uploaded: Array<{ id: string; relPath: string; artifactId?: string }> }>(
      'POST',
      `/api/projects/${projectId}/files`,
      fd
    );
    expect(up.status).toBe(201);
    const file = up.data.uploaded[0];

    const res1 = await client.request<string>('GET', `/api/projects/${projectId}/files/${file.id}/content`);
    expect(res1.status).toBe(200);
    expect(res1.data).toBe('Project V1\n');
    expect(res1.headers.get('x-artifact-revision')).toBe('1');
    expect(res1.headers.get('x-artifact-sha256')).toBeTruthy();
    expect(res1.headers.get('content-location')).toContain('/revisions/1/content');
    expect(res1.headers.get('content-disposition')).toContain('attachment');
    const etag1 = res1.headers.get('etag')!;
    expect(etag1).toBeTruthy();

    // Conditional 304
    const res304 = await client.request<string>('GET', `/api/projects/${projectId}/files/${file.id}/content`, undefined, {
      headers: { 'If-None-Match': etag1 },
    });
    expect(res304.status).toBe(304);

    // External disk edit must sync into rev 2 and return matching headers + bytes
    fs.writeFileSync(path.join(storageDir, file.relPath), 'Project V2 Updated\n', 'utf8');
    const res2 = await client.request<string>('GET', `/api/projects/${projectId}/files/${file.id}/content`);
    expect(res2.status).toBe(200);
    expect(res2.data).toBe('Project V2 Updated\n');
    expect(res2.headers.get('x-artifact-revision')).toBe('2');
    expect(res2.headers.get('etag')).not.toBe(etag1);
    expect(res2.headers.get('content-length')).toBe(String(Buffer.byteLength('Project V2 Updated\n')));

    // Even if mutable file on disk disappears, download still serves committed immutable rev 2 blob
    fs.unlinkSync(path.join(storageDir, file.relPath));
    const res3 = await client.request<string>('GET', `/api/projects/${projectId}/files/${file.id}/content`);
    expect(res3.status).toBe(200);
    expect(res3.data).toBe('Project V2 Updated\n');
    expect(res3.headers.get('x-artifact-revision')).toBe('2');
  });

  it('B01: MCP artifact_create rejects unsupported_by_format even with direct content while generic ArtifactService remains unrestricted', async () => {
    const { srv, userId, chatId } = await setupUserAndChat();
    const mcp = await connectBuiltinMcp(srv, userId, chatId);

    const binRes = await mcp.callTool({
      name: 'artifact_create',
      arguments: { relPath: 'test.bin', content: 'raw bytes', idempotencyKey: 'k-bin' },
    });
    expect(binRes.isError).toBe(true);
    expect(JSON.stringify(binRes.content)).toContain('unsupported_by_format');

    const mp4Res = await mcp.callTool({
      name: 'artifact_create',
      arguments: { relPath: 'test.mp4', content: 'fake video', idempotencyKey: 'k-mp4' },
    });
    expect(mp4Res.isError).toBe(true);
    expect(JSON.stringify(mp4Res.content)).toContain('unsupported_by_format');

    // Supported format still succeeds via MCP
    const mdRes = await mcp.callTool({
      name: 'artifact_create',
      arguments: { relPath: 'ok.md', content: '# Hello\n', idempotencyKey: 'k-md' },
    });
    expect(mdRes.isError).toBeFalsy();

    // Generic ArtifactService byte storage (uploads / ingestion) is not restricted
    const directBin = await srv.ctx.artifactService.createArtifact({
      userId,
      scopeKind: 'chat',
      chatId,
      relPath: 'uploaded.bin',
      content: Buffer.from([0x00, 0x01, 0x02]),
      actorKind: 'user',
    });
    expect(directBin.artifact.relPath).toBe('uploaded.bin');
  });

  it('B02: rich_save_as_artifact and REST API reject omitted content for non-convertible formats and preserve explicit content', async () => {
    const { srv, client, userId, chatId } = await setupUserAndChat();
    const mcp = await connectBuiltinMcp(srv, userId, chatId);

    const doc: RichDocumentV1 = {
      schemaVersion: 1,
      title: 'Sales Report',
      root: { id: 'root', type: 'text', content: 'Summary' },
    };
    const created = srv.ctx.richContentService.createBlock({
      userId,
      chatId,
      document: doc,
      actorKind: 'ai',
    });

    // Omitting content for csv/svg/txt/code must fail with CONTENT_REQUIRED (REST & MCP)
    for (const fmt of ['csv', 'svg', 'txt', 'code'] as const) {
      const restFail = await client.request<{ error: string }>(
        'POST',
        `/api/chats/${chatId}/rich-blocks/${created.block.id}/save-as-artifact`,
        { filename: `out.${fmt}`, format: fmt }
      );
      expect(restFail.status).toBe(400);
      expect(restFail.data.error).toBe('CONTENT_REQUIRED');

      const mcpFail = await mcp.callTool({
        name: 'rich_save_as_artifact',
        arguments: { blockId: created.block.id, filename: `mcp.${fmt}`, format: fmt, idempotencyKey: `k-${fmt}` },
      });
      expect(mcpFail.isError).toBe(true);
      expect(JSON.stringify(mcpFail.content)).toContain('CONTENT_REQUIRED');
    }

    // Explicit content for csv succeeds and writes exact CSV
    const csvOk = await client.request<{ artifact: { id: string } }>(
      'POST',
      `/api/chats/${chatId}/rich-blocks/${created.block.id}/save-as-artifact`,
      { filename: 'result.csv', format: 'csv', content: 'name,value\nA,10\n' }
    );
    expect(csvOk.status).toBe(201);
    const csvBlob = srv.ctx.artifactService.getRevisionContentBlob(userId, csvOk.data.artifact.id, 1);
    expect(fs.readFileSync(csvBlob.blobPath, 'utf8')).toBe('name,value\nA,10\n');

    // Omitting content for json saves valid JSON
    const jsonOk = await client.request<{ artifact: { id: string } }>(
      'POST',
      `/api/chats/${chatId}/rich-blocks/${created.block.id}/save-as-artifact`,
      { filename: 'result.json', format: 'json' }
    );
    expect(jsonOk.status).toBe(201);
    const jsonBlob = srv.ctx.artifactService.getRevisionContentBlob(userId, jsonOk.data.artifact.id, 1);
    expect(JSON.parse(fs.readFileSync(jsonBlob.blobPath, 'utf8')).title).toBe('Sales Report');

    // Omitting content for md saves Markdown
    const mdOk = await client.request<{ artifact: { id: string } }>(
      'POST',
      `/api/chats/${chatId}/rich-blocks/${created.block.id}/save-as-artifact`,
      { filename: 'result.md', format: 'md' }
    );
    expect(mdOk.status).toBe(201);
    const mdBlob = srv.ctx.artifactService.getRevisionContentBlob(userId, mdOk.data.artifact.id, 1);
    expect(fs.readFileSync(mdBlob.blobPath, 'utf8')).toContain('# Sales Report');
  });

  it('C02: server dynamic validation accounts chart and node_edge_diagram SVG elements against shared 10,000 ceiling', () => {
    // 1. Single chart exceeding 10,000 SVG elements (5,050 points -> >10,100 SVG elements)
    const bigChartDoc: RichDocumentV1 = {
      schemaVersion: 1,
      root: {
        id: 'c1',
        type: 'chart',
        chartType: 'line',
        series: [{ key: 's1', label: 'S1', data: Array.from({ length: 5050 }, (_, i) => i) }],
      },
    };
    const bigChartRes = validateRichDocument(bigChartDoc);
    expect(bigChartRes.valid).toBe(false);
    expect(bigChartRes.issues.some((i) => i.code === 'RICH_EXPANDED_SVG_LIMIT_EXCEEDED')).toBe(true);

    // 2. Multiple charts whose combined SVG elements exceed 10,000
    const multiChartDoc: RichDocumentV1 = {
      schemaVersion: 1,
      root: {
        id: 'root',
        type: 'stack',
        direction: 'col',
        children: [0, 1, 2].map((idx) => ({
          id: `c${idx}`,
          type: 'chart' as const,
          chartType: 'bar' as const,
          series: [{ key: 's', label: 'S', data: Array.from({ length: 1700 }, (_, i) => i + 1) }],
        })),
      },
    };
    const multiRes = validateRichDocument(multiChartDoc);
    expect(multiRes.valid).toBe(false);
    expect(multiRes.issues.some((i) => i.code === 'RICH_EXPANDED_SVG_LIMIT_EXCEEDED')).toBe(true);

    // 3. Multiple node_edge_diagrams exceeding shared 10,000 SVG elements (5 * 450 vertices * 5 = 11,250+)
    const bigDiagramDoc: RichDocumentV1 = {
      schemaVersion: 1,
      root: {
        id: 'root-d',
        type: 'stack',
        direction: 'col',
        children: [0, 1, 2, 3, 4].map((idx) => ({
          id: `d${idx}`,
          type: 'node_edge_diagram' as const,
          diagramLayout: 'dag_tb' as const,
          nodes: Array.from({ length: 450 }, (_, i) => ({ id: `n${i}`, label: `Node ${i}` })),
          edges: [],
        })),
      },
    };
    const diagramRes = validateRichDocument(bigDiagramDoc);
    expect(diagramRes.valid).toBe(false);
    expect(diagramRes.issues.some((i) => i.code === 'RICH_EXPANDED_SVG_LIMIT_EXCEEDED')).toBe(true);

    // 4. Normal chart + diagram within 10,000 SVG elements passes
    const okDoc: RichDocumentV1 = {
      schemaVersion: 1,
      root: {
        id: 'root',
        type: 'stack',
        direction: 'col',
        children: [
          { id: 'c1', type: 'chart', chartType: 'line', series: [{ key: 's1', label: 'S1', data: [1, 2, 3, 4, 5] }] },
          {
            id: 'd1',
            type: 'node_edge_diagram',
            diagramLayout: 'dag_tb',
            nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
            edges: [{ from: 'a', to: 'b', label: 'edge' }],
          },
        ],
      },
    };
    const okRes = validateRichDocument(okDoc);
    expect(okRes.valid).toBe(true);
    expect(okRes.stats.expandedSvgElements).toBeGreaterThan(20);
  });

  it('C03: checklist.bindKey rejects undeclared state keys while allowing declared state keys and static checklists', () => {
    const undeclaredDoc: RichDocumentV1 = {
      schemaVersion: 1,
      state: { other: [] },
      root: {
        id: 'chk1',
        type: 'checklist',
        bindKey: 'missing_key',
        items: [{ id: 'i1', title: 'Task 1' }],
      },
    };
    const resBad = validateRichDocument(undeclaredDoc);
    expect(resBad.valid).toBe(false);
    expect(resBad.issues.some((i) => i.code === 'RICH_UNDECLARED_STATE_KEY')).toBe(true);

    const declaredDoc: RichDocumentV1 = {
      schemaVersion: 1,
      state: { done: [] },
      root: {
        id: 'chk2',
        type: 'checklist',
        bindKey: 'done',
        items: [{ id: 'i1', title: 'Task 1' }],
      },
    };
    expect(validateRichDocument(declaredDoc).valid).toBe(true);

    const staticDoc: RichDocumentV1 = {
      schemaVersion: 1,
      root: {
        id: 'chk3',
        type: 'checklist',
        items: [{ id: 'i1', title: 'Static Task', checked: true }],
      },
    };
    expect(validateRichDocument(staticDoc).valid).toBe(true);
  });

  it('C04: mixed LF+CRLF source coordinates resolve identically for line and char ranges', async () => {
    const { srv, client, userId, chatId } = await setupUserAndChat();
    const mixed = 'A\r\nB\nC\r\nD';
    const created = await srv.ctx.artifactService.createArtifact({
      userId,
      scopeKind: 'chat',
      chatId,
      relPath: 'mixed.txt',
      content: Buffer.from(mixed, 'utf8'),
      actorKind: 'user',
    });
    const artId = created.artifact.id;

    // Inspect line 4 (D)
    const lineInspect = await client.request<{ text: string; expectedSnippetHash: string; contextBeforeHash: string; contextAfterHash: string; occurrenceIndex: number }>(
      'GET',
      `/api/files/${artId}/range?rev=1&targetHashes=true&startLine=4&endLine=4`
    );
    expect(lineInspect.status).toBe(200);
    expect(lineInspect.data.text).toBe('D');

    // Inspect char range on line 4 col 1..2 (D)
    const charInspect = await client.request<{ text: string; expectedSnippetHash: string; contextBeforeHash: string; contextAfterHash: string; occurrenceIndex: number }>(
      'GET',
      `/api/files/${artId}/range?rev=1&targetHashes=true&startLine=4&startCol=1&endLine=4&endCol=2`
    );
    expect(charInspect.status).toBe(200);
    expect(charInspect.data.text).toBe('D');

    // Create edit request & verify resolution
    const erRes = await client.request<{ request: { id: string } }>('POST', `/api/chats/${chatId}/edit-requests`, {
      targetKind: 'artifact',
      artifactId: artId,
      baseRevision: 1,
      instruction: 'Change D to D2',
      selector: {
        kind: 'code_char_range',
        startLine: 4,
        startCol: 1,
        endLine: 4,
        endCol: 2,
        contextVersion: 2,
        expectedSnippetHash: charInspect.data.expectedSnippetHash,
        contextBeforeHash: charInspect.data.contextBeforeHash,
        contextAfterHash: charInspect.data.contextAfterHash,
        occurrenceIndex: charInspect.data.occurrenceIndex,
      },
      selectedContentSnapshot: charInspect.data.text,
    });
    expect(erRes.status).toBe(201);
  });
});
