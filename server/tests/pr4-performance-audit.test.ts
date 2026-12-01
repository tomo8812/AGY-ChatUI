import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { describe, it, expect, afterEach } from 'vitest';
import { loadConfig } from '../src/config.js';
import { AppDatabase } from '../src/db/database.js';
import { ResourceGovernor, computeTargetInspectionBudget, detectRuntimeProfile } from '../src/artifacts/resource-governor.js';
import { DocWorkerSandbox } from '../src/artifacts/sandbox-worker.js';
import { PerUserBlobManager } from '../src/artifacts/blob-store.js';
import { ArtifactService } from '../src/artifacts/artifact-service.js';
import { RichContentService } from '../src/rich/rich-content-service.js';
import { SyncHub } from '../src/sync/hub.js';
import { RichStateStore } from '../../web/src/components/shared-ui/RichStateStore.js';
import { ByteLruCache, isStaleArtifactVersion } from '../../web/src/utils/viewerCache.js';
import { createTestServer, registerAndBindAgy } from './helpers/test-harness.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');

describe('PR4 Low-Resource & Performance Audit (PERF-01..PERF-06)', () => {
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

  it('PERF-01: Base ChatUI runs Pure-JS artifacts + Rich UI without doc runtime and safely rejects low-RAM target inspection', async () => {
    const tmp = makeTempDir('agy-pr4-perf01-');
    const config = loadConfig({
      dataRoot: path.join(tmp, 'data'),
      installDocRuntime: 'off',
      docRuntimeDir: path.join(tmp, 'nonexistent-runtime'),
    });
    expect(detectRuntimeProfile(config)).toBe('base_chatui');

    // Low-RAM host (<2.2GB / tight MemAvailable=320MB) safely rejects heavy document target inspection
    expect(() =>
      computeTargetInspectionBudget({
        inputBytes: 12 * 1024 * 1024,
        isDocumentOrMedia: true,
        memAvailableMb: 320,
      }),
    ).toThrow(/メモリが不足/);

    // Normal 12GB host computes a bounded budget cleanly
    const normalBudget = computeTargetInspectionBudget({
      inputBytes: 12 * 1024 * 1024,
      isDocumentOrMedia: true,
      memAvailableMb: 8192,
    });
    expect(normalBudget.rssLimitMb).toBeGreaterThanOrEqual(222);
    expect(normalBudget.timeoutMs).toBe(30_000);

    // Pure-JS artifact + Rich UI work in Base ChatUI with minimal latency & zero external runtime
    const db = new AppDatabase(path.join(tmp, 'data', 'app.db'));
    const syncHub = new SyncHub(db);
    const artifactService = new ArtifactService(config, db, syncHub);
    const richService = new RichContentService(config, db, syncHub, artifactService);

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
      title: 'Base ChatUI Perf',
      workspaceDir: path.join(tmp, 'users', 'perf-u1', 'chats', 'perf-c1'),
      modelId: null,
      effortValue: null,
      projectContextVersion: 0,
    });
    fs.mkdirSync(chat.workspaceDir, { recursive: true });

    const t0 = performance.now();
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

    const rich = richService.createBlock({
      userId: user.id,
      chatId: chat.id,
      title: 'Base Profile Summary',
      document: {
        schemaVersion: 1,
        state: { factor: 2 },
        computed: { doubled: '$state.factor * 10' },
        root: { id: 'root-text', type: 'text', content: { expr: 'concat("Result: ", $computed.doubled)' } },
      },
      actorKind: 'ai',
      actorId: 'mcp',
    });
    expect(rich.block.id).toBeTruthy();
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(5000);

    db.close();

    // Comparative low-RAM non-regression benchmark on a real Base ChatUI server:
    // Compare baseline normal chat + existing artifact read latency & RSS BEFORE vs AFTER
    // Pure-JS artifact edits, Rich UI blocks, and low-RAM (MemAvailable=128MB) heavy-op rejections.
    const srv = await createTestServer({ sandboxMode: 'off', installDocRuntime: '0' });
    cleanups.push(srv.cleanup);
    const { client, userId: baseUserId } = await registerAndBindAgy(srv.baseUrl, 'perf_base_u1', 'perf-base@example.com');
    const chatRes = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Base ACP Check' });
    const baseChatId = chatRes.data.chat.id;

    const runNormalChatTurn = async (seq: number): Promise<number> => {
      const tStart = performance.now();
      const msgRes = await client.request<{ run: { id: string } }>('POST', `/api/chats/${baseChatId}/messages`, {
        text: `Hello Base ChatUI turn ${seq}`,
        clientMessageId: `perf-base-msg-${seq}`,
      });
      expect(msgRes.status).toBe(202);
      const deadline = Date.now() + 10_000;
      let settled = false;
      while (Date.now() < deadline) {
        const detail = await client.request<{ messages: Array<{ role: string; status: string }> }>('GET', `/api/chats/${baseChatId}`);
        const completedCount = detail.data.messages.filter((m) => m.role === 'assistant' && m.status === 'completed').length;
        if (completedCount >= seq) {
          settled = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 40));
      }
      expect(settled).toBe(true);
      return performance.now() - tStart;
    };

    const median = (values: number[]) => {
      const sorted = [...values].sort((a, b) => a - b);
      return sorted[Math.floor(sorted.length / 2)];
    };

    // Existing artifact seed for read latency comparison
    const artRes = await client.request<{ artifact: { id: string; revision: number } }>('POST', `/api/chats/${baseChatId}/artifacts`, {
      relPath: 'sample.ts',
      contentBase64: Buffer.from('line1\ntargetLine\nline3\n').toString('base64'),
    });
    expect(artRes.status).toBe(201);
    const sampleArtId = artRes.data.artifact.id;

    const measureArtifactReads = async (count: number): Promise<number> => {
      const latencies: number[] = [];
      for (let i = 0; i < count; i++) {
        const tStart = performance.now();
        const rawRead = await client.request<string>('GET', `/api/files/${sampleArtId}/content`);
        expect(rawRead.status).toBe(200);
        expect(rawRead.data).toContain('targetLine');
        latencies.push(performance.now() - tStart);
      }
      return median(latencies);
    };

    // Phase 1: Baseline normal chat & existing artifact read (before Rich UI / Pure-JS / low-RAM pressure)
    const baselineChatLatencies = [
      await runNormalChatTurn(1),
      await runNormalChatTurn(2),
      await runNormalChatTurn(3),
    ];
    const baselineChatMedianMs = median(baselineChatLatencies);
    const baselineReadMedianMs = await measureArtifactReads(8);
    const baselineRssMb = process.memoryUsage().rss / (1024 * 1024);

    // Phase 2: Pure-JS artifacts + Rich UI blocks + low-RAM rejection pressure
    for (let i = 0; i < 5; i++) {
      const createdArt = await client.request<{ artifact: { id: string } }>('POST', `/api/chats/${baseChatId}/artifacts`, {
        relPath: `note-${i}.md`,
        contentBase64: Buffer.from(`# Note ${i}\n\nBase ChatUI payload ${i}\n`).toString('base64'),
      });
      expect(createdArt.status).toBe(201);
      srv.ctx.richContentService.createBlock({
        userId: baseUserId,
        chatId: baseChatId,
        document: {
          schemaVersion: 1,
          title: `Base Rich ${i}`,
          state: { n: i + 1 },
          computed: { v: '$state.n * 5' },
          root: { id: `r-${i}`, type: 'text', content: { expr: 'concat("Val: ", $computed.v)' } },
        },
        tentativeMessageId: null,
      });
    }
    const lowRamGovernor = new ResourceGovernor(config, () => 128);
    await expect(lowRamGovernor.runWithBudget('libreoffice', async () => 'nope')).rejects.toMatchObject({
      statusCode: 503,
      code: 'RESOURCE_BUSY',
    });

    // Pure-JS target resolution on Base ChatUI
    const targetHashes = await client.request<{
      expectedSnippetHash: string;
      contextBeforeHash: string;
      contextAfterHash: string;
      occurrenceIndex: number;
    }>('GET', `/api/files/${sampleArtId}/range?targetHashes=true&startLine=2&endLine=2`);
    expect(targetHashes.status).toBe(200);
    const resolved = await client.request<{ resolution: { status: string } }>(
      'POST',
      `/api/files/${sampleArtId}/resolve-target`,
      {
        selector: {
          kind: 'code_line_range',
          baseRevision: artRes.data.artifact.revision,
          startLine: 2,
          endLine: 2,
          expectedSnippetHash: targetHashes.data.expectedSnippetHash,
          contextBeforeHash: targetHashes.data.contextBeforeHash,
          contextAfterHash: targetHashes.data.contextAfterHash,
          occurrenceIndex: targetHashes.data.occurrenceIndex,
        },
        baseRevision: artRes.data.artifact.revision,
        snippetHint: 'targetLine',
      }
    );
    expect(resolved.status).toBe(200);
    expect(resolved.data.resolution.status).toBe('resolved');

    // Phase 3: Post-load comparative measurement — normal chat & existing reads MUST NOT regress
    const postLoadChatLatencies = [
      await runNormalChatTurn(4),
      await runNormalChatTurn(5),
      await runNormalChatTurn(6),
    ];
    const postLoadChatMedianMs = median(postLoadChatLatencies);
    const postLoadReadMedianMs = await measureArtifactReads(8);
    const postLoadRssMb = process.memoryUsage().rss / (1024 * 1024);

    expect(postLoadChatMedianMs).toBeLessThan(5_000);
    expect(postLoadChatMedianMs).toBeLessThanOrEqual(Math.max(baselineChatMedianMs * 2.5, baselineChatMedianMs + 500));
    expect(postLoadReadMedianMs).toBeLessThan(500);
    expect(postLoadReadMedianMs).toBeLessThanOrEqual(Math.max(baselineReadMedianMs * 3, baselineReadMedianMs + 50));
    expect(postLoadRssMb - baselineRssMb).toBeLessThan(128);
  });

  it('PERF-02: ResourceGovernor enforces weighted concurrency budget, queues bursts, and real DocWorkerSandbox enforces timeout, RSS kill & cleanup', async () => {
    const tmp = makeTempDir('agy-pr4-perf02-');
    const config = loadConfig({
      dataRoot: path.join(tmp, 'data'),
      docWorkerBudget: 2,
      minMemAvailableMb: 256,
      sandboxMode: 'off',
      allowUnsandboxedDocWorkers: true,
    });

    // Rejects when MemAvailable is below reserve
    const lowMemGovernor = new ResourceGovernor(config, () => 128);
    await expect(lowMemGovernor.runWithBudget('libreoffice', async () => 'nope')).rejects.toThrow(/利用可能メモリが不足/);
    expect(lowMemGovernor.getUsedWeight()).toBe(0);

    // Enforces weighted slot exclusivity (libreoffice weight=2 blocks python weight=1 until released)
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

    const secondDone = governor.runWithBudget('python', async () => {
      events.push('py-start');
      return 'py';
    });

    await new Promise((r) => setTimeout(r, 15));
    expect(events).toEqual(['lo-start']);

    releaseFirst();
    const [r1, r2] = await Promise.all([firstDone, secondDone]);
    expect([r1, r2]).toEqual(['lo', 'py']);
    expect(events).toEqual(['lo-start', 'lo-end', 'py-start']);
    expect(governor.getUsedWeight()).toBe(0);

    // Releases weight even if task throws
    await expect(
      governor.runWithBudget('python', async () => {
        throw new Error('simulated worker crash');
      }),
    ).rejects.toThrow('simulated worker crash');
    expect(governor.getUsedWeight()).toBe(0);

    // Real DocWorkerSandbox child process timeout + slot release + server survival
    const sandbox = new DocWorkerSandbox(config, governor);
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

    // Real DocWorkerSandbox 250ms RSS watchdog forced kill + slot release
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
  });

  it('PERF-03: Web production bundle uses React.lazy code splitting to keep initial entry chunk bounded', () => {
    const assetsDir = path.join(REPO_ROOT, 'web', 'dist', 'assets');
    expect(fs.existsSync(assetsDir), 'web/dist/assets must exist (run npm run build before running PERF-03)').toBe(true);
    const files = fs.readdirSync(assetsDir).filter((f) => f.endsWith('.js'));
    const entry = files.find((f) => /^index-[^.]+\.js$/.test(f));
    expect(entry, 'main index-*.js entry chunk must exist').toBeTruthy();

    const entryBytes = fs.readFileSync(path.join(assetsDir, entry!));
    const entryGzipKb = zlib.gzipSync(entryBytes).length / 1024;
    expect(entryBytes.length / 1024).toBeLessThan(500);
    expect(entryGzipKb).toBeLessThan(150);

    const expectedLazyPrefixes = [
      'ArtifactWorkspace-',
      'RichBlockCard-',
      'DocxModule-',
      'GridModule-',
      'SourceEditor-',
      'PdfCanvasCore-',
    ];
    for (const prefix of expectedLazyPrefixes) {
      expect(
        files.some((f) => f.startsWith(prefix)),
        `expected lazy chunk starting with ${prefix}`,
      ).toBe(true);
    }
  });

  it('PERF-04: RichStateStore isolates key-scoped subscriptions and sustains 1,000 slider updates with low latency', () => {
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

    const t0 = performance.now();
    for (let i = 1; i <= 1000; i += 1) {
      store.set('slider', i);
    }
    const elapsedMs = performance.now() - t0;

    expect(sliderHits).toBe(1000);
    expect(unrelatedHits).toBe(0);
    expect(store.getSnapshot().computed.scaled).toBe(3001);
    expect(elapsedMs).toBeLessThan(1500);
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

  it('PERF-06: ByteLruCache bounds memory under 200-item churn and monotonic version guard blocks stale overwrites', () => {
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

    // Monotonic guard: older revision is treated as stale even with newer timestamp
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
