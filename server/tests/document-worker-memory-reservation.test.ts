import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { ResourceGovernor, type WorkerMemoryReservation } from '../src/artifacts/resource-governor.js';
import { DocWorkerSandbox, FULL_CHROMIUM_RSS_LIMIT_MB, resolveDocumentWorkerRssMb } from '../src/artifacts/sandbox-worker.js';

const MiB = 1024 * 1024;
const chrome: WorkerMemoryReservation = { peakMb: FULL_CHROMIUM_RSS_LIMIT_MB + 512, requiresMeasuredHeadroom: true };
const normal: WorkerMemoryReservation = { peakMb: 512, requiresMeasuredHeadroom: false };
const floor = 512 + chrome.peakMb;
const busy = { code: 'RESOURCE_BUSY', statusCode: 503 };
const config = (weight = 4) => loadConfig({ docWorkerBudget: weight, minMemAvailableMb: 400 });
function gate() {
  let release = () => {};
  const wait = new Promise<void>((resolve) => { release = resolve; });
  return { wait, release };
}

describe('Full Chromium memory admission', () => {
  it('leaves lower memory profiles and other formats at the existing bounds', () => {
    expect(resolveDocumentWorkerRssMb('chromium', false, 8192)).toBe(512);
    expect(resolveDocumentWorkerRssMb('chromium', true, 1024)).toBe(512);
    expect(resolveDocumentWorkerRssMb('chromium', true, 3583)).toBe(512);
    expect(resolveDocumentWorkerRssMb('chromium', true, 3584)).toBe(FULL_CHROMIUM_RSS_LIMIT_MB);
    expect(resolveDocumentWorkerRssMb('libreoffice', true, 8192)).toBe(768);
    expect(resolveDocumentWorkerRssMb('python', true, 8192)).toBe(512);
    expect(resolveDocumentWorkerRssMb('chromium', true, 8192, 20)).toBe(20);
  });
  it('rejects unknown and one MiB below the floor; allows exactly at and above it', async () => {
    let avail: number | null = null;
    const strictReads: boolean[] = [];
    const gov = new ResourceGovernor(config(), (strict) => { strictReads.push(!!strict); return avail; }, () => 4096 * MiB);
    let calls = 0;
    const run = () => gov.runWithBudget('chromium', async () => ++calls, chrome);
    for (const unavailable of [null, Number.NaN, floor - 1]) {
      avail = unavailable;
      await expect(run()).rejects.toMatchObject(busy);
      expect(gov.getUsedWeight()).toBe(0);
    }
    avail = floor;
    await expect(run()).resolves.toBe(1);
    avail = floor + 1;
    await expect(run()).resolves.toBe(2);
    expect(strictReads.every(Boolean)).toBe(true);
  });
  it('rejects insufficient effective total even if a host reading reports ample free memory', async () => {
    const gov = new ResourceGovernor(config(), () => 8192, () => 1024 * MiB);
    await expect(gov.runWithBudget('chromium', async () => 'unexpected', chrome)).rejects.toMatchObject(busy);
  });
  it('honors the operator headroom value when it is higher than the guard floor', async () => {
    const gov = new ResourceGovernor(loadConfig({ docWorkerBudget: 4, minMemAvailableMb: 700 }),
      () => chrome.peakMb + 699, () => 4096 * MiB);
    await expect(gov.runWithBudget('chromium', async () => 'unexpected', chrome)).rejects.toMatchObject(busy);
  });
  it('serializes reservation admission when two callers arrive in the same turn', async () => {
    const gov = new ResourceGovernor(config(), () => floor, () => 8192 * MiB);
    const held = gate();
    const first = gov.runWithBudget('chromium', async () => { await held.wait; return 'first'; }, chrome);
    try {
      await expect(gov.runWithBudget('chromium', async () => 'unexpected', chrome)).rejects.toMatchObject(busy);
      expect(gov.getUsedWeight()).toBe(2);
    } finally {
      held.release();
      await expect(first).resolves.toBe('first');
    }
    expect(gov.getUsedWeight()).toBe(0);
    await expect(gov.runWithBudget('chromium', async () => 'retry', chrome)).resolves.toBe('retry');
  });
  it('allows two browser jobs only with both envelopes and weight capacity', async () => {
    const gov = new ResourceGovernor(config(), () => floor + chrome.peakMb, () => 8192 * MiB);
    const held = gate();
    const first = gov.runWithBudget('chromium', async () => { await held.wait; return 'first'; }, chrome);
    try {
      await expect(gov.runWithBudget('chromium', async () => 'second', chrome)).resolves.toBe('second');
    } finally {
      held.release();
      await first;
    }
    expect(gov.getUsedWeight()).toBe(0);
  });
  it('accounts for existing ordinary work and protects reserved memory from later arrivals', async () => {
    const gov = new ResourceGovernor(config(), () => floor, () => 8192 * MiB);
    const ordinary = gate();
    const ordinaryStarted = gate();
    const first = gov.runWithBudget('python', async () => { ordinaryStarted.release(); await ordinary.wait; }, normal);
    await ordinaryStarted.wait;
    try {
      await expect(gov.runWithBudget('chromium', async () => 'unexpected', chrome)).rejects.toMatchObject(busy);
    } finally {
      ordinary.release();
      await first;
    }
    const heavy = gate();
    const second = gov.runWithBudget('chromium', async () => heavy.wait, chrome);
    try {
      await expect(gov.runWithBudget('python', async () => 'unexpected', normal)).rejects.toMatchObject(busy);
    } finally {
      heavy.release();
      await second;
    }
    await expect(gov.runWithBudget('python', async () => 'normal', normal)).resolves.toBe('normal');
  });
  it('rechecks after staging and releases the budget on failed start and failed work', async () => {
    let avail = floor;
    const gov = new ResourceGovernor(config(), () => avail, () => 4096 * MiB);
    await expect(gov.runWithBudget('chromium', async (beforeSpawn) => {
      avail--;
      await beforeSpawn();
      return 'unexpected';
    }, chrome)).rejects.toMatchObject(busy);
    expect(gov.getUsedWeight()).toBe(0);
    avail++;
    await expect(gov.runWithBudget('chromium', async () => { throw Error('test error'); }, chrome)).rejects.toThrow('test error');
    expect(gov.getUsedWeight()).toBe(0);
    await expect(gov.runWithBudget('chromium', async () => 'recovered', chrome)).resolves.toBe('recovered');
  });

  it('wires Full default browser selection to the sandbox result reservation', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-chromium-memory-test-'));
    try {
      fs.mkdirSync(path.join(dir, 'venv/bin'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'playwright'));
      fs.writeFileSync(path.join(dir, 'venv/bin/python3'), '');
      const app = loadConfig({
        docRuntimeDir: dir, docWorkerBudget: 2, installDocRuntime: 'full',
        sandboxMode: 'off', allowUnsandboxedDocWorkers: true, minMemAvailableMb: 400,
      });
      let available = floor - 1;
      const governor = new ResourceGovernor(app, () => available, () => 3584 * MiB);
      const sandbox = new DocWorkerSandbox(app, governor);
      const run = () => sandbox.run({
        kind: 'chromium', command: process.execPath,
        args: ['-e', "require('node:fs').writeFileSync(require('node:path').join(process.env.AGY_WORKER_OUT_DIR, 'result'), 'ok')"],
        expectedOutputRelPath: 'result',
      });
      // Synthetic test of the admission/wiring only; live Chromium and
      // bwrap assertions remain independent and run in their own tests.
      await expect(run()).rejects.toMatchObject(busy);
      available++;
      const output = await run();
      expect(output.outputBuffer?.toString('utf8')).toBe('ok');
      expect(governor.getUsedWeight()).toBe(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
