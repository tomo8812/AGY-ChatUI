import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { strToU8, zipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import { TARGET_SELECTOR_REGISTRY } from '../../shared/target-selection-registry.js';
import { loadConfig } from '../src/config.js';
import { AppDatabase } from '../src/db/database.js';
import { ArtifactService } from '../src/artifacts/artifact-service.js';
import { readPptxTargets } from '../src/artifacts/adapters/ooxml-target.js';
import { DOCUMENT_WORKER_MAX_INPUT_BYTES } from '../src/artifacts/document-worker.js';
import { WORKER_DEFAULT_RLIMITS, WORKER_MAX_OUTPUT_BYTES } from '../src/artifacts/sandbox-worker.js';
import { EditRequestService } from '../src/edit-requests/edit-request-service.js';
import { BUILTIN_ARTIFACT_TOOLS } from '../src/mcp/builtin-artifact-mcp.js';
import { RichContentService } from '../src/rich/rich-content-service.js';
import { RICH_MAX_AST_STEPS, RICH_MAX_EXPR_LENGTH } from '../src/rich/rich-expr-evaluator.js';
import { RICH_LIMITS, validateRichDocument } from '../src/rich/rich-validator.js';
import { SyncHub } from '../src/sync/hub.js';
import { createTestServer, registerAndBindAgy } from './helpers/test-harness.js';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
});

