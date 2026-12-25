import crypto from 'node:crypto';
import { ArtifactError } from '../artifacts/errors.js';
import type { AppConfig } from '../config.js';
import type { AppDatabase } from '../db/database.js';
import type { PushNotificationService } from '../notifications/web-push.js';
import type { SyncHub } from '../sync/hub.js';
import type { AttachmentRef, ChatRecord, MessageRecord, RunRecord, SyncEventEnvelope } from '../types.js';
import {
  AcpShuttingDownError,
  AttachmentPrepareError,
  SessionRestoreError,
  workspaceRecoveryError,
  type AcpClientManager,
} from './client-manager.js';
import { BuiltinReadinessError } from './builtin-readiness.js';
import type { QuotaService } from './quota-service.js';

interface QueuedTurnJob {
  runId: string;
  userId: string;
  chatId: string;
  userMessageId: string;
  assistantMessageId: string;
  userText: string;
  attachments: AttachmentRef[];
  abortController: AbortController;
  enqueuedAt: number;
}

export function projectContextRefreshError(): ArtifactError {
  return new ArtifactError(
    'PROJECT_CONTEXT_REFRESH_BUSY',
    'このチャットのプロジェクト情報を更新中です。処理が終わってから再試行してください。',
    409
  );
}

export class ExecutionScheduler {
  private readonly queue: QueuedTurnJob[] = [];
  private readonly activeJobs = new Map<string, QueuedTurnJob>(); // runId -> job
  private readonly activeChatIds = new Set<string>();
  private readonly deletingChatIds = new Set<string>();
  private readonly refreshingProjectChatIds = new Set<string>();
  private readonly activeByUser = new Map<string, number>();
  private lastScheduledUserIndex = 0;
  private closing = false;
  private acceptingTurns = true;
  private readonly pendingWork = new Set<Promise<void>>();
  private backgroundFailure: unknown;

  constructor(
    private readonly config: AppConfig,
    private readonly db: AppDatabase,
    private readonly hub: SyncHub,
    private readonly acp: AcpClientManager,
    private readonly pushService?: PushNotificationService,
    private readonly quotaService?: QuotaService
  ) {
    this.acp.onBackgroundWorkspaceReady(() => this.pump());
  }

  stopScheduling(): void {
    this.closing = true;
  }

  beginShutdown(): void {
    this.acceptingTurns = false;
    this.stopScheduling();
  }

  // The native slot is released as soon as a turn finishes, but adoption,
  // notification and quota work may still use the DB. Closing a slot is not
  // a completion receipt for those tasks.
  private trackWork(work: Promise<unknown>): void {
    const tracked = work.then(() => {}, (error: unknown) => {
      this.backgroundFailure ??= error;
      console.error('[scheduler] Unexpected background failure:', error);
    }).finally(() => { this.pendingWork.delete(tracked); });
    this.pendingWork.add(tracked);
  }

  async drain(): Promise<void> {
    while (this.pendingWork.size) await Promise.all([...this.pendingWork]);
    if (this.backgroundFailure !== undefined) throw this.backgroundFailure;
  }

  findDeduplicatedTurn(
    userId: string,
    chatId: string,
    clientMessageId: string
  ): {
    userMessage: MessageRecord;
    assistantMessage: MessageRecord;
    run: RunRecord;
    chat: ChatRecord;
    deduplicated: true;
  } | null {
    const existingUserMsg = this.db.findMessageByClientId(userId, chatId, clientMessageId);
    if (!existingUserMsg || !existingUserMsg.runId) return null;
    const existingRun = this.db.getRun(userId, existingUserMsg.runId);
    if (!existingRun) return null;
    const existingAssistant = this.db.getMessage(userId, existingRun.assistantMessageId);
    const existingChat = this.db.getChat(userId, chatId);
    if (!existingAssistant || !existingChat) return null;
    return {
      userMessage: existingUserMsg,
      assistantMessage: existingAssistant,
      run: existingRun,
      chat: existingChat,
      deduplicated: true,
    };
  }

