import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { strToU8, zipSync } from 'fflate';
import { describe, it, expect, afterEach } from 'vitest';
import { TARGET_SELECTOR_REGISTRY, type TargetSelectorKind } from '../../shared/target-selection-registry.js';
import { loadConfig } from '../src/config.js';
import { AppDatabase } from '../src/db/database.js';
import {
  ResourceGovernor,
  computeTargetInspectionBudget,
  detectRuntimeProfile,
  readMemAvailableMb,
} from '../src/artifacts/resource-governor.js';
import { DocWorkerSandbox, WORKER_MAX_OUTPUT_BYTES, WORKER_RSS_LIMIT_MB } from '../src/artifacts/sandbox-worker.js';
import { PerUserBlobManager } from '../src/artifacts/blob-store.js';
import { ArtifactService } from '../src/artifacts/artifact-service.js';
import {
  readDocxAllParagraphTargets,
  readPptxSlideTargets,
  readXlsxRangeTarget,
  readXlsxRowColTarget,
  readXlsxSheetTarget,
} from '../src/artifacts/adapters/ooxml-target.js';
import { computePdfRegionDigest, inspectPdfDocument } from '../src/artifacts/adapters/pdf-target.js';
import { parseDeclarativeUiBlock } from '../../shared/rich-declarative-parser.js';
import { validateRichDocument } from '../src/rich/rich-validator.js';
import { SyncHub } from '../src/sync/hub.js';
import { RichStateStore } from '../../web/src/components/shared-ui/RichStateStore.js';
import {
  ByteLruCache,
  artifactTextCache,
  clearAllViewerCaches,
  isStaleArtifactVersion,
  pdfBytesCache,
  pdfPageBitmapCache,
  tableSheetsCache,
} from '../../web/src/utils/viewerCache.js';
import {
  buildSyntheticDocx,
  buildSyntheticPdf,
  buildSyntheticPng,
  buildSyntheticSvg,
} from '../../e2e/fixtures/syntheticAssets.js';
import { createTestServer, registerAndSeedAgy } from './helpers/test-harness.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');

