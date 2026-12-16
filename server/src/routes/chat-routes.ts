import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { MAX_CHAT_ARCHIVE_BATCH } from '../../../shared/chat-archive.js';
import {
  AttachmentPrepareError,
  SessionResetConflictError,
  SessionRestoreError,
  workspaceRecoveryError,
  type AcpClientManager,
  type FailedAttachmentDetail,
} from '../acp/client-manager.js';
import { builtinReadinessPayload } from '../acp/builtin-readiness.js';
import { projectContextRefreshError, type ExecutionScheduler } from '../acp/scheduler.js';
import type { SkillService } from '../skills/skill-service.js';
import { isArtifactError } from '../artifacts/errors.js';
import { resolveArtifactFile } from '../files/link-resolver.js';
import { sanitizeFileName } from '../files/workspace.js';
import type { AttachmentRef } from '../types.js';
import { buildLiveSessionAuthVerifier, requireAuth, type RouteDeps } from './auth-routes.js';
import { registerAnswerFeedbackRoutes } from './answer-feedback.js';

export interface ChatRouteDeps extends RouteDeps {
  acp: AcpClientManager;
  scheduler: ExecutionScheduler;
  skillService?: SkillService;
}

const createChatSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  projectId: z.string().nullable().optional(),
  modelId: z.string().nullable().optional(),
  effortValue: z.string().nullable().optional(),
});

const patchChatSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  modelId: z.string().nullable().optional(),
  effortValue: z.string().nullable().optional(),
});

const archiveChatSchema = z.object({ archived: z.boolean() }).strict();
const archiveChatsSchema = z.object({
  chatIds: z.array(z.string().min(1).max(128).refine(id => !/[^A-Za-z0-9_-]/.test(id)))
    .min(1).max(MAX_CHAT_ARCHIVE_BATCH).refine(ids => new Set(ids).size === ids.length),
}).strict();
const pinChatSchema = z.object({ pinned: z.boolean() }).strict();

const sendMessageSchema = z.object({
  text: z.string().max(100_000),
  attachmentIds: z.array(z.string()).max(20).optional(),
  clientMessageId: z.string().max(128).optional().nullable(),
});

const permissionActionSchema = z.object({
  optionId: z.string().nullable().optional(),
  alwaysAllow: z.boolean().optional(),
  cancel: z.boolean().optional(),
  clientId: z.string().max(128).optional().nullable(),
});

const elicitationContentValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.array(z.string()),
]);

const elicitationActionSchema = z.object({
  action: z.enum(['accept', 'decline', 'cancel']),
  content: z.record(z.string(), elicitationContentValueSchema).nullable().optional(),
  clientId: z.string().max(128).optional().nullable(),
});