  enqueueTurn(params: {
    userId: string;
    chatId: string;
    userText: string;
    attachments: AttachmentRef[];
    clientMessageId?: string | null;
    persistWithMessage?: (messageId: string) => SyncEventEnvelope;
  }): {
    userMessage: MessageRecord;
    assistantMessage: MessageRecord;
    run: RunRecord;
    chat: ChatRecord;
    deduplicated: boolean;
  } {
    // Idempotency across reconnects / dual device taps
    if (params.clientMessageId) {
      const existing = this.findDeduplicatedTurn(params.userId, params.chatId, params.clientMessageId);
      if (existing) return existing;
    }

    if (!this.acceptingTurns) throw new AcpShuttingDownError();
    const chat = this.db.getChat(params.userId, params.chatId);
    if (!chat) throw new Error('Chat not found');
    if (this.isRefreshingProjectContext(params.chatId)) throw projectContextRefreshError();
    if (this.acp.isWorkspaceRecoveryBlocked(params.userId, params.chatId)) throw workspaceRecoveryError();

    const profile = this.db.getAgyProfile(params.userId);
    if (!profile || profile.authStatus !== 'authenticated') {
      throw new Error('Antigravity認証が完了していないため送信できません。');
    }

    const now = Date.now();
    // Sites compares assistant and stopped-run createdAt with a strict >.
    // Use one ordered creation stamp per turn while leaving ACP times on the wall clock.
    const createdAt = Math.max(now, chat.lastMessageAt + 1);
    const runId = crypto.randomUUID();
    const userMessageId = crypto.randomUUID();
    const assistantMessageId = crypto.randomUUID();
    const queuePosition = this.queue.length + 1;

    let userMessage: MessageRecord;
    let updatedChat: ChatRecord;
    let messageEvent: SyncEventEnvelope;
    let relatedEvent: SyncEventEnvelope | undefined;
    this.db.db.exec('BEGIN IMMEDIATE;');
    try {
      userMessage = this.db.createMessage({
        id: userMessageId,
        chatId: params.chatId,
        userId: params.userId,
        clientMessageId: params.clientMessageId,
        role: 'user',
        contentText: params.userText,
        attachments: params.attachments,
        status: 'completed',
        runId,
        createdAt,
      });

      const assistantMessage = this.db.createMessage({
        id: assistantMessageId,
        chatId: params.chatId,
        userId: params.userId,
        role: 'assistant',
        contentText: '',
        status: 'queued',
        runId,
        createdAt,
      });

      const run = this.db.createRun({
        id: runId,
        chatId: params.chatId,
        userId: params.userId,
        userMessageId,
        assistantMessageId,
        status: 'queued',
        queuePosition,
        modelId: chat.modelId,
        effortValue: chat.effortValue,
        createdAt,
      });

      updatedChat = this.db.updateChat(params.userId, params.chatId, {
        lastMessageAt: createdAt,
        title:
          chat.title === '新しいチャット' && params.userText.trim()
            ? params.userText.trim().slice(0, 48)
            : undefined,
      })!;

      messageEvent = this.db.insertSyncEventInTx({
        eventId: crypto.randomUUID(),
        userId: params.userId,
        type: 'message.created',
        chatId: params.chatId,
        runId,
        payload: {
          messages: [userMessage, assistantMessage],
          run,
          chat: updatedChat,
        },
      });

      relatedEvent = params.persistWithMessage?.(userMessageId);
      this.db.db.exec('COMMIT;');
    } catch (error) {
      this.db.db.exec('ROLLBACK;');
      throw error;
    }
    this.hub.broadcastPersistedEvent(messageEvent);
    if (relatedEvent) this.hub.broadcastPersistedEvent(relatedEvent);

    const job: QueuedTurnJob = {
      runId,
      userId: params.userId,
      chatId: params.chatId,
      userMessageId,
      assistantMessageId,
      userText: params.userText,
      attachments: params.attachments,
      abortController: new AbortController(),
      enqueuedAt: now,
    };

    this.queue.push(job);
    this.pump();

    return {
      userMessage,
      assistantMessage: this.db.getMessage(params.userId, assistantMessageId)!,
      run: this.db.getRun(params.userId, runId)!,
      chat: updatedChat,
      deduplicated: false,
    };
  }

  async cancelRun(userId: string, chatId: string, runId: string): Promise<RunRecord | null> {
    const run = this.db.getRun(userId, runId);
    if (!run || run.chatId !== chatId || run.userId !== userId) {
      return null;
    }

    // Remove cleanly if still queued
    const qIdx = this.queue.findIndex((j) => j.runId === runId && j.userId === userId);
    if (qIdx >= 0) {
      const [removed] = this.queue.splice(qIdx, 1);
      removed.abortController.abort();
      const now = Date.now();
      const nextRun = this.db.updateRun(userId, runId, {
        status: 'cancelled',
        queuePosition: 0,
        stopReason: 'cancelled',
        finishedAt: now,
      })!;
      const nextMsg = this.db.updateMessage(userId, removed.assistantMessageId, { status: 'cancelled' })!;
      const nextActiveRun = this.db.getActiveRunForChat(userId, chatId);
      this.hub.emitDurable({
        userId,
        type: 'run.finished',
        chatId,
        runId,
        payload: { run: nextRun, message: nextMsg, nextActiveRun },
      });
      this.notifyQueuePositions();
      return nextRun;
    }

    // Active run -> abort and trigger ACP cancel notification
    const active = this.activeJobs.get(runId);
    if (active && active.userId === userId) {
      active.abortController.abort();
      await this.acp.cancelTurn(userId, chatId, runId);
      return this.db.getRun(userId, runId);
    }

    return run;
  }

