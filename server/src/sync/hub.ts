import crypto from 'node:crypto';
import type { WebSocket } from 'ws';
import type { AppDatabase } from '../db/database.js';
import type { SyncEventEnvelope } from '../types.js';

const VISIBLE_PRESENCE_TTL_MS = 45_000;

interface SocketRegistration {
  userId: string;
  sessionIdHash: string;
  clientId: string;
  ws: WebSocket;
  isAuthorized?: () => boolean;
  visible: boolean;
  pushEndpoint: string | null;
  lastVisibleHeartbeatAt: number;
  lastSentUserSeq: number;
}

export class SyncHub {
  private readonly connections = new Map<string, Set<SocketRegistration>>();

  constructor(
    private readonly db: AppDatabase,
    private readonly buildId = 'dev',
    private readonly appVersion = '1.0.0'
  ) {}

  registerConnection(params: {
    userId: string;
    sessionIdHash: string;
    clientId: string;
    ws: WebSocket;
    isAuthorized?: () => boolean;
    sinceSeq?: number;
    sinceUserSeq?: number;
  }): () => void {
    const reg: SocketRegistration = {
      userId: params.userId,
      sessionIdHash: params.sessionIdHash,
      clientId: params.clientId,
      ws: params.ws,
      isAuthorized: params.isAuthorized,
      visible: false,
      pushEndpoint: null,
      lastVisibleHeartbeatAt: 0,
      lastSentUserSeq: 0,
    };

    let set = this.connections.get(params.userId);
    if (!set) {
      set = new Set();
      this.connections.set(params.userId, set);
    }
    set.add(reg);

    // Send catchup or full-resync instruction scoped strictly to this authenticated userId
    this.sendReplayHello(reg, params.sinceSeq ?? 0, params.sinceUserSeq);

    return () => {
      const current = this.connections.get(params.userId);
      if (current) {
        current.delete(reg);
        if (current.size === 0) {
          this.connections.delete(params.userId);
        }
      }
    };
  }

  getLatestUserSyncSeq(userId: string): number {
    return this.db.getLatestUserSyncSeq(userId);
  }

  updatePresence(params: {
    userId: string;
    ws: WebSocket;
    visible: boolean;
    pushEndpoint?: string | null;
  }): void {
    const set = this.connections.get(params.userId);
    if (!set) return;
    for (const reg of set) {
      if (reg.ws === params.ws) {
        reg.visible = params.visible;
        if (params.pushEndpoint !== undefined) {
          reg.pushEndpoint = params.pushEndpoint ? params.pushEndpoint.trim() : null;
        }
        reg.lastVisibleHeartbeatAt = params.visible ? Date.now() : 0;
        break;
      }
    }
  }

  touchVisibleHeartbeat(userId: string, ws: WebSocket, visible?: boolean): void {
    const set = this.connections.get(userId);
    if (!set) return;
    for (const reg of set) {
      if (reg.ws === ws) {
        if (typeof visible === 'boolean') {
          reg.visible = visible;
        }
        reg.lastVisibleHeartbeatAt = reg.visible ? Date.now() : 0;
        break;
      }
    }
  }

  getVisiblePushEndpoints(userId: string): Set<string> {
    const result = new Set<string>();
    const set = this.connections.get(userId);
    if (!set || set.size === 0) return result;
    const now = Date.now();
    for (const reg of set) {
      if (
        reg.ws.readyState === 1 &&
        reg.visible &&
        reg.pushEndpoint &&
        now - reg.lastVisibleHeartbeatAt < VISIBLE_PRESENCE_TTL_MS
      ) {
        result.add(reg.pushEndpoint);
      }
    }
    return result;
  }

  private sendReplayHello(reg: SocketRegistration, sinceSeq: number, sinceUserSeq?: number): void {
    const replay =
      sinceUserSeq !== undefined
        ? this.db.getSyncEventsSinceUserSeq(reg.userId, sinceUserSeq)
        : this.db.getSyncEventsSince(reg.userId, sinceSeq);
    const { events, truncated, latestSeq, latestUserSeq } = replay;
    reg.lastSentUserSeq = truncated
      ? latestUserSeq
      : events.length > 0
        ? events[events.length - 1].userSeq
        : latestUserSeq;
    this.safeSend(reg, {
      kind: 'hello',
      userId: reg.userId,
      clientId: reg.clientId,
      buildId: this.buildId,
      version: this.appVersion,
      latestSeq,
      latestUserSeq,
      resyncRequired: truncated,
      events: truncated ? [] : events,
    });
  }

