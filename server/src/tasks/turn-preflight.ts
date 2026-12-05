import type { AppDatabase } from '../db/database.js';
import type { AcpClientManager } from '../acp/client-manager.js';
import { SessionRestoreError, workspaceRecoveryError } from '../acp/client-manager.js';
import { builtinReadinessPayload } from '../acp/builtin-readiness.js';
import { projectContextRefreshError, type ExecutionScheduler } from '../acp/scheduler.js';
import { ArtifactError } from '../artifacts/errors.js';

export interface TurnEnvironment {
  db: AppDatabase;
  acp: AcpClientManager;
  scheduler: ExecutionScheduler;
}

/** One admission boundary for user-authored text, whether sent now or later. */
export function requireTurnTarget({ db, scheduler }: TurnEnvironment, userId: string, chatId: string) {
  if (db.getAgyProfile(userId)?.authStatus !== 'authenticated') {
    throw new ArtifactError('AGY_AUTH_REQUIRED', 'メッセージ送信の前にAntigravity公式認証を完了してください。', 403);
  }
  const chat = db.getChat(userId, chatId);
  if (!chat) throw new ArtifactError('NOT_FOUND', 'チャットが見つかりません。', 404);
  if (scheduler.isChatDeleting(chatId)) {
    throw new ArtifactError('CHAT_DELETING', 'このチャットは削除処理中です。', 409);
  }
  return chat;
}

export function requireTurnWorkspace({ acp, scheduler }: TurnEnvironment, userId: string, chatId: string): void {
  if (scheduler.isRefreshingProjectContext(chatId)) throw projectContextRefreshError();
  if (acp.isWorkspaceRecoveryBlocked(userId, chatId)) throw workspaceRecoveryError();
}

export async function prepareTurn(env: TurnEnvironment, userId: string, chatId: string, signal?: AbortSignal): Promise<void> {
  const chat = requireTurnTarget(env, userId, chatId);
  requireTurnWorkspace(env, userId, chatId);
  if (chat.acpSessionId && !env.acp.hasLiveWorker(userId, chatId) && !env.db.getActiveRunForChat(userId, chatId)) {
    try {
      await env.acp.ensureSessionOptions(userId, chatId, signal);
    } catch (err) {
      if (err instanceof SessionRestoreError) {
        throw new ArtifactError(err.code, err.message, 502, { sessionId: err.sessionId });
      }
      const readiness = builtinReadinessPayload(err);
      if (readiness) throw new ArtifactError(readiness.code, readiness.message, 503);
      throw err;
    }
  }
  requireTurnTarget(env, userId, chatId);
  requireTurnWorkspace(env, userId, chatId);
}
