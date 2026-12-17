import { afterEach, expect, test, vi } from 'vitest';
import type { QuotaSnapshotRecord } from '../../web/src/types';
import { observeVerification, verificationClock, verificationRemaining } from '../../web/src/utils/verificationLifetime';

const sample = (fetchedAt: number, remainingMs: number): QuotaSnapshotRecord => ({
  userId: 'example', fetchedAt, status: 'unavailable', buckets: [], errorMessage: null, rawSummary: null,
  accountAction: { kind: 'verify-account', url: 'synthetic', remainingMs },
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

test('only a private observation provides time; latency and duplicate snapshots never extend it', () => {
  let monotonic = 0, wall = 100_000_000;
  vi.stubGlobal('performance', { now: () => monotonic });
  vi.spyOn(Date, 'now').mockImplementation(() => wall);
  const first = sample(25, 2000);
  const start = verificationClock();
  expect(verificationRemaining(first.accountAction)).toBe(0);
  monotonic += 300; wall += 300;
  observeVerification(first, start);
  expect(verificationRemaining(first.accountAction)).toBe(1700);
  const replay = sample(25, 2000);
  observeVerification(replay, verificationClock(), first);
  expect(verificationRemaining(replay.accountAction)).toBe(1700);
  wall -= 60_000;
  monotonic += 1800;
  expect(verificationRemaining(replay.accountAction)).toBe(0);
  const newSnapshot = sample(26, 1000);
  observeVerification(newSnapshot, verificationClock(), replay);
  expect(verificationRemaining(newSnapshot.accountAction)).toBe(1000);
  wall += 1001; // Mobile suspend with a stopped monotonic clock.
  expect(verificationRemaining(newSnapshot.accountAction)).toBe(0);
});
