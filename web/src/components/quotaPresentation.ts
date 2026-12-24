import type { QuotaBucket, QuotaSnapshotRecord } from '../types';

const QUOTA_FRESHNESS_MS = 5 * 60_000;

export type QuotaModelMatch = { bucket: QuotaBucket; scope: 'model' | 'shared' };

function normalizeName(name: string | undefined): string {
  return (name ?? '').trim().toLowerCase().replace(/[\s_-]+/g, ' ');
}

function nativeSharedPool(selected: string): string | null {
  // Explicit group labels observed in the CLI usage parser fixtures. Do not
  // infer matches from an arbitrary substring or use another pool as fallback.
  if (/^gemini /.test(selected) && !/(^| )argon( |$)/.test(selected)) return 'gemini models';
  if (/^(claude|gpt) /.test(selected)) return 'claude and gpt models';
  return null;
}

export function formatQuotaWindowLabel(windowLabel: string | undefined, groupName: string): string {
  const raw = (windowLabel ?? '').trim();
  const lower = raw.toLowerCase();
  if (/five[\s-]*hour|5[\s-]*h(?:our|r)?s?\b|5時間/.test(lower)) return '5時間の利用制限';
  if (/weekly|週間/.test(lower)) return '週間利用上限';
  if (!raw || raw === groupName) return '残量';
  return raw;
}

export function quotaModelBuckets(quota: QuotaSnapshotRecord | null, modelId: string): QuotaModelMatch[] {
  const selected = normalizeName(modelId);
  if (!selected || selected === 'unknown' || quota?.status !== 'ok') return [];
  const hasLabel = (bucket: QuotaBucket, label: string) =>
    [bucket.model, bucket.group].some(sourceLabel => normalizeName(sourceLabel) === label);
  const exact = quota.buckets.filter(bucket => hasLabel(bucket, selected));
  if (exact.length) return exact.map(bucket => ({ bucket, scope: 'model' }));

  const shared = nativeSharedPool(selected);
  return shared === null ? []
    : quota.buckets.filter(bucket => hasLabel(bucket, shared)).map(bucket => ({ bucket, scope: 'shared' }));
}

export function quotaRemaining(bucket: QuotaBucket): number | null {
  const value = bucket.remainingPercent;
  return bucket.status !== 'unknown' && value !== null && Number.isFinite(value) && value >= 0 && value <= 100
    ? value : null;
}

export function quotaResetPassed(bucket: QuotaBucket, now = Date.now()): boolean {
  return Boolean(bucket.resetAt && Number.isFinite(Date.parse(bucket.resetAt)) && Date.parse(bucket.resetAt) <= now);
}

export function quotaSnapshotStale(quota: QuotaSnapshotRecord, now = Date.now()): boolean {
  return !Number.isFinite(quota.fetchedAt) || quota.fetchedAt <= 0 || now - quota.fetchedAt >= QUOTA_FRESHNESS_MS;
}