export async function registerChatRoutes(app: FastifyInstance, deps: ChatRouteDeps): Promise<void> {
  const { config, db, hub, acp, scheduler, skillService, artifactService } = deps;
  registerAnswerFeedbackRoutes(app, deps);

  const ensureAgyAuthenticated = (userId: string) => {
    const prof = db.getAgyProfile(userId);
    return prof?.authStatus === 'authenticated';
  };

  app.get('/api/agy/options', async (req, reply) => {
    const session = requireAuth(req, reply, db);
    if (!session) return;
    if (!ensureAgyAuthenticated(session.user.id)) {
      return reply.code(403).send({ error: 'AGY_AUTH_REQUIRED', message: 'Antigravity認証が必要です。' });
    }
    const query = (req.query ?? {}) as { modelId?: string };
    const prefs = db.getPreferences(session.user.id);
    const desiredModel = query.modelId?.trim() || prefs.defaultModelId || null;
    try {
      const sessionOptions = await acp.getOrProbeUserOptions(session.user.id, desiredModel);
      return { sessionOptions };
    } catch (err) {
      const readiness = builtinReadinessPayload(err);
      if (readiness) return reply.code(503).send({ error: readiness.code, message: readiness.message });
      return { sessionOptions: null };
    }
  });

  app.get('/api/chats', async (req, reply) => {
    const session = requireAuth(req, reply, db);
    if (!session) return;
    const query = req.query as { search?: string; projectId?: string };
    const chats = db.listChats(session.user.id, {
      search: query.search,
      projectId: query.projectId,
    });
    const enriched = chats.map((c) => ({
      ...c,
      activeRun: db.getActiveRunForChat(session.user.id, c.id),
    }));
    return { chats: enriched };
  });

  app.post('/api/chats', async (req, reply) => {
    const session = requireAuth(req, reply, db);
    if (!session) return;

    if (!ensureAgyAuthenticated(session.user.id)) {
      return reply.code(403).send({
        error: 'AGY_AUTH_REQUIRED',
        message: 'チャットを作成するには先にAntigravity公式認証を完了してください。',
      });
    }

    const parsed = createChatSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_INPUT', message: '不正な入力です。' });
    }

    let project = null;
    let projectContextVersion = 0;
    if (parsed.data.projectId) {
      project = db.getProject(session.user.id, parsed.data.projectId);
      if (!project) {
        return reply.code(404).send({ error: 'PROJECT_NOT_FOUND', message: '指定されたプロジェクトが見つかりません。' });
      }
      projectContextVersion = project.contextVersion;
    }

    const chatId = crypto.randomUUID();
    const workspaceDir = path.join(config.workspacesRoot, session.user.id, chatId);
    fs.mkdirSync(workspaceDir, { recursive: true, mode: 0o700 });

    const prefs = db.getPreferences(session.user.id);
    const chat = db.createChat({
      id: chatId,
      userId: session.user.id,
      projectId: project?.id ?? null,
      title: parsed.data.title ?? '新しいチャット',
      workspaceDir,
      modelId: parsed.data.modelId ?? prefs.defaultModelId,
      effortValue: parsed.data.effortValue ?? prefs.defaultEffortValue,
      projectContextVersion: 0, // Project snapshot not yet applied.
    });

    let sessionOptions = null;
    let builtinReadinessError: ReturnType<typeof builtinReadinessPayload> = null;
    try {
      if (project) {
        const assertProjectSnapshot = () => {
          buildLiveSessionAuthVerifier(req, db, session.user.id)();
          if (db.getProject(session.user.id, project.id)?.contextVersion !== projectContextVersion) {
            throw projectContextRefreshError();
          }
        };
        db.markProjectContextPending(session.user.id, chatId);
        await artifactService.syncProjectFilesToChat({
          userId: session.user.id,
          projectId: project.id,
          chatId: chat.id,
          assertAuthorized: assertProjectSnapshot,
        });
        assertProjectSnapshot();
        db.db.exec('BEGIN IMMEDIATE;');
        try {
          db.updateChat(session.user.id, chatId, { projectContextVersion });
          db.clearProjectContextPending(session.user.id, chatId);
          db.db.exec('COMMIT;');
        } catch (error) {
          db.db.exec('ROLLBACK;');
          throw error;
        }
      }
      sessionOptions = await acp.ensureSessionOptions(session.user.id, chatId);
    } catch (err) {
      builtinReadinessError = builtinReadinessPayload(err);
      if (!builtinReadinessError) {
        req.log.warn({ err, chatId }, 'New chat environment did not become ready');
        builtinReadinessError = {
          code: 'ACP_STARTUP_UNAVAILABLE',
          message: project && db.getChat(session.user.id, chatId)?.projectContextVersion === 0
            ? 'プロジェクト情報を準備できません。「このチャットを最新化」から同じチャットで再試行してください。'
            : 'チャット環境を準備できません。画面で状態を確認して、同じチャットで再試行してください。',
        };
      }
    }

    const refreshedChat = db.getChat(session.user.id, chatId)!;
    hub.emitDurable({
      userId: session.user.id,
      type: 'chat.created',
      chatId,
      payload: { chat: refreshedChat, ...(builtinReadinessError ? { builtinReadinessError } : {}) },
    });

    if (builtinReadinessError) {
      return reply.code(503).send({
        error: builtinReadinessError.code, message: builtinReadinessError.message,
        chat: refreshedChat, sessionOptions: null, builtinReadinessError,
      });
    }
    return reply.code(201).send({ chat: refreshedChat, sessionOptions });
  });

  app.get('/api/chats/:chatId', async (req, reply) => {
    const session = requireAuth(req, reply, db);
    if (!session) return;
    const { chatId } = req.params as { chatId: string };
    const chat = db.getChat(session.user.id, chatId);
    if (!chat) return reply.code(404).send({ error: 'NOT_FOUND', message: 'チャットが見つかりません。' });

    const messages = db.listMessages(session.user.id, chatId);
    const artifacts = db.listArtifactsForChat(session.user.id, chatId);
    const pendingPermissions = db.listPendingPermissionsForChat(session.user.id, chatId);
    const pendingElicitations = db.listPendingElicitationsForChat(session.user.id, chatId);
    const activeRun = db.getActiveRunForChat(session.user.id, chatId);
    const project = chat.projectId ? db.getProject(session.user.id, chat.projectId) : null;

    // A busy old worker may be waiting on approval while its settings need a
    // refresh. Read history and approval controls without waiting for native idle.
    const workerBusy = Boolean(activeRun) || acp.hasChatWorkerActivity(session.user.id, chatId);
    let sessionOptions = workerBusy ? acp.peekSessionOptions(session.user.id, chatId) : null;
    let builtinReadinessUserSeq: number | undefined;
    let builtinReadinessError: ReturnType<typeof builtinReadinessPayload> = null;
    let sessionRestoreError: { sessionId: string; message: string } | null = null;
    if (!workerBusy && ensureAgyAuthenticated(session.user.id) && !scheduler.isChatDeleting(chatId) && !scheduler.isRefreshingProjectContext(chatId)) {
      const observedSeq = db.getLatestUserSyncSeq(session.user.id);
      try {
        sessionOptions = await acp.ensureSessionOptions(session.user.id, chatId);
        builtinReadinessUserSeq = observedSeq;
      } catch (err) {
        builtinReadinessError = builtinReadinessPayload(err);
        if (builtinReadinessError || err instanceof SessionRestoreError) builtinReadinessUserSeq = observedSeq;
        if (err instanceof SessionRestoreError) {
          sessionRestoreError = { sessionId: err.sessionId, message: err.message };
        }
      }
    }

    return {
      chat: db.getChat(session.user.id, chatId),
      messages,
      artifacts,
      pendingPermissions,
      pendingElicitations,
      activeRun,
      project,
      sessionOptions,
      ...(sessionRestoreError ? { sessionRestoreError } : {}),
      ...(builtinReadinessError ? { builtinReadinessError } : {}),
      ...(builtinReadinessUserSeq !== undefined ? { builtinReadinessUserSeq } : {}),
    };
  });

  app.post('/api/chats/:chatId/session/retry', async (req, reply) => {
    const session = requireAuth(req, reply, db);
    if (!session) return;
    if (!ensureAgyAuthenticated(session.user.id)) {
      return reply.code(403).send({
        error: 'AGY_AUTH_REQUIRED',
        message: 'Antigravity公式認証を完了してください。',
      });
    }
    const { chatId } = req.params as { chatId: string };
    const chat = db.getChat(session.user.id, chatId);
    if (!chat) return reply.code(404).send({ error: 'NOT_FOUND', message: 'チャットが見つかりません。' });
    if (scheduler.isChatDeleting(chatId)) {
      return reply.code(409).send({ error: 'CHAT_DELETING', message: 'このチャットは削除処理中です。' });
    }
    if (scheduler.isRefreshingProjectContext(chatId)) {
      return reply.code(409).send({ error: 'PROJECT_CONTEXT_REFRESH_BUSY', message: 'このチャットのプロジェクト情報を更新中です。' });
    }
    try {
      const sessionOptions = await acp.ensureSessionOptions(session.user.id, chatId);
      const updated = db.getChat(session.user.id, chatId);
      if (updated && sessionOptions) {
        hub.emitDurable({
          userId: session.user.id, chatId, type: 'chat.config_updated',
          payload: { sessionOptions, builtinReady: true },
        });
      }
      return { chat: updated, sessionOptions };
    } catch (err) {
      if (isArtifactError(err)) return reply.code(err.statusCode).send({ error: err.code, message: err.message });
      if (err instanceof SessionRestoreError) {
        return reply.code(502).send({
          error: err.code,
          sessionId: err.sessionId,
          message: err.message,
        });
      }
      const readiness = builtinReadinessPayload(err);
      if (readiness) return reply.code(503).send({ error: readiness.code, message: readiness.message });
      return reply.code(500).send({
        error: 'SESSION_ERROR',
        message: err instanceof Error ? err.message : 'セッションの復元に失敗しました。',
      });
    }
  });

  const resetSessionSchema = z.object({
    expectedSessionId: z.string().trim().min(1).max(256),
  });

  app.post('/api/chats/:chatId/session/reset', async (req, reply) => {
    const session = requireAuth(req, reply, db);
    if (!session) return;
    if (!ensureAgyAuthenticated(session.user.id)) {
      return reply.code(403).send({
        error: 'AGY_AUTH_REQUIRED',
        message: 'Antigravity公式認証を完了してください。',
      });
    }
    const { chatId } = req.params as { chatId: string };
    if (scheduler.isChatDeleting(chatId) && db.getChat(session.user.id, chatId)) {
      return reply.code(409).send({ error: 'CHAT_DELETING', message: 'このチャットは削除処理中です。' });
    }
    if (scheduler.isRefreshingProjectContext(chatId)) {
      return reply.code(409).send({ error: 'PROJECT_CONTEXT_REFRESH_BUSY', message: 'このチャットのプロジェクト情報を更新中です。' });
    }
    const parsedBody = resetSessionSchema.safeParse(req.body);
    if (!parsedBody.success) {
      return reply.code(400).send({
        error: 'INVALID_INPUT',
        message: 'リセット対象のセッションIDを指定してください。',
      });
    }
    let updated;
    try {
      updated = await acp.resetChatSession(session.user.id, chatId, {
        expectedSessionId: parsedBody.data.expectedSessionId,
      });
    } catch (err) {
      if (isArtifactError(err)) return reply.code(err.statusCode).send({ error: err.code, message: err.message });
      if (err instanceof SessionResetConflictError) {
        return reply.code(409).send({
          error: err.code,
          reason: err.reason,
          currentSessionId: err.currentSessionId,
          message: err.message,
          sessionReset: false,
          chat: db.getChat(session.user.id, chatId),
        });
      }
      const readiness = builtinReadinessPayload(err);
      if (readiness) {
        return reply.code(503).send({
          error: readiness.code,
          message: readiness.message,
          sessionReset: false,
          chat: db.getChat(session.user.id, chatId),
        });
      }
      req.log.warn({ err, chatId }, 'Replacement ACP session did not start');
      return reply.code(502).send({
        error: 'SESSION_ERROR',
        message: '新しいセッションを準備できませんでした。元のセッションを保持しています。同じチャットで再試行してください。',
        sessionReset: false,
        chat: db.getChat(session.user.id, chatId),
      });
    }
    if (!updated) return reply.code(404).send({ error: 'NOT_FOUND', message: 'チャットが見つかりません。' });
    return { chat: updated, sessionOptions: acp.peekSessionOptions(session.user.id, chatId), sessionReset: true };
  });

  app.patch('/api/chats/:chatId', async (req, reply) => {
    const session = requireAuth(req, reply, db);
    if (!session) return;
    const { chatId } = req.params as { chatId: string };
    const chat = db.getChat(session.user.id, chatId);
    if (!chat) return reply.code(404).send({ error: 'NOT_FOUND', message: 'チャットが見つかりません。' });
    if (scheduler.isChatDeleting(chatId)) {
      return reply.code(409).send({ error: 'CHAT_DELETING', message: 'このチャットは削除処理中です。' });
    }

    const parsed = patchChatSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_INPUT', message: '入力値が不正です。' });
    }

    if ((parsed.data.modelId !== undefined || parsed.data.effortValue !== undefined) && scheduler.isRefreshingProjectContext(chatId)) {
      return reply.code(409).send({ error: 'PROJECT_CONTEXT_REFRESH_BUSY', message: 'このチャットのプロジェクト情報を更新中です。' });
    }
    let updated = chat;
    if (parsed.data.title !== undefined) {
      updated = db.updateChat(session.user.id, chatId, { title: parsed.data.title })!;
    }

    let sessionOptions = null;
    if (parsed.data.modelId !== undefined || parsed.data.effortValue !== undefined) {
      if (!ensureAgyAuthenticated(session.user.id)) {
        return reply.code(403).send({ error: 'AGY_AUTH_REQUIRED', message: 'Antigravity認証が必要です。' });
      }
      try {
        const res = await acp.setChatConfig(session.user.id, chatId, {
          modelId: parsed.data.modelId,
          effortValue: parsed.data.effortValue,
        });
        updated = res.chat;
        sessionOptions = res.configOptions;
      } catch (err) {
        const readiness = builtinReadinessPayload(err);
        if (readiness) return reply.code(503).send({ error: readiness.code, message: readiness.message });
        throw err;
      }
    } else {
      hub.emitDurable({
        userId: session.user.id,
        type: 'chat.updated',
        chatId,
        payload: { chat: updated },
      });
    }

    return { chat: updated, sessionOptions };
  });

  app.post('/api/chats/archive-batch', { bodyLimit: 64 * 1024 }, async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const session = requireAuth(req, reply, db);
    if (!session) return;
    const parsed = archiveChatsSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'INVALID_INPUT', message: '入力値が不正です。' });

    const notFound = () => reply.code(404).send({
      error: 'NOT_FOUND', message: '対象にできない会話が含まれています。会話一覧を確認して選び直してください。',
    });
    const { chatIds } = parsed.data;
    // The deletion fence, transaction and committed event handoff are synchronous
    // here. Never reveal which ID was absent, foreign, unsent or being deleted.
    if (chatIds.some(chatId => scheduler.isChatDeleting(chatId))) return notFound();
    const result = db.archiveChats(session.user.id, chatIds);
    if (!result) return notFound();
    for (const event of result.events) hub.broadcastPersistedEvent(event);
    return { chats: result.chats };
  });

  app.patch('/api/chats/:chatId/archive', async (req, reply) => {
    const session = requireAuth(req, reply, db);
    if (!session) return;
    const { chatId } = req.params as { chatId: string };
    const userId = session.user.id;
    // Check ownership before testing mutable state so a foreign caller cannot
    // detect chats through the deletion guard or durable event stream.
    if (!db.getChat(userId, chatId)) return reply.code(404).send({ error: 'NOT_FOUND', message: 'チャットが見つかりません。' });
    if (scheduler.isChatDeleting(chatId)) {
      return reply.code(409).send({ error: 'CHAT_DELETING', message: 'このチャットは削除処理中です。' });
    }
    const parsed = archiveChatSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'INVALID_INPUT', message: '入力値が不正です。' });
    const result = db.setChatArchived(userId, chatId, parsed.data.archived);
    if (!result) return reply.code(404).send({ error: 'NOT_FOUND', message: '履歴にあるチャットが見つかりません。' });
    if (result.changed) {
      hub.emitDurable({ userId, type: 'chat.updated', chatId, payload: { chat: result.chat } });
    }
    return reply.header('Cache-Control', 'no-store').send({ chat: result.chat });
  });

  app.patch('/api/chats/:chatId/pin', async (req, reply) => {
    const session = requireAuth(req, reply, db);
    if (!session) return;
    const { chatId } = req.params as { chatId: string };
    const userId = session.user.id;
    if (!db.getChat(userId, chatId)) return reply.code(404).send({ error: 'NOT_FOUND', message: 'チャットが見つかりません。' });
    if (scheduler.isChatDeleting(chatId)) {
      return reply.code(409).send({ error: 'CHAT_DELETING', message: 'このチャットは削除処理中です。' });
    }
    const parsed = pinChatSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'INVALID_INPUT', message: '入力値が不正です。' });
    const result = db.setChatPinned(userId, chatId, parsed.data.pinned);
    if (!result) return reply.code(404).send({ error: 'NOT_FOUND', message: '履歴にあるチャットが見つかりません。' });
    if (result.changed) hub.emitDurable({ userId, type: 'chat.updated', chatId, payload: { chat: result.chat } });
    return reply.header('Cache-Control', 'no-store').send({ chat: result.chat });
  });

  app.delete('/api/chats/:chatId', async (req, reply) => {
    const session = requireAuth(req, reply, db);
    if (!session) return;
    const { chatId } = req.params as { chatId: string };
    const chat = db.getChat(session.user.id, chatId);
    if (!chat) return reply.code(404).send({ error: 'NOT_FOUND', message: 'チャットが見つかりません。' });
    if (scheduler.isRefreshingProjectContext(chatId)) {
      return reply.code(409).send({ error: 'PROJECT_CONTEXT_REFRESH_BUSY', message: 'このチャットのプロジェクト情報を更新中です。' });
    }

    try {
      const removed = await scheduler.withChatDeletion(session.user.id, chatId, () =>
        artifactService.deleteChat({
          userId: session.user.id,
          chatId,
          assertAuthorized: buildLiveSessionAuthVerifier(req, db, session.user.id),
        })
      );
      if (!removed) {
        return reply.code(409).send({ error: 'CHAT_DELETING', message: 'このチャットは削除処理中です。' });
      }
      return { ok: true };
    } catch (err) {
      if (isArtifactError(err)) {
        return reply.code(err.statusCode).send({ error: err.code, message: err.message, details: err.details });
      }
      throw err;
    }
  });

  app.post('/api/chats/:chatId/sync-project', async (req, reply) => {
    const session = requireAuth(req, reply, db);
    if (!session) return;
    const { chatId } = req.params as { chatId: string };
    const chat = db.getChat(session.user.id, chatId);
    if (!chat || !chat.projectId) {
      return reply.code(404).send({ error: 'NOT_FOUND', message: 'プロジェクトに紐づくチャットが見つかりません。' });
    }
    const project = db.getProject(session.user.id, chat.projectId);
    if (!project) {
      return reply.code(404).send({ error: 'PROJECT_NOT_FOUND', message: 'プロジェクトが存在しません。' });
    }

    try {
      // A second tab may send this after the new session has already started
      // another turn. A proven ready, current session needs no exclusive fence.
      if (
        chat.projectContextVersion === project.contextVersion &&
        !scheduler.isChatDeleting(chatId) &&
        !scheduler.isRefreshingProjectContext(chatId) &&
        acp.hasReadyLiveSession(session.user.id, chatId)
      ) {
        return { chat, syncedPaths: [] };
      }
      const result = await scheduler.withIdleProjectContext(session.user.id, chatId, async () => {
        const assertAuthorized = buildLiveSessionAuthVerifier(req, db, session.user.id);
        assertAuthorized();
        if (chat.projectContextVersion === project.contextVersion) {
          // A duplicate refresh must not replace an already current session,
          // but may not report success if its environment is not ready.
          await acp.ensureSessionOptions(session.user.id, chatId);
          return { chat: db.getChat(session.user.id, chatId)!, syncedPaths: [] };
        }
        const { chat: updated, syncedPaths } = await acp.replaceProjectContextSession(session.user.id, chatId, {
          expectedSessionId: chat.acpSessionId,
          projectId: project.id,
          projectContextVersion: project.contextVersion,
          assertAuthorized,
          prepareWorkspace: async () => {
            const syncedPaths = await artifactService.syncProjectFilesToChat({
              userId: session.user.id,
              projectId: project.id,
              chatId,
              assertAuthorized,
            });
            skillService?.syncProjectSkillsToChat(session.user.id, project.id, chat.workspaceDir);
            return syncedPaths;
          },
        });
        hub.emitDurable({
          userId: session.user.id,
          type: 'chat.updated',
          chatId,
          payload: { chat: updated },
        });
        return { chat: updated, syncedPaths };
      });
      if (!result) {
        return reply.code(409).send({
          error: 'PROJECT_CONTEXT_REFRESH_BUSY',
          message: '実行中または処理待ちのため、このチャットを更新できません。処理が終わってから再試行してください。',
        });
      }
      return result;
    } catch (err) {
      const readiness = builtinReadinessPayload(err);
      if (readiness) return reply.code(503).send({ error: readiness.code, message: readiness.message });
      if (err instanceof SessionResetConflictError) {
        return reply.code(409).send({
          error: err.code,
          message: err.message,
        });
      }
      if (isArtifactError(err)) {
        return reply.code(err.statusCode).send({ error: err.code, message: err.message, details: err.details });
      }
      throw err;
    }
  });

  app.post('/api/chats/:chatId/attachments', async (req, reply) => {
    const session = requireAuth(req, reply, db);
    if (!session) return;
    const { chatId } = req.params as { chatId: string };
    const chat = db.getChat(session.user.id, chatId);
    if (!chat) return reply.code(404).send({ error: 'NOT_FOUND', message: 'チャットが見つかりません。' });
    const assertAuthorized = buildLiveSessionAuthVerifier(req, db, session.user.id);

    const attachments: AttachmentRef[] = [];
    try {
      for await (const part of req.parts()) {
        if (part.type !== 'file') continue;
        const filename = sanitizeFileName(part.filename || 'attachment.bin');
        const buf = await part.toBuffer();
        const artifact = await artifactService.uploadChatAttachment({
          userId: session.user.id,
          chatId,
          filename,
          mimeType: part.mimetype,
          buffer: buf,
          assertAuthorized,
        });
        attachments.push({
          artifactId: artifact.id,
          filename: artifact.filename,
          mimeType: artifact.mimeType,
          sizeBytes: artifact.sizeBytes,
          relPath: artifact.relPath,
          previewKind: artifact.previewKind,
        });
      }
    } catch (err) {
      if (isArtifactError(err)) {
        return reply.code(err.statusCode).send({ error: err.code, message: err.message, details: err.details });
      }
      throw err;
    }

    if (attachments.length === 0) {
      return reply.code(400).send({ error: 'NO_FILES', message: 'ファイルが添付されていません。' });
    }
    return reply.code(201).send({ attachments });
  });

  // This receipt reads committed state only and must not start/restore ACP.
  app.get('/api/chats/:chatId/messages/:clientMessageId/receipt', async (req, reply) => {
    const session = requireAuth(req, reply, db);
    if (!session) return;
    const { chatId, clientMessageId } = req.params as { chatId: string; clientMessageId: string };
    reply.header('Cache-Control', 'no-store');
    if (!db.getChat(session.user.id, chatId)) {
      return reply.code(404).send({ error: 'NOT_FOUND', message: 'チャットが見つかりません。' });
    }
    if (!clientMessageId || clientMessageId.length > 128) {
      return reply.code(400).send({ error: 'INVALID_INPUT', message: 'メッセージIDを確認してください。' });
    }
    return { receipt: scheduler.findDeduplicatedTurn(session.user.id, chatId, clientMessageId) };
  });

  app.post('/api/chats/:chatId/messages', async (req, reply) => {
    const session = requireAuth(req, reply, db);
    if (!session) return;

    if (!ensureAgyAuthenticated(session.user.id)) {
      return reply.code(403).send({
        error: 'AGY_AUTH_REQUIRED',
        message: 'メッセージ送信の前にAntigravity公式認証を完了してください。',
      });
    }

    const { chatId } = req.params as { chatId: string };
    const chat = db.getChat(session.user.id, chatId);
    if (!chat) return reply.code(404).send({ error: 'NOT_FOUND', message: 'チャットが見つかりません。' });
    if (scheduler.isChatDeleting(chatId)) {
      return reply.code(409).send({ error: 'CHAT_DELETING', message: 'このチャットは削除処理中です。' });
    }

    const parsed = sendMessageSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_INPUT', message: 'メッセージ内容を確認してください。' });
    }

    if (parsed.data.clientMessageId) {
      const existing = scheduler.findDeduplicatedTurn(session.user.id, chatId, parsed.data.clientMessageId);
      if (existing) {
        return reply.code(200).send(existing);
      }
    }

    if (scheduler.isRefreshingProjectContext(chatId)) {
      const err = projectContextRefreshError();
      return reply.code(err.statusCode).send({ error: err.code, message: err.message });
    }

    if (acp.isWorkspaceRecoveryBlocked(session.user.id, chatId)) {
      const err = workspaceRecoveryError();
      return reply.code(err.statusCode).send({ error: err.code, message: err.message });
    }

    const attachmentRefs: AttachmentRef[] = [];
    const failedAttachments: FailedAttachmentDetail[] = [];
    for (const artId of parsed.data.attachmentIds ?? []) {
      const art = db.getArtifact(session.user.id, artId);
      if (!art || art.chatId !== chatId) {
        failedAttachments.push({
          artifactId: artId,
          filename: art?.filename ?? null,
          reason: '添付ファイルが見つからないか、このチャットに属していません。',
        });
        continue;
      }
      const ref: AttachmentRef = {
        artifactId: art.id,
        filename: art.filename,
        mimeType: art.mimeType,
        sizeBytes: art.sizeBytes,
        relPath: art.relPath,
        previewKind: art.previewKind,
      };
      const resolvedFile = resolveArtifactFile(db, chat, ref, config.builtinSkillsDir);
      if (!resolvedFile) {
        failedAttachments.push({
          artifactId: art.id,
          filename: art.filename,
          reason: '添付ファイルの実体が見つからないか、参照できません。',
        });
        continue;
      }
      try {
        fs.accessSync(resolvedFile.absPath, fs.constants.R_OK);
        if (!fs.statSync(resolvedFile.absPath).isFile()) {
          throw new Error('通常のファイルではありません。');
        }
      } catch (err) {
        failedAttachments.push({
          artifactId: art.id,
          filename: art.filename,
          reason: err instanceof Error ? err.message : 'ファイルを読み取れませんでした。',
        });
        continue;
      }
      attachmentRefs.push(ref);
    }

    if (failedAttachments.length > 0) {
      const prepErr = new AttachmentPrepareError(failedAttachments);
      return reply.code(422).send({
        error: prepErr.code,
        message: prepErr.message,
        failedAttachments: prepErr.failedAttachments,
      });
    }

    if (!parsed.data.text.trim() && attachmentRefs.length === 0) {
      return reply.code(400).send({ error: 'EMPTY_MESSAGE', message: 'メッセージまたはファイルを指定してください。' });
    }

    // If this chat already has a stored ACP session ID and no live worker is attached yet,
    // verify restoration before enqueueing so restore failure never creates messages or clears user drafts.
    if (
      chat.acpSessionId &&
      !acp.hasLiveWorker(session.user.id, chatId) &&
      !db.getActiveRunForChat(session.user.id, chatId)
    ) {
      try {
        await acp.ensureSessionOptions(session.user.id, chatId);
      } catch (err) {
        if (err instanceof SessionRestoreError) {
          return reply.code(502).send({
            error: err.code,
            sessionId: err.sessionId,
            message: err.message,
          });
        }
        const readiness = builtinReadinessPayload(err);
        if (readiness) return reply.code(503).send({ error: readiness.code, message: readiness.message });
        throw err;
      }
    }

    if (scheduler.isChatDeleting(chatId)) {
      return reply.code(409).send({ error: 'CHAT_DELETING', message: 'このチャットは削除処理中です。' });
    }
    if (acp.isWorkspaceRecoveryBlocked(session.user.id, chatId)) {
      const err = workspaceRecoveryError();
      return reply.code(err.statusCode).send({ error: err.code, message: err.message });
    }

    try {
      // The scheduler rechecks the same fence synchronously before persisting
      // the turn; project refresh could become active during the preflight await.
      const result = scheduler.enqueueTurn({
        userId: session.user.id,
        chatId,
        userText: parsed.data.text,
        attachments: attachmentRefs,
        clientMessageId: parsed.data.clientMessageId,
      });
      return reply.code(result.deduplicated ? 200 : 202).send(result);
    } catch (err) {
      if (isArtifactError(err)) return reply.code(err.statusCode).send({ error: err.code, message: err.message });
      throw err;
    }
  });

  app.get('/api/chats/:chatId/runs/:runId', async (req, reply) => {
    const session = requireAuth(req, reply, db);
    if (!session) return;
    const { chatId, runId } = req.params as { chatId: string; runId: string };
    const run = db.getRun(session.user.id, runId);
    if (!run || run.chatId !== chatId) {
      return reply.code(404).send({ error: 'NOT_FOUND', message: '実行が見つかりません。' });
    }
    return { run };
  });

  app.post('/api/chats/:chatId/runs/:runId/cancel', async (req, reply) => {
    const session = requireAuth(req, reply, db);
    if (!session) return;
    const { chatId, runId } = req.params as { chatId: string; runId: string };
    const run = await scheduler.cancelRun(session.user.id, chatId, runId);
    if (!run) return reply.code(404).send({ error: 'NOT_FOUND', message: '実行が見つかりません。' });
    return { run };
  });

  app.post('/api/chats/:chatId/permissions/:permissionId', async (req, reply) => {
    const session = requireAuth(req, reply, db);
    if (!session) return;
    const { chatId, permissionId } = req.params as { chatId: string; permissionId: string };
    const parsed = permissionActionSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_INPUT' });
    }

    const existing = db.getPermission(session.user.id, permissionId);
    if (!existing || existing.chatId !== chatId) {
      return reply.code(404).send({ error: 'NOT_FOUND', message: '承認リクエストが見つかりません。' });
    }

    if (existing.status !== 'pending') {
      return reply.code(409).send({
        error: 'ALREADY_RESOLVED',
        message: 'この承認リクエストは既に別端末または前回操作で処理済みです。',
        permission: existing,
      });
    }

    if (parsed.data.alwaysAllow || (!parsed.data.cancel &&
        !existing.options.some((option) => option.optionId === parsed.data.optionId))) {
      return reply.code(400).send({
        error: 'INVALID_PERMISSION_OPTION',
        message: 'Antigravity が提示した選択肢から選び直してください。',
      });
    }

    const resolved = acp.resolvePendingPermission({
      userId: session.user.id,
      chatId,
      permissionId,
      selectedOptionId: parsed.data.optionId ?? null,
      cancel: parsed.data.cancel ?? false,
      clientId: parsed.data.clientId,
    });

    if (!resolved) {
      return reply.code(409).send({
        error: 'ALREADY_RESOLVED',
        message: 'この承認リクエストは既に処理済みです。',
      });
    }
    return { permission: resolved };
  });

  app.post('/api/chats/:chatId/elicitations/:elicitationId', async (req, reply) => {
    const session = requireAuth(req, reply, db);
    if (!session) return;
    const { chatId, elicitationId } = req.params as { chatId: string; elicitationId: string };
    const parsed = elicitationActionSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_INPUT', message: '入力値が不正です。' });
    }

    const existing = db.getElicitation(session.user.id, elicitationId);
    if (!existing || existing.chatId !== chatId) {
      return reply.code(404).send({ error: 'NOT_FOUND', message: '質問リクエストが見つかりません。' });
    }

    if (existing.status !== 'pending') {
      return reply.code(409).send({
        error: 'ALREADY_RESOLVED',
        message: 'この質問リクエストは既に処理済みです。',
        elicitation: existing,
      });
    }

    const resolved = acp.resolvePendingElicitation({
      userId: session.user.id,
      chatId,
      elicitationId,
      action: parsed.data.action,
      content: parsed.data.content ?? null,
      clientId: parsed.data.clientId,
    });

    if (!resolved) {
      return reply.code(409).send({
        error: 'ALREADY_RESOLVED',
        message: 'この質問リクエストは既に処理済みです。',
      });
    }
    return { elicitation: resolved };
  });
}
