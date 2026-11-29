import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TARGET_SELECTOR_REGISTRY } from '../../shared/target-selection-registry.js';
import type { RichDocumentV1 } from '../../shared/rich-schema.js';
import { ArtifactError } from '../src/artifacts/errors.js';
import { replaceLineRangePreservingLineEndings } from '../src/artifacts/adapters/base.js';
import { createTestServer, registerAndBindAgy } from './helpers/test-harness.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

function buildMinimalPng(r: number, g: number, b: number): Buffer {
  // Valid 1x1 RGB PNG with distinct pixel color so same-dimension replacement changes sha256
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Buffer) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const typeBuf = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crc]);
  };
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(2, 0); // 2x2 px
  ihdr.writeUInt32BE(2, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  // Raw uncompressed deflate stream (stored block) for 2 rows of (filter=0 + 2*3 bytes) = 14 bytes
  const raw = Buffer.from([
    0, r, g, b, r, g, b,
    0, r, g, b, r, g, b,
  ]);
  // Adler32
  let a = 1, s2 = 0;
  for (const byte of raw) {
    a = (a + byte) % 65521;
    s2 = (s2 + a) % 65521;
  }
  const adler = Buffer.alloc(4);
  adler.writeUInt32BE(((s2 << 16) | a) >>> 0, 0);
  const lenLe = Buffer.alloc(4);
  lenLe.writeUInt16LE(raw.length, 0);
  lenLe.writeUInt16LE(raw.length ^ 0xffff, 2);
  const zlib = Buffer.concat([Buffer.from([0x78, 0x01, 0x01]), lenLe, raw, adler]);
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', zlib), chunk('IEND', Buffer.alloc(0))]);
}

function buildMinimalWav(durationSec = 1): Buffer {
  const sampleRate = 8000;
  const numSamples = Math.max(800, Math.round(sampleRate * durationSec));
  const dataSize = numSamples;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate, 28);
  buf.writeUInt16LE(1, 32);
  buf.writeUInt16LE(8, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  buf.fill(128, 44);
  return buf;
}

