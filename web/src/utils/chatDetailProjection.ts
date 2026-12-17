import type {
  ChatDetailResponse,
  PendingElicitationRecord,
  PendingPermissionRecord,
  RunRecord,
  SyncEventEnvelope,
} from '../types';

const projectionEventTypes = new Set([
  'message.created', 'run.started', 'run.finished',
  'permission.requested', 'permission.resolved',
  'elicitation.requested', 'elicitation.completed', 'elicitation.resolved',
]);

export function isChatProjectionEvent(event: SyncEventEnvelope): boolean {
  return projectionEventTypes.has(event.type) && (event.type !== 'message.created' || !!event.payload.run);
}

// An HTTP detail is the base, not a replacement for live events received while
// it was in flight. Replay only events not already represented by that snapshot.
export function mergeChatDetailProjection(detail: ChatDetailResponse, events: SyncEventEnvelope[]) {
  let activeRun = detail.activeRun;
  const permissions = new Map(detail.pendingPermissions.map(item => [item.id, item]));
  const elicitations = new Map((detail.pendingElicitations ?? []).map(item => [item.id, item]));
  const hasPending = (runId: string) => [...permissions.values(), ...elicitations.values()].some(item => item.runId === runId);
  const changeRun = (runId: string | null, phase: 'requested' | 'resolved', resume: boolean) => {
    if (!runId || activeRun?.id !== runId) return;
    if (phase === 'requested' && (activeRun.status === 'running' || activeRun.status === 'queued')) {
      activeRun = { ...activeRun, status: 'awaiting_permission' };
    } else if (phase === 'resolved' && resume && activeRun.status === 'awaiting_permission' && !hasPending(runId)) {
      activeRun = { ...activeRun, status: 'running' };
    }
  };
  for (const event of events) {
    if (event.chatId !== detail.chat.id || event.userId !== detail.chat.userId) continue;
    if (detail.projectionUserSeq !== undefined && event.userSeq <= detail.projectionUserSeq) continue;
    const payload = event.payload;
    const mayResume = payload.resumeRun !== false && !payload.hasPendingForRun;
    switch (event.type) {
      case 'message.created':
      case 'run.started': {
        const run = payload.run as RunRecord | undefined;
        if (run?.chatId === detail.chat.id && run.userId === detail.chat.userId) {
          if (event.type === 'message.created' && run.status === 'queued' &&
              activeRun && ['running', 'awaiting_permission'].includes(activeRun.status)) break;
          activeRun = run;
        }
        break;
      }
      case 'run.finished': {
        const run = payload.run as RunRecord | undefined;
        if (run && activeRun?.id === run.id) activeRun = (payload.nextActiveRun as RunRecord | null | undefined) ?? null;
        break;
      }
      case 'permission.requested':
      case 'permission.resolved': {
        const item = payload.permission as PendingPermissionRecord | undefined;
        if (item?.chatId !== detail.chat.id || item.userId !== detail.chat.userId) break;
        const phase = event.type === 'permission.requested' ? 'requested' : 'resolved';
        if (phase === 'requested') permissions.set(item.id, item);
        else permissions.delete(item.id);
        changeRun(item.runId, phase, mayResume);
        break;
      }
      case 'elicitation.requested':
      case 'elicitation.completed':
      case 'elicitation.resolved': {
        const item = payload.elicitation as PendingElicitationRecord | undefined;
        if (item?.chatId !== detail.chat.id || item.userId !== detail.chat.userId) break;
        if (event.type === 'elicitation.completed') {
          if (elicitations.has(item.id)) elicitations.set(item.id, item);
          break;
        }
        const phase = event.type === 'elicitation.requested' ? 'requested' : 'resolved';
        if (phase === 'requested') elicitations.set(item.id, item);
        else elicitations.delete(item.id);
        changeRun(item.runId, phase, mayResume);
        break;
      }
    }
  }
  return {
    activeRun,
    pendingPermissions: [...permissions.values()],
    pendingElicitations: [...elicitations.values()],
  };
}
