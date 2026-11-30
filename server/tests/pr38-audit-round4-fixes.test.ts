import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PerUserBlobManager } from '../src/artifacts/blob-store.js';
import { ArtifactService } from '../src/artifacts/artifact-service.js';
import { readPptxSlideTargets } from '../src/artifacts/adapters/ooxml-target.js';
import { CsvAdapter, parseCsvDetailed, parseCsvRows, serializeCsvRows } from '../src/artifacts/adapters/csv-adapter.js';
import { DiffAdapter } from '../src/artifacts/adapters/diff-adapter.js';
import { SvgAdapter } from '../src/artifacts/adapters/svg-adapter.js';
import { CodeAdapter } from '../src/artifacts/adapters/code-adapter.js';
import { FormatAdapterRegistry } from '../src/artifacts/adapters/registry.js';
import { validateDeclaredFormatFilename } from '../src/files/workspace.js';
import { resolveAuthorizedChatFileReference } from '../src/files/link-resolver.js';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import katex from 'katex';
import { previewFormulas } from '../../web/src/components/ArtifactWorkspace/formulaPreview.js';
import { MarkdownContent } from '../../web/src/components/MarkdownContent.js';
import { BlockRenderAccounting, addSvgElements } from '../../web/src/components/shared-ui/runtime.js';
import {
  countEmbeddedSvgElementsInMarkup,
  countSanitizedSvgMarkupElements,
} from '../../shared/rich-svg-accounting.js';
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
    username: `audit4_${crypto.randomUUID().slice(0, 6)}`,
    displayName: 'Audit4 User',
    password: 'password123',
  });
  const userId = reg.data.user.id;
  seedAuthenticatedMockProfile(srv.ctx, userId);
  const chatRes = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Audit4 Chat' });
  const chatId = chatRes.data.chat.id;
  const workspaceDir = srv.ctx.db.getChat(userId, chatId)!.workspaceDir;
  return { srv, client, userId, chatId, workspaceDir };
}