describe('Revised design conformance: simplified rich answers & relaxed limits', () => {
  it('enforces relaxed default limits in config, workers, and RICH_LIMITS', () => {
    const cfg = loadConfig();
    expect(cfg.docWorkerTimeoutMs).toBe(600_000);
    expect(cfg.docWorkerExportTimeoutMs).toBe(1_800_000);
    expect('richContentMaxMb' in cfg).toBe(false);

    expect(WORKER_MAX_OUTPUT_BYTES).toBe(512 * 1024 * 1024);
    expect(DOCUMENT_WORKER_MAX_INPUT_BYTES).toBe(512 * 1024 * 1024);
    for (const rlimit of Object.values(WORKER_DEFAULT_RLIMITS)) {
      expect(rlimit.fsizeBytes).toBe(512 * 1024 * 1024);
    }

    expect(RICH_MAX_EXPR_LENGTH).toBe(4_096);
    expect(RICH_MAX_AST_STEPS).toBe(100_000);
    expect(RICH_LIMITS).toEqual({
      maxJsonBytes: 4 * 1024 * 1024,
      maxStaticNodes: 2_000,
      maxTreeDepth: 32,
      maxRepeatNestingDepth: 5,
      maxArrayPoints: 50_000,
      maxStaticSvgElements: 5_000,
      maxExprLength: 4_096,
      maxExpandedNodes: 10_000,
      maxExpandedSvgElements: 10_000,
      maxAstSteps: 100_000,
      maxStateBytes: 2 * 1024 * 1024,
    });

    expect(Object.keys(BUILTIN_ARTIFACT_TOOLS)).toHaveLength(21);
    expect('rich_update' in BUILTIN_ARTIFACT_TOOLS).toBe(false);
    expect(TARGET_SELECTOR_REGISTRY).toHaveLength(24);
  });

  it('accepts practical rich inputs beyond old limits and rejects inputs exceeding revised limits', () => {
    // 1. JSON size: 600KB (exceeds old 512KB, within new 4MB) -> accepted
    const doc600kb = {
      schemaVersion: 1,
      root: { id: 'r', type: 'text', content: 'x'.repeat(600 * 1024) },
    };
    expect(validateRichDocument(doc600kb).valid).toBe(true);

    // JSON size > 4MB -> rejected
    const docOver4mb = {
      schemaVersion: 1,
      root: { id: 'r', type: 'text', content: 'x'.repeat(4 * 1024 * 1024 + 1024) },
    };
    const overJson = validateRichDocument(docOver4mb);
    expect(overJson.valid).toBe(false);
    expect(overJson.statusCode).toBe(413);

    // 2. Static nodes: 600 (exceeds old 500, within new 2,000) -> accepted; 2,001 -> rejected
    const makeChildren = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ id: `t${i}`, type: 'text', content: 'ok' }));
    expect(validateRichDocument({
      schemaVersion: 1,
      root: { id: 'root', type: 'stack', direction: 'col', children: makeChildren(600) },
    }).valid).toBe(true);
    expect(validateRichDocument({
      schemaVersion: 1,
      root: { id: 'root', type: 'stack', direction: 'col', children: makeChildren(2_001) },
    }).valid).toBe(false);

    // 3. Tree depth: 16 (exceeds old 12, within new 32) -> accepted; 34 -> rejected
    const makeNested = (depth: number) => {
      let node: Record<string, unknown> = { id: 'leaf', type: 'text', content: 'deep' };
      for (let i = depth - 1; i >= 1; i--) {
        node = { id: `c${i}`, type: 'container', children: [node] };
      }
      return { schemaVersion: 1, root: node };
    };
    expect(validateRichDocument(makeNested(16)).valid).toBe(true);
    expect(validateRichDocument(makeNested(34)).valid).toBe(false);

    // 4. Repeat nesting depth: 3 (exceeds old 2, within new 5) -> accepted; 6 -> rejected
    const makeNestedRepeat = (depth: number) => {
      let node: Record<string, unknown> = { id: 'leaf', type: 'text', content: 'item' };
      for (let i = depth; i >= 1; i--) {
        node = {
          id: `rep${i}`,
          type: 'container',
          repeat: { itemsExpr: '$state.one', as: `it${i}` },
          children: [node],
        };
      }
      return { schemaVersion: 1, state: { one: [1] }, root: node };
    };
    expect(validateRichDocument(makeNestedRepeat(3)).valid).toBe(true);
    expect(validateRichDocument(makeNestedRepeat(6)).valid).toBe(false);

    // 5. Expression length: 800 chars (exceeds old 512, within new 4,096) -> accepted; 4,100 chars -> rejected
    const expr800 = `"${'a'.repeat(790)}"`;
    expect(validateRichDocument({
      schemaVersion: 1,
      root: { id: 'r', type: 'text', content: { expr: expr800 } },
    }).valid).toBe(true);
    const exprOver4096 = `"${'a'.repeat(4_100)}"`;
    expect(validateRichDocument({
      schemaVersion: 1,
      root: { id: 'r', type: 'text', content: { expr: exprOver4096 } },
    }).valid).toBe(false);

    // 6. Static SVG elements: 1,200 (exceeds old 1,000, within new 5,000) -> accepted; 5,001 -> rejected
    const makeSvgRects = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ tag: 'rect', attrs: { x: i % 100, y: 0, width: 1, height: 1 } }));
    expect(validateRichDocument({
      schemaVersion: 1,
      root: { id: 'svg', type: 'svg_scene', viewBox: '0 0 100 100', elements: makeSvgRects(1_200) },
    }).valid).toBe(true);
    expect(validateRichDocument({
      schemaVersion: 1,
      root: { id: 'svg', type: 'svg_scene', viewBox: '0 0 100 100', elements: makeSvgRects(5_001) },
    }).valid).toBe(false);

    // 7. Array points: 12,000 (exceeds old 10,000, within new 50,000) -> accepted; 50,001 -> rejected
    expect(validateRichDocument({
      schemaVersion: 1,
      state: { nums: Array.from({ length: 12_000 }, (_, i) => i) },
      root: { id: 'r', type: 'text', content: { expr: 'concat("n=", length($state.nums))' } },
    }).valid).toBe(true);
    expect(validateRichDocument({
      schemaVersion: 1,
      state: { nums: Array.from({ length: 50_001 }, (_, i) => i) },
      root: { id: 'r', type: 'text', content: { expr: 'concat("n=", length($state.nums))' } },
    }).valid).toBe(false);

    // 8. State bytes: 200KB (exceeds old 128KB, within new 2MB) -> accepted; > 2MB -> rejected
    expect(validateRichDocument({
      schemaVersion: 1,
      state: { blob: 's'.repeat(200 * 1024) },
      root: { id: 'r', type: 'text', content: 'ok' },
    }).valid).toBe(true);
    expect(validateRichDocument({
      schemaVersion: 1,
      state: { blob: 's'.repeat(2 * 1024 * 1024 + 1024) },
      root: { id: 'r', type: 'text', content: 'ok' },
    }).valid).toBe(false);

    // 9. Expanded nodes: 2,500 (exceeds old 2,000, within new 10,000) -> accepted; 10,005 -> rejected
    expect(validateRichDocument({
      schemaVersion: 1,
      state: { rows: Array.from({ length: 2_500 }, (_, i) => i) },
      root: {
        id: 'root',
        type: 'stack',
        direction: 'col',
        children: [{ id: 'item', type: 'text', repeat: { itemsExpr: '$state.rows', as: 'r' }, content: 'v' }],
      },
    }).valid).toBe(true);
    expect(validateRichDocument({
      schemaVersion: 1,
      state: { rows: Array.from({ length: 10_005 }, (_, i) => i) },
      root: {
        id: 'root',
        type: 'stack',
        direction: 'col',
        children: [{ id: 'item', type: 'text', repeat: { itemsExpr: '$state.rows', as: 'r' }, content: 'v' }],
      },
    }).valid).toBe(false);

    // 10. Abolished start_pin_edit action is rejected by schema validation
    const pinActionRes = validateRichDocument({
      schemaVersion: 1,
      root: {
        id: 'btn',
        type: 'button',
        label: 'Pin',
        onClick: [{ type: 'start_pin_edit', targetNodeId: 'btn' }],
      },
    });
    expect(pinActionRes.valid).toBe(false);
  });

  it('preserves existing saved chats and legacy DB schemas (legacy size_bytes/rich_block_revisions/rich_block edit requests)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-legacy-rich-db-'));
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
    const dbPath = path.join(tmpDir, 'legacy.db');

    // Bootstrap a legacy-shaped DB with revision/size_bytes on rich_blocks, rich_block_revisions, and a legacy rich_block edit request
    const config = loadConfig({
      dataRoot: tmpDir,
      dbPath,
      sandboxMode: 'off',
      installDocRuntime: 'off',
    });
    const initialDb = new AppDatabase(dbPath);
    const user = initialDb.createUser({
      id: 'u-legacy',
      username: 'legacy',
      displayName: 'Legacy User',
      passwordHash: 'hash',
      role: 'user',
      profileDir: path.join(tmpDir, 'profiles', 'u-legacy'),
    });
    const chat = initialDb.createChat({
      id: 'c-legacy',
      userId: user.id,
      projectId: null,
      title: 'Legacy Chat',
      workspaceDir: path.join(tmpDir, 'workspaces', 'c-legacy'),
      modelId: '',
      effortValue: '',
      projectContextVersion: 0,
    });
    const msg = initialDb.createMessage({
      id: 'm-legacy',
      chatId: chat.id,
      userId: user.id,
      role: 'assistant',
      contentText: 'Existing rich answer agy-rich://legacy-block-1',
      status: 'complete',
    });
    initialDb.close();

    // Mutate raw SQLite to mimic a pre-revision DB schema
    const raw = new DatabaseSync(dbPath);
    raw.exec('PRAGMA foreign_keys = OFF;');
    raw.exec('ALTER TABLE rich_blocks ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;');
    raw.exec('ALTER TABLE rich_blocks ADD COLUMN size_bytes INTEGER NOT NULL DEFAULT 0;');
    raw.exec('ALTER TABLE ai_edit_requests ADD COLUMN rich_block_id TEXT;');
    raw.exec(`
      CREATE TABLE rich_block_revisions (
        id TEXT PRIMARY KEY,
        rich_block_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        chat_id TEXT NOT NULL,
        revision INTEGER NOT NULL,
        schema_version INTEGER NOT NULL,
        document_json TEXT NOT NULL,
        actor_kind TEXT NOT NULL,
        actor_id TEXT,
        operation_summary TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      );
    `);
    const now = Date.now();
    const docJson = JSON.stringify({
      schemaVersion: 1,
      title: 'Legacy Saved Rich Answer',
      root: { id: 'r', type: 'text', content: 'Preserved content' },
    });
    raw.prepare(`
      INSERT INTO rich_blocks (
        id, user_id, chat_id, confirmed_message_id, tentative_message_id, run_id, tool_call_id,
        binding_state, created_seq, schema_version, revision, title, document_json,
        ui_state_snapshot_json, referenced_artifact_ids_json, size_bytes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, NULL, NULL, 'tc-1', 'confirmed_by_tool_call', 1, 1, 2, 'Legacy Saved Rich Answer', ?, NULL, '[]', ?, ?, ?)
    `).run('legacy-block-1', user.id, chat.id, msg.id, docJson, Buffer.byteLength(docJson, 'utf8'), now, now);
    raw.prepare(`
      INSERT INTO ai_edit_requests (
        id, user_id, chat_id, target_kind, artifact_id, rich_block_id, base_revision, format,
        selector_json, instruction, status, sort_order, created_at, updated_at
      ) VALUES ('legacy-rich-req', ?, ?, 'rich_block', '', 'legacy-block-1', 1, 'rich_block', '{"kind":"rich_block","baseRevision":1,"blockId":"legacy-block-1"}', 'Old rich pin', 'draft', 1, ?, ?)
    `).run(user.id, chat.id, now, now);
    raw.close();

    // Reopen with current AppDatabase / RichContentService / EditRequestService
    const reopenedDb = new AppDatabase(dbPath);
    cleanups.push(() => reopenedDb.close());
    const hub = new SyncHub(reopenedDb);
    const artifactService = new ArtifactService(config, reopenedDb, hub);
    const richService = new RichContentService(config, reopenedDb, hub, artifactService);
    const editRequestService = new EditRequestService(reopenedDb, hub, artifactService);

    // 1. Existing chat message and existing rich block remain readable without data loss
    expect(reopenedDb.getMessage(user.id, msg.id)?.contentText).toContain('agy-rich://legacy-block-1');
    const existingBlock = richService.getBlock(user.id, chat.id, 'legacy-block-1');
    expect(existingBlock).not.toBeNull();
    expect(existingBlock?.title).toBe('Legacy Saved Rich Answer');
    expect(existingBlock?.bindingState).toBe('confirmed_by_tool_call');

    // 2. Creating a new rich block on the legacy-schema DB succeeds seamlessly
    const newBlock = richService.createBlock({
      userId: user.id,
      chatId: chat.id,
      document: { schemaVersion: 1, root: { id: 'r2', type: 'text', content: 'New answer on legacy DB' } },
    });
    expect(newBlock.block.id).toBeTruthy();

    // 3. Legacy rich_block edit request is excluded from active listRequests / getRequest
    expect(editRequestService.listRequests(user.id, chat.id)).toEqual([]);
    expect(editRequestService.getRequest(user.id, chat.id, 'legacy-rich-req')).toBeNull();
  });

  it('rejects abolished REST routes while preserving rich create, get, ui-state, and save-as-artifact', async () => {
    const srv = await createTestServer({ sandboxMode: 'off', installDocRuntime: 'off' });
    cleanups.push(srv.cleanup);
    const { client } = await registerAndBindAgy(srv.baseUrl, 'revised-rest', 'user:revised-rest@gmail.com');
    const chatId = (await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Revised REST' })).data.chat.id;

    // Create a practical >512KB rich block through REST
    const created = await client.request<{ block: { id: string } }>('POST', `/api/chats/${chatId}/rich-blocks`, {
      document: {
        schemaVersion: 1,
        state: { note: 'hello' },
        root: { id: 'r', type: 'text', content: 'B'.repeat(600 * 1024) },
      },
      title: 'Large Rich Answer',
    });
    expect(created.status).toBe(201);
    const blockId = created.data.block.id;

    // GET succeeds
    expect((await client.request('GET', `/api/chats/${chatId}/rich-blocks/${blockId}`)).status).toBe(200);
    // PUT ui-state succeeds without expectedRevision
    expect((await client.request('PUT', `/api/chats/${chatId}/rich-blocks/${blockId}/ui-state`, { uiState: { note: 'updated' } })).status).toBe(200);
    // Abolished PATCH and inspect-target return 404
    expect((await client.request('PATCH', `/api/chats/${chatId}/rich-blocks/${blockId}`, { title: 'No' })).status).toBe(404);
    expect((await client.request('POST', `/api/chats/${chatId}/rich-blocks/${blockId}/inspect-target`, { kind: 'rich_block' })).status).toBe(404);
    // save-as-artifact still works
    expect((await client.request('POST', `/api/chats/${chatId}/rich-blocks/${blockId}/save-as-artifact`, {
      filename: 'export.json',
      format: 'json',
    })).status).toBe(201);
  });

  it('SEC-05 (L2 Exact Boundary Value Analysis): enforces ZIP entry limit (2,000 allowed / 2,001 rejected), compression ratio (>100x rejected), and path traversal rejection', () => {
    const p = 'http://schemas.openxmlformats.org/presentationml/2006/main';
    const a = 'http://schemas.openxmlformats.org/drawingml/2006/main';
    const r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const pkg = 'http://schemas.openxmlformats.org/package/2006/relationships';

    const baseParts = (): Record<string, Uint8Array> => ({
      'ppt/presentation.xml': strToU8(
        `<p:presentation xmlns:p="${p}" xmlns:r="${r}"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="9144000" cy="5143500"/></p:presentation>`,
      ),
      'ppt/_rels/presentation.xml.rels': strToU8(
        `<Relationships xmlns="${pkg}"><Relationship Id="rId1" Type="${r}/slide" Target="slides/slide1.xml"/></Relationships>`,
      ),
      'ppt/slides/slide1.xml': strToU8(
        `<p:sld xmlns:p="${p}" xmlns:a="${a}"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/></p:nvSpPr><p:txBody><a:p><a:r><a:t>Boundary Slide</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
      ),
    });

    // 1. Exact 2,000 ZIP entries -> allowed
    const parts2000 = baseParts();
    for (let i = 3; i < 2000; i += 1) {
      parts2000[`custom/p${i}.txt`] = strToU8('a');
    }
    expect(Object.keys(parts2000).length).toBe(2000);
    const zip2000 = Buffer.from(zipSync(parts2000, { level: 0 }));
    const parsed2000 = readPptxTargets(zip2000);
    expect(parsed2000.slides.length).toBe(1);

    // 2. 2,001 ZIP entries (limit + 1) -> rejected
    const parts2001 = { ...parts2000, 'custom/p2000.txt': strToU8('a') };
    expect(Object.keys(parts2001).length).toBe(2001);
    const zip2001 = Buffer.from(zipSync(parts2001, { level: 0 }));
    expect(() => readPptxTargets(zip2001)).toThrow(/構造を読み取れません/);

    // 3. Compression ratio > 100x -> rejected (512KB of zeros compresses to ~500 bytes, >1000x ratio)
    const bombParts = { ...baseParts(), 'custom/bomb.bin': new Uint8Array(512 * 1024) };
    const bombZip = Buffer.from(zipSync(bombParts, { level: 9 }));
    expect(() => readPptxTargets(bombZip)).toThrow(/構造を読み取れません/);

    // 4. Path traversal entry (../evil.xml) -> rejected
    const traversalParts = { ...baseParts(), '../evil.xml': strToU8('<x/>') };
    const traversalZip = Buffer.from(zipSync(traversalParts, { level: 0 }));
    expect(() => readPptxTargets(traversalZip)).toThrow(/構造を読み取れません/);
  });
});
