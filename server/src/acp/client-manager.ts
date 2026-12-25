import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import mime from 'mime-types';
import { Readable, Writable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  type ChildActivity,
  type ChildUpdate,
  type TrackedSubagentState,
  classifySubagentToolCall,
  projectChildUpdate,
  projectToolEvent,
} from './tool-events.js';
import {
  client,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
  RequestError,
  type AvailableCommand,
  type ClientConnection,
  type ContentBlock,
  type CreateElicitationRequest,
  type CreateElicitationResponse,
  type InitializeResponse,
  type LoadSessionResponse,
  type NewSessionResponse,
  type PromptResponse,
  type RequestPermissionResponse,
  type ResumeSessionResponse,
  type SessionConfigOption,
  type SessionNotification,
  type SessionUpdate,
  type ToolCall,
} from '@agentclientprotocol/sdk';
import type { ArtifactService } from '../artifacts/artifact-service.js';
import { ArtifactError } from '../artifacts/errors.js';
import type { AppConfig } from '../config.js';
import type { AppDatabase, WorkspaceHandoffRecord } from '../db/database.js';
import { decryptSmallSecret } from '../auth/password.js';
import {
  captureWorkspaceSnapshot,
  recordWorkspaceWriteEvidence,
  syncWorkspaceChangesAsArtifacts,
  workspaceEvidenceKey,
  type WorkspaceAttribution,
  type WorkspaceSnapshot,
  type WorkspaceWriteEvidence,
} from '../files/artifacts.js';
import {
  detectContentFileType,
  formatFileLink,
  normalizeLinkCandidatePath,
  resolveArtifactFile,
  resolveAuthorizedChatFileReference,
  resolveChatFileForReference,
} from '../files/link-resolver.js';
import {
  detectMimeAndPreviewKind,
  normalizeRelPath,
  PathContainmentError,
  resolveContainedExistingPath,
  resolveContainedWriteTarget,
  sanitizeFileName,
  sha256File,
  supportsWorkspaceTextWrites,
  writeWorkspaceTextFile,
} from '../files/workspace.js';
import type { PushNotificationService } from '../notifications/web-push.js';
import type { SyncHub } from '../sync/hub.js';
import type {
  AcpConfigOption,
  AcpSelectOption,
  AgyProfile,
  ArtifactRecord,
  AttachmentRef,
  AvailableCommandItem,
  ChatRecord,
  ElicitationContentValue,
  ElicitationFormSchema,
  MessageActivity,
  MessageRecord,
  PendingElicitationRecord,
  PendingPermissionRecord,
  SessionMessageItem,
  SyncEventEnvelope,
  ToolCallItem,
} from '../types.js';
import { BuiltinReadinessError } from './builtin-readiness.js';
import { assertPackagedBuiltinSkills } from '../skills/builtin-skills.js';
import { globalSkillRoot } from '../skills/global-skill-root.js';
import type { SkillService } from '../skills/skill-service.js';
import type { McpService } from '../mcp/mcp-service.js';
import {
  assertChatBuiltinProjection,
  buildAgyCommandSpec,
  probeBwrapSandbox,
  SANDBOX_HOME_MOUNT,
  SANDBOX_WORKSPACE_MOUNT,
} from './env-isolation.js';
import {
  AGY_AGENT_MODES,
  getAgyAgentMode,
} from './profile-settings.js';
import { buildSessionInstructions } from './session-instructions.js';

export const WORKSPACE_RECOVERY_REQUIRED = 'WORKSPACE_RECOVERY_REQUIRED' as const;

export function workspaceRecoveryError(): ArtifactError {
  return new ArtifactError(
    WORKSPACE_RECOVERY_REQUIRED,
    '前の応答の成果物を復旧できていません。チャットは保持されています。サーバーの復旧状況を確認してから再試行してください。',
    409,
  );
}

/** Application shutdown, distinct from native failure or user cancellation. */
export class AcpShuttingDownError extends ArtifactError {
  constructor() {
    super('SERVER_SHUTTING_DOWN', 'サーバーが停止処理中です。再起動後に再試行してください。', 503);
  }
}

export class SessionRestoreError extends Error {
  public readonly code = 'SESSION_RESTORE_FAILED' as const;
  public readonly sessionId: string;
  public readonly detail: string;

  constructor(sessionId: string, detail: string) {
    super(`既存セッション (${sessionId}) の復元に失敗しました: ${detail}`);
    this.name = 'SessionRestoreError';
    this.sessionId = sessionId;
    this.detail = detail;
  }
}

export interface FailedAttachmentDetail {
  artifactId: string;
  filename: string | null;
  reason: string;
}

export class AttachmentPrepareError extends Error {
  public readonly code = 'ATTACHMENT_PREPARE_FAILED' as const;
  public readonly failedAttachments: FailedAttachmentDetail[];

  constructor(failedAttachments: FailedAttachmentDetail[]) {
    const summary = failedAttachments
      .map((item) => `「${item.filename ?? item.artifactId}」（${item.reason}）`)
      .join('、');
    super(`添付ファイルを準備できなかったため送信を中止しました: ${summary}`);
    this.name = 'AttachmentPrepareError';
    this.failedAttachments = failedAttachments;
  }
}

interface WorkerStartupResources {
  ready: boolean;
  builtinMcp?: Awaited<ReturnType<McpService['bindBuiltinArtifactServer']>>;
  closeConnection?: () => void;
  closeStderr?: () => void;
}

interface ProjectSessionRefresh {
  expectedSessionId: string | null;
  projectId: string;
  projectContextVersion: number;
  prepareWorkspace: () => Promise<string[]>;
  assertAuthorized: () => void;
}

interface SessionReplacement {
  expectedSessionId: string | null;
  project?: ProjectSessionRefresh;
  syncedPaths?: string[];
}

class BuiltinMcpStartupError extends BuiltinReadinessError {
  constructor(reason: 'transport' | 'startup', cause?: unknown) {
    const next = reason === 'transport'
      ? '管理者に HTTP MCP 対応版の Antigravity へ更新を依頼し、同じチャットで再試行してください。'
      : '少し待って同じチャットで再試行してください。繰り返す場合は管理者に内蔵 MCP の起動状況を確認してもらってください。';
    super('BUILTIN_MCP_STARTUP_FAILED', `内蔵 Artifact MCP を準備できません。${next}`, { cause });
  }
}

export class SessionResetConflictError extends Error {
  public readonly code = 'SESSION_RESET_CONFLICT' as const;
  public readonly reason: 'active_run' | 'session_changed' | 'session_restored';
  public readonly currentSessionId: string | null;

  constructor(
    reason: 'active_run' | 'session_changed' | 'session_restored',
    currentSessionId: string | null,
    message: string
  ) {
    super(message);
    this.name = 'SessionResetConflictError';
    this.reason = reason;
    this.currentSessionId = currentSessionId;
  }
}

export function mapAcpAvailableCommands(raw: unknown): AvailableCommandItem[] {
  if (!Array.isArray(raw)) return [];
  const out: AvailableCommandItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as AvailableCommand;
    const name = typeof item.name === 'string' ? item.name.trim().replace(/^\//, '') : '';
    if (!name) continue;
    const description = typeof item.description === 'string' ? item.description.trim() : '';
    const inputHint =
      item.input && typeof item.input === 'object' && typeof item.input.hint === 'string'
        ? item.input.hint
        : null;
    out.push({
      name,
      description: description || name,
      ...(inputHint ? { inputHint } : {}),
      source: 'acp',
    });
  }
  return out;
}

export function toHostWorkspacePath(
  workerWorkspaceDir: string,
  sandboxWorkspaceRoot: string,
  acpPath: string
): string {
  let cleaned = acpPath.trim();
  if (cleaned.startsWith('file://')) {
    try {
      cleaned = fileURLToPath(cleaned, { windows: sandboxWorkspaceRoot === workerWorkspaceDir ? undefined : false });
    } catch {
      // Keep raw string so path containment check rejects malformed URIs
    }
  }
  if (!cleaned) return '';
  if (sandboxWorkspaceRoot !== workerWorkspaceDir) {
    if (cleaned === sandboxWorkspaceRoot) {
      return workerWorkspaceDir;
    }
    if (cleaned.startsWith(`${sandboxWorkspaceRoot}/`)) {
      return cleaned.slice(sandboxWorkspaceRoot.length + 1);
    }
  } else {
    cleaned = normalizeAgyDrivePath(cleaned);
  }
  return cleaned;
}

function normalizeAgyDrivePath(candidate: string): string {
  // Native Windows completion updates can report /C:/... in locations and diffs.
  return path.sep === '\\' && /^\/[a-z]:\//i.test(candidate) ? candidate.slice(1) : candidate;
}

function workspaceFilePath(worker: WorkerInstance, acpPath: string): string {
  let candidate = acpPath.startsWith('file://') ? fileURLToPath(acpPath) : acpPath;
  if (worker.sandboxWorkspaceRoot === worker.workspaceDir) candidate = normalizeAgyDrivePath(candidate);
  const isWindows = path.sep === '\\';
  const segments = isWindows ? candidate.split(/[\\/]/) : candidate.split('/');
  if (segments.includes('..') || (!isWindows && candidate.includes('\\'))) {
    throw new PathContainmentError('無効な作業ファイルのパスです。');
  }
  if (!path.isAbsolute(candidate)) {
    if (/^[a-z][a-z\d+.-]*:\/\//i.test(candidate) || (isWindows && /^[a-z]:/i.test(candidate))) {
      throw new PathContainmentError('ローカルファイルのパスを指定してください。');
    }
    return normalizeRelPath(candidate);
  }

  // Resolve absolute paths in the agent's namespace before using the host workspace.
  const relative = path.relative(worker.sandboxWorkspaceRoot, candidate);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new PathContainmentError('許可された作業領域外のファイルにはアクセスできません。');
  }
  return normalizeRelPath(relative);
}

function isUserVisibleContent(block: ContentBlock): boolean {
  const audience = block.annotations?.audience;
  return audience == null || (Array.isArray(audience) && audience.includes('user'));
}

function projectApprovalPreview(content: ToolCall['content'] | null): ToolCallItem['approvalContent'] {
  if (!content?.length) return undefined;
  const preview: NonNullable<ToolCallItem['approvalContent']> = [];
  for (const item of content) {
    if (item.type === 'diff') {
      const { path, oldText, newText } = item;
      preview.push({ type: 'diff', path, ...(oldText === undefined ? {} : { oldText }), newText });
    } else if (item.type === 'content') {
      if (!isUserVisibleContent(item.content)) continue;
      preview.push(item.content.type === 'text'
        ? { type: 'text', text: item.content.text }
        : { type: 'unavailable' });
    } else {
      // Don't persist opaque metadata, terminal IDs, or media bytes in user-visible approvals.
      preview.push({ type: 'unavailable' });
    }
  }
  return preview.length ? preview : undefined;
}

export interface ParsedSessionOptions {
  configOptions: AcpConfigOption[];
  modelOptionId: string | null;
  effortOptionId: string | null;
  currentModelId: string | null;
  currentEffortValue: string | null;
  availableCommands?: AvailableCommandItem[];
}

export interface RawSessionModelState {
  currentModelId?: string | null;
  availableModels?: Array<{
    modelId?: string;
    id?: string;
    name?: string;
    description?: string | null;
  }>;
}

export function normalizeConfigOptions(
  rawList: SessionConfigOption[] | null | undefined,
  availableCommands?: AvailableCommandItem[],
  rawModels?: RawSessionModelState | null
): ParsedSessionOptions {
  const normalized: AcpConfigOption[] = [];
  if (Array.isArray(rawList)) {
    for (const item of rawList) {
      if (item.type !== 'select') continue;
      const flatOptions: AcpSelectOption[] = [];
      for (const entry of item.options) {
        if ('group' in entry && Array.isArray(entry.options)) {
          for (const sub of entry.options) {
            flatOptions.push({
              value: sub.value,
              name: sub.name,
              group: { id: entry.group, name: entry.name },
              description: sub.description ?? null,
            });
          }
        } else if ('value' in entry) {
          flatOptions.push({
            value: entry.value,
            name: entry.name,
            description: entry.description ?? null,
          });
        }
      }
      normalized.push({
        id: item.id,
        name: item.name,
        category: item.category ?? null,
        currentValue: item.currentValue,
        options: flatOptions,
      });
    }
  }

  // Fallback for ACP agents that expose `models.availableModels` without a
  // `model` select entry in `configOptions`.
  const hasModelConfig = normalized.some(
    (option) => option.category === 'model' || (option.category == null && option.id === 'model')
  );
  if (!hasModelConfig && rawModels && Array.isArray(rawModels.availableModels) && rawModels.availableModels.length > 0) {
    const modelOptions: AcpSelectOption[] = [];
    for (const entry of rawModels.availableModels) {
      const value = (entry.modelId ?? entry.id ?? '').trim();
      const name = (entry.name ?? '').trim();
      if (!value || !name) continue;
      modelOptions.push({
        value,
        name,
        description: entry.description ?? null,
      });
    }
    if (modelOptions.length > 0) {
      normalized.unshift({
        id: 'model',
        name: 'Model',
        category: 'model',
        currentValue: (rawModels.currentModelId ?? '').trim() || modelOptions[0].value,
        options: modelOptions,
      });
    }
  }

  // ACP categories identify UI shortcuts; source order breaks ties. IDs and
  // names are opaque. Only uncategorized native AGY's exact IDs are recognized.
  const shortcut = (category: 'model' | 'thought_level') =>
    normalized.find((option) => option.category === category) ??
    normalized.find((option) => option.category == null && option.id === category);
  const modelOpt = shortcut('model');
  const effortOpt = shortcut('thought_level');

  return {
    configOptions: normalized,
    modelOptionId: modelOpt?.id ?? null,
    effortOptionId: effortOpt?.id ?? null,
    currentModelId: modelOpt?.currentValue ?? null,
    currentEffortValue: effortOpt?.currentValue ?? null,
    ...(availableCommands ? { availableCommands } : {}),
  };
}

function advertisesValue(options: ParsedSessionOptions, configId: string | null, value: string): boolean {
  return configId !== null && options.configOptions.some(
    (option) => option.id === configId && option.options.some((entry) => entry.value === value)
  );
}

export class UnavailableConfigValueError extends Error {
  constructor() {
    super('現在のセッションでは選べない値です。選択肢を更新してください。');
  }
}

type ArtifactSyncIssue = { relPath: string | null; message: string; kind?: 'unattributed' };
type ToolApprovalSnapshot = Partial<Pick<ToolCallItem,
  'title' | 'name' | 'kind' | 'rawInput' | 'locations' | 'approvalContent'
>>;

interface NativeInteractionResolver<Response> {
  nativeSessionId: string | null;
  resolve: (response: Response) => void;
}

interface ActiveTurnBridge {
  runId: string;
  userId: string;
  chatId: string;
  assistantMessageId: string;
  contentText: string;
  thoughtsText: string;
  toolCalls: ToolCallItem[];
  activity: MessageActivity[];
  sessionMessages: SessionMessageItem[];
  lastDbFlushAt: number;
  cancellation?: Promise<void>;
  pendingResolvers: Map<string, NativeInteractionResolver<RequestPermissionResponse>>;
  pendingElicitationResolvers: Map<string, NativeInteractionResolver<CreateElicitationResponse>>;
  beforeWorkspaceSnap: WorkspaceSnapshot;
  /** Shared disk deltas are not a source-of-truth for native origin during overlap. */
  workspaceOverlapWith: Set<string>;
  workspaceWriteEvidence: WorkspaceWriteEvidence;
  artifactIds: Set<string>;
  pendingArtifactOps: Promise<void>[];
  backgroundSyncChain: Promise<void>;
  lastActivityAt: number;
  subagents: Map<string, TrackedSubagentState>;
  initialPromptDone: boolean;
  parentState: 'running' | 'idle' | 'requires_action' | 'unknown';
  backgroundWorkCount: number;
  parentWakeupStarted: boolean;
  receivedWakeupText: boolean;
  wakeupCount: number;
  wakeupContentOffset: number;
}

interface WorkerInstance {
  key: string; // `${userId}:${chatId}`
  userId: string;
  chatId: string;
  profileDir: string;
  workspaceDir: string;
  sandboxed: boolean;
  sandboxWorkspaceRoot: string;
  process: ChildProcessWithoutNullStreams;
  conn: ClientConnection;
  init: InitializeResponse;
  acpSessionId: string | null;
  parsedOptions: ParsedSessionOptions;
  nativeConfigRevision: number;
  inFlight: boolean;
  lastUsedAt: number;
  activeTurn: ActiveTurnBridge | null;
  backgroundBridge: ActiveTurnBridge | null;
  turnBridges: Map<string, ActiveTurnBridge>;
  lastBackgroundActivityAt: number;
  stderrTail: string[];
  needsConfigReload: boolean;
  mcpConfigEpoch: number;
  builtinMcp?: Awaited<ReturnType<McpService['bindBuiltinArtifactServer']>>;
  detachedElicitationResolvers: Map<string, NativeInteractionResolver<CreateElicitationResponse>>;
  idleWaiters: Set<() => void>;
}

export class AcpClientManager {
  private readonly workers = new Map<string, WorkerInstance>();
  private readonly connecting = new Map<string, Promise<WorkerInstance>>();
  private shuttingDown = false;
  private readonly shutdownWorkers = new WeakSet<WorkerInstance>();
  // Live notification snapshots are scoped to the owning bridge and exact native session.
  // Do not rebuild approval data from persisted transcript rows or another native session.
  private readonly toolApprovalSnapshots = new WeakMap<ActiveTurnBridge, Map<string, Map<string, ToolApprovalSnapshot>>>();
  private readonly userOptionsCache = new Map<string, { options: ParsedSessionOptions; cachedAt: number }>();
  private readonly userOptionProbes = new Map<string, Promise<ParsedSessionOptions>>();
  private globalMcpConfigEpoch = 0;
  private readonly userMcpConfigEpoch = new Map<string, number>();
  private readonly chatMcpConfigEpoch = new Map<string, number>();
  private readonly cleanupTimer: NodeJS.Timeout;
  private readonly startupTimeoutMs = 20_000;
  private readonly workspaceHandoffs = new Map<string, Promise<void>>();
  private readonly backgroundProjectors = new Map<string, Set<Promise<void>>>();
  private backgroundWorkspaceReady: (() => void) | undefined;

  constructor(
    private readonly config: AppConfig,
    private readonly db: AppDatabase,
    private readonly hub: SyncHub,
    private readonly artifactService: ArtifactService,
    private readonly skillService?: SkillService,
    private readonly pushService?: PushNotificationService,
    private readonly mcpService?: McpService
  ) {
    this.cleanupTimer = setInterval(() => this.evictIdleWorkers(), 30_000);
    this.cleanupTimer.unref();
  }

  private getExpectedMcpConfigEpoch(userId: string, chatId: string): number {
    return (
      this.globalMcpConfigEpoch +
      (this.userMcpConfigEpoch.get(userId) ?? 0) +
      (this.chatMcpConfigEpoch.get(`${userId}:${chatId}`) ?? 0)
    );
  }

  private notifyWorkerIdleWaiters(w: WorkerInstance): void {
    if (w.idleWaiters.size === 0) return;
    for (const notify of w.idleWaiters) {
      notify();
    }
    w.idleWaiters.clear();
  }

