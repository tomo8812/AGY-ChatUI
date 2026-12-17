import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AppConfig } from '../config.js';
import { ArtifactError } from './errors.js';
import type { RuntimeProfile } from './types.js';

export type DocWorkerKind = 'libreoffice' | 'chromium' | 'python' | 'ffmpeg' | 'resvg';

const WORKER_WEIGHTS: Record<DocWorkerKind, number> = {
  libreoffice: 2,
  chromium: 2,
  python: 1,
  ffmpeg: 1,
  resvg: 1,
};

export function getEffectiveTotalMemoryBytes(): number {
  const hostTotal = os.totalmem();
  const constrained = typeof process.constrainedMemory === 'function'
    ? process.constrainedMemory()
    : 0;
  if (Number.isFinite(constrained) && constrained > 0) {
    return Math.min(hostTotal, constrained);
  }
  return hostTotal;
}

function readProcessAvailableMemoryMb(): number | null {
  if (typeof process.availableMemory !== 'function') return null;
  const availBytes = process.availableMemory();
  if (!Number.isFinite(availBytes) || availBytes < 0) return null;
  if (availBytes === 0) {
    const constrained = typeof process.constrainedMemory === 'function'
      ? process.constrainedMemory()
      : 0;
    const hasCgroupLimit = Number.isFinite(constrained) && constrained > 0;
    if (!hasCgroupLimit) return null;
    return 0;
  }
  return Math.floor(availBytes / (1024 * 1024));
}

export function readMemAvailableMb(requireConstrainedHeadroom = false): number | null {
  let procAvailMb: number | null = null;
  try {
    const content = fs.readFileSync('/proc/meminfo', 'utf8');
    const match = /^MemAvailable:\s+(\d+)\s+kB$/m.exec(content);
    if (match) {
      procAvailMb = Math.floor(Number(match[1]) / 1024);
    }
  } catch {
    procAvailMb = null;
  }

  const cgroupAvailMb = readProcessAvailableMemoryMb();
  if (requireConstrainedHeadroom && cgroupAvailMb === null) {
    const constrained = process.constrainedMemory?.() ?? 0;
    if (Number.isFinite(constrained) && constrained > 0) return null;
  }

  if (procAvailMb !== null && cgroupAvailMb !== null) {
    return Math.min(procAvailMb, cgroupAvailMb);
  }
  return cgroupAvailMb ?? procAvailMb;
}

export interface TargetInspectionBudget {
  rssLimitMb: number;
  maxOldSpaceMb: number;
  timeoutMs: number;
  availableMemoryMb: number;
}

/**
 * Computes a dynamic memory & timeout budget for isolated target inspection
 * based on host available memory and actual input workload (§4.2, PERF-01).
 *
 * Replaces any fixed target-inspection input size cap while protecting normal
 * chat, ACP, and existing viewers on low-RAM hosts.
 */
export function computeTargetInspectionBudget(params: {
  inputBytes: number;
  isDocumentOrMedia: boolean;
  minReserveMb?: number;
  memAvailableMb?: number | null;
}): TargetInspectionBudget {
  const inputMb = Math.max(0, params.inputBytes) / (1024 ** 2);
  const physicalAvailable = params.memAvailableMb !== undefined
    ? (params.memAvailableMb ?? Infinity)
    : (readMemAvailableMb() ?? Infinity);
  const processAvailable = readProcessAvailableMemoryMb() ?? Infinity;
  const availableMemoryMb = Math.min(physicalAvailable, processAvailable);
  const reserveMb = params.minReserveMb ?? 256;
  const usableMb = availableMemoryMb - reserveMb;
  const estimatedMinMb = Math.ceil((params.isDocumentOrMedia ? 192 : 128) + inputMb * (params.isDocumentOrMedia ? 2.5 : 2));
  if (usableMb < estimatedMinMb) {
    throw new ArtifactError('RESOURCE_BUSY', '対象の解析に必要なメモリが不足しています。', 503);
  }
  const targetRssMb = Math.ceil((params.isDocumentOrMedia ? 320 : 256) + inputMb * (params.isDocumentOrMedia ? 12 : 8));
  const hostCapMb = Number.isFinite(usableMb) ? Math.floor(usableMb * 0.75) : targetRssMb;
  const rssLimitMb = Math.max(estimatedMinMb, Math.min(targetRssMb, Math.max(estimatedMinMb, hostCapMb)));
  const maxOldSpaceMb = Math.max(256, Math.floor(rssLimitMb * 0.65));
  const timeoutMs = inputMb > 16 ? 60_000 : 30_000;
  return { rssLimitMb, maxOldSpaceMb, timeoutMs, availableMemoryMb };
}

export function detectRuntimeProfile(config: AppConfig, effectiveBytes = getEffectiveTotalMemoryBytes()): RuntimeProfile {
  const explicit = config.installDocRuntime;
  if (['0', 'false', 'no', 'off', 'base', 'base_chatui', 'none'].includes(explicit)) {
    return 'base_chatui';
  }
  if (!fs.existsSync(path.join(config.docRuntimeDir, 'venv/bin/python3'))) {
    return 'base_chatui';
  }
  const totalRamGib = effectiveBytes / (1024 ** 3);
  const forcedCompact = ['1', 'true', 'yes', 'on', 'compact', 'compact_doc_runtime'].includes(explicit);
  const forcedFull = explicit === 'full' || explicit === 'full_runtime';
  if (!forcedCompact && !forcedFull && totalRamGib < 2.2) return 'base_chatui';
  const hasChromium = fs.existsSync(path.join(config.docRuntimeDir, 'playwright'));
  if (!forcedCompact && hasChromium && (forcedFull || totalRamGib >= 3.5)) return 'full_runtime';
  return 'compact_doc_runtime';
}