function buildMinimalZip(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[i] = c >>> 0;
  }
  const crc32 = (buf: Buffer) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const comp = zlib.deflateRawSync(e.data);
    const crc = crc32(e.data);
    const lh = Buffer.alloc(30 + nameBuf.length);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(e.data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(lh, 30);
    locals.push(lh, comp);

    const ch = Buffer.alloc(46 + nameBuf.length);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(e.data.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    nameBuf.copy(ch, 46);
    centrals.push(ch);
    offset += lh.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

function buildMinimalDocx(paragraphs: Array<{ paraId?: string; text: string }>): Buffer {
  const body = paragraphs
    .map(
      (p) =>
        `<w:p${p.paraId ? ` w14:paraId="${p.paraId}"` : ''}><w:r><w:t>${p.text}</w:t></w:r></w:p>`
    )
    .join('');
  const docXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ` +
    `xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"><w:body>${body}<w:sectPr/></w:body></w:document>`;
  const contentTypes =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
    `</Types>`;
  const rels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
    `</Relationships>`;
  return buildMinimalZip([
    { name: '[Content_Types].xml', data: Buffer.from(contentTypes, 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(rels, 'utf8') },
    { name: 'word/document.xml', data: Buffer.from(docXml, 'utf8') },
  ]);
}

function buildMinimalXlsx(cellsXml: string): Buffer {
  const sheetXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<sheetData><row r="1">${cellsXml}</row></sheetData></worksheet>`;
  const workbookXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ` +
    `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`;
  const wbRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
    `</Relationships>`;
  const rootRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
    `</Relationships>`;
  const contentTypes =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `</Types>`;
  return buildMinimalZip([
    { name: '[Content_Types].xml', data: Buffer.from(contentTypes, 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(rootRels, 'utf8') },
    { name: 'xl/workbook.xml', data: Buffer.from(workbookXml, 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(wbRels, 'utf8') },
    { name: 'xl/worksheets/sheet1.xml', data: Buffer.from(sheetXml, 'utf8') },
  ]);
}

describe('PR #38 Round 4 Conformance Fixes (A01-A06, B01-B05, C01-C07)', () => {
  describe('A01: Blob store directory chain fsync & reuse/retry durability', () => {
    it('fsyncs newly created parent directory chain and retries fsync on blob reuse after prior fsync failure', () => {
      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-a01-'));
      cleanups.push(async () => fs.rmSync(tmpRoot, { recursive: true, force: true }));
      const historyRoot = path.join(tmpRoot, 'history');
      const syncedDirs: string[] = [];
      const syncedFiles: string[] = [];
      let failNextBucketFsync = true;

      const manager = new PerUserBlobManager(historyRoot, 10 * 1024 * 1024, {
        fsyncDir: (dir) => {
          syncedDirs.push(path.resolve(dir));
          if (failNextBucketFsync && path.basename(path.dirname(dir)) === 'blobs') {
            failNextBucketFsync = false;
            throw Object.assign(new Error('Simulated EIO on bucket fsync'), { code: 'EIO' });
          }
        },
        fsyncFile: (file) => {
          syncedFiles.push(path.resolve(file));
        },
      });

      const payload = Buffer.from('durable-blob-payload-a01', 'utf8');
      const sha = crypto.createHash('sha256').update(payload).digest('hex');
      const expectedBucket = path.resolve(historyRoot, 'u1', 'blobs', sha.slice(0, 2));
      const expectedBlobsDir = path.resolve(historyRoot, 'u1', 'blobs');
      const expectedUserDir = path.resolve(historyRoot, 'u1');

      // First call fails on bucketDir fsync AFTER rename
      expect(() => manager.putBlobWithLease('u1', payload)).toThrow(/Simulated EIO/);
      expect(manager.getActiveLeaseCount('u1', sha)).toBe(0);
      expect(syncedDirs).toContain(path.resolve(historyRoot));
      expect(syncedDirs).toContain(expectedUserDir);
      expect(syncedDirs).toContain(expectedBlobsDir);
      expect(fs.existsSync(path.join(expectedBucket, sha))).toBe(true);

      // Retry hits existing-blob reuse path and MUST fsync both file and bucketDir before succeeding
      const syncedDirsBeforeRetry = syncedDirs.length;
      const lease = manager.putBlobWithLease('u1', payload);
      expect(manager.getActiveLeaseCount('u1', sha)).toBe(1);
      expect(syncedFiles).toContain(path.resolve(expectedBucket, sha));
      expect(syncedDirs.slice(syncedDirsBeforeRetry)).toContain(expectedBucket);
      lease.release();
      expect(manager.getActiveLeaseCount('u1', sha)).toBe(0);
    });
  });

  describe('A02: Inline generated asset regeneration after external deletion or modification', () => {
    it('regenerates an externally deleted inline asset with identical hash and restores link resolution', async () => {
      const { srv, userId, chatId, workspaceDir } = await setupUserAndChat();
      const data = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><circle r="5"/></svg>', 'utf8');
      const relPath = 'generated/chart-abc.svg';

      const first = await srv.ctx.artifactService.saveInlineGeneratedAsset({
        userId,
        chatId,
        relPath,
        filename: 'chart.svg',
        mimeType: 'image/svg+xml',
        data,
      });
      const absPath = path.join(workspaceDir, relPath);
      expect(fs.existsSync(absPath)).toBe(true);
      expect(first.artifact.revision).toBe(1);

      // Externally delete the generated file from workspace
      fs.unlinkSync(absPath);
      expect(fs.existsSync(absPath)).toBe(false);

      // Saving the same inline asset again MUST recreate it on disk instead of returning stale DB row
      const second = await srv.ctx.artifactService.saveInlineGeneratedAsset({
        userId,
        chatId,
        relPath,
        filename: 'chart.svg',
        mimeType: 'image/svg+xml',
        data,
      });
      expect(fs.existsSync(absPath)).toBe(true);
      expect(fs.readFileSync(absPath)).toEqual(data);
      expect(second.artifact.deletedOnDisk).toBe(false);
      expect(second.artifact.revision).toBeGreaterThan(first.artifact.revision);

      // Link resolution must succeed again
      const link = await resolveAuthorizedChatFileReference({
        artifactService: srv.ctx.artifactService,
        db: srv.ctx.db,
        userId,
        chatId,
        reference: relPath,
      });
      expect(link).not.toBeNull();
      expect(link?.artifact.id).toBe(second.artifact.id);
    });

    it('reconciles externally modified inline asset and restores expected bytes', async () => {
      const { srv, userId, chatId, workspaceDir } = await setupUserAndChat();
      const data = Buffer.from('original inline bytes', 'utf8');
      const relPath = 'generated/note-123.txt';

      const first = await srv.ctx.artifactService.saveInlineGeneratedAsset({
        userId,
        chatId,
        relPath,
        filename: 'note.txt',
        mimeType: 'text/plain',
        data,
      });
      const absPath = path.join(workspaceDir, relPath);
      fs.writeFileSync(absPath, 'tampered externally', 'utf8');

      const second = await srv.ctx.artifactService.saveInlineGeneratedAsset({
        userId,
        chatId,
        relPath,
        filename: 'note.txt',
        mimeType: 'text/plain',
        data,
      });
      expect(fs.readFileSync(absPath, 'utf8')).toBe('original inline bytes');
      expect(second.artifact.revision).toBeGreaterThan(first.artifact.revision);
    });
  });

  describe('A03: Deleted diff hunk editing and target resolution', () => {
    const deletedDiff = [
      'diff --git a/src/old.ts b/src/old.ts',
      'deleted file mode 100644',
      '--- a/src/old.ts',
      '+++ /dev/null',
      '@@ -1,2 +0,0 @@',
      '-const a = 1;',
      '-const b = 2;',
      '',
    ].join('\n');

    it('exposes real filePath in getStructure, resolves diff_hunk, and edits deleted diff hunks by filePath', () => {
      const adapter = new DiffAdapter();
      const meta = { filename: 'remove.diff', mimeType: 'text/x-diff', previewKind: 'diff' as const };
      const buf = Buffer.from(deletedDiff, 'utf8');

      const struct = adapter.getStructure(buf, meta) as {
        files: Array<{ filePath: string; hunks: Array<{ header: string; hunkHash: string }> }>;
      };
      expect(struct.files[0].filePath).toBe('src/old.ts');

      const resolved = adapter.resolveTarget(
        buf,
        {
          kind: 'diff_hunk',
          filePath: 'src/old.ts',
          hunkHeader: struct.files[0].hunks[0].header,
          expectedHunkHash: struct.files[0].hunks[0].hunkHash,
        },
        meta
      );
      expect(resolved.status).toBe('resolved');

      const edited = adapter.applyOperations(
        buf,
        [
          {
            op: 'diff.replace_hunk',
            filePath: 'src/old.ts',
            hunkIndex: 0,
            expectedHunkHash: struct.files[0].hunks[0].hunkHash,
            lines: ['-const a = 1;'],
          },
        ],
        meta
      );
      expect(edited.buffer.toString('utf8')).toContain('-const a = 1;');
      expect(edited.buffer.toString('utf8')).not.toContain('-const b = 2;');
    });
  });

  describe('A04, A05, A06: Unified CSV/TSV parsing, coordinate validation, quoted CRLF, and quote syntax', () => {
    const adapter = new CsvAdapter();
    const meta = { filename: 'data.csv', mimeType: 'text/csv', previewKind: 'table' as const };

    it('A04: rejects invalid set_range coordinates and malformed values atomically without partial save', () => {
      const buf = Buffer.from('a,b\n1,2\n', 'utf8');
      expect(() =>
        adapter.applyOperations(
          buf,
          [
            { op: 'set_cell', row: 1, col: 0, value: 'ok' },
            { op: 'set_range', startRow: -1, startCol: 0, values: [['bad']] },
          ],
          meta
        )
      ).toThrow(/non-negative integer/);
      expect(() =>
        adapter.applyOperations(buf, [{ op: 'set_range', startRow: 1.5, startCol: 0, values: [['bad']] }], meta)
      ).toThrow(/non-negative integer/);
      expect(() =>
        adapter.applyOperations(buf, [{ op: 'set_range', startRow: 0, startCol: 0, values: ['not-a-row'] as unknown[] }], meta)
      ).toThrow(/2D array/);

      // Normal range expansion still works
      const expanded = adapter.applyOperations(
        buf,
        [{ op: 'set_range', startRow: 2, startCol: 1, values: [['x', 'y']] }],
        meta
      );
      expect(parseCsvRows(expanded.buffer.toString('utf8'), ',')).toEqual([
        ['a', 'b'],
        ['1', '2'],
        ['', 'x', 'y'],
      ]);
    });

    it('A05: preserves quoted CRLF/CR/LF verbatim while distinguishing unquoted CRLF record delimiters and empty vs 1-cell', async () => {
      const raw = 'col1,col2\r\n"line1\r\nline2","plain"\r\n"cr\ronly","lf\nonly"\r\n';
      const rows = parseCsvRows(raw, ',');
      expect(rows).toEqual([
        ['col1', 'col2'],
        ['line1\r\nline2', 'plain'],
        ['cr\ronly', 'lf\nonly'],
      ]);
      // Round-trip through serializeCsvRows preserves quoted CRLF
      expect(parseCsvRows(serializeCsvRows(rows, ','), ',')).toEqual(rows);
      // 0 rows vs 1 empty cell preserved
      expect(parseCsvRows('', ',')).toEqual([]);
      expect(parseCsvRows('""', ',')).toEqual([['']]);

      // Streaming CSV reader in ArtifactService must match parseCsvRows identically
      const { srv, userId, chatId } = await setupUserAndChat();
      const created = await srv.ctx.artifactService.createArtifact({
        userId,
        scopeKind: 'chat',
        chatId,
        relPath: 'crlf.csv',
        content: Buffer.from(raw, 'utf8'),
        actorKind: 'user',
        actorId: userId,
      });
      const range = (await srv.ctx.artifactService.readRange(userId, created.artifact.id, {
        startRow: 0,
        endRow: 5,
        startCol: 0,
        endCol: 2,
      })) as { rows: string[][] };
      expect(range.rows).toEqual(rows);
    });

    it('A06: detects malformed quote syntax even when total quote count is even', () => {
      // Even number of quotes (2), but trailing chars after closing quote
      const afterClose = parseCsvDetailed('a,b\n"hello"world,2\n', ',');
      expect(afterClose.quoteErrors.some((e) => e.code === 'CSV_UNEXPECTED_CHAR_AFTER_QUOTE')).toBe(true);

      // Even number of quotes (2), but unescaped quotes inside unquoted field
      const unescaped = parseCsvDetailed('a,b\nhe"ll"o,2\n', ',');
      expect(unescaped.quoteErrors.some((e) => e.code === 'CSV_UNESCAPED_QUOTE_IN_FIELD')).toBe(true);

      // Unclosed quote
      const unclosed = parseCsvDetailed('a,b\n"hello,2\n', ',');
      expect(unclosed.quoteErrors.some((e) => e.code === 'CSV_UNCLOSED_QUOTE')).toBe(true);

      const verifyRes = adapter.verify(Buffer.from('a,b\n"hello"world,2\n', 'utf8'), meta);
      expect(verifyRes.ok).toBe(false);
      expect(verifyRes.checks?.find((c) => c.id === 'csv_quotes')?.status).toBe('failed');
    });
  });

  describe('B01: Mandatory pre-save structural validation via common FormatAdapter contract', () => {
    it('rejects malformed SVG XML and non-svg root on AI/MCP single and batch edits while allowing valid drafts', async () => {
      const { srv, userId, chatId } = await setupUserAndChat();
      const created = await srv.ctx.artifactService.createArtifact({
        userId,
        scopeKind: 'chat',
        chatId,
        relPath: 'icon.svg',
        content: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>', 'utf8'),
        actorKind: 'ai',
        actorId: null,
      });

      // Malformed XML rejected
      await expect(
        srv.ctx.artifactService.editArtifact({
          userId,
          artifactId: created.artifact.id,
          expectedRevision: 1,
          actorKind: 'ai',
          operations: [{ op: 'replace_source', content: '<svg xmlns="http://www.w3.org/2000/svg"><rect></svg>' }],
        })
      ).rejects.toMatchObject({ code: 'STRUCTURAL_VALIDATION_FAILED', statusCode: 422 });

      // Non-svg root rejected
      await expect(
        srv.ctx.artifactService.editArtifact({
          userId,
          artifactId: created.artifact.id,
          expectedRevision: 1,
          actorKind: 'ai',
          operations: [{ op: 'replace_source', content: '<html><body>not svg</body></html>' }],
        })
      ).rejects.toMatchObject({ code: 'STRUCTURAL_VALIDATION_FAILED', statusCode: 422 });

      // Valid SVG draft without viewBox is allowed (viewBox is optional quality check, not mandatory)
      const valid = await srv.ctx.artifactService.editArtifact({
        userId,
        artifactId: created.artifact.id,
        expectedRevision: 1,
        actorKind: 'ai',
        operations: [{ op: 'replace_source', content: '<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>' }],
      });
      expect(valid.artifact.revision).toBe(2);

      // Verify adapters declare mandatory checks via common interface
      expect(new SvgAdapter().getMandatoryStructuralChecks({ filename: 'a.svg', mimeType: 'image/svg+xml', previewKind: 'svg' })).toEqual([
        'svg_encoding',
        'svg_xml_syntax',
      ]);
      expect(new CodeAdapter().getMandatoryStructuralChecks({ filename: 'a.json', mimeType: 'application/json', previewKind: 'code' })).toContain(
        'json_syntax'
      );
      expect(new CodeAdapter().getMandatoryStructuralChecks({ filename: 'a.ts', mimeType: 'text/typescript', previewKind: 'code' })).toEqual([]);
    });
  });

  describe('B02: Base environment DOCX structure retrieval & capability alignment', () => {
    it('returns paragraph IDs and blocks in Base DOCX structure and declares partial availability', () => {
      const registry = new FormatAdapterRegistry();
      const docxBytes = buildMinimalDocx([
        { paraId: '11111111', text: 'First heading' },
        { paraId: '22222222', text: 'Body paragraph' },
      ]);
      const caps = registry.buildCapabilitiesResponse({
        filename: 'report.docx',
        previewKind: 'docx',
        runtimeProfile: 'base_chatui',
        sandboxIsolation: 'sandbox_required_blocked',
        stagingIsolation: 'non_isolated_same_uid',
      });
      const structCap = caps.operations.find((o) => o.operation === 'structure');
      expect(structCap?.availability).toBe('partial');

      const adapter = registry.resolve('report.docx', 'docx');
      const structure = adapter.getStructure(docxBytes, {
        filename: 'report.docx',
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        previewKind: 'docx',
      }) as {
        format: string;
        blockCount: number;
        blocks: Array<{ blockIndex: number; paraId?: string; text: string }>;
        paragraphs: Array<{ blockIndex: number; paraId?: string; text: string }>;
      };

      expect(structure.format).toBe('docx');
      expect(structure.blockCount).toBe(3);
      expect(structure.blocks).toHaveLength(3);
      expect(structure.paragraphs).toHaveLength(2);
      expect(structure.blocks[0]).toMatchObject({ blockIndex: 0, paraId: '11111111', text: 'First heading' });
      expect(structure.paragraphs[1]).toMatchObject({ blockIndex: 1, paraId: '22222222', text: 'Body paragraph' });
    });
  });

  describe('B03 & C07: XLSX empty string formula result vs unevaluated & boolean preview normalization', () => {
    it('B03: distinguishes t=str with empty <v/> (cached_existing) from missing <v> (unevaluated_unsupported) in Pure-JS', () => {
      const xlsxBytes = buildMinimalXlsx(
        [
          '<c r="A1" t="str"><f>IF(TRUE,"","x")</f><v></v></c>',
          '<c r="B1"><f>1+1</f></c>',
          '<c r="C1" t="b"><f>FALSE</f><v>0</v></c>',
          '<c r="D1"><f>0</f><v>0</v></c>',
          '<c r="E1" t="e"><f>1/0</f><v>#DIV/0!</v></c>',
        ].join('')
      );
      const registry = new FormatAdapterRegistry();
      const adapter = registry.resolve('calc.xlsx', 'table');
      const range = adapter.readRange(
        xlsxBytes,
        { rangeA1: 'A1:E1' },
        {
          filename: 'calc.xlsx',
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          previewKind: 'table',
        }
      ) as { cells: Array<{ address: string; value: unknown; formulaStatus?: string }> };

      const byAddr = new Map(range.cells.map((c) => [c.address, c]));
      expect(byAddr.get('A1')).toMatchObject({ value: '', formulaStatus: 'cached_existing' });
      expect(byAddr.get('B1')).toMatchObject({ value: null, formulaStatus: 'unevaluated_unsupported' });
      expect(byAddr.get('C1')).toMatchObject({ value: '0', formulaStatus: 'cached_existing' });
      expect(byAddr.get('D1')).toMatchObject({ value: '0', formulaStatus: 'cached_existing' });
      expect(byAddr.get('E1')).toMatchObject({ value: '#DIV/0!', formulaStatus: 'error_formula' });
    });

    it('C07: evaluates staged JS boolean true/false and OOXML 1/0 identically in formulaPreview', async () => {
      const sheet = { id: '1', name: 'Sheet1', part: 'xl/worksheets/sheet1.xml' };
      const controller = new AbortController();
      const cells = new Map<string, { value: unknown; type?: string | null; formula?: string }>([
        ['A1', { value: true, type: 'b' }],
        ['A2', { value: false, type: 'b' }],
        ['A3', { value: '1', type: 'b' }],
        ['A4', { value: '0', type: 'b' }],
        ['B1', { value: null, formula: 'IF(A1=TRUE,"yes","no")' }],
        ['B2', { value: null, formula: 'IF(A2=TRUE,"yes","no")' }],
        ['B3', { value: null, formula: 'IF(A3=TRUE,"yes","no")' }],
        ['B4', { value: null, formula: 'IF(A4=TRUE,"yes","no")' }],
        ['B5', { value: null, formula: 'IF(A1=TRUE,"","fallback")' }],
        ['B6', { value: null, formula: 'AND(A1,A3)' }],
        ['B7', { value: null, formula: 'NOT(A1)' }],
      ]);

      const preview = await previewFormulas({
        rootSheet: sheet,
        sheets: [sheet],
        formulas: ['B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7'],
        signal: controller.signal,
        loadCell: async (_s, r, c) => cells.get(`${String.fromCharCode(65 + c)}${r + 1}`),
      });

      expect(preview.get('B1')).toBe('yes');
      expect(preview.get('B2')).toBe('no');
      expect(preview.get('B3')).toBe('yes');
      expect(preview.get('B4')).toBe('no');
      expect(preview.get('B5')).toBe('');
      expect(preview.get('B6')).toBe('true');
      expect(preview.get('B7')).toBe('false');
    });
  });

  describe('B04 & B05: Declared format consistency for Rich save and Artifact export', () => {
    it('rejects mismatched format/filename in rich save and export while allowing matching formats', async () => {
      expect(validateDeclaredFormatFilename('csv', 'result.pdf').ok).toBe(false);
      expect(validateDeclaredFormatFilename('json', 'out.pdf').ok).toBe(false);
      expect(validateDeclaredFormatFilename('code', 'fake.pdf').ok).toBe(false);
      expect(validateDeclaredFormatFilename('code', 'script.ts').ok).toBe(true);
      expect(validateDeclaredFormatFilename('csv', 'result.csv').ok).toBe(true);

      const { srv, userId, chatId } = await setupUserAndChat();

      // B04: Rich save with mismatched extension rejected
      const { block } = srv.ctx.richContentService.createBlock({
        userId,
        chatId,
        title: 'Test',
        document: {
          schemaVersion: 1,
          title: 'Test',
          root: { id: 'r1', type: 'text', content: 'hello' },
        },
      });
      await expect(
        srv.ctx.richContentService.saveBlockAsArtifact({
          userId,
          chatId,
          blockId: block.id,
          filename: 'result.pdf',
          format: 'csv',
          content: 'a,b\n1,2\n',
        })
      ).rejects.toMatchObject({ code: 'FORMAT_FILENAME_MISMATCH', statusCode: 400 });

      const savedCsv = await srv.ctx.richContentService.saveBlockAsArtifact({
        userId,
        chatId,
        blockId: block.id,
        filename: 'result.csv',
        format: 'csv',
        content: 'a,b\n1,2\n',
      });
      expect(savedCsv.artifact.previewKind).toBe('table');
      expect(savedCsv.artifact.mimeType).toBe('text/csv');

      // B05: Export with mismatched outputRelPath rejected
      await expect(
        srv.ctx.artifactService.exportArtifact({
          userId,
          artifactId: savedCsv.artifact.id,
          targetFormat: 'json',
          outputRelPath: 'result.pdf',
          actorKind: 'user',
          actorId: userId,
        })
      ).rejects.toMatchObject({ code: 'FORMAT_FILENAME_MISMATCH', statusCode: 400 });

      const exportedJson = await srv.ctx.artifactService.exportArtifact({
        userId,
        artifactId: savedCsv.artifact.id,
        targetFormat: 'json',
        outputRelPath: 'exported/result.json',
        actorKind: 'user',
        actorId: userId,
      });
      expect(exportedJson.artifact.previewKind).toBe('code');
      expect(exportedJson.artifact.mimeType).toBe('application/json');
    });
  });

  describe('C05: Rich SVG accounting for real KaTeX markup, Markdown/draft math, and sub-scope lifecycle', () => {
    it('counts 0 SVG elements for non-SVG KaTeX formulas and counts only SVG-namespace elements for SVG-bearing KaTeX formulas', () => {
      const plainHtml = katex.renderToString('x^2 + y^2 = z^2', { displayMode: true, throwOnError: false });
      const fracHtml = katex.renderToString('\\frac{a + b}{c + d} = \\sum_{i=1}^{n} i', { displayMode: true, throwOnError: false });
      // HTML + MathML markup has many tags, but zero <svg> elements
      expect(plainHtml).not.toContain('<svg');
      expect(countEmbeddedSvgElementsInMarkup(plainHtml)).toBe(0);
      expect(countSanitizedSvgMarkupElements(plainHtml)).toBe(0);
      expect(countEmbeddedSvgElementsInMarkup(fracHtml)).toBe(0);

      // Rendering 100 non-SVG math formulas into BlockRenderAccounting uses 0 SVG budget
      const accounting = new BlockRenderAccounting();
      for (let i = 0; i < 100; i++) {
        const cycle = accounting.beginScope(`root:r/${i}/:math`, []);
        const svgCount = countEmbeddedSvgElementsInMarkup(plainHtml);
        if (svgCount > 0) addSvgElements(cycle, svgCount);
      }
      expect(accounting.getTotals().svgElements).toBe(0);

      // Stretchy KaTeX formulas that actually emit <svg><path/></svg> count ONLY SVG-namespace elements
      const sqrtHtml = katex.renderToString('\\sqrt{\\frac{a + b}{c + d}}', { displayMode: true, throwOnError: false });
      expect(sqrtHtml).toContain('<svg');
      const sqrtSvgCount = countEmbeddedSvgElementsInMarkup(sqrtHtml);
      expect(sqrtSvgCount).toBe(2); // 1 <svg> + 1 <path>, NOT HTML/MathML wrapper elements
      expect(countSanitizedSvgMarkupElements(sqrtHtml)).toBe(2);

      // Standalone Mermaid <svg> counting remains intact
      expect(countSanitizedSvgMarkupElements('<svg xmlns="http://www.w3.org/2000/svg"><g><rect/><text/></g></svg>')).toBe(3);
    });

    it('accounts rehypeKatex SVGs in strictRich MarkdownContent (markdown & editable_draft), combines with diagrams, and leaves normal chat unaffected', () => {
      const accounting = new BlockRenderAccounting();

      // 1) Plain math in strictRich Markdown adds 0 SVG elements even when another diagram uses all 10,000
      const diagCycle = accounting.beginScope('root-chart:lazy', ['k']);
      addSvgElements(diagCycle, 10000);
      const plainMdMarkup = renderToStaticMarkup(
        React.createElement(MarkdownContent, {
          content: 'Inline $x^2 + 1$ and block:\n\n$$\n\\frac{a+b}{c+d}\n$$\n',
          strictRich: true,
          richSvgAccounting: { accounting, scopePath: 'root-md:md', deps: ['k'] },
        })
      );
      expect(plainMdMarkup).toContain('katex');
      expect(accounting.getTotals().svgElements).toBe(10000);

      // 2) Stretchy SVG math in strictRich Markdown exceeds 10,000 when combined with the 10,000-element diagram
      expect(() =>
        renderToStaticMarkup(
          React.createElement(MarkdownContent, {
            content: '$$\n\\sqrt{\\frac{a+b}{c+d}}\n$$\n',
            strictRich: true,
            richSvgAccounting: { accounting, scopePath: 'root-md:md', deps: ['k'] },
          })
        )
      ).toThrow(/図の表示上限を超えました/);
      // Failed scope must be cleaned up so total stays at 10,000
      expect(accounting.getTotals().svgElements).toBe(10000);

      // 3) Lowering diagram to 9,998 allows the 2-element KaTeX SVG math in Markdown (total = 10,000)
      const smallerDiag = accounting.beginScope('root-chart:lazy', ['k']);
      addSvgElements(smallerDiag, 9998);
      const sqrtMdMarkup = renderToStaticMarkup(
        React.createElement(MarkdownContent, {
          content: '$$\n\\sqrt{\\frac{a+b}{c+d}}\n$$\n',
          strictRich: true,
          richSvgAccounting: { accounting, scopePath: 'root-draft:draft-md', deps: ['d'] },
        })
      );
      expect(sqrtMdMarkup).toContain('<svg');
      expect(accounting.getTotals().svgElements).toBe(10000);

      // 4) Updating draft Markdown to non-SVG math immediately releases the :math scope budget
      renderToStaticMarkup(
        React.createElement(MarkdownContent, {
          content: '$$\nx + 1\n$$\n',
          strictRich: true,
          richSvgAccounting: { accounting, scopePath: 'root-draft:draft-md', deps: ['d'] },
        })
      );
      expect(accounting.getTotals().svgElements).toBe(9998);

      // 5) strictRich WITHOUT richSvgAccounting fails closed when Markdown contains SVG-generating math
      expect(() =>
        renderToStaticMarkup(
          React.createElement(MarkdownContent, {
            content: '$$\n\\sqrt{\\frac{a+b}{c+d}}\n$$\n',
            strictRich: true,
          })
        )
      ).toThrow(/描画会計コンテキスト/);

      // 6) Normal chat MarkdownContent (strictRich=false) renders SVG math without accounting
      const normalMarkup = renderToStaticMarkup(
        React.createElement(MarkdownContent, {
          content: '$$\n\\sqrt{\\frac{a+b}{c+d}}\n$$\n',
          strictRich: false,
        })
      );
      expect(normalMarkup).toContain('<svg');
    });

    it('tracks, pauses, and reclaims :math, :md:math, and :md:mmd child scopes under BlockRenderAccounting', () => {
      const accounting = new BlockRenderAccounting();
      const mathCycle = accounting.beginScope('root:math', ['x']);
      addSvgElements(mathCycle, 6200);
      expect(accounting.getTotals().svgElements).toBe(6200);

      const mdMathCycle = accounting.beginScope('root:md:math', ['x']);
      addSvgElements(mdMathCycle, 100);
      const mdCycle = accounting.beginScope('root:md:mmd:1', ['x']);
      addSvgElements(mdCycle, 3600);
      expect(accounting.getTotals().svgElements).toBe(9900);

      // Pause parent scope -> marks all child scopes paused
      accounting.setScopePaused('root', true);
      accounting.invalidateKeys(new Set(['x']));

      // Adding 500 elements in a new live scope reclaims stale paused child scopes instead of failing
      const liveCycle = accounting.beginScope('other:lazy', ['y']);
      addSvgElements(liveCycle, 500);
      expect(accounting.getTotals().svgElements).toBe(500);
    });

    it('03: renders KaTeX dimensions identically to rehypeKatex without custom maxSize clamping', () => {
      const directHtml = katex.renderToString('\\rule{15em}{1em}', {
        displayMode: true,
        throwOnError: false,
        strict: 'ignore',
        trust: false,
        maxExpand: 1000,
      });
      const mdHtml = renderToStaticMarkup(
        React.createElement(MarkdownContent, {
          content: '$$\n\\rule{15em}{1em}\n$$\n',
          strictRich: true,
          richSvgAccounting: { accounting: new BlockRenderAccounting(), scopePath: 'root:md', deps: [] },
        })
      );
      expect(directHtml).toContain('15em');
      expect(mdHtml).toContain('15em');
    });
  });

  describe('Round 4 Follow-up (01 & 02): Real ArtifactService historyRoot durability & PPTX element bounds contract', () => {
    it('01: guarantees ancestor durability across mid-chain fsync failure retries, multi-level pre-creation, and blob writes through real ArtifactService', async () => {
      const { srv } = await setupUserAndChat();
      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-01-real-'));
      cleanups.push(async () => fs.rmSync(tmpRoot, { recursive: true, force: true }));

      // Case A: Mid-chain fsyncDir failures during multi-level creation, followed by process-restart retries
      const nestedHistoryRoot = path.join(tmpRoot, 'lvl1', 'lvl2', 'artifact-history');
      const resolvedTmp = path.resolve(tmpRoot);
      const resolvedLvl1 = path.resolve(tmpRoot, 'lvl1');
      const resolvedLvl2 = path.resolve(tmpRoot, 'lvl1', 'lvl2');

      // Attempt 1: fail fsyncDir(tmpRoot) right after lvl1 is created
      expect(() =>
        new ArtifactService(
          { ...srv.ctx.config, artifactHistoryRoot: nestedHistoryRoot },
          srv.ctx.db,
          srv.ctx.hub,
          {
            blobManagerOptions: {
              fsyncDir: (dir) => {
                if (path.resolve(dir) === resolvedTmp) {
                  throw Object.assign(new Error('injected EIO on tmpRoot'), { code: 'EIO' });
                }
              },
            },
          }
        )
      ).toThrow(/injected EIO on tmpRoot/);
      expect(fs.existsSync(resolvedLvl1)).toBe(true);
      expect(fs.existsSync(resolvedLvl2)).toBe(false);

      // Attempt 2 (new ArtifactService instance): tmpRoot now succeeds, but fail fsyncDir(lvl1) after lvl2 is created
      const syncedAttempt2: string[] = [];
      expect(() =>
        new ArtifactService(
          { ...srv.ctx.config, artifactHistoryRoot: nestedHistoryRoot },
          srv.ctx.db,
          srv.ctx.hub,
          {
            blobManagerOptions: {
              fsyncDir: (dir) => {
                const r = path.resolve(dir);
                if (r === resolvedLvl1) {
                  throw Object.assign(new Error('injected EIO on lvl1'), { code: 'EIO' });
                }
                syncedAttempt2.push(r);
              },
            },
          }
        )
      ).toThrow(/injected EIO on lvl1/);
      expect(syncedAttempt2).toContain(resolvedTmp);
      expect(fs.existsSync(resolvedLvl2)).toBe(true);

      // Attempt 3 (new ArtifactService instance): succeeds and re-syncs ALL ancestors (tmpRoot, lvl1, lvl2)
      const syncedAttempt3: string[] = [];
      const svcA = new ArtifactService(
        { ...srv.ctx.config, artifactHistoryRoot: nestedHistoryRoot },
        srv.ctx.db,
        srv.ctx.hub,
        { blobManagerOptions: { fsyncDir: (dir) => { syncedAttempt3.push(path.resolve(dir)); } } }
      );
      expect(fs.existsSync(nestedHistoryRoot)).toBe(true);
      expect(syncedAttempt3).toContain(resolvedTmp);
      expect(syncedAttempt3).toContain(resolvedLvl1);
      expect(syncedAttempt3).toContain(resolvedLvl2);
      expect(svcA.blobManager).toBeInstanceOf(PerUserBlobManager);

      // Case B: Multi-level pre-created artifactHistoryRoot still fsyncs ALL ancestor directories
      const preCreatedRoot = path.join(tmpRoot, 'pre1', 'pre2', 'artifact-history');
      fs.mkdirSync(preCreatedRoot, { recursive: true, mode: 0o700 });
      const syncedB: string[] = [];
      new ArtifactService(
        { ...srv.ctx.config, artifactHistoryRoot: preCreatedRoot },
        srv.ctx.db,
        srv.ctx.hub,
        { blobManagerOptions: { fsyncDir: (dir) => { syncedB.push(path.resolve(dir)); } } }
      );
      expect(syncedB).toContain(resolvedTmp);
      expect(syncedB).toContain(path.resolve(tmpRoot, 'pre1'));
      expect(syncedB).toContain(path.resolve(tmpRoot, 'pre1', 'pre2'));

      // Case C: Mid-chain fsyncDir failure during putBlobWithLease (blobsDir -> bucketDir) recovers on retry
      const blobRoot = path.join(tmpRoot, 'blob-retry-history');
      const syncedBlob: string[] = [];
      let failOnceOnBlobsDir = true;
      const svcC = new ArtifactService(
        { ...srv.ctx.config, artifactHistoryRoot: blobRoot },
        srv.ctx.db,
        srv.ctx.hub,
        {
          blobManagerOptions: {
            fsyncDir: (dir) => {
              const r = path.resolve(dir);
              if (failOnceOnBlobsDir && path.basename(r) === 'blobs') {
                failOnceOnBlobsDir = false;
                throw Object.assign(new Error('injected EIO on blobs dir'), { code: 'EIO' });
              }
              syncedBlob.push(r);
            },
          },
        }
      );
      const userId = 'u-retry-01';
      const content = Buffer.from('durable-blob-retry-payload');
      expect(() => svcC.blobManager.putBlobWithLease(userId, content)).toThrow(/injected EIO on blobs dir/);
      const lease = svcC.blobManager.putBlobWithLease(userId, content);
      try {
        const expectedBlobsDir = path.resolve(blobRoot, userId, 'blobs');
        const expectedBucketDir = path.resolve(expectedBlobsDir, lease.sha256.slice(0, 2));
        expect(syncedBlob).toContain(expectedBlobsDir);
        expect(syncedBlob).toContain(expectedBucketDir);
        expect(svcC.blobManager.readBlob(userId, lease.sha256).toString('utf8')).toBe('durable-blob-retry-payload');
      } finally {
        lease.release();
      }
    });

    it('02: resolves PPTX direct, layout/master placeholder-inherited, grouped/scaled/rotated boundsPt and fails closed when bounds are unresolvable', () => {
      const pNs = 'http://schemas.openxmlformats.org/presentationml/2006/main';
      const aNs = 'http://schemas.openxmlformats.org/drawingml/2006/main';
      const rNs = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
      const pkgRelNs = 'http://schemas.openxmlformats.org/package/2006/relationships';
      const emu = (pt: number) => Math.round(pt * 12700);

      const presentationXml =
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<p:presentation xmlns:p="${pNs}" xmlns:r="${rNs}">` +
        `<p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst>` +
        `<p:sldSz cx="${emu(960)}" cy="${emu(540)}"/>` +
        `</p:presentation>`;

      const slideMasterXml =
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<p:sldMaster xmlns:p="${pNs}" xmlns:a="${aNs}">` +
        `<p:cSld><p:spTree>` +
        `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>` +
        `<p:sp><p:nvSpPr><p:cNvPr id="101" name="MasterBody"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>` +
        `<p:spPr><a:xfrm><a:off x="${emu(50)}" y="${emu(140)}"/><a:ext cx="${emu(500)}" cy="${emu(300)}"/></a:xfrm></p:spPr></p:sp>` +
        `</p:spTree></p:cSld></p:sldMaster>`;

      const slideLayoutXml =
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<p:sldLayout xmlns:p="${pNs}" xmlns:a="${aNs}">` +
        `<p:cSld><p:spTree>` +
        `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>` +
        `<p:sp><p:nvSpPr><p:cNvPr id="201" name="LayoutTitle"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>` +
        `<p:spPr><a:xfrm><a:off x="${emu(40)}" y="${emu(30)}"/><a:ext cx="${emu(600)}" cy="${emu(80)}"/></a:xfrm></p:spPr></p:sp>` +
        `</p:spTree></p:cSld></p:sldLayout>`;

      const slideXml =
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<p:sld xmlns:p="${pNs}" xmlns:a="${aNs}">` +
        `<p:cSld><p:spTree>` +
        `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>` +
        // Shape 2: direct xfrm
        `<p:sp><p:nvSpPr><p:cNvPr id="2" name="DirectBox"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>` +
        `<p:spPr><a:xfrm><a:off x="${emu(10)}" y="${emu(20)}"/><a:ext cx="${emu(200)}" cy="${emu(100)}"/></a:xfrm></p:spPr>` +
        `<p:txBody><a:bodyPr/><a:p><a:r><a:t>Direct</a:t></a:r></a:p></p:txBody></p:sp>` +
        // Shape 3: layout-inherited placeholder (no own xfrm)
        `<p:sp><p:nvSpPr><p:cNvPr id="3" name="TitlePlaceholder"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>` +
        `<p:spPr/>` +
        `<p:txBody><a:bodyPr/><a:p><a:r><a:t>Layout Title</a:t></a:r></a:p></p:txBody></p:sp>` +
        // Shape 4: master-inherited placeholder (no xfrm on slide or layout)
        `<p:sp><p:nvSpPr><p:cNvPr id="4" name="BodyPlaceholder"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>` +
        `<p:spPr/>` +
        `<p:txBody><a:bodyPr/><a:p><a:r><a:t>Master Body</a:t></a:r></a:p></p:txBody></p:sp>` +
        // Group 10 (scale 2x, translate (100,50)) containing Shape 5 (90deg rotated + flipH) and Line 11 (90deg rotated horizontal line)
        `<p:grpSp>` +
        `<p:nvGrpSpPr><p:cNvPr id="10" name="Group10"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
        `<p:grpSpPr><a:xfrm><a:off x="${emu(100)}" y="${emu(50)}"/><a:ext cx="${emu(400)}" cy="${emu(200)}"/><a:chOff x="0" y="0"/><a:chExt cx="${emu(200)}" cy="${emu(100)}"/></a:xfrm></p:grpSpPr>` +
        `<p:sp><p:nvSpPr><p:cNvPr id="5" name="GroupedRotated"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>` +
        `<p:spPr><a:xfrm rot="5400000" flipH="1"><a:off x="${emu(10)}" y="${emu(20)}"/><a:ext cx="${emu(40)}" cy="${emu(20)}"/></a:xfrm></p:spPr>` +
        `<p:txBody><a:bodyPr/><a:p><a:r><a:t>Rotated</a:t></a:r></a:p></p:txBody></p:sp>` +
        `<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="11" name="GroupedRotatedLine"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr>` +
        `<p:spPr><a:xfrm rot="5400000"><a:off x="${emu(50)}" y="${emu(50)}"/><a:ext cx="${emu(40)}" cy="0"/></a:xfrm></p:spPr></p:cxnSp>` +
        `</p:grpSp>` +
        // Shape 7: horizontal line (cy = 0)
        `<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="7" name="HorizontalLine"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr>` +
        `<p:spPr><a:xfrm><a:off x="${emu(20)}" y="${emu(100)}"/><a:ext cx="${emu(300)}" cy="0"/></a:xfrm></p:spPr></p:cxnSp>` +
        // Shape 8: vertical line (cx = 0)
        `<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="8" name="VerticalLine"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr>` +
        `<p:spPr><a:xfrm><a:off x="${emu(150)}" y="${emu(40)}"/><a:ext cx="0" cy="${emu(180)}"/></a:xfrm></p:spPr></p:cxnSp>` +
        // Shape 9: diagonal line (cx > 0, cy > 0)
        `<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="9" name="DiagonalLine"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr>` +
        `<p:spPr><a:xfrm><a:off x="${emu(30)}" y="${emu(50)}"/><a:ext cx="${emu(120)}" cy="${emu(90)}"/></a:xfrm></p:spPr></p:cxnSp>` +
        // Shape 6: unresolvable geometry (no xfrm and not a placeholder)
        `<p:sp><p:nvSpPr><p:cNvPr id="6" name="NoGeometry"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>` +
        `<p:spPr/>` +
        `<p:txBody><a:bodyPr/><a:p><a:r><a:t>Orphan</a:t></a:r></a:p></p:txBody></p:sp>` +
        // Shape 12: degenerate 0x0 geometry (both cx=0 and cy=0)
        `<p:sp><p:nvSpPr><p:cNvPr id="12" name="ZeroSize"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>` +
        `<p:spPr><a:xfrm><a:off x="${emu(10)}" y="${emu(10)}"/><a:ext cx="0" cy="0"/></a:xfrm></p:spPr>` +
        `<p:txBody><a:bodyPr/><a:p><a:r><a:t>Empty</a:t></a:r></a:p></p:txBody></p:sp>` +
        `</p:spTree></p:cSld></p:sld>`;

      const rel = (type: string, target: string) =>
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="${pkgRelNs}"><Relationship Id="rId1" Type="${rNs}/${type}" Target="${target}"/></Relationships>`;
      const contentTypes =
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Default Extension="xml" ContentType="application/xml"/>` +
        `<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>` +
        `<Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>` +
        `<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>` +
        `<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>` +
        `</Types>`;

      const pptxBytes = buildMinimalZip([
        { name: '[Content_Types].xml', data: Buffer.from(contentTypes, 'utf8') },
        { name: '_rels/.rels', data: Buffer.from(rel('officeDocument', 'ppt/presentation.xml'), 'utf8') },
        { name: 'ppt/presentation.xml', data: Buffer.from(presentationXml, 'utf8') },
        { name: 'ppt/_rels/presentation.xml.rels', data: Buffer.from(rel('slide', 'slides/slide1.xml'), 'utf8') },
        { name: 'ppt/slides/slide1.xml', data: Buffer.from(slideXml, 'utf8') },
        { name: 'ppt/slides/_rels/slide1.xml.rels', data: Buffer.from(rel('slideLayout', '../slideLayouts/slideLayout1.xml'), 'utf8') },
        { name: 'ppt/slideLayouts/slideLayout1.xml', data: Buffer.from(slideLayoutXml, 'utf8') },
        { name: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels', data: Buffer.from(rel('slideMaster', '../slideMasters/slideMaster1.xml'), 'utf8') },
        { name: 'ppt/slideMasters/slideMaster1.xml', data: Buffer.from(slideMasterXml, 'utf8') },
      ]);

      const slideMeta = readPptxSlideTargets(pptxBytes, 'ppt/slides/slide1.xml');
      const byId = (id: string) => slideMeta.shapes.find((s) => s.id === id)!;

      expect(byId('2').boundsPt).toEqual({ x: 10, y: 20, width: 200, height: 100 });
      expect(byId('3').boundsPt).toEqual({ x: 40, y: 30, width: 600, height: 80 });
      expect(byId('4').boundsPt).toEqual({ x: 50, y: 140, width: 500, height: 300 });
      expect(byId('5').groupPath).toEqual(['10']);
      expect(byId('5').boundsPt).toEqual({ x: 140, y: 70, width: 40, height: 80 });
      expect(byId('7').boundsPt).toEqual({ x: 20, y: 100, width: 300, height: 0 });
      expect(byId('8').boundsPt).toEqual({ x: 150, y: 40, width: 0, height: 180 });
      expect(byId('9').boundsPt).toEqual({ x: 30, y: 50, width: 120, height: 90 });
      expect(byId('11').groupPath).toEqual(['10']);
      expect(byId('11').boundsPt).toEqual({ x: 240, y: 110, width: 0, height: 80 });
      expect(byId('6').boundsPt).toBeUndefined();
      expect(byId('12').boundsPt).toBeUndefined();

      const adapter = new FormatAdapterRegistry().resolve('deck.pptx', 'pptx');
      const meta = {
        filename: 'deck.pptx',
        mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        previewKind: 'pptx' as const,
      };

      // Direct, layout/master inherited, grouped+rotated, and horizontal/vertical/diagonal/transformed lines all resolve with canonical rectPt
      for (const [id, expectedRect] of [
        ['2', [10, 20, 200, 100]],
        ['3', [40, 30, 600, 80]],
        ['4', [50, 140, 500, 300]],
        ['5', [140, 70, 40, 80]],
        ['7', [20, 100, 300, 0]],
        ['8', [150, 40, 0, 180]],
        ['9', [30, 50, 120, 90]],
        ['11', [240, 110, 0, 80]],
      ] as const) {
        const shape = byId(id);
        const res = adapter.resolveTarget(
          pptxBytes,
          {
            kind: 'pptx_element',
            slideId: '256',
            shapeId: Number(id),
            groupPath: shape.groupPath,
            expectedElementFingerprint: shape.fingerprint,
          },
          meta
        );
        expect(res.status).toBe('resolved');
        expect(res.resolvedCoords).toEqual({
          pageIndex: 0,
          shapeId: Number(id),
          unit: 'pt',
          widthPt: 960,
          heightPt: 540,
          rectPt: [...expectedRect],
        });
        expect(res.resolvedCoords?.wholePage).toBeUndefined();
      }

      // Shapes with missing or degenerate 0x0 geometry fail closed with needs_review
      for (const invalidId of ['6', '12']) {
        const resInvalid = adapter.resolveTarget(
          pptxBytes,
          {
            kind: 'pptx_element',
            slideId: '256',
            shapeId: Number(invalidId),
            groupPath: [],
            expectedElementFingerprint: byId(invalidId).fingerprint,
          },
          meta
        );
        expect(resInvalid).toEqual({ status: 'needs_review', reason: 'element_bounds_unavailable' });
      }

      // Whole slide explicitly sets wholePage: true
      const resWholeSlide = adapter.resolveTarget(
        pptxBytes,
        {
          kind: 'pptx_slide',
          slideId: '256',
          expectedSlideHash: slideMeta.slideHash,
        },
        meta
      );
      expect(resWholeSlide.status).toBe('resolved');
      expect(resWholeSlide.resolvedCoords).toMatchObject({
        pageIndex: 0,
        widthPt: 960,
        heightPt: 540,
        wholePage: true,
      });
    });

    it('02b: distinguishes point markers from 1D horizontal/vertical line highlights in shared pin presentation', async () => {
      const { buildPinMarkPresentation } = await import('../../web/src/components/shared-ui/pin/SpatialPinOverlay.tsx');

      const pointMark = buildPinMarkPresentation({ x: 0.25, y: 0.5, width: 0, height: 0 });
      expect(pointMark.kindClass).toBe('is-point');
      expect(pointMark.style).toEqual({ left: '25%', top: '50%' });

      const hLineMark = buildPinMarkPresentation({ x: 0.1, y: 0.2, width: 0.5, height: 0 });
      expect(hLineMark.kindClass).toBe('is-rect is-line-h');
      expect(hLineMark.style).toEqual({ left: '10%', top: '20%', width: '50%', height: '0%' });

      const vLineMark = buildPinMarkPresentation({ x: 0.3, y: 0.1, width: 0, height: 0.4 });
      expect(vLineMark.kindClass).toBe('is-rect is-line-v');
      expect(vLineMark.style).toEqual({ left: '30%', top: '10%', width: '0%', height: '40%' });

      const rectMark = buildPinMarkPresentation({ x: 0.1, y: 0.2, width: 0.3, height: 0.4 });
      expect(rectMark.kindClass).toBe('is-rect');
      expect(rectMark.style).toEqual({ left: '10%', top: '20%', width: '30%', height: '40%' });
    });
  });
});