  /** Fence a workspace deletion against queued prompts, including the handoff-release callback. */
  async withChatDeletion(userId: string, chatId: string, remove: () => Promise<void>): Promise<boolean> {
    if (this.deletingChatIds.has(chatId) || this.isRefreshingProjectContext(chatId)) return false;
    this.deletingChatIds.add(chatId);
    try {
      const active = this.db.getActiveRunForChat(userId, chatId);
      if (active && active.status !== 'queued') await this.cancelRun(userId, chatId, active.id);
      await this.acp.stopChatWorker(userId, chatId);
      await remove();
      return true;
    } finally {
      if (!this.db.getChat(userId, chatId)) {
        // The deletion transaction cascades persisted runs/messages. Remove their
        // in-memory jobs without publishing events that would resurrect that chat.
        for (let i = this.queue.length - 1; i >= 0; i -= 1) {
          const job = this.queue[i];
          if (job.userId === userId && job.chatId === chatId) {
            job.abortController.abort();
            this.queue.splice(i, 1);
          }
        }
      }
      this.deletingChatIds.delete(chatId);
      this.pump();
    }
  }

  isChatDeleting(chatId: string): boolean {
    return this.deletingChatIds.has(chatId);
  }

  isRefreshingProjectContext(chatId: string): boolean {
    return this.refreshingProjectChatIds.has(chatId);
  }

  /** Acquire before the first await so a prompt cannot start while project context is being replaced. */
  async withIdleProjectContext<T>(userId: string, chatId: string, refresh: () => Promise<T>): Promise<T | null> {
    if (
      this.isChatDeleting(chatId) ||
      this.isRefreshingProjectContext(chatId) ||
      this.activeChatIds.has(chatId) ||
      this.db.getActiveRunForChat(userId, chatId) ||
      this.db.listPendingPermissionsForChat(userId, chatId).length ||
      this.db.listPendingElicitationsForChat(userId, chatId).length ||
      this.acp.hasChatWorkerActivity(userId, chatId)
    ) return null;
    this.refreshingProjectChatIds.add(chatId);
    try {
      return await refresh();
    } finally {
      this.refreshingProjectChatIds.delete(chatId);
      this.pump();
    }
  }

  getQueueSnapshotForUser(userId: string): {
    runningCount: number;
    queuedCount: number;
  } {
    const runningCount = this.activeByUser.get(userId) ?? 0;
    const queuedCount = this.queue.filter((j) => j.userId === userId).length;
    return { runningCount, queuedCount };
  }

  private pump(): void {
    if (this.closing) return;
    while (this.activeJobs.size < this.config.maxConcurrentAcp && this.queue.length > 0) {
      const nextIndex = this.pickNextFairJobIndex();
      if (nextIndex < 0) break;
      const [job] = this.queue.splice(nextIndex, 1);
      this.startJob(job);
    }
    this.notifyQueuePositions();
  }

  /**
   * Fair round-robin user scheduling respecting:
   *  - strict serial execution per `chatId` (so same-chat concurrent prompts queue safely)
   *  - strict per-user active cap `config.maxAcpPerUser` (so heavy user A cannot starve user B)
   */
  private pickNextFairJobIndex(): number {
    const distinctUsers: string[] = [];
    for (const job of this.queue) {
      if (!distinctUsers.includes(job.userId)) distinctUsers.push(job.userId);
    }
    if (distinctUsers.length === 0) return -1;

    for (let offset = 0; offset < distinctUsers.length; offset += 1) {
      const userIndex = (this.lastScheduledUserIndex + offset) % distinctUsers.length;
      const candidateUser = distinctUsers[userIndex];
      const userRunning = this.activeByUser.get(candidateUser) ?? 0;
      if (userRunning >= this.config.maxAcpPerUser) continue;

      const jobIdx = this.queue.findIndex(
        (j) => j.userId === candidateUser && !this.activeChatIds.has(j.chatId) && !this.deletingChatIds.has(j.chatId) &&
          !this.isRefreshingProjectContext(j.chatId) && !this.db.hasPendingWorkspaceHandoff(j.userId, j.chatId) &&
          !this.acp.hasBackgroundWorkspaceProjection(j.userId, j.chatId)
      );
      if (jobIdx >= 0) {
        this.lastScheduledUserIndex = (userIndex + 1) % distinctUsers.length;
        return jobIdx;
      }
    }
    return -1;
  }