  /** Broadcast an already-persisted outbox event (e.g., committed in ArtifactService Stage T6). */
  broadcastPersistedEvent(envelope: SyncEventEnvelope): void {
    if (envelope.userSeq % 100 === 0 && !this.db.db.isTransaction) {
      this.db.pruneSyncEvents(envelope.userId);
    }
    const set = this.connections.get(envelope.userId);
    if (!set || set.size === 0) return;
    const json = JSON.stringify({
      kind: 'event',
      event: envelope,
    });
    for (const reg of set) {
      if (reg.userId !== envelope.userId) continue;
      if (this.maySend(reg)) {
        try {
          reg.ws.send(json);
          if (envelope.userSeq > reg.lastSentUserSeq) {
            reg.lastSentUserSeq = envelope.userSeq;
          }
        } catch {
          // cleaned up on close
        }
      }
    }
  }

  emitDurable(params: {
    userId: string;
    type: string;
    chatId?: string | null;
    projectId?: string | null;
    runId?: string | null;
    payload: unknown;
  }): SyncEventEnvelope {
    const envelope = this.db.appendSyncEvent({
      userId: params.userId,
      eventId: crypto.randomUUID(),
      type: params.type,
      chatId: params.chatId,
      projectId: params.projectId,
      runId: params.runId,
      payload: params.payload,
    });

    this.broadcastPersistedEvent(envelope);
    return envelope;
  }

  emitEphemeral(params: {
    userId: string;
    type: string;
    chatId?: string | null;
    runId?: string | null;
    payload: unknown;
  }): void {
    this.broadcastToUser(params.userId, {
      kind: 'ephemeral',
      event: {
        eventId: crypto.randomUUID(),
        userId: params.userId,
        type: params.type,
        chatId: params.chatId ?? null,
        runId: params.runId ?? null,
        payload: params.payload,
        createdAt: Date.now(),
      },
    });
  }

  disconnectSession(userId: string, sessionIdHash: string, reason = 'logged_out'): void {
    const set = this.connections.get(userId);
    if (!set) return;
    for (const reg of [...set]) {
      if (reg.sessionIdHash === sessionIdHash) {
        try {
          reg.ws.close(4001, reason);
        } catch {
          // ignore
        }
        set.delete(reg);
      }
    }
    if (set.size === 0) this.connections.delete(userId);
  }

  disconnectAllForUser(userId: string, reason = 'session_revoked'): void {
    const set = this.connections.get(userId);
    if (!set) return;
    for (const reg of [...set]) {
      try {
        reg.ws.close(4001, reason);
      } catch {
        // ignore
      }
    }
    this.connections.delete(userId);
  }

  getConnectedClientCount(userId: string): number {
    return this.connections.get(userId)?.size ?? 0;
  }

  private broadcastToUser(userId: string, message: unknown): void {
    const set = this.connections.get(userId);
    if (!set || set.size === 0) return;
    const json = JSON.stringify(message);
    for (const reg of set) {
      if (reg.userId !== userId) continue; // Defensive boundary check
      if (this.maySend(reg)) {
        try {
          reg.ws.send(json);
        } catch {
          // cleaned up on close
        }
      }
    }
  }

  private maySend(reg: SocketRegistration): boolean {
    if (reg.ws.readyState !== 1) return false;
    if (!reg.isAuthorized) return true;
    try {
      if (reg.isAuthorized()) return true;
    } catch {
      // Authentication failure is equivalent to revocation for this socket.
    }
    reg.ws.close(4403, 'beta_session_revoked');
    return false;
  }

  private safeSend(reg: SocketRegistration, message: unknown): void {
    if (this.maySend(reg)) {
      try {
        reg.ws.send(JSON.stringify(message));
      } catch {
        // ignore
      }
    }
  }
}