  private waitForWorkerIdleOrExit(w: WorkerInstance, abortSignal?: AbortSignal): Promise<void> {
    if (!this.isWorkerBusy(w) || w.process.killed || w.process.exitCode !== null) {
      return Promise.resolve();
    }
    if (abortSignal?.aborted) {
      return Promise.reject(
        new Error('バックグラウンド処理完了後の設定反映待機中にキャンセルされました。')
      );
    }
    return new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        w.idleWaiters.delete(onIdle);
        abortSignal?.removeEventListener('abort', onAbort);
      };
      const onIdle = () => {
        cleanup();
        resolve();
      };
      const onAbort = () => {
        cleanup();
        reject(new Error('バックグラウンド処理完了後の設定反映待機中にキャンセルされました。'));
      };
      w.idleWaiters.add(onIdle);
      abortSignal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  private waitForBackgroundWorkspaceProjection(
    projectors: Set<Promise<void>>, abortSignal: AbortSignal,
  ): Promise<void> {
    abortSignal.throwIfAborted();
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => reject(abortSignal.reason);
      abortSignal.addEventListener('abort', onAbort, { once: true });
      void Promise.allSettled(projectors).then(() => {
        abortSignal.removeEventListener('abort', onAbort);
        resolve();
      });
    });
  }

  private maybeReloadIdleFlaggedWorker(w: WorkerInstance): void {
    if (this.isWorkerBusy(w)) return;
    this.notifyWorkerIdleWaiters(w);
    const stale =
      w.needsConfigReload ||
      w.mcpConfigEpoch !== this.getExpectedMcpConfigEpoch(w.userId, w.chatId);
    if (stale) {
      void this.stopWorkerByKey(w.key);
    }
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    clearInterval(this.cleanupTimer);
    // A startup already owns its bounded native handshake. Stop it only
    // after it has settled and either registered its worker or cleaned up.
    await Promise.allSettled([...this.connecting.values()]);
    const workers = [...this.workers.values()];
    for (const worker of workers) this.shutdownWorkers.add(worker);
    await Promise.all(workers.map(async (worker) => {
      await this.stopWorkerByKey(worker.key);
      await this.waitForShutdownExit(worker);
    }));
    await this.drainWorkspaceWork();
  }

  async drainWorkspaceWork(): Promise<void> {
    while (this.workspaceHandoffs.size || this.backgroundProjectors.size) {
      await Promise.allSettled([
        ...this.workspaceHandoffs.values(),
        ...[...this.backgroundProjectors.values()].flatMap((work) => [...work]),
      ]);
    }
  }

  private waitForShutdownExit(worker: WorkerInstance): Promise<void> {
    const child = worker.process;
    if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const done = () => { clearTimeout(escalate); clearTimeout(deadline); resolve(); };
      const escalate = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }, 1_000);
      const deadline = setTimeout(() => {
        child.off('exit', done);
        clearTimeout(escalate);
        reject(new Error('ACP worker did not exit during shutdown'));
      }, 5_000);
      child.once('exit', done);
    });
  }

  private assertAcceptingWorkers(): void {
    if (this.shuttingDown) throw new AcpShuttingDownError();
  }

  invalidateUserOptionsCache(userId: string): void {
    for (const cache of [this.userOptionsCache, this.userOptionProbes]) {
      for (const key of cache.keys()) {
        if (key.startsWith(`${userId}:`)) cache.delete(key);
      }
    }
  }

  async stopAllForUser(userId: string): Promise<void> {
    this.invalidateUserOptionsCache(userId);
    const keys = [...this.workers.values()].filter((w) => w.userId === userId).map((w) => w.key);
    await Promise.allSettled(keys.map((k) => this.stopWorkerByKey(k)));
  }

  async stopIdleWorkersForUser(userId: string): Promise<void> {
    this.invalidateUserOptionsCache(userId);
    this.userMcpConfigEpoch.set(userId, (this.userMcpConfigEpoch.get(userId) ?? 0) + 1);
    const idleKeys: string[] = [];
    for (const w of this.workers.values()) {
      if (w.userId !== userId) continue;
      if (this.isWorkerBusy(w)) {
        w.needsConfigReload = true;
      } else {
        idleKeys.push(w.key);
      }
    }
    await Promise.allSettled(idleKeys.map((k) => this.stopWorkerByKey(k)));
  }

  async stopIdleWorkersForChats(userId: string, chatIds: Iterable<string>): Promise<void> {
    const uniqueChatIds = new Set<string>();
    for (const cid of chatIds) {
      if (cid) uniqueChatIds.add(cid);
    }
    if (uniqueChatIds.size === 0) return;

    const idleKeys: string[] = [];
    for (const chatId of uniqueChatIds) {
      const key = `${userId}:${chatId}`;
      this.chatMcpConfigEpoch.set(key, (this.chatMcpConfigEpoch.get(key) ?? 0) + 1);
      const w = this.workers.get(key);
      if (!w) continue;
      if (this.isWorkerBusy(w)) {
        w.needsConfigReload = true;
      } else {
        idleKeys.push(key);
      }
    }
    await Promise.allSettled(idleKeys.map((k) => this.stopWorkerByKey(k)));
  }

  async stopIdleWorkersForAllUsers(): Promise<void> {
    this.userOptionsCache.clear();
    this.userOptionProbes.clear();
    this.globalMcpConfigEpoch += 1;
    const idleKeys: string[] = [];
    for (const w of this.workers.values()) {
      if (this.isWorkerBusy(w)) {
        w.needsConfigReload = true;
      } else {
        idleKeys.push(w.key);
      }
    }
    await Promise.allSettled(idleKeys.map((k) => this.stopWorkerByKey(k)));
  }

  async stopChatWorker(userId: string, chatId: string): Promise<void> {
    const key = `${userId}:${chatId}`;
    const starting = this.connecting.get(key);
    await this.stopWorkerByKey(key);
    if (starting) {
      await starting.catch(() => {});
      await this.stopWorkerByKey(key);
    }
    // Explicit deletion/refresh must not remove a workspace while its
    // already completed ACP turn is still publishing artifacts from it.
    await this.workspaceHandoffs.get(key)?.catch(() => {});
    await Promise.allSettled(this.backgroundProjectors.get(key) ?? []);
  }

  hasBackgroundWorkspaceProjection(userId: string, chatId: string): boolean {
    return this.backgroundProjectors.has(`${userId}:${chatId}`);
  }

  onBackgroundWorkspaceReady(listener: () => void): void {
    this.backgroundWorkspaceReady = listener;
  }

  hasChatWorkerActivity(userId: string, chatId: string): boolean {
    const key = `${userId}:${chatId}`;
    const worker = this.workers.get(key);
    return this.connecting.has(key) || this.workspaceHandoffs.has(key) || this.backgroundProjectors.has(key) ||
      this.db.hasPendingWorkspaceHandoff(userId, chatId) || Boolean(worker && this.isWorkerBusy(worker));
  }

  async stopChatWorkerIfIdle(userId: string, chatId: string): Promise<boolean> {
    const key = `${userId}:${chatId}`;
    const w = this.workers.get(key);
    if (!w) return true;
    if (this.isWorkerBusy(w)) return false;
    await this.stopWorkerByKey(key);
    return true;
  }

  private mergeAvailableCommands(
    userId: string,
    acpCommands: AvailableCommandItem[] | undefined
  ): AvailableCommandItem[] {
    const skillCommands = this.skillService
      ? this.skillService.listAvailableSkillCommands(userId)
      : [];
    const acpByExactName = new Map<string, AvailableCommandItem>();
    const acpLowerNames = new Set<string>();

    // Preserve ACP-provided commands by their exact original name so distinct-case commands (e.g. `Foo` vs `foo`) are never collapsed.
    for (const cmd of acpCommands ?? []) {
      if (!acpByExactName.has(cmd.name)) {
        acpByExactName.set(cmd.name, cmd);
      }
      acpLowerNames.add(cmd.name.toLowerCase());
    }

    const result: AvailableCommandItem[] = [...acpByExactName.values()];
    const addedSkillLowerNames = new Set<string>();
    for (const sk of skillCommands) {
      const key = sk.name.toLowerCase();
      if (!acpLowerNames.has(key) && !addedSkillLowerNames.has(key)) {
        addedSkillLowerNames.add(key);
        result.push(sk);
      }
    }
    return result.sort((a, b) => a.name.localeCompare(b.name));
  }

  private enrichParsedOptions(
    userId: string,
    parsed: ParsedSessionOptions,
    ctx: { projectId?: string | null; chatId?: string | null },
    acpCommandsOverride?: AvailableCommandItem[]
  ): ParsedSessionOptions {
    const baseCommands =
      acpCommandsOverride ??
      (parsed.availableCommands ?? []).filter((c) => c.source !== 'skill');
    const merged = this.mergeAvailableCommands(userId, baseCommands);
    return {
      ...parsed,
      availableCommands: merged,
    };
  }

  async getOrProbeUserOptions(
    userId: string,
    desiredModelId: string | null = null,
    ctx: { projectId?: string | null; chatId?: string | null } = {}
  ): Promise<ParsedSessionOptions | null> {
    const profile = this.db.getAgyProfile(userId);
    if (!profile || profile.authStatus !== 'authenticated') {
      return null;
    }

    assertPackagedBuiltinSkills(profile.profileDir, this.config.builtinSkillsDir, this.config.agyMode === 'real');

    // Only an explicitly requested chat can reuse its own worker. Drafts
    // need a clean probe, not another chat's model, effort, or commands.
    const worker = ctx.chatId ? this.workers.get(`${userId}:${ctx.chatId}`) : undefined;
    if (worker?.parsedOptions.configOptions.length &&
        (desiredModelId == null || worker.parsedOptions.currentModelId === desiredModelId)) {
      return this.enrichParsedOptions(userId, worker.parsedOptions, ctx);
    }

    const cacheKey = `${userId}:${JSON.stringify(desiredModelId)}`;
    const cached = this.userOptionsCache.get(cacheKey);
    if (cached && Date.now() - cached.cachedAt < 15 * 60 * 1000) {
      return this.enrichParsedOptions(userId, cached.options, ctx);
    }

    const inFlight = this.userOptionProbes.get(cacheKey);
    if (inFlight) {
      return this.enrichParsedOptions(userId, await inFlight, ctx);
    }

    const promise = this.probeUserOptionsOnce(userId, profile.profileDir, desiredModelId).then(({ options, rejected }) => {
      // A switch does not change the unfiltered draft probe's native default.
      // A rejected or removed model must never be cached under its old ID.
      if (!rejected && this.userOptionProbes.get(cacheKey) === promise && options.configOptions.length &&
          (desiredModelId == null || options.currentModelId === desiredModelId)) {
        this.userOptionsCache.set(cacheKey, { options, cachedAt: Date.now() });
      }
      return options;
    }).finally(() => {
      if (this.userOptionProbes.get(cacheKey) === promise) this.userOptionProbes.delete(cacheKey);
    });
    this.userOptionProbes.set(cacheKey, promise);
    return this.enrichParsedOptions(userId, await promise, ctx);
  }

  private async probeUserOptionsOnce(
    userId: string,
    profileDir: string,
    desiredModelId: string | null
  ): Promise<{ options: ParsedSessionOptions; rejected: boolean }> {
    this.skillService?.syncBuiltinSkillsToProfile(profileDir);
    const tempProbeCwd = path.join(profileDir, '.tmp', 'options-probe');
    fs.mkdirSync(tempProbeCwd, { recursive: true, mode: 0o700 });
    const apiKey = this.loadApiKeyForUser(userId);
    const spec = buildAgyCommandSpec({
      config: this.config,
      subcommandArgs: ['acp'],
      profileDir,
      workspaceDir: tempProbeCwd,
      geminiApiKey: apiKey,
      enableSandboxBwrap: false,
    });

    const child = spawn(spec.command, spec.args, {
      cwd: tempProbeCwd,
      env: spec.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    try {
      const commandsBySession = new Map<string, AvailableCommandItem[]>();
      const optionsBySession = new Map<string, SessionConfigOption[]>();
      const app = client({ name: 'antigravity-chat-options-probe' }).onNotification(
        methods.client.session.update,
        async ({ params }) => {
          if (params.update.sessionUpdate === 'available_commands_update') {
            commandsBySession.set(params.sessionId, mapAcpAvailableCommands(params.update.availableCommands));
          } else if (params.update.sessionUpdate === 'config_option_update') {
            optionsBySession.set(params.sessionId, params.update.configOptions);
          }
        }
      );
      const stream = ndJsonStream(
        Writable.toWeb(child.stdin) as unknown as WritableStream<Uint8Array>,
        Readable.toWeb(child.stdout) as unknown as ReadableStream<Uint8Array>
      );
      const conn = app.connect(stream);
      const init = await Promise.race([
        conn.agent.request(methods.agent.initialize, {
          protocolVersion: PROTOCOL_VERSION,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
          clientInfo: { name: 'antigravity-chat-ui', title: 'Antigravity Chat UI', version: this.config.appVersion },
        }),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error('ACP options initialize timeout')), 15_000)),
      ]);

      const created = (await conn.agent.request(methods.agent.session.new, {
        cwd: tempProbeCwd,
        mcpServers: [],
      })) as NewSessionResponse & { models?: RawSessionModelState | null };
      const id = created.sessionId;
      let parsed = normalizeConfigOptions(
        created.configOptions ?? optionsBySession.get(id),
        commandsBySession.get(id),
        created.models
      );
      let rejected = false;
      optionsBySession.delete(id);
      if (desiredModelId != null && parsed.currentModelId !== desiredModelId
          && advertisesValue(parsed, parsed.modelOptionId, desiredModelId)) {
        try {
          const updated = await conn.agent.request(methods.agent.session.setConfigOption, {
            sessionId: id, configId: parsed.modelOptionId!, value: desiredModelId,
          });
          // The RPC resolves with a complete snapshot. Earlier notification
          // snapshots are superseded; later ones can still arrive before close.
          optionsBySession.delete(id);
          parsed = normalizeConfigOptions(updated.configOptions, commandsBySession.get(id));
        } catch (error) {
          // A removed selection must not hide an already observed catalog.
          // Other errors (for example authentication or transport) propagate.
          if (!(error instanceof RequestError) || error.code !== -32602) throw error;
          rejected = true;
        }
      }

      if (init.agentCapabilities?.sessionCapabilities?.close && created.sessionId) {
        await conn.agent.request(methods.agent.session.close, { sessionId: created.sessionId }).catch(() => {});
      }
      conn.close();
      const latest = optionsBySession.get(id);
      if (latest) parsed = normalizeConfigOptions(latest, commandsBySession.get(id));

      return { options: { ...parsed, availableCommands: commandsBySession.get(id) ?? [] }, rejected };
    } catch (cause) {
      throw new BuiltinReadinessError('ACP_STARTUP_UNAVAILABLE', 'Antigravity からモデルの選択肢を取得できませんでした。再試行してください。', { cause });
    } finally {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
  }

  /**
   * Probes official ACP `initialize` + optionally `session/new` to verify that
   * an isolated profile is genuinely authenticated without inspecting token files.
   */
  async verifyProfileViaOfficialAcp(userId: string, tempProbeCwd: string): Promise<{
    authenticated: boolean;
    authMethods: Array<{ id: string; name: string }>;
    error?: string;
  }> {
    const profile = this.db.getAgyProfile(userId);
    if (!profile) {
      return { authenticated: false, authMethods: [], error: 'Profile not found' };
    }
    const apiKey = this.loadApiKeyForUser(userId);
    fs.mkdirSync(tempProbeCwd, { recursive: true, mode: 0o700 });
    const spec = buildAgyCommandSpec({
      config: this.config,
      subcommandArgs: ['acp'],
      profileDir: profile.profileDir,
      workspaceDir: tempProbeCwd,
      geminiApiKey: apiKey,
      enableSandboxBwrap: false,
    });

    const child = spawn(spec.command, spec.args, {
      cwd: tempProbeCwd,
      env: spec.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    try {
      const app = client({ name: 'antigravity-chat-probe' });
      const stream = ndJsonStream(
        Writable.toWeb(child.stdin) as unknown as WritableStream<Uint8Array>,
        Readable.toWeb(child.stdout) as unknown as ReadableStream<Uint8Array>
      );
      const conn = app.connect(stream);
      const init = await Promise.race([
        conn.agent.request(methods.agent.initialize, {
          protocolVersion: PROTOCOL_VERSION,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
          clientInfo: { name: 'antigravity-chat-ui', title: 'Antigravity Chat UI', version: this.config.appVersion },
        }),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error('ACP initialize timeout')), 15_000)),
      ]);

      const authMethods = (init.authMethods ?? []).map((m) => ({ id: m.id, name: m.name }));
      // Probe session/new cleanly and close immediately
      const created = await conn.agent.request(methods.agent.session.new, {
        cwd: tempProbeCwd,
        mcpServers: [],
      });
      if (init.agentCapabilities?.sessionCapabilities?.close && created.sessionId) {
        await conn.agent.request(methods.agent.session.close, { sessionId: created.sessionId }).catch(() => {});
      }
      conn.close();
      return { authenticated: true, authMethods };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { authenticated: false, authMethods: [], error: msg };
    } finally {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
  }

  async attemptOfficialLogoutViaAcp(userId: string, tempCwd: string): Promise<void> {
    const profile = this.db.getAgyProfile(userId);
    if (!profile) return;
    fs.mkdirSync(tempCwd, { recursive: true, mode: 0o700 });
    const spec = buildAgyCommandSpec({
      config: this.config,
      subcommandArgs: ['acp'],
      profileDir: profile.profileDir,
      workspaceDir: tempCwd,
      enableSandboxBwrap: false,
    });
    const child = spawn(spec.command, spec.args, { cwd: tempCwd, env: spec.env, stdio: ['pipe', 'pipe', 'pipe'] });
    try {
      const app = client({ name: 'antigravity-chat-logout' });
      const conn = app.connect(
        ndJsonStream(
          Writable.toWeb(child.stdin) as unknown as WritableStream<Uint8Array>,
          Readable.toWeb(child.stdout) as unknown as ReadableStream<Uint8Array>
        )
      );
      const init = await conn.agent.request(methods.agent.initialize, {
        protocolVersion: PROTOCOL_VERSION,
        clientInfo: { name: 'antigravity-chat-ui', version: this.config.appVersion },
      });
      if (init.agentCapabilities?.auth?.logout) {
        await conn.agent.request(methods.agent.logout, {});
      }
      conn.close();
    } catch {
      // Fall through to CLI auth logout
    } finally {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
  }

  /** Read options from an existing worker without starting, resuming or modifying ACP. */
  peekSessionOptions(userId: string, chatId: string): ParsedSessionOptions | null {
    if (!this.db.getChat(userId, chatId)) return null;
    return this.workers.get(`${userId}:${chatId}`)?.parsedOptions ?? null;
  }

  hasLiveWorker(userId: string, chatId: string): boolean {
    const worker = this.workers.get(`${userId}:${chatId}`);
    return Boolean(worker && worker.process.exitCode === null && worker.process.signalCode === null);
  }

  /** Check a read-only idempotent acknowledgement without queuing or interrupting ACP. */
  hasReadyLiveSession(userId: string, chatId: string): boolean {
    this.assertProjectMirrorReady(userId, chatId);
    if (this.isWorkspaceRecoveryBlocked(userId, chatId)) throw workspaceRecoveryError();
    if (this.db.getAgyProfile(userId)?.authStatus !== 'authenticated') throw this.workerAuthenticationRequired();
    const worker = this.workers.get(`${userId}:${chatId}`);
    const chat = this.db.getChat(userId, chatId);
    if (!chat || !worker || worker.process.killed || worker.process.exitCode !== null ||
        worker.process.signalCode !== null || worker.acpSessionId !== chat.acpSessionId ||
        worker.needsConfigReload ||
        worker.mcpConfigEpoch !== this.getExpectedMcpConfigEpoch(userId, chatId)) {
      return false;
    }
    this.assertWorkerBuiltins(worker);
    return true;
  }

  /** Prepare an explicit replacement without clearing the previous native session on failure. */
  async resetChatSession(
    userId: string,
    chatId: string,
    options: { expectedSessionId: string }
  ): Promise<ChatRecord | null> {
    const key = `${userId}:${chatId}`;
    const chat = this.db.getChat(userId, chatId);
    if (!chat) return null;

    const expectedSessionId = options.expectedSessionId.trim();
    if (!expectedSessionId) {
      throw new SessionResetConflictError(
        'session_changed',
        chat.acpSessionId,
        'リセット対象のセッションIDが指定されていません。'
      );
    }
    if (chat.acpSessionId !== expectedSessionId) {
      throw new SessionResetConflictError(
        'session_changed',
        chat.acpSessionId,
        'セッション状態が既に更新されています。最新の状態を確認してください。'
      );
    }

    if (this.isWorkspaceRecoveryBlocked(userId, chatId)) throw workspaceRecoveryError();
    if (this.db.getActiveRunForChat(userId, chatId) || this.connecting.has(key) ||
        this.workspaceHandoffs.has(key) || this.backgroundProjectors.has(key)) {
      throw new SessionResetConflictError(
        'active_run',
        chat.acpSessionId,
        'このチャットは現在実行中のため、セッションをリセットできません。'
      );
    }

    const existing = this.workers.get(key);
    if (existing && !existing.process.killed && existing.process.exitCode === null) {
      if (this.isWorkerBusy(existing)) {
        throw new SessionResetConflictError(
          'active_run',
          chat.acpSessionId,
          'このチャットは現在実行中のため、セッションをリセットできません。'
        );
      }
      if (existing.acpSessionId === expectedSessionId) {
        throw new SessionResetConflictError(
          'session_restored',
          chat.acpSessionId,
          'このセッションは既に別の画面で復元済みです。'
        );
      }
    }

    this.assertAcceptingWorkers();
    const replacement = (async () => {
      await this.stopWorkerByKey(key);
      return this.startWorker(userId, chatId, { expectedSessionId });
    })().finally(() => this.connecting.delete(key));
    this.connecting.set(key, replacement);
    await replacement;
    return this.db.getChat(userId, chatId);
  }

  async replaceProjectContextSession(
    userId: string,
    chatId: string,
    project: ProjectSessionRefresh,
  ): Promise<{ chat: ChatRecord; syncedPaths: string[] }> {
    // The caller holds the scheduler's idle-context fence; no native turn or
    // pending background task is interrupted to apply a project edit.
    project.assertAuthorized();
    if (this.hasChatWorkerActivity(userId, chatId) || this.db.getActiveRunForChat(userId, chatId)) {
      throw new SessionResetConflictError('active_run', project.expectedSessionId, '処理が終わってから再試行してください。');
    }
    const key = `${userId}:${chatId}`;
    const replacement: SessionReplacement = { expectedSessionId: project.expectedSessionId, project };
    this.assertReplacementCurrent(userId, chatId, replacement);
    this.assertAcceptingWorkers();
    const starting = (async () => {
      await this.stopWorkerByKey(key);
      return this.startWorker(userId, chatId, replacement);
    })().finally(() => this.connecting.delete(key));
    this.connecting.set(key, starting);
    await starting;
    return { chat: this.db.getChat(userId, chatId)!, syncedPaths: replacement.syncedPaths ?? [] };
  }

  private assertReplacementCurrent(userId: string, chatId: string, replacement: SessionReplacement): void {
    const current = this.db.getChat(userId, chatId);
    const target = replacement.project;
    target?.assertAuthorized();
    if (!current || current.acpSessionId !== replacement.expectedSessionId || (target && (
      current.projectId !== target.projectId ||
      this.db.getProject(userId, target.projectId)?.contextVersion !== target.projectContextVersion
    ))) {
      throw new SessionResetConflictError(
        'session_changed', current?.acpSessionId ?? null, 'チャットまたはプロジェクトが更新されました。最新の状態を確認して再試行してください。',
      );
    }
  }

  async ensureSessionOptions(userId: string, chatId: string): Promise<ParsedSessionOptions> {
    const chat = this.db.getChat(userId, chatId);
    const worker = await this.getOrStartWorker(userId, chatId);
    const enriched = this.enrichParsedOptions(userId, worker.parsedOptions, {
      projectId: chat?.projectId ?? null,
      chatId,
    });
    worker.parsedOptions = enriched;
    return enriched;
  }

  async setChatConfig(
    userId: string,
    chatId: string,
    patch: { modelId?: string | null; effortValue?: string | null; title?: string }
  ): Promise<{ chat: ChatRecord; configOptions: ParsedSessionOptions }> {
    const chat = this.db.getChat(userId, chatId);
    if (!chat) throw new Error('Chat not found');

    const worker = await this.getOrStartWorker(userId, chatId);
    if (!worker.acpSessionId) throw new Error('ACP session not initialized');

    const requestOption = async (configId: string | null, value: string | null | undefined) => {
      if (value == null) return;
      if (!configId || !advertisesValue(worker.parsedOptions, configId, value)) throw new UnavailableConfigValueError();
      const sessionId = worker.acpSessionId!;
      const revision = worker.nativeConfigRevision;
      const res = await worker.conn.agent.request(methods.agent.session.setConfigOption, {
        sessionId, configId, value,
      }).catch((error: unknown) => {
        if (error instanceof RequestError && error.code === -32602) throw new UnavailableConfigValueError();
        throw error;
      });
      if (this.workers.get(worker.key) !== worker || this.db.getChat(userId, chatId)?.acpSessionId !== sessionId) {
        throw new SessionResetConflictError('session_changed', sessionId, 'セッションが更新されました。最新の設定を確認してください。');
      }
      // Do not roll back a live observation already delivered to the UI.
      if (worker.nativeConfigRevision !== revision) return;
      const prevAcpCommands = (worker.parsedOptions.availableCommands ?? []).filter(c => c.source !== 'skill');
      worker.parsedOptions = this.enrichParsedOptions(
        userId, normalizeConfigOptions(res.configOptions), { projectId: chat.projectId, chatId }, prevAcpCommands
      );
    };

    if (patch.modelId != null) {
      await requestOption(worker.parsedOptions.modelOptionId, patch.modelId);
    }
    if (patch.effortValue != null) {
      await requestOption(worker.parsedOptions.effortOptionId, patch.effortValue);
    }


    const current = this.db.getChat(userId, chatId);
    if (!current || current.acpSessionId !== worker.acpSessionId) {
      throw new SessionResetConflictError('session_changed', worker.acpSessionId, 'セッションが更新されました。最新の設定を確認してください。');
    }
    const updatedChat = this.db.updateChat(userId, chatId, {
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      modelId: worker.parsedOptions.currentModelId ?? current.modelId,
      effortValue: worker.parsedOptions.currentEffortValue ?? current.effortValue,
    })!;

    this.hub.emitDurable({
      userId,
      type: 'chat.updated',
      chatId,
      payload: { chat: updatedChat, sessionOptions: worker.parsedOptions },
    });

    return { chat: updatedChat, configOptions: worker.parsedOptions };
  }

  resolvePendingPermission(params: {
    userId: string;
    chatId: string;
    permissionId: string;
    selectedOptionId: string | null;
    cancel?: boolean;
    clientId?: string | null;
    resumeRun?: boolean;
  }): PendingPermissionRecord | null {
    const existing = this.db.getPermission(params.userId, params.permissionId);
    if (!existing || existing.chatId !== params.chatId || existing.status !== 'pending') {
      return null;
    }

    const effectiveOptionId = params.cancel ? null : params.selectedOptionId;
    if (!params.cancel && !existing.options.some((option) => option.optionId === effectiveOptionId)) {
      return null;
    }

    const status = params.cancel ? 'cancelled' : 'resolved';
    const updated = this.db.resolvePermissionAtomically({
      userId: params.userId,
      permissionId: params.permissionId,
      selectedOptionId: effectiveOptionId,
      status,
      clientId: params.clientId,
    });
    if (!updated) {
      return null;
    }

    const worker = this.workers.get(`${params.userId}:${params.chatId}`);
    let targetBridge: ActiveTurnBridge | null = null;
    if (worker) {
      if (worker.activeTurn?.pendingResolvers.has(params.permissionId)) {
        targetBridge = worker.activeTurn;
      } else {
        for (const b of worker.turnBridges.values()) {
          if (b.pendingResolvers.has(params.permissionId)) {
            targetBridge = b;
            break;
          }
        }
        if (!targetBridge && worker.backgroundBridge?.pendingResolvers.has(params.permissionId)) {
          targetBridge = worker.backgroundBridge;
        }
      }
    }
    const resolver = targetBridge?.pendingResolvers.get(params.permissionId);
    if (resolver && targetBridge) {
      targetBridge.pendingResolvers.delete(params.permissionId);
      if (params.cancel || !effectiveOptionId) {
        resolver.resolve({ outcome: { outcome: 'cancelled' } });
      } else {
        resolver.resolve({ outcome: { outcome: 'selected', optionId: effectiveOptionId } });
      }
    }

    const hasPendingForRun =
      (targetBridge
        ? targetBridge.pendingResolvers.size > 0 || targetBridge.pendingElicitationResolvers.size > 0
        : false) ||
      this.db
        .listPendingPermissionsForChat(params.userId, params.chatId)
        .some((p) => p.runId === updated.runId) ||
      this.db
        .listPendingElicitationsForChat(params.userId, params.chatId)
        .some((e) => e.runId === updated.runId);

    const run = this.db.getRun(params.userId, updated.runId);
    const resumeRun = params.resumeRun !== false && !targetBridge?.cancellation;
    if (run && run.status === 'awaiting_permission' && !hasPendingForRun && resumeRun) {
      this.db.updateRun(params.userId, run.id, { status: 'running' });
    }

    this.hub.emitDurable({
      userId: params.userId,
      type: 'permission.resolved',
      chatId: params.chatId,
      runId: updated.runId,
      payload: { permission: updated, hasPendingForRun, resumeRun },
    });
    if (worker) {
      this.maybeReloadIdleFlaggedWorker(worker);
    }
    return updated;
  }

  resolvePendingElicitation(params: {
    userId: string;
    chatId: string;
    elicitationId: string;
    action: 'accept' | 'decline' | 'cancel';
    content?: Record<string, ElicitationContentValue> | null;
    clientId?: string | null;
    resumeRun?: boolean;
  }): PendingElicitationRecord | null {
    const existing = this.db.getElicitation(params.userId, params.elicitationId);
    if (!existing || existing.chatId !== params.chatId || existing.status !== 'pending') {
      return null;
    }

    const status: PendingElicitationRecord['status'] =
      params.action === 'cancel' ? 'cancelled' : 'resolved';
    const responseContent =
      params.action === 'accept' ? (params.content ?? null) : null;

    const updated = this.db.resolveElicitationAtomically({
      userId: params.userId,
      elicitationId: params.elicitationId,
      selectedAction: params.action,
      responseContent,
      status,
      clientId: params.clientId,
    });
    if (!updated) {
      return null;
    }

    const worker = this.workers.get(`${params.userId}:${params.chatId}`);
    let targetBridge: ActiveTurnBridge | null = null;
    if (worker) {
      if (worker.activeTurn?.pendingElicitationResolvers.has(params.elicitationId)) {
        targetBridge = worker.activeTurn;
      } else {
        for (const b of worker.turnBridges.values()) {
          if (b.pendingElicitationResolvers.has(params.elicitationId)) {
            targetBridge = b;
            break;
          }
        }
        if (!targetBridge && worker.backgroundBridge?.pendingElicitationResolvers.has(params.elicitationId)) {
          targetBridge = worker.backgroundBridge;
        }
      }
    }
    let resolver = targetBridge?.pendingElicitationResolvers.get(params.elicitationId);
    if (resolver && targetBridge) {
      targetBridge.pendingElicitationResolvers.delete(params.elicitationId);
    } else if (worker?.detachedElicitationResolvers.has(params.elicitationId)) {
      resolver = worker.detachedElicitationResolvers.get(params.elicitationId);
      worker.detachedElicitationResolvers.delete(params.elicitationId);
    }
    if (resolver) {
      if (params.action === 'accept') {
        resolver.resolve({
          action: 'accept',
          ...(responseContent !== null ? { content: responseContent } : {}),
        });
      } else {
        resolver.resolve({ action: params.action });
      }
    }

    const hasPendingForRun = updated.runId
      ? (targetBridge
          ? targetBridge.pendingResolvers.size > 0 || targetBridge.pendingElicitationResolvers.size > 0
          : false) ||
        this.db
          .listPendingPermissionsForChat(params.userId, params.chatId)
          .some((p) => p.runId === updated.runId) ||
        this.db
          .listPendingElicitationsForChat(params.userId, params.chatId)
          .some((e) => e.runId === updated.runId)
      : false;

    const run = updated.runId ? this.db.getRun(params.userId, updated.runId) : null;
    const resumeRun = params.resumeRun !== false && !targetBridge?.cancellation;
    if (run && run.status === 'awaiting_permission' && !hasPendingForRun && resumeRun) {
      this.db.updateRun(params.userId, run.id, { status: 'running' });
    }

    this.hub.emitDurable({
      userId: params.userId,
      type: 'elicitation.resolved',
      chatId: params.chatId,
      runId: updated.runId,
      payload: { elicitation: updated, hasPendingForRun, resumeRun },
    });
    if (worker) {
      this.maybeReloadIdleFlaggedWorker(worker);
    }
    return updated;
  }

  async cancelTurn(userId: string, chatId: string, runId: string): Promise<void> {
    const worker = this.workers.get(`${userId}:${chatId}`);
    const turn = worker?.activeTurn;
    if (!worker || !turn || turn.runId !== runId) return;

    // The abort listener and the API caller may both reach here for one run.
    // Share the operation, including cleanup, rather than cancelling the native session twice.
    turn.cancellation ??= Promise.resolve().then(() => {
      if (this.workers.get(worker.key) !== worker || worker.activeTurn !== turn) return;
      return this.cancelActiveTurn(worker, turn);
    }).catch(error => {
      turn.cancellation = undefined;
      throw error;
    });
    return turn.cancellation;
  }

  private async cancelActiveTurn(worker: WorkerInstance, turn: ActiveTurnBridge): Promise<void> {
    const sessionId = worker.acpSessionId;
    if (!sessionId) return;
    // A root stop only settles root requests. AGY may leave descendants running
    // and decides when/if to withdraw each child's requests.
    this.cancelNativeSessionInteractions(worker, turn, sessionId, false);
    await worker.conn.agent.notify(methods.agent.session.cancel, { sessionId });
  }

  private cancelNativeSessionInteractions(
    worker: WorkerInstance,
    turn: ActiveTurnBridge,
    nativeSessionId: string,
    resumeRun: boolean,
  ): void {
    for (const [permissionId, pending] of turn.pendingResolvers) {
      if (pending.nativeSessionId !== nativeSessionId) continue;
      const updated = this.resolvePendingPermission({
        userId: turn.userId, chatId: turn.chatId, permissionId,
        selectedOptionId: null, cancel: true, resumeRun,
      });
      if (!updated && turn.pendingResolvers.delete(permissionId)) {
        pending.resolve({ outcome: { outcome: 'cancelled' } });
      }
    }
    const settleElicitations = (entries: ActiveTurnBridge['pendingElicitationResolvers']) => {
      for (const [elicitationId, pending] of entries) {
        if (pending.nativeSessionId !== nativeSessionId) continue;
        const updated = this.resolvePendingElicitation({
          userId: turn.userId, chatId: turn.chatId, elicitationId,
          action: 'cancel', resumeRun,
        });
        if (!updated && entries.delete(elicitationId)) pending.resolve({ action: 'cancel' });
      }
    };
    settleElicitations(turn.pendingElicitationResolvers);
    // A native child state is an exact lifecycle receipt even for a detached
    // elicitation. A local root stop is scoped to the selected foreground turn.
    if (nativeSessionId !== worker.acpSessionId) settleElicitations(worker.detachedElicitationResolvers);
  }

  async executeTurn(params: {
    userId: string;
    chatId: string;
    runId: string;
    userText: string;
    attachments: AttachmentRef[];
    assistantMessageId: string;
    abortSignal: AbortSignal;
  }): Promise<{ stopReason: PromptResponse['stopReason']; workspaceHandoff: Promise<void> }> {
    const chat = this.db.getChat(params.userId, params.chatId);
    if (!chat) throw new Error('Chat not found');

    const workerKey = `${params.userId}:${params.chatId}`;
    let worker: WorkerInstance;
    do {
      worker = await this.getOrStartWorker(params.userId, params.chatId, params.abortSignal);
      if (worker.userId !== params.userId || !worker.acpSessionId) {
        throw new Error('ACP session mismatch or unavailable');
      }

      // Startup and explicit configuration requests apply the user's choice.
      // Once live, the native session owns its current settings; do not replay
      // a pre-await database snapshot before each prompt.
      // An older child may admit a projector while worker/config preparation
      // awaits. Only fence admitted projection, never a merely running child.
      // Keep the final check and the snapshot/native dispatch in one JS turn.
      let projectors: Set<Promise<void>> | undefined;
      while ((projectors = this.backgroundProjectors.get(workerKey))) {
        await this.waitForBackgroundWorkspaceProjection(projectors, params.abortSignal);
      }
      params.abortSignal.throwIfAborted();
      this.assertAcceptingWorkers();
    } while (
      this.workers.get(workerKey) !== worker || worker.process.killed || worker.process.exitCode !== null ||
      worker.needsConfigReload || worker.mcpConfigEpoch !== this.getExpectedMcpConfigEpoch(params.userId, params.chatId)
    );
    // Nothing below this check awaits before the native request is sent.
    this.assertWorkerBuiltins(worker);

    const beforeSnap = captureWorkspaceSnapshot(chat.workspaceDir);
    const olderNativeBridges = this.getBridgesNewestFirst(worker).filter((turn) => this.isBridgeBusy(turn));
    for (const earlier of olderNativeBridges) earlier.workspaceOverlapWith.add(params.assistantMessageId);
    const nowInit = Date.now();
    const bridge: ActiveTurnBridge = {
      runId: params.runId,
      userId: params.userId,
      chatId: params.chatId,
      assistantMessageId: params.assistantMessageId,
      contentText: '',
      thoughtsText: '',
      toolCalls: [],
      activity: [],
      sessionMessages: [],
      lastDbFlushAt: nowInit,
      pendingResolvers: new Map(),
      pendingElicitationResolvers: new Map(),
      beforeWorkspaceSnap: beforeSnap,
      workspaceOverlapWith: new Set(olderNativeBridges.map((turn) => turn.assistantMessageId)),
      workspaceWriteEvidence: new Map(),
      artifactIds: new Set(),
      pendingArtifactOps: [],
      backgroundSyncChain: Promise.resolve(),
      lastActivityAt: nowInit,
      subagents: new Map(),
      initialPromptDone: false,
      parentWakeupStarted: false,
      receivedWakeupText: false,
      wakeupCount: 0,
      wakeupContentOffset: 0,
      parentState: 'running',
      backgroundWorkCount: 0,
    };
    worker.inFlight = true;
    worker.lastUsedAt = Date.now();
    worker.activeTurn = bridge;
    worker.turnBridges.set(bridge.runId, bridge);
    this.pruneOldTurnBridges(worker);

    const onAbort = () => {
      this.cancelTurn(params.userId, params.chatId, params.runId).catch(error => {
        console.warn('[acp] session/cancel failed', error);
      });
    };
    params.abortSignal.addEventListener('abort', onAbort, { once: true });

    try {
      const promptBlocks: ContentBlock[] = [];

      if (params.userText.trim()) {
        promptBlocks.push({ type: 'text', text: params.userText });
      }

      const failedAttachments: FailedAttachmentDetail[] = [];
      for (const att of params.attachments) {
        try {
          const file = resolveArtifactFile(this.db, chat, att, {
            builtinSkillsDir: this.config.builtinSkillsDir, sharedSkillsDir: globalSkillRoot(this.config),
          });
          if (!file) {
            failedAttachments.push({
              artifactId: att.artifactId,
              filename: att.filename,
              reason: 'ファイルが見つからないか、ワークスペース外のため参照できません。',
            });
            continue;
          }
          const { absPath, relPath } = file;
          fs.accessSync(absPath, fs.constants.R_OK);
          const acpFilePath = worker.sandboxed
            ? path.posix.resolve(worker.sandboxWorkspaceRoot, relPath)
            : absPath;
          const uri = pathToFileURL(acpFilePath, { windows: worker.sandboxed ? false : undefined }).href;
          if (att.previewKind === 'image' && worker.init.agentCapabilities?.promptCapabilities?.image) {
            const b64 = fs.readFileSync(absPath).toString('base64');
            promptBlocks.push({
              type: 'image',
              mimeType: att.mimeType,
              data: b64,
              uri,
            });
          } else {
            promptBlocks.push({
              type: 'resource_link',
              name: att.filename,
              mimeType: att.mimeType,
              size: att.sizeBytes,
              uri,
            });
          }
        } catch (err) {
          failedAttachments.push({
            artifactId: att.artifactId,
            filename: att.filename,
            reason: err instanceof Error ? err.message : 'ファイルを読み取れませんでした。',
          });
        }
      }

      if (failedAttachments.length > 0) {
        throw new AttachmentPrepareError(failedAttachments);
      }

      if (promptBlocks.length === 0) {
        promptBlocks.push({ type: 'text', text: '' });
      }

      const response = await worker.conn.agent.request(methods.agent.session.prompt, {
        sessionId: worker.acpSessionId,
        prompt: promptBlocks,
      });

      // Yield to macrotask queue BEFORE marking initialPromptDone so any trailing
      // notifications flushed alongside the session/prompt response belong to the
      // initial turn rather than triggering Reactive Wakeup state transitions.
      await new Promise((r) => setImmediate(r));
      bridge.initialPromptDone = true;
      bridge.parentState = 'idle';
      bridge.wakeupContentOffset = bridge.contentText.length;

      const hintPaths = bridge.toolCalls.flatMap(tool => (tool.locations ?? [])
        .map(location => toHostWorkspacePath(worker.workspaceDir, worker.sandboxWorkspaceRoot, location.path)));

      // Commit the native result, replayable completion event and outstanding
      // workspace ownership together. A completed run can never be recovered as
      // interrupted, or allow a later prompt to overwrite unadopted files.
      if (bridge.activity.at(-1)?.kind === 'content') bridge.activity.push({ kind: 'answer_end' });
      const initialAttribution = this.workspaceAttribution(worker, bridge);
      const handoff: WorkspaceHandoffRecord = {
        runId: params.runId,
        userId: params.userId,
        chatId: params.chatId,
        assistantMessageId: params.assistantMessageId,
        beforeSnapshotJson: JSON.stringify([...beforeSnap]),
        hintPathsJson: JSON.stringify(initialAttribution
          ? {
              hintPaths,
              evidence: [...initialAttribution.evidence],
              disputed: [...initialAttribution.evidence].map(([relPath, sha256]) => workspaceEvidenceKey(relPath, sha256))
                .filter((key) => initialAttribution.competingEvidence.has(key)),
            }
          : hintPaths),
      };
      const nativeEvents: SyncEventEnvelope[] = [];
      const status = response.stopReason === 'cancelled' ? 'cancelled' : 'completed';
      this.db.db.exec('BEGIN IMMEDIATE;');
      try {
        const message = this.db.updateMessage(params.userId, params.assistantMessageId, {
          contentText: bridge.contentText,
          thoughtsText: bridge.thoughtsText,
          toolCalls: bridge.toolCalls,
          activity: bridge.activity,
          sessionMessages: bridge.sessionMessages,
          artifactIds: [...bridge.artifactIds],
          status,
        });
        const run = this.db.updateRun(params.userId, params.runId, {
          status, stopReason: response.stopReason, finishedAt: Date.now(),
        });
        if (!message || !run) throw new Error('Native completion target no longer exists');
        this.db.insertWorkspaceHandoffInTx(handoff);
        for (const [type, payload] of [
          ['message.updated', { message }],
          ['run.finished', { run, message, nextActiveRun: this.db.getActiveRunForChat(params.userId, params.chatId) }],
        ] as const) {
          nativeEvents.push(this.db.insertSyncEventInTx({
            eventId: crypto.randomUUID(), userId: params.userId, chatId: params.chatId, runId: params.runId,
            type, payload,
          }));
        }
        this.db.db.exec('COMMIT;');
      } catch (err) {
        this.db.db.exec('ROLLBACK;');
        throw err;
      }
      for (const envelope of nativeEvents) this.hub.broadcastPersistedEvent(envelope);

      // Adoption runs outside the ACP slot; the same-chat ownership fence is
      // released only after this handoff has committed or reported its errors.
      const olderProjectors = [...(this.backgroundProjectors.get(worker.key) ?? [])];
      const workspaceHandoff = new Promise<void>((resolve) => setImmediate(resolve))
        .then(async () => {
          // Let an already admitted older child's owned projection settle before
          // adopting remaining shared deltas. Native B is already complete.
          await Promise.allSettled(olderProjectors);
          await this.drainPendingArtifactOps(bridge);
          await this.adoptWorkspaceHandoff(handoff, beforeSnap, hintPaths, bridge.artifactIds,
            this.workspaceAttribution(worker, bridge));
        }).catch((err: unknown) => {
          this.reportWorkspaceHandoffFailure(handoff, err);
          throw err;
        });
      this.workspaceHandoffs.set(worker.key, workspaceHandoff);
      // Late ACP wakeup updates can still stream; their workspace scans are
      // serialized behind the original turn's adoption rather than racing it.
      bridge.backgroundSyncChain = workspaceHandoff.catch(() => {});
      void workspaceHandoff.finally(() => {
        if (this.workspaceHandoffs.get(worker.key) === workspaceHandoff) {
          this.workspaceHandoffs.delete(worker.key);
        }
        if (this.workers.get(worker.key) === worker) {
          this.maybeReloadIdleFlaggedWorker(worker);
        }
      }).catch(() => { /* Scheduler reports handoff failures without rewriting ACP status. */ });
      return { stopReason: response.stopReason, workspaceHandoff };
    } catch (err) {
      bridge.initialPromptDone = true;
      bridge.parentState = 'idle';
      // A deliberate application stop is not a native/user cancellation.
      // Keep the interrupted run and partial transcript for startup recovery.
      const interruptedByShutdown = this.shutdownWorkers.has(worker) && !params.abortSignal.aborted;
      // Flush partial work even on error so nothing streamed so far is lost
      this.db.updateMessage(params.userId, params.assistantMessageId, {
        contentText: bridge.contentText,
        thoughtsText: bridge.thoughtsText,
        toolCalls: bridge.toolCalls,
        activity: bridge.activity,
        sessionMessages: bridge.sessionMessages,
        ...(interruptedByShutdown ? {} : {
          status: 'error' as const,
          errorMessage: err instanceof Error ? err.message : String(err),
        }),
      });
      if (interruptedByShutdown) throw new AcpShuttingDownError();
      throw err;
    } finally {
      params.abortSignal.removeEventListener('abort', onAbort);
      worker.backgroundBridge = bridge;
      worker.activeTurn = null;
      worker.inFlight = false;
      worker.lastUsedAt = Date.now();
      this.maybeReloadIdleFlaggedWorker(worker);
    }
  }

  private assertWorkerBuiltins(worker: WorkerInstance): void {
    assertPackagedBuiltinSkills(worker.profileDir, this.config.builtinSkillsDir, this.config.agyMode === 'real');
    assertChatBuiltinProjection(worker.profileDir, worker.workspaceDir, this.config.builtinSkillsDir, worker.sandboxed);
    if (!worker.builtinMcp?.isAvailable()) throw new BuiltinMcpStartupError('startup');
  }

  private assertProjectMirrorReady(userId: string, chatId: string): void {
    const chat = this.db.getChat(userId, chatId);
    if ((chat?.projectId && chat.projectContextVersion === 0) || this.db.isProjectContextPending(userId, chatId)) {
      throw new BuiltinReadinessError(
        'ACP_STARTUP_UNAVAILABLE',
        'プロジェクト情報を準備できていません。「このチャットを最新化」から同じチャットで再試行してください。',
      );
    }
  }

  private async getOrStartWorker(
    userId: string,
    chatId: string,
    abortSignal?: AbortSignal
  ): Promise<WorkerInstance> {
    const key = `${userId}:${chatId}`;
    while (true) {
      this.assertAcceptingWorkers();
      this.assertProjectMirrorReady(userId, chatId);
      if (this.isWorkspaceRecoveryBlocked(userId, chatId)) throw workspaceRecoveryError();
      const existing = this.workers.get(key);
      if (existing && !existing.process.killed && existing.process.exitCode === null) {
        const staleConfig =
          existing.needsConfigReload ||
          existing.mcpConfigEpoch !== this.getExpectedMcpConfigEpoch(userId, chatId);
        if (!staleConfig) {
          try {
            this.assertWorkerBuiltins(existing);
          } catch (err) {
            // An outer readiness failure does not interrupt native work. Repair
            // from the same saved session when the next retry can start a worker.
            existing.needsConfigReload = true;
            throw err;
          }
          existing.lastUsedAt = Date.now();
          return existing;
        }
        if (this.isWorkerBusy(existing)) {
          await this.waitForWorkerIdleOrExit(existing, abortSignal);
          continue;
        }
        await this.stopWorkerByKey(key);
      }

      const pendingConnect = this.connecting.get(key);
      if (pendingConnect) {
        const connected = await pendingConnect;
        const staleConfig =
          connected.needsConfigReload ||
          connected.mcpConfigEpoch !== this.getExpectedMcpConfigEpoch(userId, chatId);
        if (!staleConfig) {
          return connected;
        }
        if (this.isWorkerBusy(connected)) {
          await this.waitForWorkerIdleOrExit(connected, abortSignal);
          continue;
        }
        await this.stopWorkerByKey(key);
      }

      this.assertAcceptingWorkers();
      const promise = this.startWorker(userId, chatId).finally(() => {
        this.connecting.delete(key);
      });
      this.connecting.set(key, promise);
      const started = await promise;
      const staleAfterStart =
        started.needsConfigReload ||
        started.mcpConfigEpoch !== this.getExpectedMcpConfigEpoch(userId, chatId);
      if (!staleAfterStart || this.isWorkerBusy(started)) {
        if (staleAfterStart && this.isWorkerBusy(started)) {
          await this.waitForWorkerIdleOrExit(started, abortSignal);
          continue;
        }
        return started;
      }
      await this.stopWorkerByKey(key);
    }
  }

  private async startWorker(userId: string, chatId: string, replacement?: SessionReplacement): Promise<WorkerInstance> {
    this.assertAcceptingWorkers();
    const startMcpConfigEpoch = this.getExpectedMcpConfigEpoch(userId, chatId);
    const profile = this.db.getAgyProfile(userId);
    if (!profile || profile.authStatus !== 'authenticated') {
      throw this.workerAuthenticationRequired();
    }

    const chat = this.db.getChat(userId, chatId);
    if (!chat || chat.userId !== userId) {
      throw new Error('Chat not found or unauthorized');
    }

    if (replacement) this.assertReplacementCurrent(userId, chatId, replacement);
    if (!replacement?.project) this.assertProjectMirrorReady(userId, chatId);
    assertPackagedBuiltinSkills(profile.profileDir, this.config.builtinSkillsDir, this.config.agyMode === 'real');

    // Evict oldest idle worker if we are at worker pool ceiling (crucial on 1GB E2 Micro)
    this.evictOneIdleIfFull();

    let spec: ReturnType<typeof buildAgyCommandSpec>;
    try {
      fs.mkdirSync(chat.workspaceDir, { recursive: true, mode: 0o700 });
      if (this.skillService) {
        this.skillService.syncBuiltinSkillsToProfile(profile.profileDir);
      }
      const sandboxStatus = probeBwrapSandbox(this.config);
      if (this.config.agyMode === 'real' && this.config.sandboxMode === 'strict' && !sandboxStatus.active) {
        throw new Error(
          `${sandboxStatus.reason ?? 'サンドボックス環境を初期化できません。'}${
            sandboxStatus.remediation ? ` (${sandboxStatus.remediation})` : ''
          }`
        );
      }

      const apiKey = this.loadApiKeyForUser(userId);
      spec = buildAgyCommandSpec({
        config: this.config,
        subcommandArgs: ['acp'],
        profileDir: profile.profileDir,
        workspaceDir: chat.workspaceDir,
        geminiApiKey: apiKey,
        enableSandboxBwrap: sandboxStatus.active,
      });

      assertChatBuiltinProjection(profile.profileDir, chat.workspaceDir, this.config.builtinSkillsDir, spec.sandboxed);
    } catch (error) {
      if (error instanceof BuiltinReadinessError) throw error;
      throw this.workerStartupError(error);
    }

    if (this.config.agyMode === 'real' && !spec.layeredRuntimeIsolated) {
      console.warn(
        `[acp] Starting non-isolated ACP worker for chat ${chatId}: read-only shared runtime base and per-chat package diff isolation are NOT guaranteed.`
      );
    }

    const spawnAcpWorker = () => spawn(spec.command, spec.args, {
      cwd: chat.workspaceDir,
      env: spec.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let child: ReturnType<typeof spawnAcpWorker>;
    try {
      child = spawnAcpWorker();
    } catch (cause) {
      throw this.workerStartupError(cause);
    }

    const startup = new AbortController();
    const timer = setTimeout(() => startup.abort(this.workerStartupError(undefined, true)), this.startupTimeoutMs);
    timer.unref();
    const resources: WorkerStartupResources = { ready: false };
    const failOnProcessExit = (cause?: unknown) => {
      if (!resources.ready) startup.abort(this.workerStartupError(cause));
    };
    child.on('error', failOnProcessExit);
    child.once('exit', failOnProcessExit);

    const withinStartup = async <T>(run: () => Promise<T>): Promise<T> => {
      startup.signal.throwIfAborted();
      let onAbort: () => void = () => {};
      const interrupted = new Promise<never>((_, reject) => {
        onAbort = () => reject(startup.signal.reason);
        startup.signal.addEventListener('abort', onAbort, { once: true });
      });
      try {
        return await Promise.race([run(), interrupted]);
      } finally {
        startup.signal.removeEventListener('abort', onAbort);
      }
    };
    try {
      return await this.connectStartingWorker({
        child, chat, profile, spec, startMcpConfigEpoch, replacement, startup, withinStartup, resources,
        endNativeStartupDeadline: () => clearTimeout(timer),
      });
    } catch (error) {
      if (error instanceof BuiltinReadinessError || error instanceof SessionRestoreError || error instanceof SessionResetConflictError || error instanceof ArtifactError) {
        throw error;
      }
      if (error instanceof RequestError && error.code === -32000) {
        const authError = this.workerAuthenticationRequired(error);
        this.db.updateAgyProfile(userId, { authStatus: 'unauthenticated', lastError: authError.message });
        this.hub.emitDurable({
          userId, type: 'agy.auth_changed', payload: { profile: this.db.getAgyProfile(userId) },
        });
        throw authError;
      }
      throw this.workerStartupError(error);
    } finally {
      clearTimeout(timer);
      child.off('exit', failOnProcessExit);
      if (!resources.ready) {
        startup.abort(this.workerStartupError());
        resources.builtinMcp?.revoke();
        try { resources.closeConnection?.(); } catch { /* already closed */ }
        try { resources.closeStderr?.(); } catch { /* already closed */ }
        if (child.pid && child.exitCode === null && child.signalCode === null) {
          try { child.kill('SIGTERM'); } catch { /* already closed */ }
          const escalate = setTimeout(() => {
            if (child.exitCode === null && child.signalCode === null) {
              try { child.kill('SIGKILL'); } catch { /* already closed */ }
            }
          }, 1_000);
          escalate.unref();
          child.once('exit', () => clearTimeout(escalate));
        }
      }
    }
  }

  private async connectStartingWorker(params: {
    child: ChildProcessWithoutNullStreams;
    chat: ChatRecord;
    profile: AgyProfile;
    spec: ReturnType<typeof buildAgyCommandSpec>;
    startMcpConfigEpoch: number;
    replacement?: SessionReplacement;
    endNativeStartupDeadline: () => void;
    startup: AbortController;
    withinStartup: <T>(run: () => Promise<T>) => Promise<T>;
    resources: WorkerStartupResources;
  }): Promise<WorkerInstance> {
    const { child, chat, profile, spec, startMcpConfigEpoch, replacement, startup, withinStartup, resources } = params;
    const { id: chatId, userId } = chat;
    const fallbackOptionalConfig = (error: unknown) => {
      startup.signal.throwIfAborted();
      if (error instanceof RequestError && error.code === -32000) throw error;
      return null; // Rejecting an optional setting is not a startup error.
    };

    const failUnroutableStartupInteraction = (): never => {
      // No worker/run has been published yet. Neither guess who owns this
      // interaction nor send a fake user cancellation back to the agent.
      const error = new BuiltinReadinessError(
        'ACP_STARTUP_UNAVAILABLE',
        '起動または復元中に Antigravity から確認が求められました。公式 Antigravity 側で確認を済ませ、同じチャットで再試行してください。',
      );
      startup.abort(error);
      throw new RequestError(-32603, 'The client cannot present this interaction until session readiness is established.');
    };

    const workerKey = `${userId}:${chatId}`;
    const stderrTail: string[] = [];
    const stderrRl = readline.createInterface({ input: child.stderr });
    resources.closeStderr = () => stderrRl.close();
    stderrRl.on('line', (line) => {
      stderrTail.push(line);
      if (stderrTail.length > 40) stderrTail.shift();
    });

    let workerRef: WorkerInstance | null = null;
    let isRestoringSession = false;
    const earlyCommandsBySession = new Map<string, AvailableCommandItem[]>();
    const earlyOptionsBySession = new Map<string, SessionConfigOption[]>();
    const earlyNotifications: SessionNotification[] = [];

    const acpClientApp = client({ name: 'antigravity-chat-ui' });
    const internalBuilder = (
      acpClientApp as unknown as {
        builder?: { handlers?: Array<{ describe?: () => string }> };
      }
    ).builder;
    if (Array.isArray(internalBuilder?.handlers)) {
      internalBuilder.handlers = internalBuilder.handlers.filter(
        (h) => h.describe?.() !== 'client-session-update-router'
      );
    }

    // The SDK dispatches messages concurrently across registered handlers. A
    // synchronous session/update handler must be first so an approval RPC can't
    // overtake a tool notification that already arrived on the wire.
    acpClientApp
      .onNotification(
        methods.client.session.update as unknown as `_${string}`,
        (rawParams: unknown) => rawParams as SessionNotification,
        async ({ params }) => {
          if (!workerRef) {
            if (params.update?.sessionUpdate === 'available_commands_update') {
              earlyCommandsBySession.set(params.sessionId, mapAcpAvailableCommands(params.update.availableCommands));
            } else if (params.update?.sessionUpdate === 'config_option_update') {
              earlyOptionsBySession.set(params.sessionId, params.update.configOptions);
            } else if (!isRestoringSession) {
              earlyNotifications.push(params);
            }
            return;
          }
          this.handleSessionNotification(workerRef, params);
        }
      )
      .onRequest(methods.client.fs.readTextFile, async ({ params }) => {
        if (!workerRef) throw new RequestError(-32603, 'Worker uninitialized');
        try {
          const hostCandidate = toHostWorkspacePath(
            workerRef.workspaceDir,
            workerRef.sandboxWorkspaceRoot,
            params.path
          );
          const { absPath } = resolveContainedExistingPath(workerRef.workspaceDir, hostCandidate);
          const raw = fs.readFileSync(absPath, 'utf8');
          const lines = raw.split(/\r?\n/);
          const start = params.line && params.line > 0 ? params.line - 1 : 0;
          const end = params.limit && params.limit > 0 ? start + params.limit : lines.length;
          return { content: lines.slice(start, end).join('\n') };
        } catch (err) {
          throw new RequestError(-32602, err instanceof Error ? err.message : 'File read denied');
        }
      })
      .onRequest(methods.client.fs.writeTextFile, async ({ params }) => {
        if (!workerRef) throw new RequestError(-32603, 'Worker uninitialized');
        try {
          const candidate = workspaceFilePath(workerRef, params.path);
          writeWorkspaceTextFile(workerRef.workspaceDir, candidate, params.content);
          const matchingChildren = params.sessionId && params.sessionId !== workerRef.acpSessionId
            ? this.getBridgesNewestFirst(workerRef).filter(
                (bridge) => bridge.subagents.get(params.sessionId)?.nativeOriginKnown,
              )
            : [];
          const owner = params.sessionId && params.sessionId === workerRef.acpSessionId
            ? workerRef.activeTurn
            : matchingChildren.length === 1 ? matchingChildren[0] : undefined;
          if (owner) recordWorkspaceWriteEvidence(workerRef.workspaceDir, owner.workspaceWriteEvidence, candidate, params.content);
          return {};
        } catch (err) {
          throw new RequestError(-32602, err instanceof Error ? err.message : 'File write denied');
        }
      })
      .onRequest(methods.client.session.requestPermission, async ({ params, signal }) => {
        if (signal.aborted) return { outcome: { outcome: 'cancelled' } };
        if (!workerRef) return failUnroutableStartupInteraction();
        const nativeSessionId = (params as { sessionId?: string }).sessionId;
        const turn = this.resolveBridgeForPermission(workerRef, params.toolCall.toolCallId, nativeSessionId);
        if (!turn) {
          throw new RequestError(-32603, 'The client could not associate this approval with a native turn.');
        }
        const interactionSessionId = nativeSessionId ?? workerRef.acpSessionId;
        // An in-transit root request may still belong to the foreground turn
        // the user stopped. Do not apply that stop to a descendant's request.
        if (workerRef.activeTurn === turn && turn.cancellation && interactionSessionId === workerRef.acpSessionId) {
          return { outcome: { outcome: 'cancelled' } };
        }
        workerRef.lastUsedAt = Date.now();
        workerRef.lastBackgroundActivityAt = Date.now();


        // Antigravity evaluates permissions using its native settings. Relay requests to the user.
        const permId = crypto.randomUUID();
        const subagentMeta = classifySubagentToolCall(params.toolCall);
        const requestToolCall: ToolCallItem = {
          toolCallId: params.toolCall.toolCallId,
          title:
            params.toolCall.title ??
            (params.toolCall.toolCallId.startsWith('interaction_')
              ? 'エージェントからの質問'
              : 'ツール実行の許可'),
          ...((params.toolCall as { name?: string }).name
            ? { name: (params.toolCall as { name?: string }).name }
            : {}),
          kind: params.toolCall.kind ?? undefined,
          status: params.toolCall.status ?? 'pending',
          ...(subagentMeta.isSubagent
            ? { isSubagent: true, subagentLabel: subagentMeta.subagentLabel }
            : {}),
          rawInput: params.toolCall.rawInput,
          approvalContent: projectApprovalPreview(params.toolCall.content),
          locations: (params.toolCall.locations ?? []).map((l) => ({ path: l.path, line: l.line })),
        };
        const options = params.options.map((o) => ({
          optionId: o.optionId,
          name: o.name,
          kind: o.kind,
        }));
        const prior = nativeSessionId
          ? this.toolApprovalSnapshots.get(turn)?.get(nativeSessionId)?.get(requestToolCall.toolCallId)
          : undefined;
        // ACP v1 sends a sparse ToolCallUpdate here. Use earlier notifications
        // from the same native session to complete the review display.
        const toolCall: ToolCallItem = prior ? {
          ...requestToolCall,
          title: params.toolCall.title ?? prior.title ?? requestToolCall.title,
          name: params.toolCall.name ?? prior.name,
          kind: requestToolCall.kind ?? prior.kind,
          rawInput: requestToolCall.rawInput ?? prior.rawInput,
          locations: params.toolCall.locations == null ? prior.locations ?? requestToolCall.locations : requestToolCall.locations,
          approvalContent: params.toolCall.content == null ? prior.approvalContent : requestToolCall.approvalContent,
        } : requestToolCall;
        const isQuestion = toolCall.toolCallId.startsWith('interaction_');
        const record = this.db.createPendingPermission({
          id: permId,
          runId: turn.runId,
          chatId: turn.chatId,
          userId: turn.userId,
          toolCall,
          options,
        });

        const existingRun = turn.runId ? this.db.getRun(turn.userId, turn.runId) : null;
        if (
          existingRun &&
          (existingRun.status === 'running' || existingRun.status === 'queued')
        ) {
          this.db.updateRun(turn.userId, turn.runId, { status: 'awaiting_permission' });
        }
        this.hub.emitDurable({
          userId: turn.userId,
          type: 'permission.requested',
          chatId: turn.chatId,
          runId: turn.runId,
          payload: { permission: record },
        });
        void this.pushService
          ?.notifyPermissionRequested({
            userId: turn.userId,
            chatId: turn.chatId,
            runId: turn.runId,
            permissionId: record.id,
            toolTitle: toolCall.title,
            isQuestion,
          })
          .catch((err) => {
            console.warn('[acp] Push permission notification failed:', err);
          });

        return new Promise<RequestPermissionResponse>((resolve) => {
          const finish = (response: RequestPermissionResponse) => {
            signal.removeEventListener('abort', onCancelSignal);
            resolve(response);
          };
          const onCancelSignal = () => {
            if (!turn.pendingResolvers.has(permId)) return;
            // AGY withdrew this request, not the entire turn. Publish the
            // same settled interaction to every connected chat client.
            this.resolvePendingPermission({
              userId: turn.userId,
              chatId: turn.chatId,
              permissionId: permId,
              selectedOptionId: null,
              cancel: true,
              resumeRun: workerRef?.conn.signal.aborted !== true,
            });
            // A terminated worker may already be detached from the lookup map.
            if (turn.pendingResolvers.delete(permId)) {
              finish({ outcome: { outcome: 'cancelled' } });
            }
          };
          turn.pendingResolvers.set(permId, { nativeSessionId: interactionSessionId, resolve: finish });
          signal.addEventListener('abort', onCancelSignal, { once: true });
          if (signal.aborted) onCancelSignal();
        });
      })
      .onRequest(
        methods.client.elicitation.create,
        async ({ params, signal }): Promise<CreateElicitationResponse> => {
          if (signal.aborted) return { action: 'cancel' };
          if (!workerRef) return failUnroutableStartupInteraction();
          const activeWorker = workerRef;
          const req = params as CreateElicitationRequest;
          const sessionId =
            'sessionId' in req && typeof req.sessionId === 'string' ? req.sessionId : undefined;
          const toolCallId =
            'toolCallId' in req && typeof req.toolCallId === 'string' ? req.toolCallId : undefined;
          const turn = this.resolveBridgeForElicitation(activeWorker, toolCallId, sessionId);
          const interactionSessionId = sessionId ?? (turn ? activeWorker.acpSessionId : null);
          if (turn && activeWorker.activeTurn === turn && turn.cancellation && interactionSessionId === activeWorker.acpSessionId) {
            return { action: 'cancel' };
          }
          activeWorker.lastUsedAt = Date.now();
          activeWorker.lastBackgroundActivityAt = Date.now();

          const elicitId = crypto.randomUUID();
          const targetRunId = turn?.runId ?? null;
          const targetUserId = turn?.userId ?? activeWorker.userId;
          const targetChatId = turn?.chatId ?? activeWorker.chatId;
          const mode: 'form' | 'url' = req.mode === 'url' ? 'url' : 'form';
          const requestedSchema: ElicitationFormSchema | null =
            mode === 'form' && 'requestedSchema' in req && req.requestedSchema
              ? (req.requestedSchema as unknown as ElicitationFormSchema)
              : null;
          const externalElicitationId =
            mode === 'url' && 'elicitationId' in req && typeof req.elicitationId === 'string'
              ? req.elicitationId
              : null;
          const url =
            mode === 'url' && 'url' in req && typeof req.url === 'string' ? req.url : null;

          const record = this.db.createPendingElicitation({
            id: elicitId,
            runId: targetRunId,
            chatId: targetChatId,
            userId: targetUserId,
            toolCallId: toolCallId ?? null,
            externalElicitationId,
            mode,
            message: req.message,
            requestedSchema,
            url,
          });

          const existingRun = targetRunId ? this.db.getRun(targetUserId, targetRunId) : null;
          if (
            existingRun &&
            targetRunId &&
            (existingRun.status === 'running' || existingRun.status === 'queued')
          ) {
            this.db.updateRun(targetUserId, targetRunId, { status: 'awaiting_permission' });
          }

          this.hub.emitDurable({
            userId: targetUserId,
            type: 'elicitation.requested',
            chatId: targetChatId,
            runId: targetRunId,
            payload: { elicitation: record },
          });

          void this.pushService
            ?.notifyElicitationRequested({
              userId: targetUserId,
              chatId: targetChatId,
              runId: targetRunId ?? '',
              elicitationId: record.id,
              message: record.message,
            })
            .catch((err) => {
              console.warn('[acp] Push elicitation notification failed:', err);
            });

          return new Promise<CreateElicitationResponse>((resolve) => {
            const resolverMap = turn
              ? turn.pendingElicitationResolvers
              : activeWorker.detachedElicitationResolvers;
            const finish = (response: CreateElicitationResponse) => {
              signal.removeEventListener('abort', onCancelSignal);
              resolve(response);
            };
            const onCancelSignal = () => {
              if (!resolverMap.has(elicitId)) return;
              // Only this question is withdrawn. Use the normal settlement
              // path so any other outstanding interaction still gates the run.
              this.resolvePendingElicitation({
                userId: targetUserId,
                chatId: targetChatId,
                elicitationId: elicitId,
                action: 'cancel',
                resumeRun: !activeWorker.conn.signal.aborted,
              });
              if (resolverMap.delete(elicitId)) finish({ action: 'cancel' });
            };
            resolverMap.set(elicitId, { nativeSessionId: interactionSessionId, resolve: finish });
            signal.addEventListener('abort', onCancelSignal, { once: true });
            if (signal.aborted) onCancelSignal();
          });
        }
      )
      .onNotification(methods.client.elicitation.complete, async ({ params }) => {
        if (!workerRef || !params?.elicitationId) return;
        const updated = this.db.markElicitationUrlCompleted(
          workerRef.userId,
          workerRef.chatId,
          params.elicitationId
        );
        if (updated) {
          this.hub.emitDurable({
            userId: workerRef.userId,
            type: 'elicitation.completed',
            chatId: workerRef.chatId,
            runId: updated.runId,
            payload: { elicitation: updated },
          });
        }
      });

    const stream = ndJsonStream(
      Writable.toWeb(child.stdin) as unknown as WritableStream<Uint8Array>,
      Readable.toWeb(child.stdout) as unknown as ReadableStream<Uint8Array>
    );
    const conn = acpClientApp.connect(stream);
    resources.closeConnection = () => conn.close();

    child.once('exit', () => {
      if (workerRef) {
        this.notifyWorkerIdleWaiters(workerRef);
      }
      if (this.workers.get(workerKey) === workerRef) {
        this.workers.delete(workerKey);
      }
    });

    const init = (await withinStartup(() => (conn.agent.request as (method: string, params: unknown) => Promise<unknown>)(
      methods.agent.initialize,
      {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {
          fs: { readTextFile: true, writeTextFile: supportsWorkspaceTextWrites },
          terminal: false,
          session: { configOptions: { boolean: {} } },
          elicitation: { form: {}, url: {} },
          subagents: {},
          plan: {},
          auth: { terminal: true },
        },
        clientInfo: {
          name: 'antigravity-chat-ui',
          title: 'Antigravity Chat UI',
          version: this.config.appVersion,
        },
      }
    ))) as InitializeResponse;

    let sessionInstructions: ReturnType<typeof buildSessionInstructions> = null;

    // User-authored project instructions are a native new-session option.
    // Restoration keeps the old native context, not newer project text.
    if ((!chat.acpSessionId || replacement) && chat.projectId) {
      const project = this.db.getProject(userId, chat.projectId);
      if (project?.instructions.trim()) {
        sessionInstructions = buildSessionInstructions(init.agentCapabilities, project.instructions);
        if (!sessionInstructions) {
          throw new BuiltinReadinessError(
            'ACP_STARTUP_UNAVAILABLE',
            'この Antigravity はプロジェクト指示の設定に対応していません。管理者に確認し、対応版で再試行してください。',
          );
        }
      }
    }

    let acpSessionId: string | null = null;
    let restoredExistingSession = false;
    let parsedOptions: ParsedSessionOptions = {
      configOptions: [],
      modelOptionId: null,
      effortOptionId: null,
      currentModelId: null,
      currentEffortValue: null,
    };

    const mcpService = this.mcpService;
    const externalMcpServers = mcpService
      ? await withinStartup(() => mcpService.resolveAcpMcpServersForUser(
          userId,
          init.agentCapabilities?.mcpCapabilities,
          { projectId: chat.projectId, chatId: chat.id }
        ))
      : [];

    if (init.agentCapabilities?.mcpCapabilities?.http === false) {
      throw new BuiltinMcpStartupError('transport');
    }
    try {
      if (!mcpService) throw new Error('Built-in MCP service is not configured');
      resources.builtinMcp = await withinStartup(async () => {
        const binding = await mcpService.bindBuiltinArtifactServer({ userId, chatId });
        if (startup.signal.aborted) binding?.revoke();
        startup.signal.throwIfAborted();
        return binding;
      });
      if (!resources.builtinMcp?.isAvailable()) throw new Error('Built-in MCP did not provide a live binding');
    } catch (error) {
      throw new BuiltinMcpStartupError('startup', error);
    }
    const { builtinMcp } = resources;
    if (!builtinMcp) throw new BuiltinMcpStartupError('startup');
    {
      if (child.exitCode !== null || child.signalCode !== null) builtinMcp.revoke();
      else child.once('exit', builtinMcp.revoke);
    }
    const mcpServers = [builtinMcp.server, ...externalMcpServers];

    // Restore existing ACP session faithfully; never silently replace restore failure with session/new.
    if (chat.acpSessionId && !replacement) {
      isRestoringSession = true;
      try {
        const storedSessionId = chat.acpSessionId;
        if (init.agentCapabilities?.loadSession) {
          const loadRes = (await withinStartup(() => conn.agent.request(methods.agent.session.load, {
            sessionId: storedSessionId,
            cwd: spec.sandboxWorkspaceRoot,
            mcpServers,
          }))) as (LoadSessionResponse & { models?: RawSessionModelState | null }) | undefined;
          acpSessionId = chat.acpSessionId;
          restoredExistingSession = true;
          parsedOptions = normalizeConfigOptions(
            loadRes?.configOptions ?? earlyOptionsBySession.get(storedSessionId),
            earlyCommandsBySession.get(storedSessionId),
            loadRes?.models
          );
        } else if (init.agentCapabilities?.sessionCapabilities?.resume) {
          const resumeRes = (await withinStartup(() => conn.agent.request(methods.agent.session.resume, {
            sessionId: storedSessionId,
            cwd: spec.sandboxWorkspaceRoot,
            mcpServers,
          }))) as (ResumeSessionResponse & { models?: RawSessionModelState | null }) | undefined;
          acpSessionId = chat.acpSessionId;
          restoredExistingSession = true;
          parsedOptions = normalizeConfigOptions(
            resumeRes?.configOptions ?? earlyOptionsBySession.get(storedSessionId),
            earlyCommandsBySession.get(storedSessionId),
            resumeRes?.models
          );
        } else {
          throw new SessionRestoreError(
            chat.acpSessionId,
            'エージェントが既存セッションの復元 (load/resume) をサポートしていません。'
          );
        }
      } catch (err) {
        if (err instanceof SessionRestoreError || err instanceof BuiltinReadinessError) throw err;
        // A transient or generic native load failure is not proof that the
        // session was lost (it might have failed to register a required MCP).
        if (err instanceof RequestError && err.code === -32002 && (
          (err.data as { sessionId?: unknown } | undefined)?.sessionId === chat.acpSessionId ||
          /^Session (?:was )?not found[.!]?$/i.test(err.message.trim())
        )) {
          throw new SessionRestoreError(chat.acpSessionId, 'Antigravity が既存セッションを見つけられませんでした。');
        }
        throw err;
      } finally {
        isRestoringSession = false;
      }
    }

    if (!acpSessionId) {
      const newRes = (await withinStartup(() => conn.agent.request(methods.agent.session.new, {
        cwd: spec.sandboxWorkspaceRoot,
        mcpServers,
        ...sessionInstructions,
      }))) as NewSessionResponse & { models?: RawSessionModelState | null };
      acpSessionId = newRes.sessionId;
      parsedOptions = normalizeConfigOptions(
        newRes.configOptions ?? earlyOptionsBySession.get(newRes.sessionId),
        earlyCommandsBySession.get(newRes.sessionId),
        newRes.models
      );
    }

    if (!acpSessionId) throw new Error('ACP did not provide a session ID');
    const sessionId = acpSessionId;
    // new/load/resume consumed the initial snapshot. Only notifications received
    // during a subsequent operation may supersede that operation's response.
    earlyOptionsBySession.delete(sessionId);
    const useLatest = (response?: SessionConfigOption[] | null) => {
      const raw = earlyOptionsBySession.get(sessionId) ?? response;
      earlyOptionsBySession.delete(sessionId);
      if (raw) parsedOptions = normalizeConfigOptions(raw, earlyCommandsBySession.get(sessionId));
    };

    const setConfig = (configId: string, value: string) =>
      withinStartup(() => conn.agent.request(methods.agent.session.setConfigOption, {
        sessionId, configId, value,
      }).then((response) => {
        // Reception of the complete response supersedes earlier updates, but
        // updates arriving while startup finishes still take precedence.
        earlyOptionsBySession.delete(sessionId);
        return response;
      }));

    // A restored session already owns its choices; old database preferences
    // must not reconfigure that native session.
    if (!restoredExistingSession && chat.modelId != null && parsedOptions.currentModelId !== chat.modelId &&
        advertisesValue(parsedOptions, parsedOptions.modelOptionId, chat.modelId)) {
      const res = await setConfig(parsedOptions.modelOptionId!, chat.modelId);
      useLatest(res.configOptions);
    }

    if (
      !restoredExistingSession && chat.effortValue != null &&
      advertisesValue(parsedOptions, parsedOptions.effortOptionId, chat.effortValue) &&
      parsedOptions.currentEffortValue !== chat.effortValue
    ) {
      const res = await setConfig(parsedOptions.effortOptionId!, chat.effortValue);
      useLatest(res.configOptions);
    }

    // Agy ACP can report Default on session/new even when the profile specifies another mode.
    if (!restoredExistingSession) {
      let savedMode: string | null = null;
      try {
        savedMode = getAgyAgentMode(profile.profileDir, { createIfMissing: false });
      } catch {
        // Keep the mode selected by Antigravity if the profile settings cannot be read.
      }
      const supportedMode = AGY_AGENT_MODES.find((value) => value === savedMode);
      const requestedMode = supportedMode === '' ? 'default' : supportedMode;
      const modeOption = parsedOptions.configOptions.find((item) => item.category === 'mode' || item.id === 'mode');
      if (
        requestedMode &&
        modeOption &&
        modeOption.currentValue !== requestedMode &&
        modeOption.options.some((item) => item.value === requestedMode)
      ) {
        const res = await setConfig(modeOption.id, requestedMode).catch(fallbackOptionalConfig);
        useLatest(res?.configOptions);
      }
    }

    const verifyCommit = () => {
      startup.signal.throwIfAborted();
      const current = this.db.getChat(userId, chatId);
      if (!current || (replacement && startMcpConfigEpoch !== this.getExpectedMcpConfigEpoch(userId, chatId))) {
        throw new SessionResetConflictError('session_changed', current?.acpSessionId ?? null, 'チャットまたは設定が更新されました。最新の状態を確認して再試行してください。');
      }
      if (replacement) this.assertReplacementCurrent(userId, chatId, replacement);
    };
    verifyCommit();
    params.endNativeStartupDeadline();
    if (replacement?.project) {
      // Failures scheduling native startup/binding are detected before
      // touching the project mirror. The scheduler blocks prompt dispatch
      // until the mirror and the new native session have both been prepared.
      // Project file mutations are individually journaled. A failure or
      // process exit after the first write must fence off the mixed mirror
      // across restarts, until the same chat explicitly finishes a refresh.
      this.db.markProjectContextPending(userId, chatId);
      replacement.syncedPaths = await replacement.project.prepareWorkspace();
      verifyCommit();
      assertPackagedBuiltinSkills(profile.profileDir, this.config.builtinSkillsDir, this.config.agyMode === 'real');
      assertChatBuiltinProjection(profile.profileDir, chat.workspaceDir, this.config.builtinSkillsDir, spec.sandboxed);
      if (!builtinMcp?.isAvailable()) throw new BuiltinMcpStartupError('startup');
    }

    useLatest();
    parsedOptions = this.enrichParsedOptions(
      userId,
      parsedOptions,
      { projectId: chat.projectId, chatId: chat.id },
      earlyCommandsBySession.get(sessionId)
    );

    const publishSession = () => {
      if (!this.db.updateChat(userId, chatId, {
        acpSessionId,
        modelId: parsedOptions.currentModelId ?? chat.modelId,
        effortValue: parsedOptions.currentEffortValue ?? chat.effortValue,
        ...(replacement?.project ? { projectContextVersion: replacement.project.projectContextVersion } : {}),
      })) throw new Error('Session target no longer exists');
    };
    if (replacement?.project) {
      this.db.db.exec('BEGIN IMMEDIATE;');
      try {
        publishSession();
        this.db.clearProjectContextPending(userId, chatId);
        this.db.db.exec('COMMIT;');
      } catch (error) {
        this.db.db.exec('ROLLBACK;');
        throw error;
      }
    } else {
      publishSession();
    }

    workerRef = {
      key: workerKey,
      builtinMcp,
      userId,
      chatId,
      profileDir: profile.profileDir,
      workspaceDir: chat.workspaceDir,
      sandboxed: spec.sandboxed,
      sandboxWorkspaceRoot: spec.sandboxWorkspaceRoot,
      process: child,
      conn,
      init,
      acpSessionId,
      parsedOptions,
      nativeConfigRevision: 0,
      inFlight: false,
      lastUsedAt: Date.now(),
      activeTurn: null,
      backgroundBridge: null,
      turnBridges: new Map(),
      lastBackgroundActivityAt: 0,
      stderrTail,
      needsConfigReload: startMcpConfigEpoch !== this.getExpectedMcpConfigEpoch(userId, chatId),
      mcpConfigEpoch: startMcpConfigEpoch,
      detachedElicitationResolvers: new Map(),
      idleWaiters: new Set(),
    };

    this.workers.set(workerKey, workerRef);
    resources.ready = true;
    for (const early of earlyNotifications) {
      // A malformed early update must not roll back a successful native startup.
      try {
        this.handleSessionNotification(workerRef, early);
      } catch {
        console.warn('[acp] Could not project a buffered native startup notification.');
      }
    }
    return workerRef;
  }

  private workerAuthenticationRequired(cause?: unknown): BuiltinReadinessError {
    return new BuiltinReadinessError(
      'ACP_STARTUP_UNAVAILABLE',
      'Antigravity の認証が必要です。設定で公式認証を済ませてから、同じチャットで再試行してください。',
      { cause },
    );
  }

  private workerStartupError(cause?: unknown, timedOut = false): BuiltinReadinessError {
    const what = timedOut ? 'Antigravity の準備が時間内に完了しませんでした。' : 'Antigravity を準備できませんでした。';
    return new BuiltinReadinessError(
      'ACP_STARTUP_UNAVAILABLE',
      `${what} 同じチャットで再試行してください。繰り返す場合は管理者に Antigravity と内蔵 MCP の起動状況を確認してもらってください。`,
      { cause },
    );
  }

  private appendTurnThoughtChunk(
    worker: WorkerInstance,
    turn: ActiveTurnBridge,
    chunk: string
  ): void {
    if (!chunk) return;
    const offset = turn.thoughtsText.length;
    const activityIndex = this.recordTextActivity(turn, 'thoughts', offset);
    turn.thoughtsText += chunk;
    this.hub.emitEphemeral({
      userId: worker.userId,
      type: 'run.delta',
      chatId: worker.chatId,
      runId: turn.runId,
      payload: { messageId: turn.assistantMessageId, field: 'thoughts', activityIndex, offset, chunk },
    });
    this.maybeFlushTurnProgress(turn);
  }

  private appendTurnContentChunk(
    worker: WorkerInstance,
    turn: ActiveTurnBridge,
    chunk: string
  ): void {
    if (!chunk) return;
    const offset = turn.contentText.length;
    const activityIndex = this.recordTextActivity(turn, 'content', offset);
    turn.contentText += chunk;
    turn.lastActivityAt = Date.now();
    this.hub.emitEphemeral({
      userId: worker.userId,
      type: 'run.delta',
      chatId: worker.chatId,
      runId: turn.runId,
      payload: {
        messageId: turn.assistantMessageId,
        field: 'content',
        activityIndex,
        offset,
        chunk,
      },
    });
    this.maybeFlushTurnProgress(turn);
  }

  private saveInlineAssetToWorkspace(
    worker: WorkerInstance,
    turn: ActiveTurnBridge,
    data: Buffer,
    mimeType: string,
    suggestedName?: string
  ): string | null {
    try {
      const ext = mime.extension(mimeType) || 'bin';
      const hash = crypto.createHash('sha256').update(data).digest('hex');
      const filename = sanitizeFileName(suggestedName || `generated-${hash.slice(0, 12)}.${ext}`);
      const originalExt = path.extname(filename);
      const suffix = /^\.[a-z\d]{1,16}$/i.test(originalExt) ? originalExt : `.${ext}`;
      const stem = originalExt ? filename.slice(0, -originalExt.length) : filename;
      const identity = crypto.createHash('sha256').update(JSON.stringify([filename, mimeType, hash])).digest('hex');
      const storageStem = [...stem].slice(0, 32).join('');
      const target = resolveContainedWriteTarget(worker.workspaceDir, `generated/${storageStem}-${identity}${suffix}`);
      // Synchronously kick off ArtifactService write so ArtifactLockManager reserves the path lock immediately
      // before run.delta is emitted, while preserving exact ACP streaming chunk order.
      const op = this.artifactService
        .saveInlineGeneratedAsset({
          userId: turn.userId,
          chatId: turn.chatId,
          relPath: target.relPath,
          filename,
          mimeType,
          data,
          messageId: turn.assistantMessageId,
          runId: turn.runId,
        })
        .then(({ artifact }) => {
          turn.artifactIds.add(artifact.id);
        })
        .catch(() => {
          // Non-fatal during streaming; final workspace sync will reconcile if needed
        });
      turn.pendingArtifactOps.push(op);
      return target.relPath;
    } catch {
      return null;
    }
  }

  /** Use the supplied file reference when present and persist inline-only bytes. */
  private renderContentBlock(worker: WorkerInstance, turn: ActiveTurnBridge, block: ContentBlock): string {
    if (!isUserVisibleContent(block)) return '';
    if (block.type === 'text') return block.text;
    if (block.type === 'resource_link') {
      const reference = block.uri;
      const filename = block.name || path.basename(normalizeLinkCandidatePath(reference) ?? reference);
      const { previewKind } = detectContentFileType(filename, block.mimeType);
      this.publishArtifactReference(turn, reference, filename, block.mimeType);
      return `\n${formatFileLink(filename, reference, previewKind === 'image' || previewKind === 'svg')}\n`;
    }
    let data: Buffer;
    let mimeType: string;
    let filename: string | undefined;
    if (block.type === 'resource') {
      const resource = block.resource;
      if (!resource || (!('text' in resource) && !('blob' in resource))) return '';
      mimeType = resource.mimeType || ('text' in resource ? 'text/plain' : 'application/octet-stream');
      try { filename = decodeURIComponent(path.posix.basename(new URL(resource.uri).pathname)); } catch { /* Use a MIME-derived name. */ }
      if (this.publishArtifactReference(turn, resource.uri, filename, mimeType)) {
        const { previewKind } = detectContentFileType(filename || resource.uri, mimeType);
        return `\n${formatFileLink(filename || resource.uri, resource.uri, previewKind === 'image' || previewKind === 'svg')}\n`;
      }
      data = 'text' in resource ? Buffer.from(resource.text, 'utf8') : Buffer.from(resource.blob, 'base64');
    } else if (block.type === 'image' || block.type === 'audio') {
      if (block.type === 'image' && block.uri && this.publishArtifactReference(turn, block.uri, undefined, block.mimeType)) {
        return `\n${formatFileLink('生成画像', block.uri, true)}\n`;
      }
      if (typeof block.data !== 'string') return '';
      data = Buffer.from(block.data, 'base64');
      mimeType = block.mimeType;
    } else {
      return '';
    }
    const relPath = this.saveInlineAssetToWorkspace(worker, turn, data, mimeType, filename);
    if (!relPath) return '';
    const label = filename || (block.type === 'image' ? '生成画像' : path.basename(relPath));
    const { previewKind } = detectContentFileType(filename || relPath, mimeType);
    return `\n${formatFileLink(label, relPath, previewKind === 'image' || previewKind === 'svg')}\n`;
  }

  private publishArtifactReference(turn: ActiveTurnBridge, reference: string, label?: string, mimeType?: string | null): boolean {
    const file = resolveChatFileForReference({
      db: this.db,
      userId: turn.userId,
      chatId: turn.chatId,
      reference,
      builtinSkillsDir: this.config.builtinSkillsDir,
      sharedSkillsDir: globalSkillRoot(this.config),
    });
    if (!file) return false;

    const op = resolveAuthorizedChatFileReference({
      artifactService: this.artifactService,
      db: this.db,
      userId: turn.userId,
      chatId: turn.chatId,
      messageId: turn.assistantMessageId,
      runId: turn.runId,
      reference,
      label,
      mimeType,
      builtinSkillsDir: this.config.builtinSkillsDir,
      sharedSkillsDir: globalSkillRoot(this.config),
    })
      .then((resolved) => {
        if (!resolved) return;
        const { artifact } = resolved;
        turn.artifactIds.add(artifact.id);
      })
      .catch(() => {
        // Non-fatal during streaming
      });
    turn.pendingArtifactOps.push(op);
    return true;
  }

  private extractToolCallContentAndSaveAssets(
    worker: WorkerInstance,
    turn: ActiveTurnBridge,
    rawContent: unknown
  ): string | undefined {
    if (!Array.isArray(rawContent) || rawContent.length === 0) return undefined;
    const textParts: string[] = [];
    for (const item of rawContent) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as Record<string, unknown>;
      if (entry.type === 'content' && entry.content && typeof entry.content === 'object') {
        const rendered = this.renderContentBlock(worker, turn, entry.content as ContentBlock);
        if (rendered) textParts.push(rendered);
      } else if (entry.type === 'diff' && typeof entry.path === 'string') {
        textParts.push(`Diff: ${entry.path}`);
      }
    }
    return textParts.length > 0
      ? textParts.join('\n').trim()
      : undefined;
  }

  private pruneOldTurnBridges(worker: WorkerInstance): void {
    if (worker.turnBridges.size <= 20) return;
    for (const [runId, b] of worker.turnBridges.entries()) {
      if (worker.turnBridges.size <= 20) break;
      if (b === worker.activeTurn || b === worker.backgroundBridge) continue;
      if (this.isBridgeBusy(b)) continue;
      worker.turnBridges.delete(runId);
    }
  }

  private isBridgeBusy(b: ActiveTurnBridge): boolean {
    if (b.pendingResolvers.size > 0 || b.pendingElicitationResolvers.size > 0) return true;
    if (
      b.parentState === 'running' ||
      b.parentState === 'requires_action' ||
      b.parentState === 'unknown'
    ) {
      return true;
    }
    if (b.backgroundWorkCount > 0) return true;
    if (
      [...b.subagents.values()].some(
        (s) => s.state === 'running' || s.state === 'requires_action' || s.state === 'unknown'
      )
    ) {
      return true;
    }
    if (b.toolCalls.some((tc) => tc.status === 'in_progress' || tc.status === 'pending')) {
      return true;
    }
    return false;
  }

  private getBridgesNewestFirst(worker: WorkerInstance): ActiveTurnBridge[] {
    const list: ActiveTurnBridge[] = [];
    if (worker.activeTurn) list.push(worker.activeTurn);
    const reversed = [...worker.turnBridges.values()].reverse();
    for (const b of reversed) {
      if (b !== worker.activeTurn) list.push(b);
    }
    if (worker.backgroundBridge && !list.includes(worker.backgroundBridge)) {
      list.push(worker.backgroundBridge);
    }
    return list;
  }

  private resolveBridgeForPermission(
    worker: WorkerInstance,
    toolCallId?: string,
    sessionId?: string
  ): ActiveTurnBridge | null {
    const bridges = this.getBridgesNewestFirst(worker);
    if (sessionId && worker.acpSessionId && sessionId !== worker.acpSessionId) {
      return bridges.find((b) => b.subagents.has(sessionId)) ?? null;
    }
    if (toolCallId) {
      const byTool = bridges.find(bridge => bridge.toolCalls.some(tool => tool.toolCallId === toolCallId));
      if (byTool) return byTool;
    }
    if (!sessionId && bridges.some((bridge) => bridge !== worker.activeTurn && this.isBridgeBusy(bridge))) return null;
    return worker.activeTurn ?? this.ensureBackgroundBridge(worker);
  }

  private resolveBridgeForElicitation(
    worker: WorkerInstance,
    toolCallId?: string,
    sessionId?: string
  ): ActiveTurnBridge | null {
    const bridges = this.getBridgesNewestFirst(worker);

    // Explicit child sessionId must match a tracked subagent bridge; never guess activeTurn.
    if (sessionId && worker.acpSessionId && sessionId !== worker.acpSessionId) {
      return bridges.find((b) => b.subagents.has(sessionId)) ?? null;
    }

    // Explicit toolCallId must match a bridge that owns that tool call; never guess activeTurn.
    if (toolCallId) {
      return bridges.find(bridge => bridge.toolCalls.some(tool => tool.toolCallId === toolCallId)) ?? null;
    }

    // Without toolCallId / child sessionId, do not attach to activeTurn if any prior
    // bridge still has background work running (ambiguous origin).
    const hasOtherBusyBridge = bridges.some((b) => b !== worker.activeTurn && this.isBridgeBusy(b));
    if (hasOtherBusyBridge) {
      return null;
    }

    return worker.activeTurn ?? null;
  }

  private resolveBridgeForNotification(
    worker: WorkerInstance,
    params: SessionNotification
  ): ActiveTurnBridge | null {
    const update = params.update;
    const rawUpdate = update as unknown as Record<string, unknown>;
    const rawUpdateType = String(rawUpdate.sessionUpdate || '');
    const bridges = this.getBridgesNewestFirst(worker);

    if (params.sessionId && worker.acpSessionId && params.sessionId !== worker.acpSessionId) {
      // An unannounced child has no verified turn, even when a prompt is active.
      return bridges.find(bridge => bridge.subagents.has(params.sessionId)) ?? null;
    }

    if (rawUpdateType === 'subagent_update') {
      const subId = typeof rawUpdate.sessionId === 'string' ? rawUpdate.sessionId : null;
      const tcId = typeof rawUpdate.toolCallId === 'string' ? rawUpdate.toolCallId : null;
      const byChild = subId && bridges.find(bridge => bridge.subagents.has(subId));
      if (byChild) return byChild;
      const byLaunch = tcId && bridges.find(bridge => bridge.toolCalls.some(tool => tool.toolCallId === tcId));
      if (byLaunch) return byLaunch;
    }

    if (update.sessionUpdate === 'tool_call_update') {
      const byTool = bridges.find((b) =>
        b.toolCalls.some((t) => t.toolCallId === update.toolCallId)
      );
      if (byTool) return byTool;
    }

    if (rawUpdateType === 'session_message' || rawUpdateType === 'session_message_chunk') {
      const msgId = typeof rawUpdate.messageId === 'string' ? rawUpdate.messageId : null;
      const senderId =
        typeof rawUpdate.senderSessionId === 'string' ? rawUpdate.senderSessionId : null;
      const byMsg = bridges.find(
        (b) =>
          (msgId && b.sessionMessages.some((m) => m.messageId === msgId)) ||
          (senderId && b.subagents.has(senderId))
      );
      if (byMsg) return byMsg;
    }

    return worker.activeTurn ?? this.ensureBackgroundBridge(worker);
  }

  private upsertSubagentToolCall(
    worker: WorkerInstance,
    turn: ActiveTurnBridge,
    params: ChildUpdate
  ): void {
    const toolCallId = projectChildUpdate(turn, params);
    this.publishToolActivity(worker, turn, toolCallId);
  }

  private handleChildSessionNotification(
    worker: WorkerInstance,
    turn: ActiveTurnBridge,
    childSessionId: string,
    update: SessionUpdate
  ): void {
    const rawUpdate = update as unknown as Record<string, unknown>;
    const rawUpdateType = String(rawUpdate.sessionUpdate || '');
    if (rawUpdateType === 'state_update') {
      const activity = rawUpdate as ChildActivity;
      this.upsertSubagentToolCall(worker, turn, {
        subSessionId: childSessionId,
        activity: rawUpdate.state === null ? null : activity,
      });
      if ((activity.state === 'idle' || activity.state == null) && activity.stopReason === 'cancelled') {
        this.cancelNativeSessionInteractions(worker, turn, childSessionId, true);
      }
      return;
    }

    if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
      const contentNote = this.extractToolCallContentAndSaveAssets(
        worker,
        turn,
        (update as { content?: unknown }).content
      );
      const existingTrack = turn.subagents.get(childSessionId);
      const prevChildTool = existingTrack?.toolCalls.find(
        (c) => c.toolCallId === update.toolCallId
      );
      const childTool = projectToolEvent(update, prevChildTool, contentNote);
      if (existingTrack?.nativeOriginKnown) {
        this.recordCompletedWorkspaceWrite(worker, turn, childTool,
          (update as { content?: unknown }).content);
      }
      this.upsertSubagentToolCall(worker, turn, {
        subSessionId: childSessionId,
        childToolCall: childTool,
      });
      return;
    }

    if (update.sessionUpdate === 'agent_thought_chunk') {
      this.upsertSubagentToolCall(worker, turn, {
        subSessionId: childSessionId,
        thoughtsDelta: this.renderContentBlock(worker, turn, update.content),
      });
      return;
    }

    if (update.sessionUpdate === 'agent_message_chunk') {
      this.upsertSubagentToolCall(worker, turn, {
        subSessionId: childSessionId,
        contentDelta: this.renderContentBlock(worker, turn, update.content),
      });
    }
  }

  private extractContentBlocksText(
    worker: WorkerInstance,
    turn: ActiveTurnBridge,
    blocks: ContentBlock[]
  ): string {
    return blocks.map(block => this.renderContentBlock(worker, turn, block)).join('');
  }

  private handleInterSessionMessageNotification(
    worker: WorkerInstance,
    turn: ActiveTurnBridge,
    rawUpdateType: string,
    rawUpdate: Record<string, unknown>
  ): void {
    const messageId =
      typeof rawUpdate.messageId === 'string' && rawUpdate.messageId.trim()
        ? rawUpdate.messageId.trim()
        : null;
    if (!messageId) return;

    const existingIdx = turn.sessionMessages.findIndex((m) => m.messageId === messageId);
    const existing = existingIdx >= 0 ? turn.sessionMessages[existingIdx] : null;
    const now = Date.now();

    if (rawUpdateType === 'session_message') {
      let nextContent = existing?.contentText ?? '';
      if ('content' in rawUpdate) {
        if (rawUpdate.content === null || (Array.isArray(rawUpdate.content) && rawUpdate.content.length === 0)) {
          nextContent = '';
        } else if (Array.isArray(rawUpdate.content)) {
          nextContent = this.extractContentBlocksText(
            worker,
            turn,
            rawUpdate.content as ContentBlock[]
          );
        }
      }
      const item: SessionMessageItem = {
        messageId,
        senderSessionId:
          rawUpdate.senderSessionId !== undefined
            ? (rawUpdate.senderSessionId as string | null)
            : existing?.senderSessionId,
        recipientSessionId:
          rawUpdate.recipientSessionId !== undefined
            ? (rawUpdate.recipientSessionId as string | null)
            : existing?.recipientSessionId,
        senderMessageId:
          rawUpdate.senderMessageId !== undefined
            ? (rawUpdate.senderMessageId as string | null)
            : existing?.senderMessageId,
        recipientMessageId:
          rawUpdate.recipientMessageId !== undefined
            ? (rawUpdate.recipientMessageId as string | null)
            : existing?.recipientMessageId,
        contentText: nextContent,
        done: rawUpdate.done !== undefined ? Boolean(rawUpdate.done) : existing?.done ?? true,
        updatedAt: now,
      };
      if (existingIdx >= 0) turn.sessionMessages[existingIdx] = item;
      else turn.sessionMessages.push(item);
    } else {
      // session_message_chunk
      const chunkBlock = rawUpdate.content as ContentBlock | undefined;
      const rawChunk = chunkBlock ? this.renderContentBlock(worker, turn, chunkBlock) : '';
      const item: SessionMessageItem = {
        messageId,
        senderSessionId: existing?.senderSessionId ?? (typeof rawUpdate.senderSessionId === 'string' ? rawUpdate.senderSessionId : undefined),
        recipientSessionId: existing?.recipientSessionId,
        senderMessageId: existing?.senderMessageId,
        recipientMessageId: existing?.recipientMessageId,
        contentText: (existing?.contentText ?? '') + rawChunk,
        done: rawUpdate.done === true ? true : existing?.done ?? false,
        updatedAt: now,
      };
      if (existingIdx >= 0) turn.sessionMessages[existingIdx] = item;
      else turn.sessionMessages.push(item);
    }

    const updatedMsg = this.db.updateMessage(turn.userId, turn.assistantMessageId, {
      sessionMessages: turn.sessionMessages,
    });
    if (updatedMsg) {
      this.hub.emitDurable({
        userId: worker.userId,
        type: 'message.updated',
        chatId: worker.chatId,
        runId: turn.runId || null,
        payload: { message: updatedMsg },
      });
    }
  }

  private ensureBackgroundBridge(worker: WorkerInstance): ActiveTurnBridge | null {
    if (worker.backgroundBridge) {
      return worker.backgroundBridge;
    }
    const messages = this.db.listMessages(worker.userId, worker.chatId);
    const latestAssistant = [...messages].reverse().find((m) => m.role === 'assistant');
    if (!latestAssistant) return null;

    const beforeWorkspaceSnap = captureWorkspaceSnapshot(worker.workspaceDir);
    const bridge: ActiveTurnBridge = {
      runId: latestAssistant.runId ?? '',
      userId: worker.userId,
      chatId: worker.chatId,
      assistantMessageId: latestAssistant.id,
      contentText: latestAssistant.contentText,
      thoughtsText: latestAssistant.thoughtsText,
      toolCalls: [...latestAssistant.toolCalls],
      activity: latestAssistant.activity?.length ? [...latestAssistant.activity] : [
        ...(latestAssistant.thoughtsText ? [{ kind: 'thoughts', offset: 0 } as const] : []),
        ...latestAssistant.toolCalls.map(({ toolCallId }) => ({ kind: 'tool' as const, toolCallId })),
        ...(latestAssistant.contentText ? [{ kind: 'content', offset: 0 } as const, { kind: 'answer_end' } as const] : []),
      ],
      sessionMessages: [...(latestAssistant.sessionMessages ?? [])],
      lastDbFlushAt: 0,
      pendingResolvers: new Map(),
      pendingElicitationResolvers: new Map(),
      beforeWorkspaceSnap,
      workspaceOverlapWith: new Set(),
      workspaceWriteEvidence: new Map(),
      artifactIds: new Set(latestAssistant.artifactIds),
      pendingArtifactOps: [],
      backgroundSyncChain: Promise.resolve(),
      lastActivityAt: Date.now(),
      subagents: new Map(),
      initialPromptDone: true,
      parentWakeupStarted: false,
      receivedWakeupText: false,
      wakeupCount: 0,
      wakeupContentOffset: latestAssistant.contentText.length,
      parentState: 'idle',
      backgroundWorkCount: 0,
    };
    worker.backgroundBridge = bridge;
    if (bridge.runId) {
      worker.turnBridges.set(bridge.runId, bridge);
    }
    return bridge;
  }

  isWorkspaceRecoveryBlocked(userId: string, chatId: string): boolean {
    return !this.workspaceHandoffs.has(`${userId}:${chatId}`) && this.db.hasPendingWorkspaceHandoff(userId, chatId);
  }

  /** Recover workspace effects before any HTTP request can start the next ACP turn. */
  async recoverPendingWorkspaceHandoffs(): Promise<void> {
    for (const handoff of this.db.listPendingWorkspaceHandoffs()) {
      try {
        const snapshot: unknown = JSON.parse(handoff.beforeSnapshotJson);
        const rawHints: unknown = JSON.parse(handoff.hintPathsJson);
        const manifest = rawHints && typeof rawHints === 'object' && !Array.isArray(rawHints)
          ? rawHints as { hintPaths?: unknown; evidence?: unknown; disputed?: unknown }
          : null;
        const hintPaths = manifest ? manifest.hintPaths : rawHints;
        const evidence = manifest?.evidence;
        const disputed = manifest?.disputed ?? [];
        if (!Array.isArray(snapshot) || !snapshot.every((entry: unknown) =>
          Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string' &&
          entry[1] && typeof entry[1].sha256 === 'string' &&
          (entry[1].textSample === null || typeof entry[1].textSample === 'string')
        ) || !Array.isArray(hintPaths) || !hintPaths.every((p) => typeof p === 'string') ||
          (manifest && (!Array.isArray(evidence) || !evidence.every((item: unknown) =>
            Array.isArray(item) && item.length === 2 &&
            typeof item[0] === 'string' && typeof item[1] === 'string' && /^[a-f0-9]{64}$/.test(item[1])
          ))) || !Array.isArray(disputed) || !disputed.every((key) => typeof key === 'string')) {
          throw new Error('Invalid workspace handoff manifest');
        }
        await this.adoptWorkspaceHandoff(handoff, new Map(snapshot), hintPaths, undefined,
          manifest ? { evidence: new Map(evidence as [string, string][]), competingEvidence: new Set(disputed as string[]) } : undefined);
      } catch (err) {
        // Corrupt/unavailable persistence is different from ordinary per-file
        // adoption errors. Keep this journal row (and chat fence) for recovery.
        this.reportWorkspaceHandoffFailure(handoff, err);
      }
    }
  }

  private reportWorkspaceHandoffFailure(handoff: WorkspaceHandoffRecord, err: unknown): void {
    console.error('[acp] Pending workspace handoff recovery failed:', handoff.runId, err);
    try {
      if (!this.db.getChat(handoff.userId, handoff.chatId)) return;
      this.publishWorkspaceWarnings({
        userId: handoff.userId, chatId: handoff.chatId, runId: handoff.runId,
        messageId: handoff.assistantMessageId,
      }, [{ relPath: null, message: err instanceof Error ? err.message : String(err) }]);
    } catch (reportError) {
      console.error('[acp] Could not publish workspace handoff failure:', handoff.runId, reportError);
    }
  }

  private publishWorkspaceWarnings(
    ids: { userId: string; chatId: string; runId: string | null; messageId: string },
    errors: ArtifactSyncIssue[],
    update?: () => MessageRecord | null,
  ): void {
    const { userId, chatId, runId, messageId } = ids;
    const envelopes: SyncEventEnvelope[] = [];
    this.db.db.exec('BEGIN IMMEDIATE;');
    try {
      const warned = this.db.recordArtifactSyncWarnings(userId, messageId, errors);
      const message = update ? update() : warned;
      if (message) {
        envelopes.push(this.db.insertSyncEventInTx({
          eventId: crypto.randomUUID(), userId, chatId, runId, type: 'message.updated', payload: { message },
        }));
        envelopes.push(this.db.insertSyncEventInTx({
          eventId: crypto.randomUUID(), userId, chatId, runId, type: 'artifact.sync_error',
          payload: { chatId, messageId, errors },
        }));
      }
      this.db.db.exec('COMMIT;');
    } catch (err) {
      this.db.db.exec('ROLLBACK;');
      throw err;
    }
    for (const envelope of envelopes) this.hub.broadcastPersistedEvent(envelope);
  }

  private async adoptWorkspaceHandoff(
    handoff: WorkspaceHandoffRecord,
    before: WorkspaceSnapshot,
    hintPaths: string[],
    liveIds?: Set<string>,
    attribution?: WorkspaceAttribution,
  ): Promise<void> {
    const { userId, chatId, runId, assistantMessageId: messageId } = handoff;
    const chat = this.db.getChat(userId, chatId);
    if (!chat) return;
    if (!fs.existsSync(chat.workspaceDir)) throw new Error('Workspace handoff directory missing');
    const artifactErrors: ArtifactSyncIssue[] = [];
    let newArtifacts: ArtifactRecord[] = [];
    const reportError = (relPath: string | null, err: unknown) => {
      artifactErrors.push({ relPath, message: err instanceof Error ? err.message : String(err) });
    };
    try {
      newArtifacts = await syncWorkspaceChangesAsArtifacts({
        artifactService: this.artifactService, db: this.db, userId, chatId,
        workspaceDir: chat.workspaceDir, messageId, runId, before, hintPaths, attribution,
        onUnattributed: (relPath) => artifactErrors.push({ relPath, message: this.unattributedWorkspaceNote, kind: 'unattributed' }),
        onError: reportError,
      });
    } catch (err) {
      reportError(null, err);
    }
    for (const artifact of newArtifacts) liveIds?.add(artifact.id);
    if (!this.db.getChat(userId, chatId)) return;

    // An artifact's own transaction can have committed before a crash even
    // when its message projection did not. Merge already-owned IDs; do not
    // create a second revision or discard independently streamed IDs.
    const envelopes: SyncEventEnvelope[] = [];
    this.db.db.exec('BEGIN IMMEDIATE;');
    try {
      const current = this.db.getMessage(userId, messageId);
      if (!current) throw new Error('Workspace handoff message no longer exists');
      const artifactIds = new Set([...current.artifactIds, ...(liveIds ?? []), ...newArtifacts.map(({ id }) => id)]);
      for (const id of this.db.listWorkspaceHandoffArtifactIds(userId, chatId, runId, messageId)) {
        artifactIds.add(id);
      }
      const warned = artifactErrors.length > 0
        ? this.db.recordArtifactSyncWarnings(userId, messageId, artifactErrors)
        : null;
      const message = artifactIds.size !== current.artifactIds.length
        ? this.db.updateMessage(userId, messageId, { artifactIds: [...artifactIds] })
        : warned;
      if (message) {
        envelopes.push(this.db.insertSyncEventInTx({
          eventId: crypto.randomUUID(), userId, chatId, runId, type: 'message.updated', payload: { message },
        }));
      }
      if (artifactErrors.length > 0) {
        envelopes.push(this.db.insertSyncEventInTx({
          eventId: crypto.randomUUID(), userId, chatId, runId, type: 'artifact.sync_error',
          payload: { chatId, messageId, errors: artifactErrors },
        }));
      }
      this.db.deleteWorkspaceHandoffInTx(userId, runId);
      this.db.db.exec('COMMIT;');
    } catch (err) {
      this.db.db.exec('ROLLBACK;');
      throw err;
    }
    for (const envelope of envelopes) this.hub.broadcastPersistedEvent(envelope);
  }

  private async drainPendingArtifactOps(bridge: ActiveTurnBridge): Promise<void> {
    while (bridge.pendingArtifactOps.length > 0) {
      const batch = bridge.pendingArtifactOps.splice(0, bridge.pendingArtifactOps.length);
      await Promise.allSettled(batch);
    }
  }

  private readonly unattributedWorkspaceNote =
    '複数の Antigravity セッションが同時に作業したため、変更元を特定できません。ファイルは作業フォルダにあります。';

  private workspaceAttribution(
    worker: WorkerInstance, bridge: ActiveTurnBridge, evidenceOnly = false,
  ): WorkspaceAttribution | undefined {
    if (bridge.workspaceOverlapWith.size === 0 && !evidenceOnly) return undefined;
    const competingEvidence = new Set<string>();
    for (const other of this.getBridgesNewestFirst(worker)) {
      if (!bridge.workspaceOverlapWith.has(other.assistantMessageId)) continue;
      for (const [relPath, sha256] of other.workspaceWriteEvidence) {
        competingEvidence.add(workspaceEvidenceKey(relPath, sha256));
      }
    }
    return { evidence: new Map(bridge.workspaceWriteEvidence), competingEvidence, evidenceOnly };
  }

  private recordCompletedWorkspaceWrite(
    worker: WorkerInstance, bridge: ActiveTurnBridge,
    tool: Pick<ToolCallItem, 'status'>,
    rawContent: unknown,
  ): void {
    if (tool.status !== 'completed' || !Array.isArray(rawContent)) return;
    for (const entry of rawContent) {
      if (!entry || entry.type !== 'diff' || typeof entry.path !== 'string' || typeof entry.newText !== 'string') continue;
      const target = toHostWorkspacePath(worker.workspaceDir, worker.sandboxWorkspaceRoot, entry.path);
      recordWorkspaceWriteEvidence(worker.workspaceDir, bridge.workspaceWriteEvidence, target, entry.newText);
    }
  }

  private async syncBackgroundWorkspaceArtifacts(
    worker: WorkerInstance,
    bridge: ActiveTurnBridge,
  ): Promise<ArtifactSyncIssue[]> {
    const artifactErrors: ArtifactSyncIssue[] = [];
    try {
      await this.drainPendingArtifactOps(bridge);
      // Only natively evidenced paths can be projected by A while B is
      // active. Any unowned changes remain available for B's neutral sweep.
      const foregroundOwner = worker.activeTurn ?? (this.workspaceHandoffs.has(worker.key) ? worker.backgroundBridge : null);
      const evidenceOnly = Boolean(foregroundOwner && foregroundOwner !== bridge);
      const newArtifacts = await syncWorkspaceChangesAsArtifacts({
        artifactService: this.artifactService,
        db: this.db,
        userId: worker.userId,
        chatId: worker.chatId,
        workspaceDir: worker.workspaceDir,
        messageId: bridge.assistantMessageId,
        runId: bridge.runId || null,
        before: bridge.beforeWorkspaceSnap,
        skipIfAlreadyOwnedByOtherMessage: true,
        attribution: this.workspaceAttribution(worker, bridge, evidenceOnly),
        onUnattributed: (relPath) => artifactErrors.push({ relPath, message: this.unattributedWorkspaceNote, kind: 'unattributed' }),
        onError: (relPath, err) => {
          artifactErrors.push({ relPath, message: err instanceof Error ? err.message : String(err) });
        },
      });
      for (const art of newArtifacts) bridge.artifactIds.add(art.id);
    } catch (err) {
      artifactErrors.push({ relPath: null, message: err instanceof Error ? err.message : String(err) });
    }
    return artifactErrors;
  }

  private persistAndBroadcastBackgroundMessage(
    worker: WorkerInstance, bridge: ActiveTurnBridge, errors: ArtifactSyncIssue[] = [],
  ): void {
    const update = () => this.db.updateMessage(worker.userId, bridge.assistantMessageId, {
      contentText: bridge.contentText,
      thoughtsText: bridge.thoughtsText,
      toolCalls: bridge.toolCalls,
      activity: bridge.activity,
      sessionMessages: bridge.sessionMessages,
      artifactIds: [...bridge.artifactIds],
    });
    if (errors.length > 0) {
      this.publishWorkspaceWarnings({
        userId: worker.userId, chatId: worker.chatId, runId: bridge.runId || null, messageId: bridge.assistantMessageId,
      }, errors, update);
      return;
    }
    const updated = update();
    if (updated) {
      this.hub.emitDurable({
        userId: worker.userId,
        type: 'message.updated',
        chatId: worker.chatId,
        runId: bridge.runId || null,
        payload: { message: updated },
      });
    }
  }

  private flushBackgroundBridgeToMessage(
    worker: WorkerInstance,
    bridge: ActiveTurnBridge,
    syncArtifacts = false
  ): void {
    if (!syncArtifacts) {
      this.persistAndBroadcastBackgroundMessage(worker, bridge);
      return;
    }
    const projector = bridge.backgroundSyncChain
      .then(async () => {
        const errors = await this.syncBackgroundWorkspaceArtifacts(worker, bridge);
        this.persistAndBroadcastBackgroundMessage(worker, bridge, errors);
      })
      .catch(() => {
        this.persistAndBroadcastBackgroundMessage(worker, bridge);
      });
    bridge.backgroundSyncChain = projector;
    // Reactive Wakeup can publish idle before its ChatUI file projection has
    // settled. A refresh/reset/close must not treat that projection as idle.
    let projectors = this.backgroundProjectors.get(worker.key);
    if (!projectors) {
      projectors = new Set();
      this.backgroundProjectors.set(worker.key, projectors);
    }
    projectors.add(projector);
    void projector.finally(() => {
      projectors.delete(projector);
      const idle = projectors.size === 0;
      if (idle) this.backgroundProjectors.delete(worker.key);
      if (this.workers.get(worker.key) === worker) this.maybeReloadIdleFlaggedWorker(worker);
      if (idle) this.backgroundWorkspaceReady?.();
    }).catch((err: unknown) => {
      console.error('[acp] Background workspace projection failed:', bridge.runId, err);
    });
  }

  private rememberToolApprovalSnapshot(
    turn: ActiveTurnBridge,
    sessionId: string,
    update: Extract<SessionUpdate, { sessionUpdate: 'tool_call' | 'tool_call_update' }>
  ): void {
    let sessions = this.toolApprovalSnapshots.get(turn);
    if (!sessions) {
      sessions = new Map();
      this.toolApprovalSnapshots.set(turn, sessions);
    }
    let calls = sessions.get(sessionId);
    if (!calls) {
      calls = new Map();
      sessions.set(sessionId, calls);
    }
    const prior = update.sessionUpdate === 'tool_call_update' ? calls.get(update.toolCallId) : undefined;
    calls.set(update.toolCallId, {
      title: update.title ?? prior?.title,
      name: update.name ?? prior?.name,
      kind: update.kind ?? prior?.kind,
      rawInput: update.rawInput ?? prior?.rawInput,
      locations: update.locations?.map(({ path, line }) => ({ path, line })) ?? prior?.locations,
      // A present collection replaces the old preview even when empty or assistant-only.
      approvalContent: update.content == null ? prior?.approvalContent : projectApprovalPreview(update.content),
    });
  }

  private handleSessionNotification(worker: WorkerInstance, params: SessionNotification): void {
    const update: SessionUpdate = params.update;

    if (
      update.sessionUpdate === 'config_option_update' ||
      update.sessionUpdate === 'available_commands_update' ||
      update.sessionUpdate === 'usage_update'
    ) {
      // A child or retired session must not update the parent chat controls or context usage.
      if (params.sessionId !== worker.acpSessionId || this.workers.get(worker.key) !== worker) return;
    }
    if (update.sessionUpdate === 'config_option_update') {
      const chat = this.db.getChat(worker.userId, worker.chatId);
      if (!chat || chat.acpSessionId !== params.sessionId) return;
      const prevAcpCommands = (worker.parsedOptions.availableCommands ?? []).filter(
        (c) => c.source !== 'skill'
      );
      worker.parsedOptions = this.enrichParsedOptions(
        worker.userId,
        normalizeConfigOptions(update.configOptions),
        { projectId: chat.projectId, chatId: worker.chatId },
        prevAcpCommands
      );
      worker.nativeConfigRevision += 1;
      const modelId = worker.parsedOptions.currentModelId ?? chat.modelId;
      const effortValue = worker.parsedOptions.currentEffortValue ?? chat.effortValue;
      // Remember only observed values; the next prompt must not re-request
      // an older selection already superseded by the parent session.
      if (modelId !== chat.modelId || effortValue !== chat.effortValue) {
        this.db.updateChat(worker.userId, worker.chatId, { modelId, effortValue });
      }
      this.hub.emitDurable({
        userId: worker.userId,
        type: 'chat.config_updated',
        chatId: worker.chatId,
        payload: { sessionOptions: worker.parsedOptions },
      });
      return;
    }

    if (update.sessionUpdate === 'available_commands_update') {
      const chat = this.db.getChat(worker.userId, worker.chatId);
      const acpCmds = mapAcpAvailableCommands(update.availableCommands);
      worker.parsedOptions = this.enrichParsedOptions(
        worker.userId,
        worker.parsedOptions,
        { projectId: chat?.projectId ?? null, chatId: worker.chatId },
        acpCmds
      );
      this.hub.emitDurable({
        userId: worker.userId,
        type: 'chat.commands_updated',
        chatId: worker.chatId,
        payload: {
          availableCommands: worker.parsedOptions.availableCommands ?? [],
          sessionOptions: worker.parsedOptions,
        },
      });
      return;
    }

    const turn = this.resolveBridgeForNotification(worker, params);
    const isBackgroundTurn = !worker.activeTurn || turn !== worker.activeTurn;

    if (update.sessionUpdate === 'usage_update') {
      if (turn) {
        turn.lastActivityAt = Date.now();
      }
      const used = Number(update.used);
      const size = Number(update.size);
      if (Number.isFinite(used) && Number.isFinite(size) && used >= 0 && size >= 0) {
        const curChat = this.db.getChat(worker.userId, worker.chatId);
        if (curChat && (curChat.contextUsed !== used || curChat.contextSize !== size)) {
          const updatedChat = this.db.updateChat(worker.userId, worker.chatId, {
            contextUsed: used,
            contextSize: size,
          });
          if (updatedChat) {
            this.hub.emitDurable({
              userId: worker.userId,
              type: 'chat.updated',
              chatId: worker.chatId,
              payload: { chat: updatedChat },
            });
          }
        }
      }
      this.hub.emitEphemeral({
        userId: worker.userId,
        type: 'chat.context_usage',
        chatId: worker.chatId,
        runId: turn?.runId ?? null,
        payload: { used: update.used, size: update.size, cost: update.cost ?? null },
      });
      return;
    }

    if (!turn) {
      return;
    }

    if (isBackgroundTurn && worker.activeTurn) {
      turn.workspaceOverlapWith.add(worker.activeTurn.assistantMessageId);
      worker.activeTurn.workspaceOverlapWith.add(turn.assistantMessageId);
    }
    const now = Date.now();
    turn.lastActivityAt = now;
    worker.lastUsedAt = now;
    if (isBackgroundTurn) {
      worker.lastBackgroundActivityAt = now;
    }

    const finalizeIfBackground = (syncArtifacts = false) => {
      if (isBackgroundTurn) {
        this.flushBackgroundBridgeToMessage(worker, turn, syncArtifacts);
      }
      this.maybeReloadIdleFlaggedWorker(worker);
    };

    if (params.sessionId && (params.sessionId === worker.acpSessionId || turn.subagents.has(params.sessionId))
      && (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update')) {
      this.rememberToolApprovalSnapshot(turn, params.sessionId, update);
    }

    const rawUpdate = update as unknown as Record<string, unknown>;
    const rawUpdateType = String(rawUpdate.sessionUpdate || '');

    const isChildSession = Boolean(params.sessionId && worker.acpSessionId && params.sessionId !== worker.acpSessionId);

    if (rawUpdateType === 'subagent_update') {
      const announcingChild = isChildSession ? turn.subagents.get(params.sessionId) : undefined;
      // A nested announcement belongs to the immediately enclosing native session,
      // not to whichever foreground prompt happens to be active.
      if (isChildSession && !announcingChild) return;
      const activity = rawUpdate.state as ChildActivity | null | undefined;
      const nativeToolId = typeof rawUpdate.toolCallId === 'string' ? rawUpdate.toolCallId : null;
      const subSessionId = typeof rawUpdate.sessionId === 'string' ? rawUpdate.sessionId : null;
      if (!subSessionId) return;
      const nestedLaunch = announcingChild?.toolCalls.find(tool => tool.toolCallId === nativeToolId);
      this.upsertSubagentToolCall(worker, turn, {
        subSessionId,
        // Child tool IDs are only unique within that child. Do not use them as
        // top-level display IDs, where they could replace a parent tool row.
        toolCallId: announcingChild ? `nested-subagent:${subSessionId}` : nativeToolId,
        nativeOriginKnown: announcingChild
          ? Boolean(announcingChild.nativeOriginKnown && nestedLaunch && classifySubagentToolCall(nestedLaunch).isSubagent)
          : turn.toolCalls.some(tool => tool.toolCallId === nativeToolId && tool.name === 'invoke_subagent'),
        title: rawUpdate.title as string | null | undefined,
        description: rawUpdate.description as string | null | undefined,
        activity,
      });
      if (activity?.state === 'idle' && activity.stopReason === 'cancelled') {
        this.cancelNativeSessionInteractions(worker, turn, subSessionId, true);
      }
      finalizeIfBackground(activity?.state === 'idle');
      return;
    }

    // Route child subagent session notifications cleanly without mixing child scratch output into parent text
    if (isChildSession) {
      this.handleChildSessionNotification(worker, turn, params.sessionId, update);
      const shouldSyncChildArtifacts =
        rawUpdateType === 'state_update' ||
        (update.sessionUpdate === 'tool_call_update' &&
          (update.status === 'completed' || update.status === 'failed')) ||
        (update.sessionUpdate === 'agent_message_chunk' && update.content.type !== 'text');
      finalizeIfBackground(shouldSyncChildArtifacts);
      return;
    }

    if (rawUpdateType === 'state_update') {
      const stateObj = rawUpdate as {
        state?: 'running' | 'idle' | 'requires_action' | 'unknown';
        stopReason?: string | null;
        background?: Array<{ type?: string; sessionId?: string; toolCallId?: string }> | null;
      };
      if (Array.isArray(stateObj.background)) {
        const activeBg = stateObj.background;
        turn.backgroundWorkCount = activeBg.length;
        const allBridges: ActiveTurnBridge[] = [...worker.turnBridges.values()];
        if (worker.backgroundBridge && !allBridges.includes(worker.backgroundBridge)) {
          allBridges.push(worker.backgroundBridge);
        }
        for (const b of allBridges) {
          if (b === turn || !b.initialPromptDone || b.backgroundWorkCount === 0) continue;
          if (activeBg.length === 0) {
            b.backgroundWorkCount = 0;
          } else {
            const stillHasWorkForB = activeBg.some(
              (item) =>
                item &&
                ((typeof item.sessionId === 'string' && b.subagents.has(item.sessionId)) ||
                  (typeof item.toolCallId === 'string' &&
                    b.toolCalls.some((t) => t.toolCallId === item.toolCallId)))
            );
            if (!stillHasWorkForB) {
              b.backgroundWorkCount = 0;
            }
          }
        }
        for (const item of activeBg) {
          if (item && item.type === 'subagent' && typeof item.sessionId === 'string') {
            const subId = item.sessionId;
            const owner = allBridges.find(bridge => bridge.subagents.has(subId))
              ?? allBridges.find(bridge => bridge.toolCalls.some(tool => tool.toolCallId === item.toolCallId))
              ?? turn;
            const launch = owner.toolCalls.find(tool => tool.toolCallId === item.toolCallId);
            if (!owner.subagents.has(subId) || launch) {
              this.upsertSubagentToolCall(worker, owner, {
                subSessionId: subId,
                toolCallId: item.toolCallId,
                nativeOriginKnown: launch?.name === 'invoke_subagent',
              });
            }
          }
        }
      } else if (stateObj.background === null) {
        turn.backgroundWorkCount = 0;
        for (const b of worker.turnBridges.values()) {
          if (b.initialPromptDone) b.backgroundWorkCount = 0;
        }
        if (worker.backgroundBridge && worker.backgroundBridge.initialPromptDone) {
          worker.backgroundBridge.backgroundWorkCount = 0;
        }
      }
      if (stateObj.state) {
        turn.parentState = stateObj.state;
        if (stateObj.state === 'idle') {
          for (const b of worker.turnBridges.values()) {
            if (b.initialPromptDone) b.parentState = 'idle';
          }
          if (worker.backgroundBridge && worker.backgroundBridge.initialPromptDone) {
            worker.backgroundBridge.parentState = 'idle';
          }
        }
      }
      let completedWakeup: { wakeupSeq: number; previewText: string; isError: boolean } | null = null;
      if (
        (stateObj.state === 'running' || stateObj.state === 'requires_action') &&
        turn.initialPromptDone
      ) {
        turn.parentWakeupStarted = true;
      } else if (stateObj.state === 'idle' && turn.initialPromptDone) {
        if (turn.activity.at(-1)?.kind === 'content') turn.activity.push({ kind: 'answer_end' });
        if (turn.parentWakeupStarted || turn.receivedWakeupText) {
          turn.parentWakeupStarted = false;
          turn.receivedWakeupText = false;
          turn.wakeupCount += 1;
          const wakeupSlice = turn.contentText.slice(turn.wakeupContentOffset).trim();
          turn.wakeupContentOffset = turn.contentText.length;
          completedWakeup = {
            wakeupSeq: turn.wakeupCount,
            previewText: wakeupSlice,
            isError: stateObj.stopReason === 'error' || stateObj.stopReason === 'refusal',
          };
        }
      }
      finalizeIfBackground(stateObj.state === 'idle');
      if (completedWakeup) {
        const tag = `run-${turn.runId}-wakeup-${completedWakeup.wakeupSeq}`;
        const status = completedWakeup.isError ? 'error' : 'completed';
        const finalMsg = this.db.getMessage(worker.userId, turn.assistantMessageId);
        this.hub.emitDurable({
          userId: worker.userId,
          type: 'run.wakeup_finished',
          chatId: worker.chatId,
          runId: turn.runId,
          payload: {
            runId: turn.runId,
            chatId: worker.chatId,
            message: finalMsg,
            status,
            previewText: completedWakeup.previewText,
            notificationTag: tag,
          },
        });
        void this.pushService
          ?.notifyRunFinished({
            userId: worker.userId,
            chatId: worker.chatId,
            runId: turn.runId,
            status,
            previewText: completedWakeup.previewText,
            errorMessage: status === 'error' ? completedWakeup.previewText || undefined : undefined,
            tagOverride: tag,
          })
          .catch((err) => {
            console.warn('[acp] Push wakeup notification failed:', err);
          });
      }
      return;
    }

    if (rawUpdateType === 'session_message' || rawUpdateType === 'session_message_chunk') {
      this.handleInterSessionMessageNotification(worker, turn, rawUpdateType, rawUpdate);
      finalizeIfBackground(rawUpdateType === 'session_message' || Boolean(rawUpdate.done));
      return;
    }

    if (update.sessionUpdate === 'agent_message_chunk') {
      if (turn.initialPromptDone) turn.receivedWakeupText = true;
      this.appendTurnContentChunk(worker, turn, this.renderContentBlock(worker, turn, update.content));
      finalizeIfBackground(update.content.type !== 'text');
      return;
    }

    if (update.sessionUpdate === 'agent_thought_chunk') {
      this.appendTurnThoughtChunk(worker, turn, this.renderContentBlock(worker, turn, update.content));
      finalizeIfBackground();
      return;
    }

    if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
      const index = turn.toolCalls.findIndex(tool => tool.toolCallId === update.toolCallId);
      const content = this.extractToolCallContentAndSaveAssets(worker, turn, update.content);
      const tool = projectToolEvent(update, turn.toolCalls[index], content);
      if (tool.name === 'invoke_subagent' && tool.subagentSessionId) {
        const child = turn.subagents.get(tool.subagentSessionId);
        if (child?.toolCallId === tool.toolCallId) child.nativeOriginKnown = true;
      }
      if (index >= 0) turn.toolCalls[index] = tool;
      else turn.toolCalls.push(tool);

      this.recordCompletedWorkspaceWrite(worker, turn, tool, update.content);
      this.publishToolActivity(worker, turn, tool.toolCallId);
      finalizeIfBackground(update.status === 'completed' || update.status === 'failed');
    }
  }

  private maybeFlushTurnProgress(turn: ActiveTurnBridge): void {
    const now = Date.now();
    if (now - turn.lastDbFlushAt >= 150) {
      turn.lastDbFlushAt = now;
      this.db.updateMessage(turn.userId, turn.assistantMessageId, {
        contentText: turn.contentText,
        thoughtsText: turn.thoughtsText,
        activity: turn.activity,
      });
    }
  }

  private recordTextActivity(turn: ActiveTurnBridge, kind: 'content' | 'thoughts', offset: number): number {
    if (turn.activity.at(-1)?.kind !== kind) {
      turn.activity.push(kind === 'content' && turn.activity.length
        ? { kind, offset, startedAt: Date.now() }
        : { kind, offset });
    }
    return turn.activity.length - 1;
  }

  private publishToolActivity(worker: WorkerInstance, turn: ActiveTurnBridge, toolCallId: string): void {
    if (!turn.activity.some((entry) => entry.kind === 'tool' && entry.toolCallId === toolCallId)) {
      turn.activity.push({ kind: 'tool', toolCallId });
    }
    this.db.updateMessage(turn.userId, turn.assistantMessageId, {
      contentText: turn.contentText,
      thoughtsText: turn.thoughtsText,
      toolCalls: turn.toolCalls,
      activity: turn.activity,
    });
    this.hub.emitEphemeral({
      userId: worker.userId,
      type: 'run.tool_update',
      chatId: worker.chatId,
      runId: turn.runId,
      payload: { messageId: turn.assistantMessageId, toolCalls: turn.toolCalls, activity: turn.activity },
    });
  }

  private loadApiKeyForUser(userId: string): string | null {
    const enc = this.db.getAgyEncryptedApiKey(userId);
    if (!enc) return null;
    try {
      return decryptSmallSecret(enc, this.config.sessionSecret);
    } catch {
      return null;
    }
  }

  private async stopWorkerByKey(key: string): Promise<void> {
    const w = this.workers.get(key);
    if (!w) return;
    this.workers.delete(key);
    this.notifyWorkerIdleWaiters(w);
    try {
      w.conn.close();
    } catch {
      // ignore
    }
    if (!w.process.killed && w.process.exitCode === null) {
      w.process.kill('SIGTERM');
    }
  }

  private isWorkerBusy(w: WorkerInstance): boolean {
    if (w.inFlight || w.activeTurn !== null || this.workspaceHandoffs.has(w.key) || this.backgroundProjectors.has(w.key)) return true;
    if (w.detachedElicitationResolvers.size > 0) return true;
    for (const b of w.turnBridges.values()) {
      if (this.isBridgeBusy(b)) return true;
    }
    if (w.backgroundBridge && this.isBridgeBusy(w.backgroundBridge)) {
      return true;
    }
    return false;
  }

  private evictOneIdleIfFull(): void {
    if (this.workers.size < this.config.maxConcurrentAcp) return;
    let oldestIdle: WorkerInstance | null = null;
    for (const w of this.workers.values()) {
      if (!this.isWorkerBusy(w) && (!oldestIdle || w.lastUsedAt < oldestIdle.lastUsedAt)) {
        oldestIdle = w;
      }
    }
    if (oldestIdle && !this.isWorkerBusy(oldestIdle)) {
      void this.stopWorkerByKey(oldestIdle.key);
    }
  }

  private evictIdleWorkers(): void {
    const cutoff = Date.now() - this.config.idleWorkerMs;
    for (const w of this.workers.values()) {
      const stale =
        w.needsConfigReload ||
        w.mcpConfigEpoch !== this.getExpectedMcpConfigEpoch(w.userId, w.chatId);
      if (!this.isWorkerBusy(w) && (stale || w.lastUsedAt < cutoff)) {
        void this.stopWorkerByKey(w.key);
      }
    }
  }
}