  private startJob(job: QueuedTurnJob): void {
    this.activeJobs.set(job.runId, job);
    this.activeChatIds.add(job.chatId);
    this.activeByUser.set(job.userId, (this.activeByUser.get(job.userId) ?? 0) + 1);

    const now = Date.now();
    const run = this.db.updateRun(job.userId, job.runId, {
      status: 'running',
      queuePosition: 0,
      startedAt: now,
    })!;
    const msg = this.db.updateMessage(job.userId, job.assistantMessageId, {
      status: 'streaming',
    })!;

    this.hub.emitDurable({
      userId: job.userId,
      type: 'run.started',
      chatId: job.chatId,
      runId: job.runId,
      payload: { run, message: msg },
    });

    this.trackWork(this.runAsync(job));
  }

  private async runAsync(job: QueuedTurnJob): Promise<void> {
    let workspaceHandoff: Promise<void> | undefined;
    try {
      const result = await this.acp.executeTurn({
        userId: job.userId,
        chatId: job.chatId,
        runId: job.runId,
        userText: job.userText,
        attachments: job.attachments,
        assistantMessageId: job.assistantMessageId,
        abortSignal: job.abortController.signal,
      });
      workspaceHandoff = result.workspaceHandoff;

      // executeTurn committed and published the native result atomically with
      // its workspace journal. This layer only releases slots and notifies.
      const status = result.stopReason === 'cancelled' ? 'cancelled' : 'completed';
      const finalMsg = this.db.getMessage(job.userId, job.assistantMessageId);
      if (!finalMsg) return;

      if (status !== 'cancelled') {
        if (this.pushService) this.trackWork(this.pushService.notifyRunFinished({
            userId: job.userId,
            chatId: job.chatId,
            runId: job.runId,
            status,
            previewText: finalMsg.contentText,
          })
          .catch((err) => {
            console.warn('[scheduler] Push notification failed:', err);
          }));
        if (this.quotaService) this.trackWork(this.quotaService.refreshOnDemand(job.userId, { auto: true, minAgeMs: 5_000 }).catch(() => {}));
      }
    } catch (err) {
      // Only a native operation interrupted by the application's own stop
      // belongs to restart recovery. A user cancellation or ordinary failure
      // still follows the existing durable completion path.
      if (err instanceof AcpShuttingDownError && !job.abortController.signal.aborted) return;
      // Deletion can cascade the queued/running rows while a closed ACP
      // connection is unwinding. Do not emit a completion for a missing chat.
      if (!this.db.getChat(job.userId, job.chatId)) return;
      const finishedAt = Date.now();
      const errorMsg = err instanceof Error ? err.message : String(err);
      const isCancelled = job.abortController.signal.aborted;
      const finalRun = this.db.updateRun(job.userId, job.runId, {
        status: isCancelled ? 'cancelled' : 'error',
        stopReason: isCancelled ? 'cancelled' : 'error',
        errorMessage: isCancelled ? null : errorMsg,
        finishedAt,
      })!;
      const finalMsg = this.db.updateMessage(job.userId, job.assistantMessageId, {
        status: isCancelled ? 'cancelled' : 'error',
        errorMessage: isCancelled ? null : errorMsg,
      })!;
      const nextActiveRun = this.db.getActiveRunForChat(job.userId, job.chatId);

      const errorCode =
        err instanceof SessionRestoreError
          ? err.code
          : err instanceof AttachmentPrepareError
            ? err.code
            : err instanceof BuiltinReadinessError
              ? err.code
              : undefined;
      const preserveUnsent =
        !isCancelled &&
        (err instanceof SessionRestoreError || err instanceof AttachmentPrepareError || err instanceof BuiltinReadinessError);

      if (preserveUnsent) this.db.markUserInputReturnedToDraft(job.userId, job.userMessageId);
      if (!isCancelled && err instanceof BuiltinReadinessError) {
        // The local queue receipt remains idempotent, but this is not a native
        // user turn. Keep it visibly failed rather than a completed duplicate.
        const unsentMessage = this.db.updateMessage(job.userId, job.userMessageId, {
          status: 'error', errorMessage: errorMsg,
        });
        if (unsentMessage) {
          this.hub.emitDurable({
            userId: job.userId, type: 'message.updated', chatId: job.chatId, runId: job.runId,
            payload: { message: unsentMessage },
          });
        }
      }
      this.hub.emitDurable({
        userId: job.userId,
        type: 'run.finished',
        chatId: job.chatId,
        runId: job.runId,
        payload: {
          run: finalRun,
          message: finalMsg,
          nextActiveRun,
          ...(errorCode ? { errorCode } : {}),
          ...(err instanceof SessionRestoreError ? { failedSessionId: err.sessionId } : {}),
          ...(err instanceof AttachmentPrepareError ? { failedAttachments: err.failedAttachments } : {}),
          ...(preserveUnsent
            ? { unsentInput: { text: job.userText, attachments: job.attachments } }
            : {}),
        },
      });

      if (!isCancelled) {
        if (this.pushService) this.trackWork(this.pushService.notifyRunFinished({
            userId: job.userId,
            chatId: job.chatId,
            runId: job.runId,
            status: 'error',
            errorMessage: errorMsg,
          })
          .catch((pushErr) => {
            console.warn('[scheduler] Error push notification failed:', pushErr);
          }));
        if (this.quotaService) this.trackWork(this.quotaService.refreshOnDemand(job.userId, { auto: true, minAgeMs: 5_000 }).catch(() => {}));
      }
    } finally {
      this.activeJobs.delete(job.runId);
      if (workspaceHandoff) {
        // ACP is done, but the previous turn still owns this mutable workspace.
        // Do not keep a global/user slot occupied; only this chat remains queued.
        this.trackWork(workspaceHandoff.catch((error: unknown) => {
          console.warn('[scheduler] Workspace handoff failed after ACP completion:', error);
        }).then(() => {
          this.activeChatIds.delete(job.chatId);
          try {
            if (this.acp.isWorkspaceRecoveryBlocked(job.userId, job.chatId)) {
              this.returnQueuedDraftsForWorkspaceRecovery(job.userId, job.chatId);
            }
          } finally {
            this.pump();
          }
        }).catch((error: unknown) => {
          console.error('[scheduler] Could not return queued drafts after workspace handoff failure:', error);
          throw error;
        }));
      } else {
        this.activeChatIds.delete(job.chatId);
      }
      const nextCount = Math.max(0, (this.activeByUser.get(job.userId) ?? 1) - 1);
      if (nextCount === 0) this.activeByUser.delete(job.userId);
      else this.activeByUser.set(job.userId, nextCount);
      this.pump();
    }
  }

