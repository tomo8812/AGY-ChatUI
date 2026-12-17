import type { QuotaSnapshotRecord } from '../types';

const MAX_MS = 5 * 60_000;
type Action = NonNullable<QuotaSnapshotRecord['accountAction']>;
const deadlines = new WeakMap<Action, { monotonic: number; wall: number }>();
export const verificationClock = () => ({ monotonic: performance.now(), wall: Date.now() });

// Only the private REST response grants a link. Start at request time, not render
// or reception, so network latency and reopening the panel cannot extend its life.
export function observeVerification(
  snapshot: QuotaSnapshotRecord, started: ReturnType<typeof verificationClock>, prior?: QuotaSnapshotRecord | null,
) {
  const action = snapshot.accountAction;
  if (!action?.url) return;
  // Older servers only supply fetchedAt: retain their conservative behavior.
  const anchor = action.remainingMs === undefined ? verificationClock() : started;
  const remaining = action.remainingMs === undefined
    ? snapshot.fetchedAt + MAX_MS - anchor.wall : action.remainingMs;
  if (typeof remaining !== 'number' || !Number.isFinite(remaining) || remaining <= 0 || remaining > MAX_MS) return;
  // Re-reading the same link and snapshot cannot renew a previously known deadline.
  const old = prior && prior.userId === snapshot.userId && prior.fetchedAt === snapshot.fetchedAt &&
    prior.accountAction?.url === action.url ? deadlines.get(prior.accountAction) : undefined;
  deadlines.set(action, {
    monotonic: Math.min(old?.monotonic ?? Infinity, anchor.monotonic + remaining),
    wall: Math.min(old?.wall ?? Infinity, anchor.wall + remaining),
  });
}

export function verificationRemaining(action?: Action) {
  const end = action && deadlines.get(action);
  if (!end) return 0;
  // The monotonic deadline survives wall-clock rollback; the wall deadline covers
  // mobile sleep on engines whose monotonic clock pauses while suspended.
  return Math.max(0, Math.min(end.monotonic - performance.now(), end.wall - Date.now()));
}