export interface WorkerMemoryReservation {
  /** Conservative envelope for the child and result handling in the parent. */
  peakMb: number;
  /** High-memory work may start only with known host/cgroup headroom. */
  requiresMeasuredHeadroom: boolean;
}

const MIN_INTERACTIVE_HEADROOM_MB = 512;

/**
 * Weighted concurrency & memory governor exclusively for external doc/media workers.
 * Completely independent from ACP `ExecutionScheduler` so heavy document work never blocks ACP (`PERF-01`, `PERF-02`).
 */
export class ResourceGovernor {
  public readonly maxWeightBudget: number;
  private usedWeight = 0;
  private reservedMb = 0;
  private guardedWorkers = 0;

  constructor(
    private readonly config: AppConfig,
    private readonly memAvailableReader: (requireConstrainedHeadroom?: boolean) => number | null = readMemAvailableMb,
    private readonly effectiveMemoryReader: () => number = getEffectiveTotalMemoryBytes
  ) {
    if (config.docWorkerBudget !== null) {
      this.maxWeightBudget = Math.max(1, config.docWorkerBudget);
    } else {
      const totalRamGb = this.getEffectiveMemoryMb() / 1024;
      this.maxWeightBudget = totalRamGb >= 8 ? 4 : 2;
    }
  }

  getRuntimeProfile(): RuntimeProfile {
    return detectRuntimeProfile(this.config, this.effectiveMemoryReader());
  }

  getEffectiveMemoryMb(): number {
    return Math.floor(this.effectiveMemoryReader() / (1024 * 1024));
  }

  getUsedWeight(): number {
    return this.usedWeight;
  }

  private async ensureMemAvailableForHeavyWorker(kind: DocWorkerKind): Promise<void> {
    if (kind !== 'libreoffice' && kind !== 'chromium') return;
    const threshold = this.config.minMemAvailableMb;
    for (let attempt = 0; attempt < 4; attempt++) {
      const avail = this.memAvailableReader();
      if (avail === null || avail >= threshold) return;
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, 150));
      }
    }
    throw new ArtifactError(
      'RESOURCE_BUSY',
      `利用可能メモリが不足しているため（${threshold}MB未満）、ドキュメント処理を一時待機してください。`,
      503
    );
  }

  private checkReservation(extraMb: number): void {
    const threshold = this.reservedMb + extraMb + Math.max(MIN_INTERACTIVE_HEADROOM_MB, this.config.minMemAvailableMb);
    const available = this.memAvailableReader(true);
    const effectiveTotal = this.getEffectiveMemoryMb();
    if (available === null || !Number.isFinite(available) || !Number.isFinite(effectiveTotal) ||
        Math.min(available, effectiveTotal) < threshold) {
      throw new ArtifactError(
        'RESOURCE_BUSY',
        `ドキュメント処理に必要な空きメモリ（予約と他の処理用の余裕を含め ${threshold} MiB）を確保できません。`,
        503,
      );
    }
  }

  async runWithBudget<T>(
    kind: DocWorkerKind,
    fn: (checkMemoryBeforeSpawn: () => Promise<void>) => Promise<T>,
    reservation?: WorkerMemoryReservation,
  ): Promise<T> {
    const weight = Math.min(WORKER_WEIGHTS[kind], this.maxWeightBudget);
    const reserve = reservation?.peakMb ?? 0;
    const guarded = reservation?.requiresMeasuredHeadroom === true;
    if (!Number.isSafeInteger(reserve) || reserve < 0 || (guarded && reserve === 0)) {
      throw new Error('Invalid document worker memory reservation');
    }
    if (!guarded && this.guardedWorkers === 0) await this.ensureMemAvailableForHeavyWorker(kind);

    if (this.usedWeight + weight > this.maxWeightBudget) {
      throw new ArtifactError(
        'RESOURCE_BUSY',
        'ドキュメント処理の同時実行予算が飽和しているため、しばらく待ってから再試行してください。',
        503,
      );
    }
    // Check and claim without an await: overlapping calls cannot reserve the same
    // headroom. Keeping the whole reservation until close conservatively counts
    // already resident bytes as well; under pressure it is safer to deny than OOM.
    if (guarded || this.guardedWorkers > 0) this.checkReservation(reserve);
    this.usedWeight += weight;
    this.reservedMb += reserve;
    if (guarded) this.guardedWorkers++;
    const beforeSpawn = async () => {
      if (this.guardedWorkers > 0) this.checkReservation(0);
      else await this.ensureMemAvailableForHeavyWorker(kind);
    };

    try {
      await beforeSpawn();
      return await fn(beforeSpawn);
    } finally {
      if (guarded) this.guardedWorkers--;
      this.reservedMb -= reserve;
      this.usedWeight -= weight;
    }
  }
}
