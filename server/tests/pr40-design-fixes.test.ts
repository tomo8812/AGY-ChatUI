import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { sanitizeLegacyRichDocument } from '../../shared/rich-schema.js';
import { validateRichDocument } from '../src/rich/rich-validator.js';
import { SvgAdapter } from '../src/artifacts/adapters/svg-adapter.js';
import { HTML_SANDBOX_CSP } from '../src/files/sandbox-bridge.js';
import { createTestServer, registerAndSeedAgy } from './helpers/test-harness.js';

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

describe('PR #40 design mismatch regression suite (A01-F02)', () => {
  it('A02/A04: save-as and copy-to-project never overwrite existing files and reject symlinks/hardlinks', async () => {
    const srv = await createTestServer({ sandboxMode: 'off', installDocRuntime: '0' });
    cleanups.push(srv.cleanup);
    const { client, userId } = await registerAndSeedAgy(srv, 'pr40_a02', 'pr40-a02@example.com');

    const projRes = await client.request<{ project: { id: string } }>('POST', '/api/projects', { name: 'ConflictProj' });
    expect(projRes.status).toBe(201);
    const projectId = projRes.data.project.id;

    const chatRes = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'A02 Chat', projectId });
    expect(chatRes.status).toBe(201);
    const chatId = chatRes.data.chat.id;

    const createArt = await client.request<{ artifact: { id: string } }>('POST', `/api/chats/${chatId}/artifacts`, {
      relPath: 'notes.md',
      contentBase64: Buffer.from('# v1\nhello\n').toString('base64'),
    });
    expect(createArt.status).toBe(201);
    const artId = createArt.data.artifact.id;

    // A02: save-as with same filename must fail with 409 filename_exists
    const saveAsSame = await client.request('POST', `/api/files/${artId}/save-as`, {
      filename: 'notes.md',
      operations: [{ op: 'replace_source', content: '# overwritten' }],
    });
    expect(saveAsSame.status).toBe(409);

    // A02: save-as with new filename creates a separate artifact with unsaved content
    const saveAsNew = await client.request<{ artifact: { filename: string } }>('POST', `/api/files/${artId}/save-as`, {
      filename: 'notes-copy.md',
      operations: [{ op: 'replace_source', content: '# saved copy\n' }],
    });
    expect(saveAsNew.status).toBe(200);
    expect(saveAsNew.data.artifact.filename).toBe('notes-copy.md');

    // A02: first copy-to-project succeeds, second copy-to-project with same filename rejects overwrite (409)
    const copy1 = await client.request('POST', `/api/files/${artId}/copy-to-project`, {
      projectId,
      targetFilename: 'shared.md',
    });
    expect(copy1.status).toBe(200);

    const copy2 = await client.request('POST', `/api/files/${artId}/copy-to-project`, {
      projectId,
      targetFilename: 'shared.md',
    });
    expect(copy2.status).toBe(409);

    // A04: hardlinked source file in workspace must be rejected on copy-to-project (403)
    const chatRecord = srv.ctx.db.getChat(userId, chatId)!;
    const srcPath = path.join(chatRecord.workspaceDir, 'notes.md');
    const hardlinkPath = path.join(chatRecord.workspaceDir, 'notes-hardlink.md');
    fs.linkSync(srcPath, hardlinkPath);
    const copyHardlink = await client.request('POST', `/api/files/${artId}/copy-to-project`, {
      projectId,
      targetFilename: 'hardlink-out.md',
    });
    expect(copyHardlink.status).toBe(403);
    fs.unlinkSync(hardlinkPath);

    // A04: symlinked source file in workspace must be rejected on copy-to-project (403)
    const outsidePath = path.join(srv.dataRoot, 'secret-outside.txt');
    fs.writeFileSync(outsidePath, 'secret');
    fs.unlinkSync(srcPath);
    fs.symlinkSync(outsidePath, srcPath);
    const copySymlink = await client.request('POST', `/api/files/${artId}/copy-to-project`, {
      projectId,
      targetFilename: 'symlink-out.md',
    });
    expect(copySymlink.status).toBe(403);
  });

  it('B01/B02/B04/B05: sync snapshot includes ordered richBlocks, explicit save-as-artifact preserves content, and legacy start_pin_edit is sanitized on read only', async () => {
    const srv = await createTestServer({ sandboxMode: 'off', installDocRuntime: '0' });
    cleanups.push(srv.cleanup);
    const { client, userId } = await registerAndSeedAgy(srv, 'pr40_b01', 'pr40-b01@example.com');

    const chatRes = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Rich Chat' });
    const chatId = chatRes.data.chat.id;

    // Create two rich blocks via service
    const doc1 = {
      schemaVersion: 1 as const,
      title: 'Block 1',
      root: { id: 'r1', type: 'text' as const, content: 'First' },
    };
    const doc2 = {
      schemaVersion: 1 as const,
      title: 'Block 2',
      root: { id: 'r2', type: 'text' as const, content: 'Second' },
    };
    const b1 = await srv.ctx.richContentService.createBlock({
      userId, chatId, document: doc1, title: 'Block 1',
    });
    const b2 = await srv.ctx.richContentService.createBlock({
      userId, chatId, document: doc2, title: 'Block 2',
    });

    // B02/B04: sync snapshot includes richBlocks ordered by createdSeq
    const snapRes = await client.request<{ activeChatDetail: { richBlocks: Array<{ id: string; createdSeq: number }> } }>(
      'GET',
      `/api/sync/snapshot?chatId=${encodeURIComponent(chatId)}`
    );
    expect(snapRes.status).toBe(200);
    const snapRich = snapRes.data.activeChatDetail.richBlocks;
    expect(Array.isArray(snapRich)).toBe(true);
    expect(snapRich.map((b) => b.id)).toEqual([b1.block.id, b2.block.id]);

    // B01: save-as-artifact honors explicit content, format, and filename
    const saveRes = await client.request<{ artifact: { id: string; filename: string } }>(
      'POST',
      `/api/chats/${chatId}/rich-blocks/${b1.block.id}/save-as-artifact`,
      { filename: 'draft-export.md', format: 'md', content: '# Custom Draft Content\n' }
    );
    expect(saveRes.status).toBe(201);
    const savedArt = saveRes.data.artifact;
    expect(savedArt.filename).toBe('draft-export.md');
    const contentRes = await client.request<string>('GET', `/api/files/${savedArt.id}/content`);
    expect(contentRes.status).toBe(200);
    expect(contentRes.data).toBe('# Custom Draft Content\n');

    // B05: legacy document with start_pin_edit is rejected for new creation, but sanitized on read
    const legacyDoc = {
      schemaVersion: 1,
      title: 'Legacy',
      root: {
        id: 'root',
        type: 'stack',
        direction: 'col',
        children: [
          { id: 'txt', type: 'text', content: 'Visible text' },
          {
            id: 'btn',
            type: 'button',
            label: 'Legacy Action',
            onClick: [
              { type: 'start_pin_edit', target: 'foo' },
              { type: 'copy_text', textExpr: '"hello"' },
            ],
          },
          {
            id: 'legacy-tabs',
            type: 'tabs',
            items: [
              {
                id: 'tab-1',
                label: 'Tab 1',
                content: [
                  {
                    id: 'tab-btn',
                    type: 'button',
                    label: 'Tab Action',
                    onClick: [
                      { type: 'start_pin_edit', target: 'bar' },
                      { type: 'copy_text', textExpr: '"tab-ok"' },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    };
    const newValidation = validateRichDocument(legacyDoc);
    expect(newValidation.valid).toBe(false);

    const sanitized = sanitizeLegacyRichDocument(legacyDoc);
    expect(validateRichDocument(sanitized).valid).toBe(true);
    const serialized = JSON.stringify(sanitized);
    expect(serialized).toContain('Visible text');
    expect(serialized).toContain('copy_text');
    expect(serialized).not.toContain('start_pin_edit');
  });

  it('C01/D03/D05/E03: target re-resolution across revisions, width/height-only SVG, HTML draftToken CSP, and CSV memory bounds', async () => {
    const srv = await createTestServer({ sandboxMode: 'off', installDocRuntime: '0' });
    cleanups.push(srv.cleanup);
    const { client } = await registerAndSeedAgy(srv, 'pr40_c01', 'pr40-c01@example.com');

    const chatRes = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'C01/D05/E03 Chat' });
    const chatId = chatRes.data.chat.id;

    // C01: resolve-target succeeds on unrelated edit, returns needs_review on modified target
    const initialCode = 'const a = 1;\nconst target = 2;\nconst c = 3;\nconst d = 4;\nconst e = 5;\nconst f = 6;\nconst g = 7;\n';
    const codeArtRes = await client.request<{ artifact: { id: string; revision: number } }>('POST', `/api/chats/${chatId}/artifacts`, {
      relPath: 'app.ts',
      contentBase64: Buffer.from(initialCode).toString('base64'),
    });
    const codeArt = codeArtRes.data.artifact;
    const rangeMeta = await client.request<{
      expectedSnippetHash: string;
      contextBeforeHash: string;
      contextAfterHash: string;
      occurrenceIndex: number;
    }>('GET', `/api/files/${codeArt.id}/range?targetHashes=true&startLine=2&endLine=2`);
    expect(rangeMeta.status).toBe(200);
    const rm = rangeMeta.data;
    const selector = {
      kind: 'code_line_range',
      baseRevision: codeArt.revision,
      startLine: 2,
      endLine: 2,
      expectedSnippetHash: rm.expectedSnippetHash,
      contextBeforeHash: rm.contextBeforeHash,
      contextAfterHash: rm.contextAfterHash,
      occurrenceIndex: rm.occurrenceIndex,
    };

    // Unrelated edit far below the target's surrounding context
    const edit1 = await client.request<{ artifact: { revision: number } }>('POST', `/api/files/${codeArt.id}/edit`, {
      expectedRevision: codeArt.revision,
      operations: [{ op: 'replace_source', content: `${initialCode}const h = 8;\n` }],
      idempotencyKey: 'c01-edit-1',
    });
    expect(edit1.status).toBe(200);
    const res1 = await client.request<{ resolution: { status: string } }>('POST', `/api/files/${codeArt.id}/resolve-target`, {
      selector,
      baseRevision: codeArt.revision,
      snippetHint: 'const target = 2;',
    });
    expect(res1.status).toBe(200);
    expect(res1.data.resolution).toMatchObject({ status: 'resolved' });

    // Now modify the targeted line -> must return needs_review
    const edit2 = await client.request('POST', `/api/files/${codeArt.id}/edit`, {
      expectedRevision: edit1.data.artifact.revision,
      operations: [{ op: 'replace_source', content: `${initialCode.replace('const target = 2;', 'const target = 999;')}const h = 8;\n` }],
      idempotencyKey: 'c01-edit-2',
    });
    expect(edit2.status).toBe(200);
    const res2 = await client.request<{ resolution: { status: string } }>('POST', `/api/files/${codeArt.id}/resolve-target`, {
      selector,
      baseRevision: codeArt.revision,
      snippetHint: 'const target = 2;',
    });
    expect(res2.status).toBe(200);
    expect(res2.data.resolution.status).toBe('needs_review');

    // D03: SVG without viewBox (width/height px only) supports svg_region selection & resolution
    const svgAdapter = new SvgAdapter();
    const svgBuf = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="blue"/></svg>');
    const svgSha = crypto.createHash('sha256').update(svgBuf).digest('hex');
    const svgRes = svgAdapter.resolveTarget(
      svgBuf,
      { kind: 'svg_region', baseRevision: 1, rectViewBox: [10, 10, 50, 40], expectedViewBox: '0 0 200 100', expectedSvgSha256: svgSha },
      { filename: 'chart.svg', mimeType: 'image/svg+xml', previewKind: 'svg', sizeBytes: svgBuf.length, sha256: svgSha }
    );
    expect(svgRes.status).toBe('resolved');

    // D05: HTML unsaved draft preview via sandbox-preview + draftToken applies HTML_SANDBOX_CSP + zoom bridge
    const htmlArtRes = await client.request<{ artifact: { id: string } }>('POST', `/api/chats/${chatId}/artifacts`, {
      relPath: 'page.html',
      contentBase64: Buffer.from('<html><body>Saved</body></html>').toString('base64'),
    });
    const htmlArtId = htmlArtRes.data.artifact.id;
    const previewTokenRes = await client.request<{ previewToken: string }>('POST', `/api/files/${htmlArtId}/sandbox-preview`, {
      html: '<html><body><h1>Unsaved Draft</h1></body></html>',
    });
    expect(previewTokenRes.status).toBe(200);
    const draftToken = previewTokenRes.data.previewToken;
    const sandboxRes = await client.request<string>('GET', `/api/files/${htmlArtId}/sandbox?draftToken=${encodeURIComponent(draftToken)}`);
    expect(sandboxRes.status).toBe(200);
    expect(sandboxRes.headers.get('content-security-policy')).toBe(HTML_SANDBOX_CSP);
    expect(sandboxRes.data).toContain('Unsaved Draft');
    expect(sandboxRes.data).toContain('agy-sandbox-zoom');

    // E03: CSV gridCell rejects >512KiB cell with 413, and hashOnly produces exact SHA-256 for >4KB fields
    const bigHeader = 'h'.repeat(5000);
    const bigVal = 'v'.repeat(5000);
    const csvContent = `${bigHeader},col2\n${bigVal},ok\n`;
    const csvArtRes = await client.request<{ artifact: { id: string } }>('POST', `/api/chats/${chatId}/artifacts`, {
      relPath: 'large-field.csv',
      contentBase64: Buffer.from(csvContent).toString('base64'),
    });
    const csvArtId = csvArtRes.data.artifact.id;
    const hashRes = await client.request<{ target: { expectedHeaderHash: string; expectedRangeValuesHash: string } }>(
      'GET',
      `/api/files/${csvArtId}/range?targetMetadata=true&startRow=1&endRow=1&startCol=0&endCol=1`
    );
    expect(hashRes.status).toBe(200);
    const expectedHeaderHash = crypto.createHash('sha256').update(JSON.stringify([bigHeader, 'col2'])).digest('hex');
    const expectedValuesHash = crypto.createHash('sha256').update(JSON.stringify([[bigVal, 'ok']])).digest('hex');
    expect(hashRes.data.target.expectedHeaderHash).toBe(expectedHeaderHash);
    expect(hashRes.data.target.expectedRangeValuesHash).toBe(expectedValuesHash);

    const hugeCellValue = 'A'.repeat(600 * 1024);
    const hugeCellCsv = `col1\n${hugeCellValue}\n`;
    const hugeCsvRes = await client.request<{ artifact: { id: string; userId: string } }>('POST', `/api/chats/${chatId}/artifacts`, {
      relPath: 'huge-cell.csv',
      contentBase64: Buffer.from(hugeCellCsv).toString('base64'),
    });
    const hugeArt = hugeCsvRes.data.artifact;
    // HTTP gridCell=true streams in O(1) memory and returns the full normal cell (200)
    const hugeCellHttp = await client.request<string>(
      'GET',
      `/api/files/${hugeArt.id}/range?gridCell=true&startRow=1&endRow=1&startCol=0&endCol=0`
    );
    expect(hugeCellHttp.status).toBe(200);
    expect(hugeCellHttp.data).toBe(hugeCellValue);
    // Non-streaming JSON/MCP readRange keeps the 512 KiB in-memory cap (413)
    await expect(
      srv.ctx.artifactService.readRange(hugeArt.userId, hugeArt.id, {
        gridCell: true,
        startRow: 1,
        endRow: 1,
        startCol: 0,
        endCol: 0,
      })
    ).rejects.toMatchObject({ statusCode: 413, code: 'RESPONSE_TOO_LARGE' });
  });
});
