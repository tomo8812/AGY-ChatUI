import type { QuotaBucket, QuotaSnapshotRecord } from '../types';

const QUOTA_FRESHNESS_MS = 5 * 60_000;

export function quotaModelBuckets(quota: QuotaSnapshotRecord | null, modelId: string): QuotaBucket[] {
  const selected = modelId.trim().toLowerCase();
  if (!selected || selected === 'unknown' || quota?.status !== 'ok') return [];
  return quota.buckets.filter(bucket =>
    [bucket.model, bucket.group].some(sourceLabel => sourceLabel?.trim().toLowerCase() === selected));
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
