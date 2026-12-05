import { useCallback, useRef, useState } from 'react';
import { api } from '../api/client';
import type { RunRecord } from '../types';

export type StopNotice = {
  runId: string;
  wasQueued: boolean;
  phase: 'pending' | 'waiting' | 'unknown' | 'checking' | 'retry' | 'cancelled' | 'completed' | 'ended';
};
type Notice = StopNotice & { ownerId: string; chatId: string; runCreatedAt: number };

function terminal(status: RunRecord['status']): StopNotice['phase'] | undefined {
  if (status === 'cancelled' || status === 'completed') return status;
  return status === 'error' ? 'ended' : undefined;
}

/** The request's UI state is distinct from the run state owned by AGY. */
export function useStopRequests(owner: () => string | null) {
  const current = useRef(new Map<string, Notice>());
  const [notices, setNotices] = useState<ReadonlyMap<string, Notice>>(new Map());
  const update = useCallback((notice: Notice) => {
    const next = new Map(current.current);
    next.delete(notice.chatId);
    next.set(notice.chatId, notice);
    if (next.size > 50) next.delete(next.keys().next().value!);
    current.current = next;
    setNotices(next);
  }, []);
  const clear = useCallback(() => {
    current.current = new Map();
    setNotices(current.current);
  }, []);

  const finish = useCallback((run: RunRecord) => {
    const prior = current.current.get(run.chatId);
    const phase = terminal(run.status);
    if (prior && phase && prior.runId === run.id && prior.ownerId === run.userId && run.userId === owner()) {
      update({ ...prior, phase });
    }
  }, [owner, update]);

  // A replay may be replaced by a snapshot that already includes the
  // terminal answer. Reconcile the exact run without re-sending any request.
  const reconcile = useCallback(async (chatId: string) => {
    const item = current.current.get(chatId);
    if (!item || item.ownerId !== owner() ||
      item.phase === 'cancelled' || item.phase === 'completed' || item.phase === 'ended') return;
    try {
      const { run } = await api.getRun(chatId, item.runId);
      if (item.ownerId === owner() && current.current.get(chatId)?.runId === item.runId &&
        run.id === item.runId && run.chatId === chatId) finish(run);
    } catch {
      // Keep the user's explicit status-check action available.
    }
  }, [owner, finish]);

  const request = useCallback(async (run: RunRecord) => {
    const ownerId = owner();
    if (!ownerId || run.userId !== ownerId || terminal(run.status)) return;
    const prior = current.current.get(run.chatId);
    if (prior?.ownerId === ownerId && prior.runId === run.id && prior.phase !== 'retry') return;
    const item: Notice = { chatId: run.chatId, runId: run.id, runCreatedAt: run.createdAt, ownerId, wasQueued: run.status === 'queued', phase: 'pending' };
    update(item);
    const settle = (phase: Notice['phase']) => {
      if (owner() === ownerId && current.current.get(run.chatId) === item) update({ ...item, phase });
    };
    try {
      const { run: received } = await api.cancelRun(run.chatId, run.id);
      settle(received.id === run.id && received.chatId === run.chatId ? terminal(received.status) ?? 'waiting' : 'unknown');
    } catch {
      // The server may already have accepted the request. Check this exact run first.
      settle('unknown');
    }
  }, [owner, update]);

  const check = useCallback(async (chatId: string, runId: string) => {
    const prior = current.current.get(chatId);
    if (!prior || prior.runId !== runId || prior.ownerId !== owner() ||
      (prior.phase !== 'unknown' && prior.phase !== 'waiting')) return;
    const item: Notice = { ...prior, phase: 'checking' };
    update(item);
    const settle = (phase: Notice['phase']) => {
      if (owner() === item.ownerId && current.current.get(chatId) === item) update({ ...item, phase });
    };
    try {
      const { run } = await api.getRun(chatId, runId);
      settle(run.id === runId && run.chatId === chatId ? terminal(run.status) ?? 'retry' : 'unknown');
    } catch {
      settle('unknown');
    }
  }, [owner, update]);

  return { notices, clear, finish, request, check, reconcile };
}