function buildMinimalPptx(slideText: string): Buffer {
  const p = 'http://schemas.openxmlformats.org/presentationml/2006/main';
  const a = 'http://schemas.openxmlformats.org/drawingml/2006/main';
  const r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const pkg = 'http://schemas.openxmlformats.org/package/2006/relationships';
  return Buffer.from(
    zipSync(
      Object.fromEntries(
        Object.entries({
          'ppt/presentation.xml': `<p:presentation xmlns:p="${p}" xmlns:r="${r}"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="9144000" cy="5143500"/></p:presentation>`,
          'ppt/_rels/presentation.xml.rels': `<Relationships xmlns="${pkg}"><Relationship Id="rId1" Type="${r}/slide" Target="slides/slide1.xml"/></Relationships>`,
          'ppt/slides/slide1.xml': `<p:sld xmlns:p="${p}" xmlns:a="${a}"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/></p:nvSpPr><p:spPr><a:xfrm><a:off x="457200" y="457200"/><a:ext cx="4572000" cy="914400"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:t>${slideText}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
        }).map(([name, xml]) => [name, strToU8(xml)]),
      ),
    ),
  );
}

function buildMinimalXlsx(rowCount: number): Buffer {
  const rowsXml = [
    '<row r="1"><c r="A1" t="inlineStr"><is><t>ID</t></is></c><c r="B1" t="inlineStr"><is><t>Item</t></is></c><c r="C1" t="inlineStr"><is><t>Score</t></is></c></row>',
    ...Array.from({ length: rowCount }, (_, i) => {
      const r = i + 2;
      return `<row r="${r}"><c r="A${r}"><v>${i + 1}</v></c><c r="B${r}" t="inlineStr"><is><t>Row ${i + 1}</t></is></c><c r="C${r}"><v>${(i + 1) * 10}</v></c></row>`;
    }),
  ].join('');
  return Buffer.from(
    zipSync({
      '[Content_Types].xml': strToU8(
        '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
      ),
      '_rels/.rels': strToU8(
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
      ),
      'xl/workbook.xml': strToU8(
        '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Metrics" sheetId="1" r:id="rId1"/></sheets></workbook>',
      ),
      'xl/_rels/workbook.xml.rels': strToU8(
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      ),
      'xl/worksheets/sheet1.xml': strToU8(
        `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml}</sheetData></worksheet>`,
      ),
    }),
  );
}

function buildMinimalWav(durationSec = 1, sampleRate = 8000): Buffer {
  const numSamples = Math.floor(durationSec * sampleRate);
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

function canUseDockerCgroupRunner(): boolean {
  if (process.platform !== 'linux') return false;
  try {
    const out = execFileSync('docker', ['version', '--format', '{{.Server.Version}}'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 15_000,
    });
    return out.trim().length > 0;
  } catch {
    return false;
  }
}

function ensureLocalEmptyDockerImage(): string {
  const imageTag = 'agy-lowram-runner:local';
  try {
    execFileSync('docker', ['image', 'inspect', imageTag], { stdio: 'ignore', timeout: 15_000 });
    return imageTag;
  } catch {
    const emptyTar = execFileSync('tar', ['-cf', '-', '-T', '/dev/null'], { timeout: 10_000 });
    execFileSync('docker', ['import', '-', imageTag], { input: emptyTar, stdio: ['pipe', 'ignore', 'pipe'], timeout: 20_000 });
    return imageTag;
  }
}

describe('Resource Governance, Minimum Deployment Condition, and Memory Bounds (PERF-01..PERF-06)', () => {
  const tempDirs: string[] = [];
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  it('PERF-01a (L2/L3 Boundary — Graceful Degradation): when Core capacity is satisfied but Additional memory headroom is insufficient, Core features succeed while Additional heavy operations fail closed with 503 RESOURCE_BUSY', async () => {
    const tmp = makeTempDir('agy-pr4-perf01-degrade-');
    const config = loadConfig({
      dataRoot: path.join(tmp, 'data'),
      installDocRuntime: 'off',
      docRuntimeDir: path.join(tmp, 'nonexistent-runtime'),
    });
    expect(detectRuntimeProfile(config)).toBe('base_chatui');

    // Boundary: tight memory headroom fails heavy document/media target inspection with 503 RESOURCE_BUSY
    expect(() =>
      computeTargetInspectionBudget({
        inputBytes: 12 * 1024 * 1024,
        isDocumentOrMedia: true,
        memAvailableMb: 320,
      }),
    ).toThrow(/メモリが不足/);

    // Exact §4.2 MemAvailable boundary: 399MB (< 400MB) triggers 503 RESOURCE_BUSY, 400MB is permitted
    const lowHeadroomGovernor = new ResourceGovernor(config, () => 399);
    await expect(lowHeadroomGovernor.runWithBudget('libreoffice', async () => 'nope')).rejects.toMatchObject({
      statusCode: 503,
      code: 'RESOURCE_BUSY',
    });
    expect(lowHeadroomGovernor.getUsedWeight()).toBe(0);

    const exactThresholdGovernor = new ResourceGovernor(config, () => 400);
    await expect(exactThresholdGovernor.runWithBudget('libreoffice', async () => 'ok')).resolves.toBe('ok');
    expect(exactThresholdGovernor.getUsedWeight()).toBe(0);

    // Budget must also be released after worker failure so subsequent permitted work executes
    await expect(
      exactThresholdGovernor.runWithBudget('python', async () => {
        throw new Error('simulated worker failure');
      }),
    ).rejects.toThrow('simulated worker failure');
    expect(exactThresholdGovernor.getUsedWeight()).toBe(0);
    await expect(exactThresholdGovernor.runWithBudget('python', async () => 'recovered')).resolves.toBe('recovered');
    expect(exactThresholdGovernor.getUsedWeight()).toBe(0);

    // Core features + Base ChatUI Pure-JS artifacts + Lightweight Rich UI remain completely unimpeded
    const db = new AppDatabase(path.join(tmp, 'data', 'app.db'));
    const syncHub = new SyncHub(db);
    const artifactService = new ArtifactService(config, db, syncHub);

    const user = db.createUser({
      id: 'perf-u1',
      username: 'perf_u1',
      displayName: 'Perf U1',
      passwordHash: 'x',
      role: 'user',
      profileDir: path.join(tmp, 'users', 'perf-u1', 'profile'),
    });
    const chat = db.createChat({
      id: 'perf-c1',
      userId: user.id,
      projectId: null,
      title: 'Core Isolation & Degradation Check',
      workspaceDir: path.join(tmp, 'users', 'perf-u1', 'chats', 'perf-c1'),
      modelId: null,
      effortValue: null,
      projectContextVersion: 0,
    });
    fs.mkdirSync(chat.workspaceDir, { recursive: true });

    const created = await artifactService.createArtifact({
      scopeKind: 'chat',
      userId: user.id,
      chatId: chat.id,
      relPath: 'metrics.csv',
      mimeType: 'text/csv',
      content: Buffer.from('item,value\nalpha,10\nbeta,20\n', 'utf8'),
      actorKind: 'user',
      actorId: user.id,
      summary: 'create csv in base profile',
    });
    expect(created.artifact.revision).toBe(1);

    const parsedUi = parseDeclarativeUiBlock(
      '<ui title="Base Profile Summary" state={{ factor: 2 }} computed={{ doubled: "$state.factor * 10" }}><ui:text content={concat("Result: ", $computed.doubled)} /></ui>'
    );
    expect(parsedUi.ok).toBe(true);
    if (parsedUi.ok) {
      expect(validateRichDocument(parsedUi.document).valid).toBe(true);
    }

    db.close();
  }, 30_000);

  it('PERF-01b (L3 Minimum Deployment Condition — Docker cgroup v2 1 GB RAM / 0.25 vCPU + prebuilt dist + mock ACP): verifies Base ChatUI core chat, existing viewers, Pure-JS edit/save, target identity resolution, and Rich UI without crash or hang', async (testCtx) => {
    const prebuiltAppJs = path.join(REPO_ROOT, 'server/dist/app.js');
    const prebuiltConfigJs = path.join(REPO_ROOT, 'server/dist/config.js');
    const prebuiltGovJs = path.join(REPO_ROOT, 'server/dist/artifacts/resource-governor.js');
    const prebuiltWebIndex = path.join(REPO_ROOT, 'web/dist/index.html');
    const hasPrebuiltBundle =
      fs.existsSync(prebuiltAppJs) &&
      fs.existsSync(prebuiltConfigJs) &&
      fs.existsSync(prebuiltGovJs) &&
      fs.existsSync(prebuiltWebIndex);
    const useDockerCgroup = canUseDockerCgroupRunner();

    // Never silently fall back to an unconstrained host or unbuilt source run and count it as
    // minimum-deployment verified: fail in CI if prerequisites are missing, skip locally.
    if (!useDockerCgroup || !hasPrebuiltBundle) {
      if (process.env.CI === 'true') {
        expect(useDockerCgroup, 'CI must run PERF-01b inside Docker cgroup v2 (1 GB RAM / 0.25 vCPU)').toBe(true);
        expect(hasPrebuiltBundle, 'CI must run PERF-01b against prebuilt server/dist + web/dist').toBe(true);
      }
      console.info('[PERF-01b-SKIPPED]', JSON.stringify({
        reason: !useDockerCgroup ? 'docker_cgroup_unavailable' : 'prebuilt_dist_missing',
        useDockerCgroup,
        hasPrebuiltBundle,
      }));
      testCtx.skip();
      return;
    }

    const tmp = makeTempDir('agy-pr4-perf01-min-deploy-');
    const runnerScript = path.join(tmp, 'min-deployment-check.mjs');

    // Runs inside an isolated OS/cgroup v2 environment matching §4.2 minimum deployment condition:
    // Base ChatUI = 1 GB RAM / 1/8 OCPU (--memory=1024m --memory-swap=1024m --cpus=0.25),
    // prebuilt bundle (server/dist + web/dist), ACP concurrency = 1 (mock ACP; real agy acp is separate L5).
    fs.writeFileSync(
      runnerScript,
      `
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '${prebuiltAppJs}';
import { loadConfig } from '${prebuiltConfigJs}';
import {
  ResourceGovernor,
  detectRuntimeProfile,
  getEffectiveTotalMemoryBytes,
  readMemAvailableMb,
} from '${prebuiltGovJs}';

async function apiRequest(baseUrl, cookieJar, method, urlPath, body) {
  const headers = {};
  const cookieHeader = [...cookieJar.entries()].map(([k, v]) => k + '=' + v).join('; ');
  if (cookieHeader) headers.Cookie = cookieHeader;
  const csrf = cookieJar.get('agy_chat_csrf');
  if (csrf && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    headers['x-csrf-token'] = decodeURIComponent(csrf);
  }
  let reqBody;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    reqBody = JSON.stringify(body);
  }
  const res = await fetch(baseUrl + urlPath, { method, headers, body: reqBody });
  const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  for (const raw of setCookies) {
    const first = raw.split(';')[0];
    const eq = first.indexOf('=');
    if (eq > 0) {
      const k = first.slice(0, eq).trim();
      const v = first.slice(eq + 1).trim();
      if (!v) cookieJar.delete(k);
      else cookieJar.set(k, v);
    }
  }
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json() : await res.text();
  return { status: res.status, data };
}

function minimalPdfBytes() {
  return Buffer.from('%PDF-1.4\\n1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj\\n2 0 obj<< /Type /Pages /Kids [3 0 R] /Count 1 >>endobj\\n3 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>endobj\\ntrailer<< /Root 1 0 R >>\\n%%EOF\\n', 'utf8');
}

async function main() {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mindeploy-'));
  const fakeRuntimeDir = path.join(workDir, 'fake-doc-runtime');
  fs.mkdirSync(path.join(fakeRuntimeDir, 'venv/bin'), { recursive: true });
  fs.mkdirSync(path.join(fakeRuntimeDir, 'playwright'), { recursive: true });
  fs.writeFileSync(path.join(fakeRuntimeDir, 'venv/bin/python3'), '#!/bin/sh\\nexit 0\\n');

  const autoConfig = loadConfig({
    dataRoot: path.join(workDir, 'data-auto'),
    installDocRuntime: 'auto',
    docRuntimeDir: fakeRuntimeDir,
  });
  const effectiveTotalMb = Math.round(getEffectiveTotalMemoryBytes() / (1024 * 1024));
  const constrainedMb = typeof process.constrainedMemory === 'function'
    ? Math.round(process.constrainedMemory() / (1024 * 1024))
    : 0;
  const memAvailableMb = readMemAvailableMb();
  const autoDetectedProfile = detectRuntimeProfile(autoConfig);
  const autoGovernor = new ResourceGovernor(autoConfig);

  const dataRoot = path.join(workDir, 'data');
  const ctx = await createApp({
    nodeEnv: 'production',
    host: '127.0.0.1',
    port: 0,
    agyMode: 'mock',
    dataRoot,
    webDistDir: '${path.join(REPO_ROOT, 'web/dist')}',
    builtinSkillsDir: path.join(dataRoot, '.empty-builtin-skills'),
    docRuntimeDir: path.join(dataRoot, '.empty-doc-runtime'),
    sandboxMode: 'off',
    installDocRuntime: '0',
    maxConcurrentAcp: 1,
    maxAcpPerUser: 1,
    idleWorkerMs: 60_000,
    allowPublicSignup: true,
    secureCookies: 'never',
  });
  const baseUrl = await ctx.app.listen({ host: '127.0.0.1', port: 0 });
  const cookies = new Map();
  try {
    // 0) Verify prebuilt web/dist/index.html is served by the prebuilt server/dist bundle
    const indexRes = await fetch(baseUrl + '/');
    const indexHtml = await indexRes.text();
    const prebuiltWebServed = indexRes.status === 200 && /<html/i.test(indexHtml);
    if (!prebuiltWebServed) throw new Error('Prebuilt web/dist/index.html not served: status=' + indexRes.status);

    const regRes = await apiRequest(baseUrl, cookies, 'POST', '/api/auth/register', {
      username: 'mindeploy_u1',
      displayName: 'MinDeploy U1',
      password: 'password123',
    });
    if (regRes.status !== 201) throw new Error('Register failed: ' + regRes.status);
    const userId = regRes.data.user.id;
    const profile = ctx.db.getAgyProfile(userId);
    fs.mkdirSync(profile.profileDir, { recursive: true });
    fs.writeFileSync(path.join(profile.profileDir, '.mock-agy-auth.json'), JSON.stringify({
      authenticated: true, label: 'mindeploy@example.test', method: 'oauth-personal',
    }), { mode: 0o600 });
    ctx.db.updateAgyProfile(userId, { authStatus: 'authenticated', authMethod: 'oauth-personal', lastVerifiedAt: Date.now() });

    const chatRes = await apiRequest(baseUrl, cookies, 'POST', '/api/chats', { title: 'Min Deployment Chat' });
    const chatId = chatRes.data.chat.id;

    // 1) Existing viewer artifacts (TS, MD, CSV, PDF)
    const seededArtifacts = [];
    for (const seed of [
      { relPath: 'sample.ts', content: Buffer.from('export const x = 1;\\nexport const targetLine = 42;\\n', 'utf8') },
      { relPath: 'notes.md', content: Buffer.from('# Minimum Deployment Notes\\n\\nExisting viewer check.\\n', 'utf8') },
      { relPath: 'metrics.csv', content: Buffer.from('k,v\\na,1\\nb,2\\nc,3\\n', 'utf8') },
      { relPath: 'report.pdf', content: minimalPdfBytes() },
    ]) {
      const res = await apiRequest(baseUrl, cookies, 'POST', '/api/chats/' + chatId + '/artifacts', {
        relPath: seed.relPath,
        contentBase64: seed.content.toString('base64'),
      });
      if (res.status !== 201) throw new Error('Seed failed for ' + seed.relPath + ': ' + res.status);
      seededArtifacts.push({ id: res.data.artifact.id, relPath: seed.relPath });
    }

    const runNormalChatTurn = async (seq) => {
      const t0 = performance.now();
      const msgRes = await apiRequest(baseUrl, cookies, 'POST', '/api/chats/' + chatId + '/messages', {
        text: 'Minimum deployment chat turn ' + seq,
        clientMessageId: 'mindeploy-msg-' + seq,
      });
      if (msgRes.status !== 202) throw new Error('POST message failed: ' + msgRes.status);
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        const detail = await apiRequest(baseUrl, cookies, 'GET', '/api/chats/' + chatId);
        const completed = detail.data.messages.filter((m) => m.role === 'assistant' && m.status === 'completed').length;
        if (completed >= seq) return performance.now() - t0;
        await new Promise((r) => setTimeout(r, 40));
      }
      throw new Error('Timed out waiting for chat turn ' + seq);
    };

    // 2) Core normal chat + mock ACP turn (concurrency 1) and existing viewer reads with content verification
    const initialChatMs = await runNormalChatTurn(1);
    let viewerReadsOk = 0;
    for (const art of seededArtifacts) {
      const res = await apiRequest(baseUrl, cookies, 'GET', '/api/files/' + art.id + '/content');
      if (res.status !== 200) throw new Error('Read failed for ' + art.relPath + ': ' + res.status);
      const bodyStr = typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
      if (!bodyStr || bodyStr.length === 0) throw new Error('Empty viewer content for ' + art.relPath);
      if (art.relPath === 'notes.md' && !bodyStr.includes('#')) throw new Error('Unexpected notes.md content');
      if (art.relPath === 'data.csv' && !bodyStr.includes(',')) throw new Error('Unexpected data.csv content');
      viewerReadsOk += 1;
    }

    // 3) Available Base ChatUI features:
    //    3a) Pure-JS edit & save of an EXISTING Markdown file + persisted content verification
    const notesArt = seededArtifacts.find((a) => a.relPath === 'notes.md');
    const updatedMd = '# Minimum Deployment Notes\\n\\nUpdated under minimum deployment.\\n';
    const editRes = await apiRequest(baseUrl, cookies, 'POST', '/api/files/' + notesArt.id + '/edit', {
      expectedRevision: 1,
      operations: [{ op: 'replace_source', content: updatedMd }],
    });
    if (editRes.status !== 200 || editRes.data.artifact?.revision !== 2) {
      throw new Error('Pure-JS edit/save failed: status=' + editRes.status + ' rev=' + editRes.data.artifact?.revision);
    }
    const afterEditContent = await apiRequest(baseUrl, cookies, 'GET', '/api/files/' + notesArt.id + '/content');
    if (afterEditContent.status !== 200 || afterEditContent.data !== updatedMd) {
      throw new Error('Persisted edited Markdown content mismatch');
    }

    //    3b) Target inspection + target identity resolution with registered md_text_range selector
    const rangeRes = await apiRequest(
      baseUrl,
      cookies,
      'GET',
      '/api/files/' + notesArt.id + '/range?startLine=3&endLine=3&targetHashes=true',
    );
    if (rangeRes.status !== 200 || !rangeRes.data.expectedSnippetHash) {
      throw new Error('Target range inspection failed: status=' + rangeRes.status);
    }
    const resolveRes = await apiRequest(baseUrl, cookies, 'POST', '/api/files/' + notesArt.id + '/resolve-target', {
      baseRevision: 2,
      selector: {
        kind: 'md_text_range',
        baseRevision: 2,
        startLine: 3,
        endLine: 3,
        expectedSnippetHash: rangeRes.data.expectedSnippetHash,
        contextBeforeHash: rangeRes.data.contextBeforeHash,
        contextAfterHash: rangeRes.data.contextAfterHash,
        occurrenceIndex: rangeRes.data.occurrenceIndex,
      },
    });
    if (resolveRes.status !== 200) throw new Error('Target resolve failed: ' + resolveRes.status);
    const resolution = resolveRes.data.resolution;

    //    3c) Declarative Interactive UI persists inside normal chat messages without dedicated /rich-blocks API
    const rich404 = await apiRequest(baseUrl, cookies, 'GET', '/api/chats/' + chatId + '/rich-blocks');
    if (rich404.status !== 404) throw new Error('Expected 404 for removed /rich-blocks route, got: ' + rich404.status);

    // 4) Saturate external worker weight budget (2/2):
    //    - Additional worker request MUST safely stop with 503 RESOURCE_BUSY (A01/B08)
    //    - Core mock ACP chat AND existing artifact viewing MUST still complete without blocking
    //    - Budget MUST release cleanly to 0 afterward so subsequent permitted work runs
    let releaseWorker1 = null;
    let releaseWorker2 = null;
    const w1 = ctx.artifactService.governor.runWithBudget('python', async () => {
      await new Promise((resolve) => { releaseWorker1 = resolve; });
      return 'done1';
    });
    const w2 = ctx.artifactService.governor.runWithBudget('python', async () => {
      await new Promise((resolve) => { releaseWorker2 = resolve; });
      return 'done2';
    });
    await new Promise((r) => setTimeout(r, 30));
    const usedWeightDuringChat = ctx.artifactService.governor.getUsedWeight();
    let saturatedRejectionCode = null;
    try {
      await ctx.artifactService.governor.runWithBudget('python', async () => 'should-reject');
    } catch (err) {
      saturatedRejectionCode = err && typeof err === 'object' ? err.code : String(err);
    }
    if (saturatedRejectionCode !== 'RESOURCE_BUSY') {
      throw new Error('Expected RESOURCE_BUSY during saturation, got: ' + saturatedRejectionCode);
    }
    const viewerDuringSaturation = await apiRequest(baseUrl, cookies, 'GET', '/api/files/' + notesArt.id + '/content');
    if (viewerDuringSaturation.status !== 200 || viewerDuringSaturation.data !== updatedMd) {
      throw new Error('Existing viewer failed during worker saturation: ' + viewerDuringSaturation.status);
    }
    const concurrentAcpChatMs = await runNormalChatTurn(2);
    if (releaseWorker1) releaseWorker1();
    if (releaseWorker2) releaseWorker2();
    await Promise.all([w1, w2]);
    const usedWeightAfterRelease = ctx.artifactService.governor.getUsedWeight();
    const postReleaseRun = await ctx.artifactService.governor.runWithBudget('python', async () => 'after-release-ok');

    console.log('__PERF01B_RESULT__:' + JSON.stringify({
      effectiveTotalMb,
      constrainedMb,
      memAvailableMb,
      autoDetectedProfile,
      autoGovernorMaxWeight: autoGovernor.maxWeightBudget,
      prebuiltWebServed,
      initialChatMs: Number(initialChatMs.toFixed(2)),
      concurrentAcpChatMs: Number(concurrentAcpChatMs.toFixed(2)),
      viewerReadsOk,
      editedRevision: editRes.data.artifact.revision,
      editedContentVerified: afterEditContent.data === updatedMd,
      targetResolutionStatus: resolution?.status,
      targetResolvedStartLine: resolution?.resolvedRange?.startLine,
      targetResolvedSnippet: resolution?.resolvedSnippet,
      richBlocksRouteRemoved: rich404.status === 404,
      usedWeightDuringChat,
      usedWeightAfterRelease,
      postReleaseRun,
      prebuiltBundleUsed: true,
    }));
  } finally {
    await ctx.shutdown();
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
`,
      'utf8',
    );

    const MIN_RAM_MB = 1024;
    // 1/8 OCPU = 0.25 vCPU (1 OCPU = 2 vCPUs on x86_64/Oracle E2.1.Micro)
    const MIN_CPUS = '0.25';
    const imageTag = ensureLocalEmptyDockerImage();
    const uid = typeof process.getuid === 'function' ? process.getuid() : 1000;
    const gid = typeof process.getgid === 'function' ? process.getgid() : 1000;
    const nodeBaseDir = path.dirname(path.dirname(fs.realpathSync(process.execPath)));
    const mountArgs = [
      '-u', `${uid}:${gid}`,
      '-v', '/lib:/lib:ro',
      '-v', '/lib64:/lib64:ro',
      '-v', '/usr/lib:/usr/lib:ro',
      '-v', `${nodeBaseDir}:${nodeBaseDir}:ro`,
      '-v', `${REPO_ROOT}:${REPO_ROOT}:ro`,
      '-v', `${tmp}:/tmp:rw`,
      '-v', `${tmp}:${tmp}:rw`,
    ];
    const stdout = execFileSync(
      'docker',
      [
        'run', '--rm',
        `--memory=${MIN_RAM_MB}m`,
        `--memory-swap=${MIN_RAM_MB}m`,
        `--cpus=${MIN_CPUS}`,
        ...mountArgs,
        '-e', 'TMPDIR=/tmp',
        '-e', 'HOME=/tmp',
        '-w', REPO_ROOT,
        '--entrypoint', fs.realpathSync(process.execPath),
        imageTag,
        '--max-old-space-size=512',
        runnerScript,
      ],
      { encoding: 'utf8', timeout: 75_000, stdio: ['ignore', 'pipe', 'pipe'] },
    );

    const resultPrefix = '__PERF01B_RESULT__:';
    const resultLine = stdout.trim().split('\n').reverse().find((line) => line.startsWith(resultPrefix));
    expect(resultLine, 'Minimum deployment verification script must emit prefixed JSON result').toBeTruthy();
    const metrics = JSON.parse(resultLine!.slice(resultPrefix.length)) as {
      effectiveTotalMb: number;
      constrainedMb: number;
      memAvailableMb: number | null;
      autoDetectedProfile: string;
      autoGovernorMaxWeight: number;
      prebuiltWebServed: boolean;
      initialChatMs: number;
      concurrentAcpChatMs: number;
      viewerReadsOk: number;
      editedRevision: number;
      editedContentVerified: boolean;
      targetResolutionStatus: string;
      targetResolvedStartLine: number;
      targetResolvedSnippet: string;
      richBlocksRouteRemoved: boolean;
      usedWeightDuringChat: number;
      usedWeightAfterRelease: number;
      postReleaseRun: string;
      prebuiltBundleUsed: boolean;
    };

    console.info('[PERF-01b-MIN-DEPLOY]', JSON.stringify({
      isolation: 'docker_cgroup_v2',
      ramMb: MIN_RAM_MB,
      cpus: MIN_CPUS,
      maxConcurrentAcp: 1,
      acpMode: 'mock',
      ...metrics,
    }));

    expect(metrics.prebuiltBundleUsed).toBe(true);
    expect(metrics.prebuiltWebServed).toBe(true);
    expect(metrics.constrainedMb).toBeGreaterThan(0);
    expect(metrics.constrainedMb).toBeLessThanOrEqual(MIN_RAM_MB);
    expect(metrics.autoDetectedProfile).toBe('base_chatui');
    expect(metrics.autoGovernorMaxWeight).toBe(2);
    expect(metrics.viewerReadsOk).toBe(4);
    expect(metrics.editedRevision).toBe(2);
    expect(metrics.editedContentVerified).toBe(true);
    expect(metrics.targetResolutionStatus).toBe('resolved');
    expect(metrics.targetResolvedStartLine).toBe(3);
    expect(metrics.targetResolvedSnippet).toBe('Updated under minimum deployment.');
    expect(metrics.richBlocksRouteRemoved).toBe(true);
    expect(metrics.usedWeightDuringChat).toBeGreaterThanOrEqual(2);
    expect(metrics.usedWeightAfterRelease).toBe(0);
    expect(metrics.postReleaseRun).toBe('after-release-ok');
    // Hang / impractical-delay guard (not a performance benchmark)
    expect(metrics.initialChatMs).toBeLessThan(25_000);
    expect(metrics.concurrentAcpChatMs).toBeLessThan(25_000);
  }, 90_000);

  it('PERF-01c (L2/L3 — Environment-Agnostic Dynamic Budget Scaling & All 24 Registered Target Selectors across 13 File Formats)', async () => {
    // 1) Dynamic budget scaling relative to available memory and input size (no hardcoded host RAM or fixed input cap)
    const budget12Mb = computeTargetInspectionBudget({
      inputBytes: 12 * 1024 * 1024,
      isDocumentOrMedia: true,
      memAvailableMb: 4_096,
    });
    expect(budget12Mb.rssLimitMb).toBeGreaterThanOrEqual(222);
    expect(budget12Mb.timeoutMs).toBe(30_000);

    const budget64Mb = computeTargetInspectionBudget({
      inputBytes: 64 * 1024 * 1024,
      isDocumentOrMedia: true,
      memAvailableMb: 4_096,
    });
    expect(budget64Mb.rssLimitMb).toBeGreaterThan(budget12Mb.rssLimitMb);
    expect(budget64Mb.maxOldSpaceMb).toBeGreaterThan(256);
    expect(budget64Mb.timeoutMs).toBe(60_000);

    // 2) Exercise ALL 24 registered target selector kinds across ALL 13 supported file formats via real HTTP + SQLite
    const srv = await createTestServer({ sandboxMode: 'off', installDocRuntime: '0' });
    cleanups.push(srv.cleanup);
    const { client, userId } = await registerAndSeedAgy(srv, 'perf_selectors_u1', 'perf-selectors@example.com');
    const chatRes = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'All 24 Registered Target Selectors' });
    const chatId = chatRes.data.chat.id;

    const createArt = async (relPath: string, content: Buffer, mimeType?: string) => {
      const { artifact } = await srv.ctx.artifactService.createArtifact({
        userId,
        chatId,
        scopeKind: 'chat',
        relPath,
        mimeType,
        content,
        actorKind: 'user',
        actorId: userId,
        summary: `seed ${relPath}`,
      });
      return artifact;
    };

    const pptxBuf = buildMinimalPptx('Slide Title Target');
    const docxBuf = buildSyntheticDocx();
    const xlsxBuf = buildMinimalXlsx(20);
    const csvBuf = Buffer.from('id,name,score\n1,Alpha,10\n2,Beta,20\n3,Gamma,30\n', 'utf8');
    const pdfBuf = buildSyntheticPdf([
      { width: 612, height: 792, label: 'Target PDF Page 1' },
      { width: 612, height: 792, label: 'Target PDF Page 2' },
    ]);
    const pngBuf = buildSyntheticPng(160, 120);
    const svgBuf = Buffer.from(buildSyntheticSvg(400, 200), 'utf8');
    const htmlBuf = Buffer.from('<!doctype html>\n<html>\n<body>\n<h1>Target Heading</h1>\n</body>\n</html>\n', 'utf8');
    const mdBuf = Buffer.from('# Target Doc\n\nImportant paragraph line.\n', 'utf8');
    const codeBuf = Buffer.from('export function compute(x: number): number {\n  return x * 2;\n}\n', 'utf8');
    const diffBuf = Buffer.from('--- a/calc.ts\n+++ b/calc.ts\n@@ -1,2 +1,2 @@\n-const factor = 2;\n+const factor = 3;\n export { factor };\n', 'utf8');
    const mmdBuf = Buffer.from('flowchart LR\n  A[Input] --> B[Output]\n', 'utf8');
    const mp4Buf = fs.readFileSync(path.join(REPO_ROOT, 'server/tests/fixtures/target-frame-red-blue.mp4'));
    const wavBuf = buildMinimalWav(1);

    const pptxArt = await createArt('deck.pptx', pptxBuf);
    const docxArt = await createArt('doc.docx', docxBuf);
    const xlsxArt = await createArt('sheet.xlsx', xlsxBuf);
    const csvArt = await createArt('table.csv', csvBuf, 'text/csv');
    const pdfArt = await createArt('report.pdf', pdfBuf, 'application/pdf');
    const pngArt = await createArt('photo.png', pngBuf, 'image/png');
    const svgArt = await createArt('graphic.svg', svgBuf, 'image/svg+xml');
    const htmlArt = await createArt('page.html', htmlBuf, 'text/html');
    const mdArt = await createArt('notes.md', mdBuf, 'text/markdown');
    const codeArt = await createArt('app.ts', codeBuf, 'text/typescript');
    const diffArt = await createArt('patch.diff', diffBuf, 'text/x-diff');
    const mmdArt = await createArt('diagram.mmd', mmdBuf, 'text/plain');
    const mp4Art = await createArt('clip.mp4', mp4Buf, 'video/mp4');
    const wavArt = await createArt('audio.wav', wavBuf, 'audio/wav');

    const t0 = performance.now();
    const rssBeforeMb = process.memoryUsage().rss / (1024 * 1024);
    const verifiedKinds = new Set<TargetSelectorKind>();
    const createdRequests: Array<{ kind: TargetSelectorKind; artifactId: string; requestId: string }> = [];

    const pendingSelectors: Array<{ artifactId: string; baseRevision: number; selector: Record<string, unknown> }> = [];
    const verifySelector = (artifactId: string, baseRevision: number, selector: Record<string, unknown>) => {
      pendingSelectors.push({ artifactId, baseRevision, selector });
    };
    const flushQueuedSelectors = async () => {
      for (let i = 0; i < pendingSelectors.length; i += 4) {
        const batch = pendingSelectors.slice(i, i + 4);
        await Promise.all(
          batch.map(async ({ artifactId, baseRevision, selector }) => {
            const kind = selector.kind as TargetSelectorKind;
            const resolveRes = await client.request<{ resolution: { status: string } }>(
              'POST',
              `/api/files/${artifactId}/resolve-target`,
              { selector, baseRevision },
            );
            expect(resolveRes.status, `resolve-target HTTP status for ${kind}`).toBe(200);
            expect(resolveRes.data.resolution.status, `resolve-target status for ${kind}`).toBe('resolved');

            const createReqRes = await client.request<{ request: { id: string } }>(
              'POST',
              `/api/chats/${chatId}/edit-requests`,
              {
                targetKind: 'artifact',
                artifactId,
                selector,
                instruction: `Verify registered selector ${kind}`,
              },
            );
            expect(createReqRes.status, `create edit-request status for ${kind}`).toBe(201);
            createdRequests.push({ kind, artifactId, requestId: createReqRes.data.request.id });
            verifiedKinds.add(kind);
          }),
        );
      }
    };

    // 1-3. PPTX: pptx_slide, pptx_element, pptx_region
    const pptxStruct = await srv.ctx.artifactService.getStructure(userId, pptxArt.id) as {
      slides: Array<{ id: string; part: string }>;
    };
    const pptxSlideMeta = pptxStruct.slides[0];
    const slide0 = readPptxSlideTargets(pptxBuf, pptxSlideMeta.part);
    await verifySelector(pptxArt.id, pptxArt.revision, {
      kind: 'pptx_slide',
      baseRevision: pptxArt.revision,
      slideId: pptxSlideMeta.id,
      expectedSlideHash: slide0.slideHash,
      pointPt: { xPt: 100, yPt: 100, widthPt: 720, heightPt: 405 },
    });
    await verifySelector(pptxArt.id, pptxArt.revision, {
      kind: 'pptx_element',
      baseRevision: pptxArt.revision,
      slideId: pptxSlideMeta.id,
      shapeId: slide0.shapes[0].id,
      expectedElementFingerprint: slide0.shapes[0].fingerprint,
    });
    await verifySelector(pptxArt.id, pptxArt.revision, {
      kind: 'pptx_region',
      baseRevision: pptxArt.revision,
      slideId: pptxSlideMeta.id,
      rectPt: [40, 40, 200, 120],
      expectedSlideHash: slide0.slideHash,
    });

    // 4. DOCX: docx_paragraph
    const docxTargets = readDocxAllParagraphTargets(docxBuf);
    const para0 = docxTargets.paragraphs[0];
    await verifySelector(docxArt.id, docxArt.revision, {
      kind: 'docx_paragraph',
      baseRevision: docxArt.revision,
      blockIndex: para0.blockIndex,
      ...(para0.paraId ? { paraId: para0.paraId } : {}),
      expectedBlockHash: para0.fingerprint,
      ...(para0.contextBeforeHash !== undefined ? { contextBeforeHash: para0.contextBeforeHash } : {}),
      ...(para0.contextAfterHash !== undefined ? { contextAfterHash: para0.contextAfterHash } : {}),
    });

    // 5-7. XLSX: xlsx_range, xlsx_row_col, xlsx_sheet
    const xlsxRange = readXlsxRangeTarget(xlsxBuf, '1', 'A1:C3')!;
    await verifySelector(xlsxArt.id, xlsxArt.revision, {
      kind: 'xlsx_range',
      baseRevision: xlsxArt.revision,
      sheetId: '1',
      rangeA1: 'A1:C3',
      expectedSheetStructHash: xlsxRange.expectedSheetStructHash,
      expectedRangeValuesHash: xlsxRange.expectedRangeValuesHash,
      expectedOrderKeysHash: xlsxRange.expectedOrderKeysHash,
    });
    const xlsxRowCol = readXlsxRowColTarget(xlsxBuf, '1', 'row', 0, 2)!;
    await verifySelector(xlsxArt.id, xlsxArt.revision, {
      kind: 'xlsx_row_col',
      baseRevision: xlsxArt.revision,
      sheetId: '1',
      axis: 'row',
      start: 0,
      end: 2,
      expectedSheetStructHash: xlsxRowCol.expectedSheetStructHash,
      expectedRangeValuesHash: xlsxRowCol.expectedRangeValuesHash,
    });
    const xlsxSheet = readXlsxSheetTarget(xlsxBuf, '1')!;
    await verifySelector(xlsxArt.id, xlsxArt.revision, {
      kind: 'xlsx_sheet',
      baseRevision: xlsxArt.revision,
      sheetId: '1',
      expectedSheetStructHash: xlsxSheet.expectedSheetStructHash,
      expectedSheetContentHash: xlsxSheet.expectedSheetContentHash,
    });

    // 8-9. CSV: csv_range, csv_row_col
    const csvRangeMeta = await client.request<{ target: Record<string, unknown> }>(
      'GET',
      `/api/files/${csvArt.id}/range?targetMetadata=true&kind=csv_range&startRow=0&endRow=2&startCol=0&endCol=2`,
    );
    expect(csvRangeMeta.status).toBe(200);
    await verifySelector(csvArt.id, csvArt.revision, {
      ...csvRangeMeta.data.target,
      kind: 'csv_range',
      baseRevision: csvArt.revision,
    });
    const csvRowColMeta = await client.request<{ target: Record<string, unknown> }>(
      'GET',
      `/api/files/${csvArt.id}/range?targetMetadata=true&kind=csv_row_col&axis=row&start=0&end=2`,
    );
    expect(csvRowColMeta.status).toBe(200);
    await verifySelector(csvArt.id, csvArt.revision, {
      ...csvRowColMeta.data.target,
      kind: 'csv_row_col',
      baseRevision: csvArt.revision,
    });

    // 10-12. PDF: pdf_page, pdf_pin, pdf_region
    const pdfDoc = inspectPdfDocument(pdfBuf);
    const pdfPage0 = pdfDoc.pages[0];
    await verifySelector(pdfArt.id, pdfArt.revision, {
      kind: 'pdf_page',
      baseRevision: pdfArt.revision,
      pageIndex: 0,
      expectedPageCount: pdfDoc.pageCount,
      expectedPageContentHash: pdfPage0.pageContentHash,
    });
    await verifySelector(pdfArt.id, pdfArt.revision, {
      kind: 'pdf_pin',
      baseRevision: pdfArt.revision,
      pageIndex: 0,
      expectedPageCount: pdfDoc.pageCount,
      expectedPageContentHash: pdfPage0.pageContentHash,
      expectedRegionDigest: computePdfRegionDigest(pdfPage0, [100, 100, 0, 0]),
      xPt: 100,
      yPt: 100,
    });
    await verifySelector(pdfArt.id, pdfArt.revision, {
      kind: 'pdf_region',
      baseRevision: pdfArt.revision,
      pageIndex: 0,
      expectedPageCount: pdfDoc.pageCount,
      expectedPageContentHash: pdfPage0.pageContentHash,
      expectedRegionDigest: computePdfRegionDigest(pdfPage0, [40, 40, 200, 120]),
      rectPt: [40, 40, 200, 120],
    });

    // 13-14. Image: image_pin, image_rect
    const imgPinMeta = await client.request<{ target: Record<string, unknown> }>(
      'GET',
      `/api/files/${pngArt.id}/range?targetMetadata=true&kind=image_pin&xNorm=0.5&yNorm=0.5`,
    );
    expect(imgPinMeta.status).toBe(200);
    await verifySelector(pngArt.id, pngArt.revision, {
      kind: 'image_pin',
      baseRevision: pngArt.revision,
      xNorm: 0.5,
      yNorm: 0.5,
      expectedWidthPx: imgPinMeta.data.target.expectedWidthPx,
      expectedHeightPx: imgPinMeta.data.target.expectedHeightPx,
      expectedImageSha256: imgPinMeta.data.target.expectedImageSha256,
      expectedRegionSha256: imgPinMeta.data.target.expectedRegionSha256,
    });
    const imgRectMeta = await client.request<{ target: Record<string, unknown> }>(
      'GET',
      `/api/files/${pngArt.id}/range?targetMetadata=true&kind=image_rect&xNorm=0.1&yNorm=0.1&wNorm=0.4&hNorm=0.4`,
    );
    expect(imgRectMeta.status).toBe(200);
    await verifySelector(pngArt.id, pngArt.revision, {
      kind: 'image_rect',
      baseRevision: pngArt.revision,
      xNorm: 0.1,
      yNorm: 0.1,
      wNorm: 0.4,
      hNorm: 0.4,
      expectedWidthPx: imgRectMeta.data.target.expectedWidthPx,
      expectedHeightPx: imgRectMeta.data.target.expectedHeightPx,
      expectedImageSha256: imgRectMeta.data.target.expectedImageSha256,
      expectedRegionSha256: imgRectMeta.data.target.expectedRegionSha256,
    });

    // 15. SVG: svg_region
    const svgMeta = await client.request<{ target: { expectedViewBox: string; expectedSvgSha256: string } }>(
      'GET',
      `/api/files/${svgArt.id}/range?targetMetadata=true`,
    );
    expect(svgMeta.status).toBe(200);
    await verifySelector(svgArt.id, svgArt.revision, {
      kind: 'svg_region',
      baseRevision: svgArt.revision,
      rectViewBox: [10, 10, 120, 80],
      expectedViewBox: svgMeta.data.target.expectedViewBox,
      expectedSvgSha256: svgMeta.data.target.expectedSvgSha256,
    });

    const pickTextHashes = (d: {
      expectedSnippetHash: string;
      contextBeforeHash: string;
      contextAfterHash: string;
      occurrenceIndex: number;
    }) => ({
      expectedSnippetHash: d.expectedSnippetHash,
      contextBeforeHash: d.contextBeforeHash,
      contextAfterHash: d.contextAfterHash,
      occurrenceIndex: d.occurrenceIndex,
    });

    // 16. HTML: html_source_range
    const htmlHash = await client.request<{
      expectedSnippetHash: string;
      contextBeforeHash: string;
      contextAfterHash: string;
      occurrenceIndex: number;
    }>('GET', `/api/files/${htmlArt.id}/range?targetHashes=true&startLine=4&endLine=4`);
    expect(htmlHash.status).toBe(200);
    await verifySelector(htmlArt.id, htmlArt.revision, {
      kind: 'html_source_range',
      baseRevision: htmlArt.revision,
      startLine: 4,
      endLine: 4,
      ...pickTextHashes(htmlHash.data),
    });

    // 17. Markdown: md_text_range
    const mdHash = await client.request<{
      expectedSnippetHash: string;
      contextBeforeHash: string;
      contextAfterHash: string;
      occurrenceIndex: number;
    }>('GET', `/api/files/${mdArt.id}/range?targetHashes=true&startLine=3&endLine=3`);
    expect(mdHash.status).toBe(200);
    await verifySelector(mdArt.id, mdArt.revision, {
      kind: 'md_text_range',
      baseRevision: mdArt.revision,
      startLine: 3,
      endLine: 3,
      ...pickTextHashes(mdHash.data),
    });

    // 18-19. Code: code_line_range, code_char_range
    const codeLineHash = await client.request<{
      expectedSnippetHash: string;
      contextBeforeHash: string;
      contextAfterHash: string;
      occurrenceIndex: number;
    }>('GET', `/api/files/${codeArt.id}/range?targetHashes=true&startLine=2&endLine=2`);
    expect(codeLineHash.status).toBe(200);
    await verifySelector(codeArt.id, codeArt.revision, {
      kind: 'code_line_range',
      baseRevision: codeArt.revision,
      startLine: 2,
      endLine: 2,
      ...pickTextHashes(codeLineHash.data),
    });
    const codeCharHash = await client.request<{
      expectedSnippetHash: string;
      contextBeforeHash: string;
      contextAfterHash: string;
      occurrenceIndex: number;
    }>('GET', `/api/files/${codeArt.id}/range?targetHashes=true&startLine=2&startCol=3&endLine=2&endCol=15`);
    expect(codeCharHash.status).toBe(200);
    await verifySelector(codeArt.id, codeArt.revision, {
      kind: 'code_char_range',
      baseRevision: codeArt.revision,
      startLine: 2,
      startCol: 3,
      endLine: 2,
      endCol: 15,
      ...pickTextHashes(codeCharHash.data),
    });

    // 20-21. Diff: diff_hunk, diff_line_range
    const diffMeta = await client.request<{
      hunks: Array<{ filePath: string; hunkHeader: string; expectedHunkHash: string; startLine: number; endLine: number }>;
    }>('GET', `/api/files/${diffArt.id}/range?targetMetadata=true`);
    expect(diffMeta.status).toBe(200);
    const hunk = diffMeta.data.hunks[0];
    await verifySelector(diffArt.id, diffArt.revision, {
      kind: 'diff_hunk',
      baseRevision: diffArt.revision,
      filePath: hunk.filePath,
      hunkHeader: hunk.hunkHeader,
      expectedHunkHash: hunk.expectedHunkHash,
    });
    const diffLineHash = await client.request<{
      expectedSnippetHash: string;
      contextBeforeHash: string;
      contextAfterHash: string;
      occurrenceIndex: number;
    }>('GET', `/api/files/${diffArt.id}/range?targetHashes=true&startLine=${hunk.startLine}&endLine=${hunk.startLine + 1}`);
    expect(diffLineHash.status).toBe(200);
    await verifySelector(diffArt.id, diffArt.revision, {
      kind: 'diff_line_range',
      baseRevision: diffArt.revision,
      filePath: hunk.filePath,
      hunkHeader: hunk.hunkHeader,
      startLine: hunk.startLine,
      endLine: hunk.startLine + 1,
      ...pickTextHashes(diffLineHash.data),
    });

    // 22. Mermaid: mermaid_source_range
    const mmdHash = await client.request<{
      expectedSnippetHash: string;
      contextBeforeHash: string;
      contextAfterHash: string;
      occurrenceIndex: number;
    }>('GET', `/api/files/${mmdArt.id}/range?targetHashes=true&startLine=2&endLine=2`);
    expect(mmdHash.status).toBe(200);
    await verifySelector(mmdArt.id, mmdArt.revision, {
      kind: 'mermaid_source_range',
      baseRevision: mmdArt.revision,
      startLine: 2,
      endLine: 2,
      ...pickTextHashes(mmdHash.data),
    });

    // 23. Video: video_time_range
    const videoMeta = await srv.ctx.artifactService.readRange(userId, mp4Art.id, { targetMetadata: true }) as {
      durationSeconds: number;
    };
    await verifySelector(mp4Art.id, mp4Art.revision, {
      kind: 'video_time_range',
      baseRevision: mp4Art.revision,
      startSec: 0.25,
      endSec: 1.5,
      expectedDurationSec: videoMeta.durationSeconds,
      expectedMediaSha256: mp4Art.sha256,
    });

    // 24. Audio: audio_time_range
    const audioStruct = await srv.ctx.artifactService.getStructure(userId, wavArt.id) as {
      durationSeconds: number;
      sha256: string;
    };
    await verifySelector(wavArt.id, wavArt.revision, {
      kind: 'audio_time_range',
      baseRevision: wavArt.revision,
      startSec: 0.1,
      endSec: 0.9,
      expectedDurationSec: audioStruct.durationSeconds,
      expectedMediaSha256: audioStruct.sha256,
    });

    await flushQueuedSelectors();

    // Explicitly send all 24 edit requests grouped by artifactId and verify MCP edit_request_get (getForAgent) for every single one
    const byArtifact = new Map<string, typeof createdRequests>();
    for (const item of createdRequests) {
      const list = byArtifact.get(item.artifactId) ?? [];
      list.push(item);
      byArtifact.set(item.artifactId, list);
    }
    for (const [, items] of byArtifact) {
      const sendBatchRes = await client.request('POST', `/api/chats/${chatId}/edit-requests/send-batch`, {
        requestIds: items.map((r) => r.requestId),
        clientMessageId: crypto.randomUUID(),
      });
      expect(sendBatchRes.status).toBe(200);
    }

    for (let i = 0; i < createdRequests.length; i += 4) {
      const batch = createdRequests.slice(i, i + 4);
      await Promise.all(
        batch.map(async (item) => {
          const inspected = await srv.ctx.editRequestService.getForAgent(userId, chatId, item.requestId);
          expect(inspected.id, `getForAgent id for ${item.kind}`).toBe(item.requestId);
          expect(inspected.reResolution.status, `getForAgent reResolution for ${item.kind}`).toBe('resolved');
        }),
      );
    }

    const elapsedMs = performance.now() - t0;
    const rssAfterMb = process.memoryUsage().rss / (1024 * 1024);

    // Every single registered selector in TARGET_SELECTOR_REGISTRY (24/24) MUST be verified
    const expectedAllKinds = new Set(TARGET_SELECTOR_REGISTRY.map((entry) => entry.kind));
    expect(verifiedKinds.size).toBe(expectedAllKinds.size);
    expect([...verifiedKinds].sort()).toEqual([...expectedAllKinds].sort());
    expect(elapsedMs).toBeLessThan(150_000);
    expect(rssAfterMb - rssBeforeMb).toBeLessThan(128);
  }, 180_000);

  it('PERF-02 (L1 Normative Defaults + L3 Real Subprocess SIGKILL & Temp Cleanup): enforces §4.2 defaults, weighted concurrency, timeout/RSS SIGKILL, and zero leftover temp dirs', async () => {
    // 1) L1 Normative defaults (§4.2)
    const defaultCfg = loadConfig({});
    expect(defaultCfg.docWorkerTimeoutMs).toBe(600_000);
    expect(defaultCfg.docWorkerExportTimeoutMs).toBe(1_800_000);
    expect(defaultCfg.minMemAvailableMb).toBe(400);
    expect(defaultCfg.artifactCacheMaxMb).toBe(512);
    expect(WORKER_RSS_LIMIT_MB).toEqual({
      libreoffice: 768,
      chromium: 512,
      python: 512,
      ffmpeg: 512,
      resvg: 512,
    });
    expect(WORKER_MAX_OUTPUT_BYTES).toBe(512 * 1024 * 1024);

    const tmp = makeTempDir('agy-pr4-perf02-');
    const config = loadConfig({
      dataRoot: path.join(tmp, 'data'),
      docWorkerBudget: 2,
      minMemAvailableMb: 400,
      sandboxMode: 'off',
      allowUnsandboxedDocWorkers: true,
    });

    // Rejects when MemAvailable is below §4.2 400MB reserve
    const lowMemGovernor = new ResourceGovernor(config, () => 399);
    await expect(lowMemGovernor.runWithBudget('libreoffice', async () => 'nope')).rejects.toThrow(/利用可能メモリが不足/);
    expect(lowMemGovernor.getUsedWeight()).toBe(0);

    // Enforces weighted slot exclusivity: saturating budget safely rejects additional work with 503 RESOURCE_BUSY,
    // and releases cleanly so subsequent permitted work succeeds (A01: §4.2, PERF-01②③)
    const governor = new ResourceGovernor(config, () => 4096);
    expect(governor.maxWeightBudget).toBe(2);
    const events: string[] = [];
    let releaseFirst!: () => void;
    const firstDone = governor.runWithBudget('libreoffice', async () => {
      events.push('lo-start');
      expect(governor.getUsedWeight()).toBe(2);
      await new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      events.push('lo-end');
      return 'lo';
    });

    await new Promise((r) => setTimeout(r, 15));
    expect(events).toEqual(['lo-start']);
    await expect(
      governor.runWithBudget('python', async () => {
        events.push('py-should-not-run');
        return 'py';
      })
    ).rejects.toMatchObject({ code: 'RESOURCE_BUSY', statusCode: 503 });
    expect(events).toEqual(['lo-start']);

    releaseFirst();
    const r1 = await firstDone;
    expect(r1).toBe('lo');
    expect(governor.getUsedWeight()).toBe(0);
    const r2 = await governor.runWithBudget('python', async () => {
      events.push('py-after-release');
      return 'py';
    });
    expect(r2).toBe('py');
    expect(events).toEqual(['lo-start', 'lo-end', 'py-after-release']);
    expect(governor.getUsedWeight()).toBe(0);

    // A14: Distinguish real zero cgroup headroom (constrainedMemory > 0 && availableMemory === 0)
    //      from unavailable zero (constrainedMemory === 0 && availableMemory === 0).
    const origAvail = process.availableMemory;
    const origConstrained = process.constrainedMemory;
    try {
      process.constrainedMemory = () => 512 * 1024 * 1024;
      process.availableMemory = () => 0;
      expect(readMemAvailableMb()).toBe(0);
      expect(() => computeTargetInspectionBudget({ inputBytes: 1024, isDocumentOrMedia: false })).toThrow(/メモリが不足/);

      process.constrainedMemory = () => 0;
      process.availableMemory = () => 0;
      const fallbackMb = readMemAvailableMb();
      if (process.platform === 'linux') {
        expect(fallbackMb).not.toBeNull();
        expect(fallbackMb!).toBeGreaterThan(0);
      }
    } finally {
      process.availableMemory = origAvail;
      process.constrainedMemory = origConstrained;
    }

    // Releases weight even if task throws
    await expect(
      governor.runWithBudget('python', async () => {
        throw new Error('simulated worker crash');
      }),
    ).rejects.toThrow('simulated worker crash');
    expect(governor.getUsedWeight()).toBe(0);

    // 2) L3 Real DocWorkerSandbox child process timeout + RSS SIGKILL + complete temp dir cleanup + server survival
    // Scope cleanup checks to this test's workers even when a browser or another
    // test process is concurrently rendering documents on the same host.
    const workerTempRoot = path.join(tmp, 'worker-temp');
    fs.mkdirSync(workerTempRoot);
    const previousTemp = process.env.TMPDIR;
    process.env.TMPDIR = workerTempRoot;
    cleanups.push(async () => {
      if (previousTemp === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previousTemp;
    });
    const listWorkerTempDirs = () =>
      fs.readdirSync(workerTempRoot).filter((entry) => entry.startsWith('agy-doc-worker-'));

    const findHostPidsByCmdlineToken = (token: string): number[] => {
      if (process.platform !== 'linux') return [];
      const matches: number[] = [];
      for (const entry of fs.readdirSync('/proc')) {
        if (!/^\d+$/.test(entry)) continue;
        try {
          const cmdline = fs.readFileSync(`/proc/${entry}/cmdline`, 'utf8');
          if (cmdline.split('\0').includes(token)) {
            matches.push(Number(entry));
          }
        } catch {
          // Process exited between readdir and readFile
        }
      }
      return matches;
    };

    const isPidAlive = (pid: number): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (err: unknown) {
        return (err as NodeJS.ErrnoException)?.code !== 'ESRCH';
      }
    };

    const assertGrandchildKilledOnTimeout = async (targetSandbox: DocWorkerSandbox) => {
      const baseTag = `agy-gc-${crypto.randomUUID().slice(0, 8)}`;
      const grandchildTag = `${baseTag}-gc`;
      const observedPids = new Set<number>();
      let polling = true;
      const pollPromise = (async () => {
        while (polling) {
          for (const pid of findHostPidsByCmdlineToken(grandchildTag)) {
            observedPids.add(pid);
          }
          await new Promise((r) => setTimeout(r, 25));
        }
      })();
      try {
        await expect(
          targetSandbox.run({
            kind: 'python',
            command: '/bin/sh',
            args: ['-c', '(/bin/sh -c "sleep 30" "${1}-gc") & sleep 30', '_', baseTag],
            inputFiles: [],
            timeoutMs: 700,
          })
        ).rejects.toMatchObject({ code: 'DOC_WORKER_TIMEOUT' });
      } finally {
        polling = false;
        await pollPromise;
      }
      try {
        await new Promise((r) => setTimeout(r, 150));
        expect(observedPids.size, 'Grandchild process must be observed running before timeout SIGKILL').toBeGreaterThan(0);
        for (const pid of observedPids) {
          expect(isPidAlive(pid), `Grandchild PID ${pid} must be terminated after timeout SIGKILL`).toBe(false);
        }
        expect(findHostPidsByCmdlineToken(grandchildTag)).toEqual([]);
        expect(governor.getUsedWeight()).toBe(0);
      } finally {
        // Test-hygiene safeguard if a failure ever leaves a grandchild behind
        for (const pid of [...observedPids, ...findHostPidsByCmdlineToken(grandchildTag)]) {
          try {
            process.kill(pid, 'SIGKILL');
          } catch {
            // Already exited
          }
        }
      }
    };

    const sandbox = new DocWorkerSandbox(config, governor);
    if (process.platform === 'linux') {
      await assertGrandchildKilledOnTimeout(sandbox);
    } else {
      await expect(
        sandbox.run({
          kind: 'python',
          command: process.execPath,
          args: ['-e', 'setTimeout(() => {}, 30000)'],
          inputFiles: [],
          timeoutMs: 300,
        })
      ).rejects.toMatchObject({ code: 'DOC_WORKER_TIMEOUT' });
      expect(governor.getUsedWeight()).toBe(0);
    }

    if (process.platform === 'linux') {
      await expect(
        sandbox.run({
          kind: 'python',
          command: process.execPath,
          args: ['-e', 'const b = Buffer.alloc(64 * 1024 * 1024, 1); setTimeout(() => console.log(b[0]), 15000);'],
          inputFiles: [],
          timeoutMs: 5000,
          rssLimitMb: 20,
        })
      ).rejects.toMatchObject({ code: 'DOC_WORKER_RSS_EXCEEDED' });
      expect(governor.getUsedWeight()).toBe(0);
    }

    // 3) Strict bwrap PID-namespace grandchild kill & network isolation (B01 / C01)
    const bwrapTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-perf02-bwrap-'));
    try {
      const strictCfg = loadConfig({
        dataRoot: bwrapTmpDir,
        docWorkerBudget: 2,
        minMemAvailableMb: 400,
        sandboxMode: 'strict',
        allowUnsandboxedDocWorkers: false,
      });
      const strictSandbox = new DocWorkerSandbox(strictCfg, governor);
      if (strictSandbox.getIsolationStatus() === 'bwrap') {
        // The generic bwrap probe may succeed in a nested runner even though
        // the real document worker's network namespace cannot initialize.
        const ready = await strictSandbox.run({
          kind: 'python', command: '/usr/bin/true', args: [], inputFiles: [], timeoutMs: 3000,
        });
        const restrictedHost = ready.exitCode !== 0 &&
          /bwrap: (?:loopback: Failed to create NETLINK_ROUTE socket: Operation not permitted|No permissions to create a new namespace)/i.test(ready.stderr);
        if (restrictedHost && process.env.AGY_REQUIRE_STRICT_ARTIFACT_RUNTIME !== '1') {
          console.info('[B01/C01-STRICT-BWRAP] UNVERIFIED: the runner rejected document-worker namespace creation; only the non-isolated checks above ran.');
        } else {
          expect(ready.exitCode, ready.stderr).toBe(0);
          // Spawn a shell inside bwrap PID namespace that forks a grandchild sleeping 30s;
          // verify host /proc observes the grandchild alive before timeout and dead immediately after SIGKILL.
          await assertGrandchildKilledOnTimeout(strictSandbox);
          // Verify --unshare-net blocks external network sockets inside bwrap
          const netRes = await strictSandbox.run({
            kind: 'python',
            command: '/usr/bin/python3',
            args: [
              '-c',
              'import socket; s=socket.socket(); s.settimeout(0.5)\ntry:\n s.connect(("1.1.1.1", 80)); print("NET_OPEN")\nexcept OSError as e:\n print("NET_BLOCKED:" + str(e.errno))',
            ],
            inputFiles: [],
            timeoutMs: 3000,
          });
          expect(netRes.exitCode).toBe(0);
          expect(netRes.stdout).toContain('NET_BLOCKED');
          expect(netRes.stdout).not.toContain('NET_OPEN');
          expect(governor.getUsedWeight()).toBe(0);
        }
      } else {
        if (process.env.AGY_REQUIRE_STRICT_ARTIFACT_RUNTIME === '1') {
          throw new Error('Strict document-worker runtime required, but bwrap is unavailable.');
        }
        console.info('[B01/C01-STRICT-BWRAP] UNVERIFIED: bwrap unavailable in current runner; non-isolated test does not substitute for PID-namespace kill or --unshare-net.');
      }
    } finally {
      fs.rmSync(bwrapTmpDir, { recursive: true, force: true });
    }

    expect(listWorkerTempDirs()).toEqual([]);
  });

  it('PERF-03 (L3 Real Production Bundle Dependency Graph): initial static JS dependency graph excludes heavy format/viewer/editor modules regardless of chunk names (B10)', () => {
    const distDir = path.join(REPO_ROOT, 'web', 'dist');
    const indexHtmlPath = path.join(distDir, 'index.html');
    const assetsDir = path.join(distDir, 'assets');
    expect(fs.existsSync(indexHtmlPath), 'web/dist/index.html must exist (run npm run build before running PERF-03)').toBe(true);
    expect(fs.existsSync(assetsDir), 'web/dist/assets must exist (run npm run build before running PERF-03)').toBe(true);

    const indexHtml = fs.readFileSync(indexHtmlPath, 'utf8');
    const initialAssetUrls = [
      ...Array.from(indexHtml.matchAll(/<script[^>]+src="([^"]+\.js)"/g)).map((m) => m[1]),
      ...Array.from(indexHtml.matchAll(/<link[^>]+rel="modulepreload"[^>]+href="([^"]+\.js)"/g)).map((m) => m[1]),
    ];
    expect(initialAssetUrls.length).toBeGreaterThan(0);

    // Recursively traverse static ES imports from every initial script/modulepreload chunk
    const eagerChunks = new Set<string>();
    const queue = initialAssetUrls.map((u) => path.basename(u));
    const staticImportRe = /\b(?:import|export)\s+(?:[^'"]*?\s+from\s+)?["'](\.\/[^"']+\.js)["']/g;
    while (queue.length > 0) {
      const chunkName = queue.shift()!;
      if (eagerChunks.has(chunkName)) continue;
      const fullPath = path.join(assetsDir, chunkName);
      if (!fs.existsSync(fullPath)) continue;
      eagerChunks.add(chunkName);
      const code = fs.readFileSync(fullPath, 'utf8');
      for (const m of code.matchAll(staticImportRe)) {
        const dep = path.basename(m[1]);
        if (!eagerChunks.has(dep)) queue.push(dep);
      }
    }

    // Contract invariant (B10): NO heavyweight format/viewer/editor/PDF/CodeMirror/Tiptap/Mermaid/Chart code
    // may be present anywhere in the eagerly loaded static import closure, regardless of chunk filenames.
    const forbiddenChunkSignatures: Array<{ name: string; pattern: RegExp }> = [
      { name: 'ArtifactWorkspace', pattern: /workspace-conflict-body|workspace-shell-header/ },
      { name: 'PdfCanvasCore / pdfjs-dist', pattern: /pdfjs-dist|PDFWorker|getDocument\(/ },
      { name: 'CodeMirror 6', pattern: /cm-editor|cm-scroller|EditorView/ },
      { name: 'Tiptap / ProseMirror', pattern: /ProseMirror|tiptap/ },
      { name: 'Mermaid', pattern: /mermaidAPI|flowchart-v2/ },
      { name: 'Dagre diagram engine', pattern: /dagre.*graphlib|ranksep/ },
    ];
    for (const chunkName of eagerChunks) {
      const code = fs.readFileSync(path.join(assetsDir, chunkName), 'utf8');
      for (const sig of forbiddenChunkSignatures) {
        expect(
          sig.pattern.test(code),
          `Heavy module signature (${sig.name}) leaked into eagerly loaded chunk ${chunkName}`
        ).toBe(false);
      }
    }

    const entryAsset = initialAssetUrls.find((u) => /\/index-[^/]+\.js$/.test(u));
    expect(entryAsset, 'main index-*.js entry script must exist in index.html').toBeTruthy();

    // Verify lazy-loaded heavy chunks actually exist as separate split assets in web/dist/assets
    const allAssets = fs.readdirSync(assetsDir);
    expect(allAssets.some((f) => /ArtifactWorkspace/i.test(f) && f.endsWith('.js'))).toBe(true);
    expect(allAssets.some((f) => /RichInlineBlock/i.test(f) && f.endsWith('.js'))).toBe(true);
    const entryRaw = fs.readFileSync(path.join(distDir, entryAsset!.replace(/^\//, '')));
    const entryGzipKb = Number((zlib.gzipSync(entryRaw).length / 1024).toFixed(2));
    console.info('[PERF-03-BUNDLE-METRICS]', JSON.stringify({
      initialAssetCount: initialAssetUrls.length,
      eagerStaticChunkCount: eagerChunks.size,
      entryGzipKb,
      totalAssetFiles: allAssets.length,
    }));
  });

  it('PERF-04 (L1 State Propagation & Isolation): RichStateStore updates dependent outputs accurately and emits zero notifications to unsubscribed keys', () => {
    const store = new RichStateStore({
      schemaVersion: 1,
      state: { slider: 10, unrelated: 'static' },
      computed: {
        scaled: '$state.slider * 3 + 1',
      },
      root: {
        id: 'perf-stack',
        type: 'stack',
        direction: 'col',
        children: [
          { id: 'perf-slider', type: 'slider', bind: 'slider', min: 0, max: 1000, step: 1, label: 'Value' },
          { id: 'perf-scaled', type: 'text', content: { expr: 'concat("Scaled: ", $computed.scaled)' } },
          { id: 'perf-unrelated', type: 'text', content: { expr: '$state.unrelated' } },
        ],
      },
    });

    let sliderHits = 0;
    let unrelatedHits = 0;
    store.subscribeKey('slider', () => {
      sliderHits += 1;
    });
    store.subscribeKey('unrelated', () => {
      unrelatedHits += 1;
    });

    for (let i = 1; i <= 100; i += 1) {
      store.set('slider', i);
    }

    expect(sliderHits).toBe(100);
    expect(unrelatedHits).toBe(0);
    expect(store.getSnapshot().computed.scaled).toBe(301);
    expect(store.getSnapshot().state.unrelated).toBe('static');
  });

  it('PERF-05: PerUserBlobManager deduplicates identical blobs and protects active leases during GC', () => {
    const tmp = makeTempDir('agy-pr4-perf05-');
    const config = loadConfig({
      dataRoot: path.join(tmp, 'data'),
    });
    const db = new AppDatabase(path.join(tmp, 'data', 'app.db'));
    const user = db.createUser({
      id: 'blob-u1',
      username: 'blob_u1',
      displayName: 'Blob U1',
      passwordHash: 'x',
      role: 'user',
      profileDir: path.join(tmp, 'users', 'blob-u1', 'profile'),
    });
    const blobs = new PerUserBlobManager(config.artifactHistoryRoot, 10 * 1024 * 1024);

    const payload = Buffer.from('A'.repeat(64 * 1024), 'utf8');
    const first = blobs.putBlobWithLease(user.id, payload);
    const second = blobs.putBlobWithLease(user.id, payload);
    expect(first.sha256).toBe(second.sha256);
    expect(first.blobPath).toBe(second.blobPath);

    // While leased, GC must not delete the blob even when unreferenced in DB
    blobs.runGcForUser(user.id, db);
    expect(fs.existsSync(first.blobPath)).toBe(true);

    // Release both leases -> GC reclaims the unreferenced blob
    first.release();
    second.release();
    blobs.runGcForUser(user.id, db);
    expect(fs.existsSync(first.blobPath)).toBe(false);

    db.close();
  });

  it('PERF-06: ByteLruCache & production viewerCache instances bound memory under repeated large-PDF/XLSX churn and release cleanly', () => {
    // 1) Synthetic tight ByteLruCache 200-item churn
    const cache = new ByteLruCache<string, Uint8Array>({
      maxBytes: 256 * 1024,
      maxEntries: 16,
      sizeOf: (v) => v.byteLength,
    });

    for (let i = 0; i < 200; i += 1) {
      cache.set(`page:${i}`, new Uint8Array(32 * 1024));
    }
    expect(cache.entryCount).toBeLessThanOrEqual(8);
    expect(cache.totalBytes).toBeLessThanOrEqual(256 * 1024);

    // 2) Production viewerCache instances under 3-pass repeated large-PDF (60 pages) & large-XLSX churn
    clearAllViewerCaches();
    try {
      for (let pass = 0; pass < 3; pass++) {
        // 60-page PDF bytes + rendered page bitmap churn
        for (let docIdx = 0; docIdx < 8; docIdx++) {
          pdfBytesCache.set(`/api/files/pdf-${pass}-${docIdx}/content?rev=1`, new Uint8Array(4 * 1024 * 1024));
        }
        for (let p = 1; p <= 60; p++) {
          const fakeBitmap = { width: 1200, height: 800, close: () => {} } as unknown as HTMLCanvasElement;
          pdfPageBitmapCache.set(`pdf-doc:rev1:page=${p}:pass=${pass}`, {
            bitmap: fakeBitmap,
            cssWidth: 600,
            cssHeight: 400,
            dpr: 2,
          });
        }

        // Large XLSX sheet churn
        const bigRows = Array.from({ length: 1500 }, (_, r) => [`${r + 1}`, `Item-${r + 1}`, `${r * 10}`]);
        for (let s = 0; s < 12; s++) {
          tableSheetsCache.set(`xlsx-${pass}-${s}:rev1`, [{ name: `Sheet${s}`, rows: bigRows }]);
          artifactTextCache.set(`text-${pass}-${s}:rev1`, 'X'.repeat(128 * 1024));
        }

        // Strict upper bounds must never bloat across passes
        expect(pdfBytesCache.entryCount).toBeLessThanOrEqual(15);
        expect(pdfBytesCache.totalBytes).toBeLessThanOrEqual(64 * 1024 * 1024);
        expect(pdfPageBitmapCache.entryCount).toBeLessThanOrEqual(36);
        expect(pdfPageBitmapCache.totalBytes).toBeLessThanOrEqual(48 * 1024 * 1024);
        expect(tableSheetsCache.entryCount).toBeLessThanOrEqual(20);
        expect(tableSheetsCache.totalBytes).toBeLessThanOrEqual(14 * 1024 * 1024);
        expect(artifactTextCache.entryCount).toBeLessThanOrEqual(60);
        expect(artifactTextCache.totalBytes).toBeLessThanOrEqual(16 * 1024 * 1024);
      }

      // 3) GridModule-equivalent tile LRU cache (maxEntries=48, maxBytes=24MB) under 150-tile scroll churn
      const gridTileCache = new ByteLruCache<string, { rows: string[][] }>({
        maxEntries: 48,
        maxBytes: 24 * 1024 * 1024,
        maxSingleEntryBytes: 20 * 1024 * 1024,
        sizeOf: (tile) =>
          tile.rows.reduce((bytes, row) => bytes + 40 + row.reduce((size, value) => size + 16 + value.length * 2, 0), 0),
      });
      for (let tileIdx = 0; tileIdx < 150; tileIdx++) {
        gridTileCache.set(
          `${tileIdx}:0`,
          { rows: Array.from({ length: 80 }, (_, r) => [`${tileIdx}-${r}`, 'CellPayload'.repeat(4), `${r * 7}`]) },
        );
      }
      expect(gridTileCache.entryCount).toBeLessThanOrEqual(48);
      expect(gridTileCache.totalBytes).toBeLessThanOrEqual(24 * 1024 * 1024);
      gridTileCache.clear();
      expect(gridTileCache.entryCount).toBe(0);
      expect(gridTileCache.totalBytes).toBe(0);

      // 4) Full release clears all production caches back to zero
      clearAllViewerCaches();
      expect(pdfBytesCache.entryCount).toBe(0);
      expect(pdfBytesCache.totalBytes).toBe(0);
      expect(pdfPageBitmapCache.entryCount).toBe(0);
      expect(pdfPageBitmapCache.totalBytes).toBe(0);
      expect(tableSheetsCache.entryCount).toBe(0);
      expect(tableSheetsCache.totalBytes).toBe(0);
      expect(artifactTextCache.entryCount).toBe(0);
      expect(artifactTextCache.totalBytes).toBe(0);
    } finally {
      clearAllViewerCaches();
    }

    // 5) Monotonic guard: older revision is treated as stale even with newer timestamp
    expect(
      isStaleArtifactVersion(
        { id: 'a1', revision: 5, contentSha256: 'new', updatedAt: 2000 },
        { id: 'a1', revision: 4, contentSha256: 'old', updatedAt: 3000 },
      ),
    ).toBe(true);
    expect(
      isStaleArtifactVersion(
        { id: 'a1', revision: 5, contentSha256: 'old', updatedAt: 2000 },
        { id: 'a1', revision: 6, contentSha256: 'new', updatedAt: 2500 },
      ),
    ).toBe(false);
  });
});