  private returnQueuedDraftsForWorkspaceRecovery(userId: string, chatId: string): void {
    const recovery = workspaceRecoveryError();
    const blockedJobs = this.queue.filter((job) => job.userId === userId && job.chatId === chatId);
    for (const queued of blockedJobs) {
      this.queue.splice(this.queue.indexOf(queued), 1);
      const run = this.db.updateRun(userId, queued.runId, {
        status: 'error', stopReason: recovery.code, errorMessage: recovery.message, queuePosition: 0, finishedAt: Date.now(),
      });
      const message = this.db.updateMessage(userId, queued.assistantMessageId, { status: 'error', errorMessage: recovery.message });
      if (!run || !message) continue;
      this.db.markUserInputReturnedToDraft(userId, queued.userMessageId);
      this.hub.emitDurable({
        userId, chatId, runId: queued.runId, type: 'run.finished',
        payload: {
          run, message, nextActiveRun: this.db.getActiveRunForChat(userId, chatId),
          errorCode: recovery.code, unsentInput: { text: queued.userText, attachments: queued.attachments },
        },
      });
    }
  }

  private notifyQueuePositions(): void {
    const userQueues = new Map<string, QueuedTurnJob[]>();
    for (const j of this.queue) {
      const list = userQueues.get(j.userId) ?? [];
      list.push(j);
      userQueues.set(j.userId, list);
    }

    for (const [userId, list] of userQueues.entries()) {
      list.forEach((job, idx) => {
        const pos = idx + 1;
        this.db.updateRun(userId, job.runId, { queuePosition: pos });
        this.hub.emitEphemeral({
          userId,
          type: 'run.queue_position',
          chatId: job.chatId,
          runId: job.runId,
          payload: { runId: job.runId, queuePosition: pos },
        });
      });
    }
  }
}