describe('PR3B Full Format Expansion, Target Selection, Project Working Copy & Conformance', () => {
  it('enables uiAvailable across all 29 registered target selectors (PIN-01)', () => {
    expect(TARGET_SELECTOR_REGISTRY).toHaveLength(29);
    const unavailable = TARGET_SELECTOR_REGISTRY.filter((entry) => !entry.uiAvailable);
    expect(unavailable).toEqual([]);
  });

  it('inspects, creates, and resolves targets for Image, SVG, HTML, Diff, Mermaid, and Audio with PIN-02 drift checks', async () => {
    const srv = await createTestServer({ installDocRuntime: 'off', sandboxMode: 'off', allowUnsandboxedDocWorkers: false });
    cleanups.push(srv.cleanup);
    const { ctx } = srv;
    const { client, userId } = await registerAndBindAgy(srv.baseUrl, 'pr3b-targets', 'user:pr3b-targets@gmail.com');
    const chatId = (await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'PR3B Targets' })).data.chat.id;

    // 1. Image (image_pin & image_rect) + PIN-02 Case 1 (same-dimension replacement)
    const png1 = buildMinimalPng(200, 10, 10);
    const png2 = buildMinimalPng(10, 10, 200);
    const { artifact: imgArt } = await ctx.artifactService.createArtifact({
      userId, chatId, scopeKind: 'chat', relPath: 'photo.png', content: png1, actorKind: 'user',
    });
    const imgInspect = await client.request<{ target: Record<string, unknown> }>(
      'GET', `/api/files/${imgArt.id}/range?targetMetadata=true&kind=image_rect&xNorm=0.1&yNorm=0.1&wNorm=0.5&hNorm=0.5`
    );
    expect(imgInspect.status).toBe(200);
    const imgMeta = imgInspect.data.target;
    const imgReq = await client.request<{ request: { id: string } }>('POST', `/api/chats/${chatId}/edit-requests`, {
      targetKind: 'artifact',
      artifactId: imgArt.id,
      instruction: 'Adjust color',
      selector: {
        kind: 'image_rect',
        baseRevision: imgArt.revision,
        xNorm: 0.1, yNorm: 0.1, wNorm: 0.5, hNorm: 0.5,
        expectedWidthPx: imgMeta.expectedWidthPx,
        expectedHeightPx: imgMeta.expectedHeightPx,
        expectedImageSha256: imgMeta.expectedImageSha256,
        expectedRegionSha256: imgMeta.expectedRegionSha256,
      },
    });
    expect(imgReq.status).toBe(201);
    // Replace with same-dimension different image -> must NOT auto-apply
    await ctx.artifactService.replaceArtifactBytes({
      userId, artifactId: imgArt.id, expectedRevision: imgArt.revision, newBuffer: png2, actorKind: 'ai', actorId: null, operationType: 'replace', operationSummary: 'Replace PNG',
    });
    const imgSaved = ctx.editRequestService.listRequests(userId, chatId, { artifactId: imgArt.id })[0];
    const imgDrift = await ctx.editRequestService.resolveRequestTarget(imgSaved);
    expect(imgDrift.status).toBe('needs_review');

    // 2. SVG (svg_region) via targetMetadata
    const svgBuf = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect x="10" y="10" width="50" height="50"/></svg>');
    const { artifact: svgArt } = await ctx.artifactService.createArtifact({
      userId, chatId, scopeKind: 'chat', relPath: 'diagram.svg', content: svgBuf, actorKind: 'user',
    });
    const svgInspect = await client.request<{ target: { expectedViewBox: string; viewBoxRect: number[]; expectedSvgSha256: string } }>(
      'GET', `/api/files/${svgArt.id}/range?targetMetadata=true`
    );
    expect(svgInspect.status).toBe(200);
    expect(svgInspect.data.target.expectedViewBox).toBe('0 0 200 100');
    const svgReq = await client.request<{ request: { id: string } }>('POST', `/api/chats/${chatId}/edit-requests`, {
      targetKind: 'artifact',
      artifactId: svgArt.id,
      instruction: 'Refine box',
      selector: {
        kind: 'svg_region',
        baseRevision: svgArt.revision,
        rectViewBox: [10, 10, 50, 50],
        expectedViewBox: svgInspect.data.target.expectedViewBox,
        expectedSvgSha256: svgInspect.data.target.expectedSvgSha256,
      },
    });
    expect(svgReq.status).toBe(201);

    // 3. HTML (html_source_range) & Mermaid (mermaid_source_range)
    const htmlBuf = Buffer.from('<!doctype html>\n<html>\n<body>\n<h1>Hello</h1>\n</body>\n</html>\n');
    const { artifact: htmlArt } = await ctx.artifactService.createArtifact({
      userId, chatId, scopeKind: 'chat', relPath: 'page.html', content: htmlBuf, actorKind: 'user',
    });
    const htmlInspect = await client.request<{
      expectedSnippetHash: string; contextBeforeHash: string; contextAfterHash: string; occurrenceIndex: number;
    }>('GET', `/api/files/${htmlArt.id}/range?targetHashes=true&startLine=4&endLine=4`);
    expect(htmlInspect.status).toBe(200);
    const htmlReq = await client.request('POST', `/api/chats/${chatId}/edit-requests`, {
      targetKind: 'artifact',
      artifactId: htmlArt.id,
      instruction: 'Update title',
      selector: {
        kind: 'html_source_range',
        baseRevision: htmlArt.revision,
        startLine: 4, endLine: 4,
        expectedSnippetHash: htmlInspect.data.expectedSnippetHash,
        contextBeforeHash: htmlInspect.data.contextBeforeHash,
        contextAfterHash: htmlInspect.data.contextAfterHash,
        occurrenceIndex: htmlInspect.data.occurrenceIndex,
      },
    });
    expect(htmlReq.status).toBe(201);

    const mmdBuf = Buffer.from('flowchart TD\n  A[Start] --> B[End]\n');
    const { artifact: mmdArt } = await ctx.artifactService.createArtifact({
      userId, chatId, scopeKind: 'chat', relPath: 'flow.mmd', content: mmdBuf, actorKind: 'user',
    });
    const mmdInspect = await client.request<{
      expectedSnippetHash: string; contextBeforeHash: string; contextAfterHash: string; occurrenceIndex: number;
    }>('GET', `/api/files/${mmdArt.id}/range?targetHashes=true&startLine=2&endLine=2`);
    expect(mmdInspect.status).toBe(200);
    const mmdReq = await client.request('POST', `/api/chats/${chatId}/edit-requests`, {
      targetKind: 'artifact',
      artifactId: mmdArt.id,
      instruction: 'Rename node B',
      selector: {
        kind: 'mermaid_source_range',
        baseRevision: mmdArt.revision,
        startLine: 2, endLine: 2,
        expectedSnippetHash: mmdInspect.data.expectedSnippetHash,
        contextBeforeHash: mmdInspect.data.contextBeforeHash,
        contextAfterHash: mmdInspect.data.contextAfterHash,
        occurrenceIndex: mmdInspect.data.occurrenceIndex,
      },
    });
    expect(mmdReq.status).toBe(201);

    // 4. Diff (diff_hunk & diff_line_range)
    const diffBuf = Buffer.from('--- a/foo.ts\n+++ b/foo.ts\n@@ -1,2 +1,2 @@\n-const a = 1;\n+const a = 2;\n const b = 3;\n');
    const { artifact: diffArt } = await ctx.artifactService.createArtifact({
      userId, chatId, scopeKind: 'chat', relPath: 'change.diff', content: diffBuf, actorKind: 'user',
    });
    const diffInspect = await client.request<{ hunks: Array<{ filePath: string; hunkHeader: string; expectedHunkHash: string; startLine: number; endLine: number }> }>(
      'GET', `/api/files/${diffArt.id}/range?targetMetadata=true`
    );
    expect(diffInspect.status).toBe(200);
    expect(diffInspect.data.hunks).toHaveLength(1);
    const hunk = diffInspect.data.hunks[0];
    const diffHunkReq = await client.request('POST', `/api/chats/${chatId}/edit-requests`, {
      targetKind: 'artifact',
      artifactId: diffArt.id,
      instruction: 'Review hunk',
      selector: {
        kind: 'diff_hunk',
        baseRevision: diffArt.revision,
        filePath: hunk.filePath,
        hunkHeader: hunk.hunkHeader,
        expectedHunkHash: hunk.expectedHunkHash,
      },
    });
    expect(diffHunkReq.status).toBe(201);

    const diffLineInspect = await client.request<{
      expectedSnippetHash: string; contextBeforeHash: string; contextAfterHash: string; occurrenceIndex: number;
    }>('GET', `/api/files/${diffArt.id}/range?targetHashes=true&startLine=${hunk.startLine}&endLine=${hunk.startLine + 1}`);
    expect(diffLineInspect.status).toBe(200);
    const diffLineReq = await client.request('POST', `/api/chats/${chatId}/edit-requests`, {
      targetKind: 'artifact',
      artifactId: diffArt.id,
      instruction: 'Adjust line',
      selector: {
        kind: 'diff_line_range',
        baseRevision: diffArt.revision,
        filePath: hunk.filePath,
        hunkHeader: hunk.hunkHeader,
        startLine: hunk.startLine,
        endLine: hunk.startLine + 1,
        expectedSnippetHash: diffLineInspect.data.expectedSnippetHash,
        contextBeforeHash: diffLineInspect.data.contextBeforeHash,
        contextAfterHash: diffLineInspect.data.contextAfterHash,
        occurrenceIndex: diffLineInspect.data.occurrenceIndex,
      },
    });
    expect(diffLineReq.status).toBe(201);

    // 5. Audio (audio_time_range)
    const wavBuf = buildMinimalWav(1);
    const { artifact: audioArt } = await ctx.artifactService.createArtifact({
      userId, chatId, scopeKind: 'chat', relPath: 'clip.wav', content: wavBuf, actorKind: 'user',
    });
    const audioInspect = await client.request<{ durationSeconds: number; sha256: string }>(
      'GET', `/api/files/${audioArt.id}/range?targetMetadata=true`
    );
    expect(audioInspect.status).toBe(200);
    expect(audioInspect.data.durationSeconds).toBeGreaterThan(0.5);
    const audioReq = await client.request('POST', `/api/chats/${chatId}/edit-requests`, {
      targetKind: 'artifact',
      artifactId: audioArt.id,
      instruction: 'Trim intro',
      selector: {
        kind: 'audio_time_range',
        baseRevision: audioArt.revision,
        startSec: 0.1,
        endSec: 0.5,
        expectedDurationSec: audioInspect.data.durationSeconds,
        expectedMediaSha256: audioInspect.data.sha256,
      },
    });
    expect(audioReq.status).toBe(201);
  }, 90_000);

  it('inspects and creates edit requests for all 5 rich block target selector kinds', async () => {
    const srv = await createTestServer({ installDocRuntime: 'off', sandboxMode: 'off', allowUnsandboxedDocWorkers: false });
    cleanups.push(srv.cleanup);
    const { ctx } = srv;
    const { client, userId } = await registerAndBindAgy(srv.baseUrl, 'pr3b-rich', 'user:pr3b-rich@gmail.com');
    const chatId = (await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Rich Target Chat' })).data.chat.id;

    const doc: RichDocumentV1 = {
      schemaVersion: 1,
      title: 'Sales Overview',
      state: {
        items: [
          { id: 'a', name: 'Alpha' },
          { id: 'b', name: 'Beta' },
        ],
      },
      root: {
        type: 'stack',
        id: 'root-stack',
        direction: 'col',
        children: [
          { type: 'heading', id: 'h1', level: 2, content: 'Quarterly Metrics' },
          {
            type: 'text',
            id: 'rep-item',
            repeat: { itemsExpr: '$state.items', as: 'item', keyField: 'id' },
            content: { expr: '$item.name' },
          },
          {
            type: 'chart',
            id: 'sales-chart',
            chartType: 'bar',
            categories: ['Q1', 'Q2'],
            series: [{ key: 'rev', label: 'Revenue', data: [10, 20] }],
          },
          {
            type: 'data_table',
            id: 'sales-table',
            columns: [{ key: 'metric', label: 'Metric' }, { key: 'val', label: 'Value' }],
            rows: [{ id: 'r1', metric: 'ARR', val: 100 }],
          },
        ],
      },
    };

    const { block } = ctx.richContentService.createBlock({
      userId,
      chatId,
      document: doc,
      bindingState: 'unattached',
      tentativeMessageId: null,
    });

    const payloads = [
      { kind: 'rich_block' as const },
      { kind: 'rich_node' as const, nodeId: 'h1' },
      { kind: 'rich_repeat_item' as const, repeatNodeId: 'rep-item', itemIndex: 0 },
      { kind: 'rich_chart_series' as const, chartNodeId: 'sales-chart', seriesKey: 'rev', dataIndex: 1 },
      { kind: 'rich_table_cell' as const, tableNodeId: 'sales-table', row: 0, col: 'val' },
    ];

    for (const payload of payloads) {
      const inspected = await client.request<{ target: { selector: Record<string, unknown>; baseRevision: number } }>(
        'POST', `/api/chats/${chatId}/rich-blocks/${block.id}/inspect-target`, payload
      );
      expect(inspected.status).toBe(200);
      expect(inspected.data.target.selector.kind).toBe(payload.kind);

      const created = await client.request('POST', `/api/chats/${chatId}/edit-requests`, {
        targetKind: 'rich_block',
        richBlockId: block.id,
        selector: inspected.data.target.selector,
        instruction: `Update ${payload.kind}`,
      });
      expect(created.status).toBe(201);
    }
  });

  it('supports project original -> chat working copy -> reflect conflict (409) -> explicit override (PIN-03)', async () => {
    const srv = await createTestServer({ installDocRuntime: 'off', sandboxMode: 'off', allowUnsandboxedDocWorkers: false });
    cleanups.push(srv.cleanup);
    const { ctx } = srv;
    const { client, userId } = await registerAndBindAgy(srv.baseUrl, 'pr3b-proj', 'user:pr3b-proj@gmail.com');

    const projRes = await client.request<{ project: { id: string } }>('POST', '/api/projects', { name: 'Spec Project' });
    const projectId = projRes.data.project.id;
    const chatRes = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Working Copy Chat', projectId });
    const chatId = chatRes.data.chat.id;

    const { artifact: projArt } = await ctx.artifactService.createArtifact({
      userId, projectId, scopeKind: 'project', relPath: 'plan.md', content: Buffer.from('# Plan v1\n'), actorKind: 'user',
    });

    // Create working copy via project artifactId directly
    const wcRes = await client.request<{ artifact: { id: string; sourceArtifactId: string; sourceBaseRevision: number; revision: number } }>(
      'POST', `/api/projects/${projectId}/files/${projArt.id}/working-copy`, { chatId }
    );
    expect(wcRes.status).toBe(201);
    const wc = wcRes.data.artifact;
    expect(wc.sourceArtifactId).toBe(projArt.id);
    expect(wc.sourceBaseRevision).toBe(1);

    // Edit working copy
    await ctx.artifactService.editArtifact({
      userId,
      artifactId: wc.id,
      expectedRevision: wc.revision,
      operations: [{ op: 'replace_source', content: '# Plan v1 (edited in chat)\n' }],
      actorKind: 'ai',
    });

    // Concurrently update project original to rev 2
    const projV2 = await ctx.artifactService.editArtifact({
      userId,
      artifactId: projArt.id,
      expectedRevision: 1,
      operations: [{ op: 'replace_source', content: '# Plan v2 (updated original)\n' }],
      actorKind: 'user',
    });
    expect(projV2.artifact.revision).toBe(2);

    // Reflect with stale sourceBaseRevision (1) -> 409 ARTIFACT_CONFLICT
    const conflictRes = await client.request('POST', `/api/files/${wc.id}/reflect-to-project`, {
      expectedProjectRevision: wc.sourceBaseRevision,
    });
    expect(conflictRes.status).toBe(409);

    // Explicit force reflect with latest project revision (2) -> succeeds and updates sourceBaseRevision to 3
    const forceRes = await client.request<{ projectArtifact: { revision: number }; workingCopy: { sourceBaseRevision: number } }>(
      'POST', `/api/files/${wc.id}/reflect-to-project`, { expectedProjectRevision: 2 }
    );
    expect(forceRes.status).toBe(200);
    expect(forceRes.data.projectArtifact.revision).toBe(3);
    expect(forceRes.data.workingCopy.sourceBaseRevision).toBe(3);
  });

  it('enforces ARCH-12 launch path migration and UX-09 output boundary in product UI', () => {
    // 1. Zero runtime references to ArtifactViewerModal in migrated launch paths
    const migratedFiles = [
      'web/src/App.tsx',
      'web/src/components/ArtifactWorkspace/WorkspaceShell.tsx',
      'web/src/components/ArtifactWorkspace/RequestRevisionComparison.tsx',
      'web/src/components/ProjectModal.tsx',
    ];
    for (const relPath of migratedFiles) {
      const src = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
      expect(src, `${relPath} must not reference ArtifactViewerModal`).not.toContain('ArtifactViewerModal');
    }

    // 2. UX-09: No development phase names, requirement IDs, or MCP tool names in user-facing UI literals
    const uiFiles = [
      'web/src/components/ArtifactWorkspace/WorkspaceShell.tsx',
      'web/src/components/ArtifactWorkspace/ConflictResolverDialog.tsx',
      'web/src/components/ArtifactWorkspace/modules/ImageModule.tsx',
      'web/src/components/ArtifactWorkspace/modules/SvgModule.tsx',
      'web/src/components/ArtifactWorkspace/modules/HtmlModule.tsx',
      'web/src/components/ArtifactWorkspace/modules/DiffModule.tsx',
      'web/src/components/ArtifactWorkspace/modules/MermaidModule.tsx',
      'web/src/components/ArtifactWorkspace/modules/MediaModule.tsx',
      'web/src/components/ArtifactWorkspace/modules/BinaryModule.tsx',
      'web/src/components/shared-ui/RichBlockCard.tsx',
    ];
    const forbiddenUserStrings = /\b(PR3A|PR3B|ARCH-\d+|PIN-\d+|RICH-\d+|UX-\d+|SEC-\d+|MCP-\d+|artifact_edit|rich_create|edit_request_get)\b/;
    for (const relPath of uiFiles) {
      const src = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
      // Strip single-line and block comments so technical comments aren't flagged
      const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      expect(codeOnly, `${relPath} must not expose internal IDs/tools/phase names in UI`).not.toMatch(forbiddenUserStrings);
    }
  });

  it('rejects out-of-bounds or invalid line ranges in replaceLineRangePreservingLineEndings without mutating the last line', () => {
    const doc = 'alpha\r\nbeta\ngamma';
    expect(replaceLineRangePreservingLineEndings(doc, 2, 2, 'BETA')).toBe('alpha\r\nBETA\ngamma');
    expect(replaceLineRangePreservingLineEndings(doc, 1, 3, 'ALL')).toBe('ALL');

    const invalidCases: Array<[number, number]> = [
      [4, 4],   // startLine > lineCount (must NOT silently clamp to line 3)
      [10, 12], // both beyond EOF
      [2, 4],   // endLine > lineCount
      [0, 1],   // startLine < 1
      [-1, 2],  // negative startLine
      [3, 2],   // endLine < startLine
      [Number.NaN, 1],
      [1, Number.POSITIVE_INFINITY],
      [1.5, 2],
    ];
    for (const [startLine, endLine] of invalidCases) {
      let caught: unknown;
      try {
        replaceLineRangePreservingLineEndings(doc, startLine, endLine, 'SHOULD_NOT_APPLY');
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ArtifactError);
      expect((caught as ArtifactError).code).toBe('INVALID_LINE_RANGE');
      expect((caught as ArtifactError).statusCode).toBe(400);
    }
  });
});
