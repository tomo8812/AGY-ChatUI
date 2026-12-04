import { provePdfRotationScope, replayPdfRotation } from './adapters/pdf-history.js';
import { proveOfficeEditScope, replayOfficeEdit } from './adapters/ooxml-target.js';
import { pointRegionPt, validateRegionPng } from './region-png.js';
import { getTargetInspectionChannelForRequest } from '../../../shared/target-selection-registry.js';
import { selectorIsAvailable, selectorMatchesFormat, selectorsForFormat, targetSelectorSchema } from './target-selector-schema.js';
import { inspectArtifactTarget } from './target-inspection.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { createTwoFilesPatch } from 'diff';
import { probeBwrapSandbox } from '../acp/env-isolation.js';
import type { AppConfig } from '../config.js';
import type { AppDatabase } from '../db/database.js';
import {
  checkSameFilesystem,
  detectMimeAndPreviewKind,
  ensureContainedDirectoryNoFollow,
  ExternalConcurrentWriteError,
  fingerprintsMatch,
  fsyncDir,
  listContainedFilesNoFollow,
  normalizeRelPath,
  openContainedRegularFileNoFollow,
  PathContainmentError,
  readContainedRegularFileNoFollowStable,
  removeContainedSubtreeNoFollow,
  sanitizeFileName,
  sha256Fd,
  unlinkContainedRegularFileNoFollow,
  validateDeclaredFormatFilename,
  type FileFingerprint,
} from '../files/workspace.js';
import type { SyncHub } from '../sync/hub.js';
import type {
  ArtifactRecord,
  ArtifactScopeKind,
  ProjectFileRecord,
  SyncEventEnvelope,
} from '../types.js';
import {
  DOCUMENT_WORKER_MAX_INPUT_BYTES,
  WEB_VERIFY_MAX_INPUT_BYTES,
  WEB_VERIFY_ASSET_BUDGET,
  DocumentWorker,
  isDocumentFormat,
  isWebRenderFormat,
  type DocumentVerifyOptions,
} from './document-worker.js';
import {
  detectArtifactFormat,
  documentFormatConstraint,
  DOCUMENT_ACTIONS,
  FormatAdapterRegistry,
  inspectGifAnimationFd,
  inspectImageAnimationFromBuffer,
} from './adapters/registry.js';
import type { ImageAnimationInspection } from './adapters/base.js';
import { replayCsvCellEdit } from './adapters/csv-adapter.js';
import { codeVerificationChecks } from './adapters/code-adapter.js';
import { HTML_VERIFICATION_CHECKS } from './adapters/html-validator.js';
import { SVG_VERIFICATION_CHECKS } from './adapters/svg-verifier.js';
import { MAX_TEXT_VERIFY_BYTES, MAX_VERIFY_NODES, skippedTextVerification, textVerificationReport } from './adapters/text-verification.js';
import { executeRestoreBundle, getRestoreBatchRecord, recoverPendingRestoreBatches } from './batch-restore.js';
import { PerUserBlobManager, type BlobLease, type PerUserBlobManagerOptions } from './blob-store.js';
import { recoverPendingCommits, removeStageAndSync, type DeleteTargetInspection, type RecoveryReport } from './commit-recovery.js';
import { scanArtifactDependencies } from './dependency-manifest.js';
import { drainDepPropagationQueue } from './dep-propagation.js';
import { artifactConflictError, ArtifactError, unsupportedOperationError } from './errors.js';
import { computeRequestFingerprint, IdempotencyFlightCoordinator } from './idempotency-coordinator.js';
import { ArtifactLockManager } from './lock-manager.js';
import { RenderCacheManager } from './render-cache.js';
import { ResourceGovernor } from './resource-governor.js';
import { DocWorkerSandbox } from './sandbox-worker.js';
import type {
  ActorKind,
  AdapterExportResult,
  AdapterOperation,
  AdapterVerifyResult,
  ArtifactCapabilitiesResponse,
  ArtifactCommitJournalRow,
  CommitFinalization,
  ArtifactDependencyEntry,
  ArtifactRestoreBatchRecord,
  ArtifactRevisionRecord,
  CommitFaultHook,
  StagingIsolationKind,
  TargetResolutionResult,
  TargetSelector,
} from './types.js';
import { ArtifactUndoService, type UndoStateSummary } from './undo-service.js';

export interface ArtifactServiceOptions {
  serverBootId?: string;
  stagingIsolationOverride?: StagingIsolationKind;
  sameFsCheckOverride?: (pathA: string, pathB: string) => boolean;
  blobManagerOptions?: PerUserBlobManagerOptions;
}

const MAX_TEXT_DIFF_BYTES = 256 * 1024;
const MAX_SUBTREE_SNAPSHOT_ENTRIES = 20_000;
const MAX_SUBTREE_HASH_FILE_BYTES = 16 * 1024 * 1024;
const MAX_SUBTREE_HASH_TOTAL_BYTES = 64 * 1024 * 1024;

interface DeleteFileTargetIdentity {
  existedAtT1: boolean;
  dev: string | null;
  ino: string | null;
  sizeBytes: number | null;
  sha256: string | null;
  mtimeNs: string | null;
  ctimeNs: string | null;
}

interface DeleteSubtreeEntryIdentity {
  relPath: string;
  kind: 'file' | 'dir' | 'other';
  dev: string;
  ino: string;
  sizeBytes?: number | null;
  sha256?: string | null;
  mtimeNs?: string | null;
  ctimeNs?: string | null;
}

interface DeleteSubtreeSnapshot {
  existedAtT1: boolean;
  rootDev: string | null;
  rootIno: string | null;
  rootMtimeNs: string | null;
  rootCtimeNs: string | null;
  captureComplete: boolean;
  entries: DeleteSubtreeEntryIdentity[];
}

type DeleteJournalPayload =
  | {
      kind: 'delete_project_file';
      fileId: string;
      storageDir: string;
      relPath: string;
      artifactId: string | null;
      targetIdentity?: DeleteFileTargetIdentity;
    }
  | {
      kind: 'delete_project';
      projectId: string;
      storageDir: string;
      projectSubtreeRel: string | null;
      fileRelPaths: string[];
      artifacts: Array<{ id: string; relPath: string }>;
      subtreeSnapshot?: DeleteSubtreeSnapshot;
    }
  | {
      kind: 'delete_sync_file';
      chatId: string;
      workspaceDir: string;
      relPath: string;
      artifactId: string | null;
      targetIdentity?: DeleteFileTargetIdentity;
    }
  | {
      kind: 'delete_chat';
      chatId: string;
      workspaceDir: string;
      chatSubtreeRel: string | null;
      artifacts: Array<{ id: string; relPath: string }>;
      subtreeSnapshot?: DeleteSubtreeSnapshot;
    };

function maybeTextDiff(relPath: string, prevBuf: Buffer | null, nextBuf: Buffer): string | null {
  if (nextBuf.length > MAX_TEXT_DIFF_BYTES) return null;
  if (nextBuf.includes(0)) return null;
  if (prevBuf && (prevBuf.length > MAX_TEXT_DIFF_BYTES || prevBuf.includes(0))) return null;
  return createTwoFilesPatch(
    `a/${relPath}`,
    `b/${relPath}`,
    prevBuf ? prevBuf.toString('utf8') : '',
    nextBuf.toString('utf8'),
    undefined,
    undefined,
    { context: 3 }
  );
}

export class ArtifactService {
  public readonly blobManager: PerUserBlobManager;
  public readonly lockManager: ArtifactLockManager;
  public readonly idempotency: IdempotencyFlightCoordinator;
  public readonly registry: FormatAdapterRegistry;
  public readonly governor: ResourceGovernor;
  public readonly sandboxWorker: DocWorkerSandbox;
  public readonly renderCache: RenderCacheManager;
  public readonly undoService: ArtifactUndoService;

  private stagingIsolationOverride?: StagingIsolationKind;
  private readonly documentWorker: DocumentWorker;
  private sameFsCheckOverride?: (pathA: string, pathB: string) => boolean;
  public commitFaultHook?: CommitFaultHook;
  private readonly updateListeners = new Set<(artifact: ArtifactRecord) => void>();

  constructor(
    public readonly config: AppConfig,
    public readonly db: AppDatabase,
    public readonly hub: SyncHub,
    opts: ArtifactServiceOptions = {}
  ) {
    this.blobManager = new PerUserBlobManager(
      config.artifactHistoryRoot,
      config.artifactHistoryMaxMb * 1024 * 1024,
      opts.blobManagerOptions
    );
    this.lockManager = new ArtifactLockManager();
    this.idempotency = new IdempotencyFlightCoordinator(db, opts.serverBootId);
    this.registry = new FormatAdapterRegistry();
    this.governor = new ResourceGovernor(config);
    this.sandboxWorker = new DocWorkerSandbox(config, this.governor);
    this.documentWorker = new DocumentWorker(config, this.governor, this.sandboxWorker);
    this.renderCache = new RenderCacheManager(config, this.sandboxWorker);
    this.undoService = new ArtifactUndoService(db);
    this.stagingIsolationOverride = opts.stagingIsolationOverride;
    this.sameFsCheckOverride = opts.sameFsCheckOverride;
  }

  onArtifactUpdated(listener: (artifact: ArtifactRecord) => void): () => void {
    this.updateListeners.add(listener);
    return () => this.updateListeners.delete(listener);
  }

  private notifyUpdateListeners(artifact: ArtifactRecord): void {
    for (const listener of this.updateListeners) {
      try {
        listener(artifact);
      } catch {
        // non-fatal listener error
      }
    }
  }

  setStagingIsolationOverride(mode?: StagingIsolationKind): void {
    this.stagingIsolationOverride = mode;
  }

  setSameFsCheckOverride(fn?: (pathA: string, pathB: string) => boolean): void {
    this.sameFsCheckOverride = fn;
  }

  getStagingIsolation(): StagingIsolationKind {
    if (this.stagingIsolationOverride) return this.stagingIsolationOverride;
    const status = probeBwrapSandbox(this.config);
    return status.active && status.backend === 'bwrap' ? 'bwrap_mount_isolated' : 'non_isolated_same_uid';
  }

  private resolveDeepestExistingDir(rootDir: string, relPath?: string): string {
    if (!relPath) return rootDir;
    const normalized = normalizeRelPath(relPath);
    const segments = normalized.split('/');
    segments.pop(); // drop leaf filename
    let current = rootDir;
    for (const seg of segments) {
      if (!seg || seg === '.') continue;
      const next = path.join(current, seg);
      try {
        const st = fs.lstatSync(next);
        if (st.isSymbolicLink() || !st.isDirectory()) break;
        current = next;
      } catch {
        break;
      }
    }
    return current;
  }

  private assertSameFilesystem(stagingDir: string, targetRootDir: string, relPath?: string): void {
    fs.mkdirSync(stagingDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(targetRootDir, { recursive: true, mode: 0o700 });
    const targetCheckDir = this.resolveDeepestExistingDir(targetRootDir, relPath);
    const checker = this.sameFsCheckOverride ?? checkSameFilesystem;
    if (!checker(stagingDir, targetCheckDir)) {
      throw new ArtifactError(
        'UNSUPPORTED_CROSS_FS_STORAGE',
        'artifact-history とワークスペース/プロジェクトが異なるファイルシステム上にあるため、安全な原子的保存を実行できません。同一ファイルシステムに配置してください。',
        503
      );
    }
  }

  resolveScopeRootDir(
    userId: string,
    scopeKind: ArtifactScopeKind,
    chatId: string | null,
    projectId: string | null
  ): string | null {
    if (scopeKind === 'chat' && chatId) {
      const chat = this.db.getChat(userId, chatId);
      return chat ? chat.workspaceDir : null;
    }
    if (scopeKind === 'project' && projectId) {
      const project = this.db.getProject(userId, projectId);
      return project ? project.storageDir : null;
    }
    return null;
  }

  /**
   * Startup recovery in exact Section 3.3 order:
   * 1) recoverPendingCommits
   * 2) recoverStaleIdempotency
   * 3) recoverPendingRestoreBatches
   * 4) drainDepPropagationQueue
   */
  async recoverOnStartup(): Promise<{
    commits: RecoveryReport;
    staleIdempotencyDeleted: number;
    restoreBatchesRecovered: number;
    depPropagationProcessed: number;
  }> {
    const commits = recoverPendingCommits({
      db: this.db,
      hub: this.hub,
      blobManager: this.blobManager,
      resolveScopeRootDir: (u, sk, cid, pid) => this.resolveScopeRootDir(u, sk, cid, pid),
      finalizeStageT6InTx: (j, opts) => this.finalizeStageT6InTx(j, opts),
      inspectDeleteTarget: (j) => this.inspectDeleteTarget(j),
      performVerifiedPartialDeleteCleanup: (j) => this.performVerifiedPartialDeleteCleanup(j),
      finalizeDeleteStageT6InTx: (j) => this.finalizeDeleteStageT6InTx(j),
      inspectRenameTarget: (j) => this.inspectRenameTarget(j),
      completeRenameUnlinkOld: (j) => this.completeRenameUnlinkOld(j),
      finalizeRenameStageT6InTx: (j) => this.finalizeRenameStageT6InTx(j),
      recordExternalSyncOnRecovery: (p) => this.recordExternalSyncOnRecovery(p),
      ingestExternalCreatedFileOnRecovery: (p) => this.ingestExternalCreatedFileOnRecovery(p),
    });
    const staleIdempotencyDeleted = this.idempotency.recoverStaleIdempotency();
    const restoreBatchesRecovered = recoverPendingRestoreBatches(this.db);
    const depPropagationProcessed = await this.drainDepPropagationQueue();
    return {
      commits,
      staleIdempotencyDeleted,
      restoreBatchesRecovered,
      depPropagationProcessed,
    };
  }

  private runGcSafe(userId: string): void {
    try {
      this.blobManager.runGcForUser(userId, this.db);
    } catch {
      // non-fatal GC error
    }
  }

  private syncProjectMetadataInTx(artifact: ArtifactRecord, now: number): SyncEventEnvelope | null {
    if (artifact.scopeKind !== 'project' || !artifact.projectId) return null;
    if (artifact.deletedOnDisk || artifact.lifecycleState === 'deleted') {
      this.db.db
        .prepare('DELETE FROM project_files WHERE project_id = ? AND rel_path = ? AND user_id = ?')
        .run(artifact.projectId, artifact.relPath, artifact.userId);
      this.db.db
        .prepare('UPDATE projects SET context_version = context_version + 1, updated_at = ? WHERE id = ? AND user_id = ?')
        .run(now, artifact.projectId, artifact.userId);
    } else {
      const existingPf = this.db.db
        .prepare('SELECT id FROM project_files WHERE project_id = ? AND rel_path = ? AND user_id = ?')
        .get(artifact.projectId, artifact.relPath, artifact.userId) as { id: string } | undefined;
      this.db.upsertProjectFileInTx(
        {
          id: existingPf?.id ?? crypto.randomUUID(),
          projectId: artifact.projectId,
          userId: artifact.userId,
          artifactId: artifact.id,
          relPath: artifact.relPath,
          filename: artifact.filename,
          mimeType: artifact.mimeType,
          sizeBytes: artifact.sizeBytes,
          sha256: artifact.sha256,
          createdAt: now,
        },
        now
      );
    }
    const latestProj = this.db.getProject(artifact.userId, artifact.projectId);
    if (!latestProj) return null;
    return this.db.insertSyncEventInTx({
      userId: artifact.userId,
      eventId: crypto.randomUUID(),
      type: 'project.updated',
      projectId: artifact.projectId,
      payload: {
        project: {
          ...latestProj,
          files: this.db.listProjectFiles(artifact.userId, artifact.projectId),
        },
      },
      createdAt: now,
    });
  }

  async drainDepPropagationQueue(): Promise<number> {
    return drainDepPropagationQueue({
      db: this.db,
      hub: this.hub,
      blobManager: this.blobManager,
      lockManager: this.lockManager,
      resolveScopeRootDir: (u, sk, cid, pid) => this.resolveScopeRootDir(u, sk, cid, pid),
      readActiveArtifactBytes: (a) => this.readActiveArtifactBytes(a),
      syncExternalChangeLocked: (p) => this.recordExternalSyncOnRecovery(p),
      syncProjectMetadataInTx: (a, now) => this.syncProjectMetadataInTx(a, now),
      onArtifactUpdated: (a) => this.notifyUpdateListeners(a),
      runGcForUser: (u) => this.runGcSafe(u),
    });
  }

  readActiveArtifactBytes(artifact: ArtifactRecord, maxBytes?: number): Buffer | null {
    const rootDir = this.resolveScopeRootDir(artifact.userId, artifact.scopeKind, artifact.chatId, artifact.projectId);
    if (!rootDir) return null;
    try {
      const res = readContainedRegularFileNoFollowStable(rootDir, artifact.relPath, { maxBytes });
      return res.buffer;
    } catch {
      return null;
    }
  }

  /**
   * Ensures a legacy artifact row (created before revision history existed) has its initial baseline recorded.
   * Implements exact Section 3.1 rule:
   * - diskSha256 === db.sha256 -> revision 1 (`legacy_baseline`, blob_available=1)
   * - diskSha256 !== db.sha256 -> revision 1 (`legacy_unarchived`, blob_sha256=NULL, blob_available=0)
   *                               + revision 2 (`external_sync`, current disk file, blob_available=1)
   */
  ensureLegacyHistoryMigrated(artifact: ArtifactRecord): ArtifactRecord {
    const countRow = this.db.db
      .prepare('SELECT COUNT(*) AS cnt FROM artifact_revisions WHERE artifact_id = ?')
      .get(artifact.id) as { cnt: number };
    if (Number(countRow.cnt) > 0) return artifact;

    const rootDir = this.resolveScopeRootDir(artifact.userId, artifact.scopeKind, artifact.chatId, artifact.projectId);
    if (!rootDir || path.isAbsolute(artifact.relPath)) {
      return artifact;
    }

    let diskRead: ReturnType<typeof readContainedRegularFileNoFollowStable> | null = null;
    try {
      diskRead = readContainedRegularFileNoFollowStable(rootDir, artifact.relPath);
    } catch {
      return artifact;
    }

    const lease = this.blobManager.putBlobWithLease(artifact.userId, diskRead.buffer);
    try {
      const now = Date.now();
      this.db.db.exec('BEGIN IMMEDIATE;');
      try {
        const recheck = this.db.db
          .prepare('SELECT COUNT(*) AS cnt FROM artifact_revisions WHERE artifact_id = ?')
          .get(artifact.id) as { cnt: number };
        if (Number(recheck.cnt) === 0) {
          if (diskRead.sha256 === artifact.sha256) {
            this.db.db
              .prepare(
                `INSERT INTO artifact_revisions (
                   id, artifact_id, user_id, chat_id, project_id, revision, parent_revision,
                   sha256, dependency_manifest_hash, size_bytes, blob_sha256, blob_available,
                   actor_kind, actor_id, operation_type, operation_summary, operation_payload_json,
                   batch_id, diff_patch, created_at
                 ) VALUES (?, ?, ?, ?, ?, 1, NULL, ?, ?, ?, ?, 1, 'system', NULL, 'legacy_baseline', 'Migrated baseline', NULL, NULL, NULL, ?)`
              )
              .run(
                crypto.randomUUID(),
                artifact.id,
                artifact.userId,
                artifact.chatId,
                artifact.projectId,
                artifact.sha256,
                artifact.dependencyManifestHash,
                artifact.sizeBytes,
                lease.sha256,
                artifact.createdAt
              );
          } else {
            // Do NOT fabricate unarchived legacy revision 1; record as legacy_unarchived + rev 2 external_sync
            this.db.db
              .prepare(
                `INSERT INTO artifact_revisions (
                   id, artifact_id, user_id, chat_id, project_id, revision, parent_revision,
                   sha256, dependency_manifest_hash, size_bytes, blob_sha256, blob_available,
                   actor_kind, actor_id, operation_type, operation_summary, operation_payload_json,
                   batch_id, diff_patch, created_at
                 ) VALUES (?, ?, ?, ?, ?, 1, NULL, ?, NULL, ?, NULL, 0, 'system', NULL, 'legacy_unarchived', 'Legacy revision snapshot unavailable', NULL, NULL, NULL, ?)`
              )
              .run(
                crypto.randomUUID(),
                artifact.id,
                artifact.userId,
                artifact.chatId,
                artifact.projectId,
                artifact.sha256,
                artifact.sizeBytes,
                artifact.createdAt
              );
            this.db.db
              .prepare(
                `INSERT INTO artifact_revisions (
                   id, artifact_id, user_id, chat_id, project_id, revision, parent_revision,
                   sha256, dependency_manifest_hash, size_bytes, blob_sha256, blob_available,
                   actor_kind, actor_id, operation_type, operation_summary, operation_payload_json,
                   batch_id, diff_patch, created_at
                 ) VALUES (?, ?, ?, ?, ?, 2, 1, ?, NULL, ?, ?, 1, 'system', NULL, 'external_sync', 'Synchronized current disk version', NULL, NULL, NULL, ?)`
              )
              .run(
                crypto.randomUUID(),
                artifact.id,
                artifact.userId,
                artifact.chatId,
                artifact.projectId,
                diskRead.sha256,
                diskRead.sizeBytes,
                lease.sha256,
                now
              );
            this.db.db
              .prepare(
                `UPDATE artifacts
                 SET sha256 = ?, size_bytes = ?, revision = 2, updated_at = ?
                 WHERE id = ? AND user_id = ?`
              )
              .run(diskRead.sha256, diskRead.sizeBytes, now, artifact.id, artifact.userId);
          }
        }
        this.db.db.exec('COMMIT;');
      } catch (err) {
        this.db.db.exec('ROLLBACK;');
        throw err;
      }
    } finally {
      lease.release();
    }

    return this.db.getArtifact(artifact.userId, artifact.id) ?? artifact;
  }

  private hasUnresolvedFileCommit(artifact: Pick<ArtifactRecord, 'userId' | 'scopeKind' | 'chatId' | 'projectId' | 'relPath'>): boolean {
    return Boolean(this.db.db.prepare(`
      SELECT 1 FROM artifact_commit_journal
      WHERE user_id = ? AND scope_kind = ? AND chat_id IS ? AND project_id IS ?
        AND (rel_path = ? OR ? = '' OR (operation_type IN ('delete_chat', 'delete_project') AND rel_path = ''))
        AND (state IN ('prepared', 'replacing', 'file_replaced')
             OR (state IN ('aborted', 'ambiguous_quarantined') AND audit_note LIKE '{"recoveryCleanup":%'))
    `).get(artifact.userId, artifact.scopeKind, artifact.chatId, artifact.projectId, artifact.relPath, artifact.relPath));
  }

  private ingestExternalCreatedFileOnRecovery(params: {
    userId: string;
    scopeKind: ArtifactScopeKind;
    chatId: string | null;
    projectId: string | null;
    rootDir: string;
    relPath: string;
  }): boolean {
    try {
      const res = this.ingestExistingDiskFileLocked({
        userId: params.userId,
        scopeKind: params.scopeKind,
        chatId: params.chatId,
        projectId: params.projectId,
        rootDir: params.rootDir,
        relPath: params.relPath,
        actorKind: 'system',
        operationSummary: `External file discovered during create recovery (${path.basename(params.relPath)})`,
      });
      return 'artifact' in res && (res.created || res.changed);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return false;
      }
      throw err;
    }
  }

  private recordExternalSyncOnRecovery(params: {
    userId: string;
    artifactId: string;
    rootDir: string;
    relPath: string;
    strict?: boolean;
  }): boolean {
    const artifact = this.db.getArtifact(params.userId, params.artifactId);
    if (!artifact || (!params.strict && this.hasUnresolvedFileCommit(artifact))) return false;

    const now = Date.now();
    let read: ReturnType<typeof readContainedRegularFileNoFollowStable>;
    try {
      read = path.isAbsolute(params.relPath)
        ? readContainedRegularFileNoFollowStable(path.dirname(params.relPath), path.basename(params.relPath))
        : readContainedRegularFileNoFollowStable(params.rootDir, params.relPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        if (params.strict) throw err;
        return false;
      }
      return this.recordExternalDeletion(artifact, now);
    }

    try {
      const depScan = !path.isAbsolute(params.relPath)
        ? scanArtifactDependencies({
            rootDir: params.rootDir,
            relPath: params.relPath,
            previewKind: artifact.previewKind,
            contentBuffer: read.buffer,
          })
        : { deps: [], depBuffers: new Map<string, Buffer>(), manifestHash: null };

      if (
        !artifact.deletedOnDisk && read.sha256 === artifact.sha256 &&
        read.sizeBytes === artifact.sizeBytes &&
        depScan.manifestHash === artifact.dependencyManifestHash
      ) {
        return false;
      }

      const leases: BlobLease[] = [];
      let committed = false;
      try {
        const lease = this.blobManager.putBlobWithLease(params.userId, read.buffer);
        leases.push(lease);
        for (const depBuf of depScan.depBuffers.values()) {
          leases.push(this.blobManager.putBlobWithLease(params.userId, depBuf));
        }

        const nextRev = artifact.revision + 1;
        let env: SyncEventEnvelope;
        let projectEnv: SyncEventEnvelope | null = null;
        let updated!: ArtifactRecord;
        this.db.db.exec('BEGIN IMMEDIATE;');
        try {
          this.db.db
            .prepare(
              `UPDATE artifacts
               SET sha256 = ?, size_bytes = ?, revision = ?, dependency_manifest_hash = ?, deleted_on_disk = 0, updated_at = ?
               WHERE id = ? AND user_id = ?`
            )
            .run(read.sha256, read.sizeBytes, nextRev, depScan.manifestHash, now, artifact.id, params.userId);
          this.db.db
            .prepare(
              `INSERT INTO artifact_revisions (
                 id, artifact_id, user_id, chat_id, project_id, revision, parent_revision,
                 sha256, dependency_manifest_hash, size_bytes, blob_sha256, blob_available,
                 actor_kind, actor_id, operation_type, operation_summary, created_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'system', NULL, 'external_sync', 'External file change synchronized', ?)`
            )
            .run(
              crypto.randomUUID(),
              artifact.id,
              params.userId,
              artifact.chatId,
              artifact.projectId,
              nextRev,
              artifact.revision,
              read.sha256,
              depScan.manifestHash,
              read.sizeBytes,
              lease.sha256,
              now
            );
          for (const dep of depScan.deps) {
            this.db.db
              .prepare(
                `INSERT OR REPLACE INTO artifact_revision_deps (
                   artifact_id, revision, user_id, scope_kind, chat_id, project_id,
                   rel_path, status, sha256, blob_sha256, size_bytes, mime_type
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
              )
              .run(
                artifact.id,
                nextRev,
                params.userId,
                artifact.scopeKind,
                artifact.chatId,
                artifact.projectId,
                dep.relPath,
                dep.status,
                dep.sha256,
                dep.blobSha256,
                dep.sizeBytes,
                dep.mimeType
              );
          }
          if (!path.isAbsolute(artifact.relPath)) {
            this.db.db
              .prepare(
                `INSERT INTO artifact_dep_propagation_queue (
                   id, user_id, scope_kind, chat_id, project_id, changed_rel_path,
                   source_artifact_id, source_revision, batch_id, exclude_artifact_ids_json, state, created_at, updated_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, '[]', 'pending', ?, ?)`
              )
              .run(
                crypto.randomUUID(),
                params.userId,
                artifact.scopeKind,
                artifact.chatId,
                artifact.projectId,
                artifact.relPath,
                artifact.id,
                nextRev,
                now,
                now
              );
          }
          updated = this.db.getArtifact(params.userId, artifact.id)!;
          projectEnv = this.syncProjectMetadataInTx(updated, now);
          env = this.db.insertSyncEventInTx({
            userId: params.userId,
            eventId: crypto.randomUUID(),
            type: 'artifact.updated',
            chatId: updated.chatId,
            projectId: updated.projectId,
            payload: { artifact: updated, reason: 'external_sync' },
            createdAt: now,
          });
          this.db.db.exec('COMMIT;');
          committed = true;
        } catch (err) {
          this.db.db.exec('ROLLBACK;');
          throw err;
        }
        if (projectEnv) this.hub.broadcastPersistedEvent(projectEnv);
        this.hub.broadcastPersistedEvent(env);
        this.notifyUpdateListeners(updated);
        return true;
      } finally {
        for (const l of leases) l.release();
        if (committed) {
          this.runGcSafe(params.userId);
        }
      }
    } catch (err) {
      if (params.strict) throw err;
      return false;
    }
  }

  private recordExternalDeletion(artifact: ArtifactRecord, now: number): boolean {
    if (artifact.deletedOnDisk) return false;
    let envelope: SyncEventEnvelope;
    let projectEnv: SyncEventEnvelope | null = null;
    let updated!: ArtifactRecord;
    this.db.db.exec('BEGIN IMMEDIATE;');
    try {
      this.db.db.prepare('UPDATE artifacts SET deleted_on_disk = 1, updated_at = ? WHERE id = ? AND user_id = ?')
        .run(now, artifact.id, artifact.userId);
      if (!path.isAbsolute(artifact.relPath)) {
        this.db.db
          .prepare(
            `INSERT INTO artifact_dep_propagation_queue (
               id, user_id, scope_kind, chat_id, project_id, changed_rel_path,
               source_artifact_id, source_revision, batch_id, exclude_artifact_ids_json, state, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, '[]', 'pending', ?, ?)`
          )
          .run(
            crypto.randomUUID(),
            artifact.userId,
            artifact.scopeKind,
            artifact.chatId,
            artifact.projectId,
            artifact.relPath,
            artifact.id,
            artifact.revision,
            now,
            now
          );
      }
      updated = this.db.getArtifact(artifact.userId, artifact.id)!;
      projectEnv = this.syncProjectMetadataInTx(updated, now);
      envelope = this.db.insertSyncEventInTx({
        userId: artifact.userId, eventId: crypto.randomUUID(), type: 'artifact.updated',
        chatId: artifact.chatId, projectId: artifact.projectId,
        payload: { artifact: updated, reason: 'external_sync' },
        createdAt: now,
      });
      this.db.db.exec('COMMIT;');
    } catch (error) {
      this.db.db.exec('ROLLBACK;');
      throw error;
    }
    if (projectEnv) this.hub.broadcastPersistedEvent(projectEnv);
    this.hub.broadcastPersistedEvent(envelope);
    this.notifyUpdateListeners(updated);
    return true;
  }

  private inImmediateTransaction<T>(run: () => T): T {
    this.db.db.exec('BEGIN IMMEDIATE;');
    try {
      const result = run();
      this.db.db.exec('COMMIT;');
      return result;
    } catch (error) {
      this.db.db.exec('ROLLBACK;');
      throw error;
    }
  }

  private updateReflectedWorkingCopyInTx(original: ArtifactRecord, workingCopyId: string, now: number) {
    const changed = this.db.db.prepare(`
      UPDATE artifacts SET source_base_revision = ?, updated_at = ?
      WHERE id = ? AND user_id = ? AND scope_kind = 'chat' AND lifecycle_state = 'active'
        AND source_artifact_id = ? AND source_base_revision IS NOT ?
    `).run(original.revision, now, workingCopyId, original.userId, original.id, original.revision);
    if (Number(changed.changes) === 0) return null;
    const artifact = this.db.getArtifact(original.userId, workingCopyId)!;
    return this.db.insertSyncEventInTx({
      userId: original.userId, eventId: crypto.randomUUID(), type: 'artifact.updated', chatId: artifact.chatId,
      payload: { artifact }, createdAt: now,
    });
  }

  /**
   * Stage T6 transactional finalization shared between normal commit path and crash recovery roll-forward.
   */
  private finalizeStageT6InTx(
    journal: ArtifactCommitJournalRow,
    opts: { suppressDependencyPropagation?: boolean } = {}
  ): { artifact: ArtifactRecord; envelopes: SyncEventEnvelope[] } {
    const fields = journal.finalization;
    const now = Date.now();
    const existing = this.db.getArtifactInternal(journal.artifactId);
    if ((!journal.isCreate && (!existing || existing.lifecycleState !== 'active' || existing.revision !== journal.parentRevision)) ||
        (existing && (existing.userId !== journal.userId || existing.chatId !== journal.chatId ||
          existing.projectId !== journal.projectId || existing.relPath !== journal.relPath ||
          (journal.isCreate && existing.lifecycleState !== 'pending_create')))) {
      throw artifactConflictError('保存元の版を確認できません。', { artifactId: journal.artifactId });
    }
    const filename = fields?.filename ?? existing?.filename ?? path.basename(journal.relPath);
    const detected = detectMimeAndPreviewKind(filename, fields?.mimeType ?? existing?.mimeType);
    const mimeType = fields?.mimeType ?? existing?.mimeType ?? detected.mimeType;
    const previewKind = fields?.previewKind ?? existing?.previewKind ?? detected.previewKind;
    const source =
      fields?.source ??
      existing?.source ??
      (journal.scopeKind === 'project' ? 'project_upload' : 'user_edit');

    if (existing) {
      this.db.db
        .prepare(
          `UPDATE artifacts
           SET lifecycle_state = 'active',
               deleted_on_disk = 0,
               revision = ?,
               sha256 = ?,
               size_bytes = ?,
               dependency_manifest_hash = ?,
               filename = ?,
               mime_type = ?,
               preview_kind = ?,
               source = ?,
               message_id = COALESCE(?, message_id),
               run_id = COALESCE(?, run_id),
               diff_patch = COALESCE(?, diff_patch),
               source_artifact_id = COALESCE(?, source_artifact_id),
               source_base_revision = COALESCE(?, source_base_revision),
               updated_at = ?
           WHERE id = ? AND user_id = ?`
        )
        .run(
          journal.targetRevision,
          journal.newSha256,
          journal.newSizeBytes,
          journal.newDependencyManifestHash,
          filename,
          mimeType,
          previewKind,
          source,
          fields?.messageId ?? null,
          fields?.runId ?? null,
          journal.diffPatch,
          fields?.sourceArtifactId ?? null,
          fields?.sourceBaseRevision ?? null,
          now,
          journal.artifactId,
          journal.userId
        );
    } else {
      this.db.db
        .prepare(
          `INSERT INTO artifacts (
             id, user_id, scope_kind, chat_id, project_id, message_id, run_id,
             rel_path, filename, mime_type, size_bytes, sha256, source, preview_kind,
             diff_patch, lifecycle_state, deleted_on_disk, revision, dependency_manifest_hash,
             source_artifact_id, source_base_revision, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 0, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          journal.artifactId,
          journal.userId,
          journal.scopeKind,
          journal.chatId,
          journal.projectId,
          fields?.messageId ?? null,
          fields?.runId ?? null,
          journal.relPath,
          filename,
          mimeType,
          journal.newSizeBytes,
          journal.newSha256,
          source,
          previewKind,
          journal.diffPatch,
          journal.targetRevision,
          journal.newDependencyManifestHash,
          fields?.sourceArtifactId ?? null,
          fields?.sourceBaseRevision ?? null,
          now,
          now
        );
    }

    // Insert revision record (idempotent on re-run via INSERT OR IGNORE)
    this.db.db
      .prepare(
        `INSERT OR IGNORE INTO artifact_revisions (
           id, artifact_id, user_id, chat_id, project_id, revision, parent_revision,
           sha256, dependency_manifest_hash, size_bytes, blob_sha256, blob_available,
           actor_kind, actor_id, operation_type, operation_summary, operation_payload_json,
           batch_id, diff_patch, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        crypto.randomUUID(),
        journal.artifactId,
        journal.userId,
        journal.chatId,
        journal.projectId,
        journal.targetRevision,
        journal.parentRevision,
        journal.newSha256,
        journal.newDependencyManifestHash,
        journal.newSizeBytes,
        journal.newBlobSha256,
        journal.actorKind,
        journal.actorId,
        journal.operationType,
        journal.operationSummary,
        journal.operationPayloadJson,
        journal.batchId,
        journal.diffPatch,
        now
      );

    // Record dependencies for this revision
    for (const dep of journal.newDeps) {
      this.db.db
        .prepare(
          `INSERT OR REPLACE INTO artifact_revision_deps (
             artifact_id, revision, user_id, scope_kind, chat_id, project_id,
             rel_path, status, sha256, blob_sha256, size_bytes, mime_type
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          journal.artifactId,
          journal.targetRevision,
          journal.userId,
          journal.scopeKind,
          journal.chatId,
          journal.projectId,
          dep.relPath,
          dep.status,
          dep.sha256,
          dep.blobSha256,
          dep.sizeBytes,
          dep.mimeType
        );
    }

    // Enqueue persistent dependency propagation unless suppressed by batch restore
    if (!(fields?.suppressDependencyPropagation ?? opts.suppressDependencyPropagation)) {
      this.db.db
        .prepare(
          `INSERT INTO artifact_dep_propagation_queue (
             id, user_id, scope_kind, chat_id, project_id, changed_rel_path,
             source_artifact_id, source_revision, batch_id, exclude_artifact_ids_json, state, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', 'pending', ?, ?)`
        )
        .run(
          crypto.randomUUID(),
          journal.userId,
          journal.scopeKind,
          journal.chatId,
          journal.projectId,
          journal.relPath,
          journal.artifactId,
          journal.targetRevision,
          journal.batchId,
          now,
          now
        );
    }

    const artifact = this.db.getArtifact(journal.userId, journal.artifactId)!;
    const envelopes: SyncEventEnvelope[] = [];

    // Sync project_files metadata + projects.context_version in same tx when project scope
    if (journal.scopeKind === 'project' && journal.projectId) {
      if (fields?.updateWorkingCopyId) {
        const event = this.updateReflectedWorkingCopyInTx(artifact, fields.updateWorkingCopyId, now);
        if (event) envelopes.push(event);
      }
      const projectEnv = this.syncProjectMetadataInTx(artifact, now);
      if (projectEnv) envelopes.push(projectEnv);
    }

    // Outbox artifact event
    const artEnvelope = this.db.insertSyncEventInTx({
      userId: journal.userId,
      eventId: crypto.randomUUID(),
      type: journal.isCreate ? 'artifact.created' : 'artifact.updated',
      chatId: artifact.chatId,
      projectId: artifact.projectId,
      runId: artifact.runId,
      payload: { artifact },
      createdAt: now,
    });
    envelopes.push(artEnvelope);

    // Finalize idempotency row inside same tx
    if (journal.idempotencyScopeKey && journal.idempotencyKey) {
      const respObj = {
        artifact,
        noOp: false,
        ...(journal.operationType === 'edit' || journal.operationType === 'batch_edit'
          ? { summary: fields?.responseSummary ?? journal.operationSummary }
          : {}),
        ...(journal.operationType === 'restore' && fields?.dependencyDiff !== undefined
          ? { dependencyDiff: fields.dependencyDiff }
          : {}),
      };
      const completed = this.db.db
        .prepare(
          `UPDATE artifact_idempotency
           SET status = 'completed',
               commit_id = ?,
               artifact_id = ?,
               committed_revision = ?,
               no_op = 0,
               response_json = ?,
               updated_at = ?
           WHERE user_id = ? AND scope_key = ? AND idempotency_key = ?
             AND status = 'in_progress' AND commit_id = ? AND request_fingerprint IS ?`
        )
        .run(
          journal.commitId,
          artifact.id,
          artifact.revision,
          JSON.stringify(respObj),
          now,
          journal.userId,
          journal.idempotencyScopeKey,
          journal.idempotencyKey,
          journal.commitId,
          journal.requestFingerprint
        );
      if (Number(completed.changes) !== 1) {
        throw new ArtifactError('ARTIFACT_CONFLICT', '保存結果と冪等要求の対応を確認できません。', 409);
      }
    }

    // Atomically mark batch restore item committed inside the exact same Stage T6 transaction (ARCH-04 / ARCH-07)
    if (journal.batchId) {
      if (journal.batchSeq !== null) {
        this.db.db
          .prepare(
            `UPDATE artifact_restore_batch_items
             SET status = 'committed', committed_revision = ?
             WHERE batch_id = ? AND seq = ?`
          )
          .run(artifact.revision, journal.batchId, journal.batchSeq);
      } else {
        this.db.db
          .prepare(
            `UPDATE artifact_restore_batch_items
             SET status = 'committed', committed_revision = ?
             WHERE batch_id = ? AND artifact_id = ?`
          )
          .run(artifact.revision, journal.batchId, journal.artifactId);
      }
    }

    // Mark journal db_committed with outbox seq
    this.db.db
      .prepare(
        `UPDATE artifact_commit_journal
         SET state = 'db_committed', sync_event_seq = ?, audit_note = ?, updated_at = ?
         WHERE commit_id = ?`
      )
      .run(envelopes[0].seq, JSON.stringify({ syncEvents: envelopes.map(({ seq, eventId }) => ({ seq, eventId })) }), now, journal.commitId);

    return { artifact, envelopes };
  }

  /**
   * Core T0 -> T7 durable commit pipeline (`ARCH-04`, `ARCH-05`, `SEC-10`).
   */
  private async commitFileMutation(params: {
    userId: string;
    scopeKind: ArtifactScopeKind;
    chatId: string | null;
    projectId: string | null;
    rootDir: string;
    relPath: string;
    filename: string;
    mimeType: string;
    previewKind: ArtifactRecord['previewKind'];
    source: ArtifactRecord['source'];
    isCreate: boolean;
    artifactId: string;
    parentRevision: number | null;
    targetRevision: number;
    expectedPrevSha256: string | null;
    expectedPrevFingerprint: FileFingerprint | null;
    prevBuffer: Buffer | null;
    prevDepHash: string | null;
    newBuffer: Buffer;
    actorKind: ActorKind;
    actorId: string | null;
    operationType: string;
    operationSummary: string;
    responseSummary?: string;
    dependencyDiff?: Array<{ relPath: string; targetSha256: string | null; currentSha256: string | null }>;
    operationPayload?: Record<string, unknown> | null;
    batchId?: string | null;
    batchSeq?: number | null;
    idempotencyScopeKey?: string | null;
    idempotencyKey?: string | null;
    requestFingerprint?: string | null;
    messageId?: string | null;
    runId?: string | null;
    sourceArtifactId?: string | null;
    sourceBaseRevision?: number | null;
    suppressDependencyPropagation?: boolean;
    updateWorkingCopyId?: string;
    assertAuthorizedBeforeCommit: () => void | Promise<void>;
  }): Promise<{ artifact: ArtifactRecord; noOp: boolean }> {
    const normalizedRel = normalizeRelPath(params.relPath);
    if (this.hasUnresolvedFileCommit({ ...params, relPath: normalizedRel })) {
      throw new ArtifactError('IDEMPOTENCY_IN_PROGRESS', '前回の保存処理の復旧が完了していません。', 409);
    }
    const stagingDir = this.blobManager.getUserStagingDir(params.userId);
    this.assertSameFilesystem(stagingDir, params.rootDir, normalizedRel);
    const stagingIsolation = this.getStagingIsolation();

    const newSha256 = crypto.createHash('sha256').update(params.newBuffer).digest('hex');
    const depScan = scanArtifactDependencies({
      rootDir: params.rootDir,
      relPath: normalizedRel,
      previewKind: params.previewKind,
      contentBuffer: params.newBuffer,
    });

    // No-Op edit detection (Section 3.2) — only valid when file actually exists on disk
    if (
      !params.isCreate &&
      params.expectedPrevFingerprint &&
      params.expectedPrevSha256 &&
      newSha256 === params.expectedPrevSha256 &&
      depScan.manifestHash === params.prevDepHash
    ) {
      await params.assertAuthorizedBeforeCommit();
      const current = this.db.getArtifact(params.userId, params.artifactId);
      if (!current || current.revision !== params.parentRevision || !params.expectedPrevFingerprint) {
        throw artifactConflictError('保存対象の版が変更されました。', { artifactId: params.artifactId });
      }
      const latest = readContainedRegularFileNoFollowStable(params.rootDir, normalizedRel);
      if (latest.sha256 !== newSha256 || !fingerprintsMatch(latest.fingerprint, params.expectedPrevFingerprint)) {
        throw new ExternalConcurrentWriteError('保存直前にファイルの外部変更を検出しました。');
      }
      if (params.sourceArtifactId && params.sourceBaseRevision != null &&
          (current.sourceArtifactId !== params.sourceArtifactId || current.sourceBaseRevision !== params.sourceBaseRevision)) {
        const updated = this.inImmediateTransaction(() => {
          const now = Date.now();
          this.db.db.prepare(`
            UPDATE artifacts SET source_artifact_id = ?, source_base_revision = ?, updated_at = ?
            WHERE id = ? AND user_id = ?
          `).run(params.sourceArtifactId!, params.sourceBaseRevision!, now, current.id, params.userId);
          const artifact = this.db.getArtifact(params.userId, current.id)!;
          const event = this.db.insertSyncEventInTx({
            userId: params.userId, eventId: crypto.randomUUID(), type: 'artifact.updated', chatId: artifact.chatId,
            projectId: artifact.projectId, payload: { artifact }, createdAt: now,
          });
          return { artifact, event };
        });
        this.hub.broadcastPersistedEvent(updated.event);
        return { artifact: updated.artifact, noOp: true };
      }
      if (params.updateWorkingCopyId) {
        const workingCopyId = params.updateWorkingCopyId;
        const event = this.inImmediateTransaction(() => this.updateReflectedWorkingCopyInTx(current, workingCopyId, Date.now()));
        if (event) this.hub.broadcastPersistedEvent(event);
      }
      if (params.batchId) {
        this.db.db.exec('BEGIN IMMEDIATE;');
        try {
          if (params.batchSeq !== undefined && params.batchSeq !== null) {
            this.db.db
              .prepare(
                `UPDATE artifact_restore_batch_items
                 SET status = 'committed', committed_revision = ?
                 WHERE batch_id = ? AND seq = ?`
              )
              .run(current.revision, params.batchId, params.batchSeq);
          } else {
            this.db.db
              .prepare(
                `UPDATE artifact_restore_batch_items
                 SET status = 'committed', committed_revision = ?
                 WHERE batch_id = ? AND artifact_id = ?`
              )
              .run(current.revision, params.batchId, current.id);
          }
          this.db.db.exec('COMMIT;');
        } catch (err) {
          this.db.db.exec('ROLLBACK;');
          throw err;
        }
      }
      return { artifact: current, noOp: true };
    }

    const finalization: CommitFinalization = {
      filename: params.filename, mimeType: params.mimeType, previewKind: params.previewKind,
      source: params.source, messageId: params.messageId, runId: params.runId,
      sourceArtifactId: params.sourceArtifactId, sourceBaseRevision: params.sourceBaseRevision,
      updateWorkingCopyId: params.updateWorkingCopyId,
      responseSummary: params.responseSummary,
      dependencyDiff: params.dependencyDiff,
      suppressDependencyPropagation: params.suppressDependencyPropagation,
    };
    const diffPatch = maybeTextDiff(normalizedRel, params.prevBuffer, params.newBuffer);
    const commitId = crypto.randomUUID();
    const privateStagePath = path.join(stagingDir, `${commitId}.stage`);
    const finalTargetPath = path.join(fs.realpathSync(params.rootDir), ...normalizedRel.split('/'));
    const faultCtx = {
      commitId,
      artifactId: params.artifactId,
      isCreate: params.isCreate,
      privateStagePath,
      finalTargetPath,
    };

    const leases: BlobLease[] = [];
    let journalInserted = false;
    let committed = false;

    try {
      // ---- T0: putBlobWithLease for prev_blob, new_blob, and dependency blobs ----
      let prevBlobSha256: string | null = null;
      if (params.prevBuffer) {
        const prevLease = this.blobManager.putBlobWithLease(params.userId, params.prevBuffer);
        leases.push(prevLease);
        prevBlobSha256 = prevLease.sha256;
      }
      const newLease = this.blobManager.putBlobWithLease(params.userId, params.newBuffer);
      leases.push(newLease);
      for (const depBuf of depScan.depBuffers.values()) {
        leases.push(this.blobManager.putBlobWithLease(params.userId, depBuf));
      }

      await this.commitFaultHook?.('before_T1', faultCtx);

      // ---- T1: Persist artifact_commit_journal(state='prepared', stage_ino=NULL, staging_isolation_mode) (+ pending_create if create) ----
      const t1Now = Date.now();
      this.db.db.exec('BEGIN IMMEDIATE;');
      try {
        if (params.isCreate) {
          this.db.db
            .prepare(
              `INSERT INTO artifacts (
                 id, user_id, scope_kind, chat_id, project_id, message_id, run_id,
                 rel_path, filename, mime_type, size_bytes, sha256, source, preview_kind,
                 diff_patch, lifecycle_state, deleted_on_disk, revision, dependency_manifest_hash,
                 source_artifact_id, source_base_revision, created_at, updated_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_create', 0, 0, ?, ?, ?, ?, ?)`
            )
            .run(
              params.artifactId,
              params.userId,
              params.scopeKind,
              params.chatId,
              params.projectId,
              params.messageId ?? null,
              params.runId ?? null,
              normalizedRel,
              params.filename,
              params.mimeType,
              params.newBuffer.length,
              newSha256,
              params.source,
              params.previewKind,
              diffPatch,
              depScan.manifestHash,
              params.sourceArtifactId ?? null,
              params.sourceBaseRevision ?? null,
              t1Now,
              t1Now
            );
        }

        this.db.db
          .prepare(
            `INSERT INTO artifact_commit_journal (
               commit_id, artifact_id, user_id, chat_id, project_id, scope_kind, rel_path,
               is_create, target_revision, parent_revision, expected_prev_sha256, expected_prev_ino,
               new_sha256, new_dependency_manifest_hash, new_deps_json, new_size_bytes,
               prev_blob_sha256, new_blob_sha256, private_stage_path, stage_ino,
               actor_kind, actor_id, operation_type, operation_summary, operation_payload_json,
               batch_id, batch_seq, staging_isolation_mode,
               idempotency_scope_key, idempotency_key, request_fingerprint, diff_patch,
               state, audit_note, sync_event_seq, created_at, updated_at, finalization_json
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'prepared', NULL, NULL, ?, ?, ?)`
          )
          .run(
            commitId,
            params.artifactId,
            params.userId,
            params.chatId,
            params.projectId,
            params.scopeKind,
            normalizedRel,
            params.isCreate ? 1 : 0,
            params.targetRevision,
            params.parentRevision,
            params.expectedPrevSha256,
            params.expectedPrevFingerprint ? params.expectedPrevFingerprint.ino.toString() : null,
            newSha256,
            depScan.manifestHash,
            JSON.stringify(depScan.deps),
            params.newBuffer.length,
            prevBlobSha256,
            newLease.sha256,
            privateStagePath,
            params.actorKind,
            params.actorId,
            params.operationType,
            params.operationSummary,
            params.operationPayload ? JSON.stringify(params.operationPayload) : null,
            params.batchId ?? null,
            params.batchSeq ?? null,
            stagingIsolation,
            params.idempotencyScopeKey ?? null,
            params.idempotencyKey ?? null,
            params.requestFingerprint ?? null,
            diffPatch,
            t1Now,
            t1Now,
            JSON.stringify(finalization)
          );

        if (params.idempotencyScopeKey && params.idempotencyKey) {
          const linked = this.db.db
            .prepare(
              `UPDATE artifact_idempotency
               SET commit_id = ?, updated_at = ?
               WHERE user_id = ? AND scope_key = ? AND idempotency_key = ?
                 AND status = 'in_progress' AND commit_id IS NULL AND server_boot_id = ? AND request_fingerprint IS ?`
            )
            .run(commitId, t1Now, params.userId, params.idempotencyScopeKey, params.idempotencyKey,
              this.idempotency.serverBootId, params.requestFingerprint ?? null);
          if (Number(linked.changes) !== 1) {
            throw new ArtifactError('IDEMPOTENCY_IN_PROGRESS', '冪等要求を保存処理に関連付けられません。', 409);
          }
        }

        this.db.db.exec('COMMIT;');
        journalInserted = true;
      } catch (err) {
        this.db.db.exec('ROLLBACK;');
        throw err;
      }

      await this.commitFaultHook?.('after_T1', faultCtx);
      await this.commitFaultHook?.('before_T2', faultCtx);

      // ---- T2: Write private_stage_path + fchmod + fsync(stageFd) + fsync(stagingDir) + record stage_ino ----
      const stageFd = fs.openSync(
        privateStagePath,
        fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW,
        0o600
      );
      let stageIno: string;
      try {
        fs.writeFileSync(stageFd, params.newBuffer);
        fs.fchmodSync(stageFd, 0o600);
        fs.fsyncSync(stageFd);
        const st = fs.fstatSync(stageFd, { bigint: true });
        stageIno = st.ino.toString();
      } finally {
        fs.closeSync(stageFd);
      }
      fsyncDir(stagingDir);

      this.db.db
        .prepare('UPDATE artifact_commit_journal SET stage_ino = ?, updated_at = ? WHERE commit_id = ?')
        .run(stageIno, Date.now(), commitId);

      await this.commitFaultHook?.('after_T2', faultCtx);
      await this.commitFaultHook?.('before_T3', faultCtx);

      // ---- T3: Pre-replace disk fingerprint check + assertAuthorizedBeforeCommit (both create & update!) + stage FD hash check -> state='replacing' ----
      await params.assertAuthorizedBeforeCommit();

      if (!params.isCreate && params.expectedPrevFingerprint && params.expectedPrevSha256) {
        let latestDisk: ReturnType<typeof readContainedRegularFileNoFollowStable>;
        try {
          latestDisk = readContainedRegularFileNoFollowStable(params.rootDir, normalizedRel);
        } catch (err) {
          if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
            if (params.updateWorkingCopyId) {
              throw artifactConflictError('反映先のプロジェクト原本が削除されているため反映できません。', {
                conflictKind: 'project_original_deleted',
                sourceArtifactId: params.artifactId,
                expectedProjectRevision: params.parentRevision,
              });
            }
            throw new ExternalConcurrentWriteError('保存直前にファイルの外部削除を検出しました。');
          }
          throw err;
        }
        if (
          !fingerprintsMatch(latestDisk.fingerprint, params.expectedPrevFingerprint) ||
          latestDisk.sha256 !== params.expectedPrevSha256
        ) {
          throw new ExternalConcurrentWriteError('保存直前にファイルの外部変更を検出しました。');
        }
      }

      // Verify private_stage_path FD hash matches new_sha256 before promoting to replacing
      const verifyStageFd = fs.openSync(privateStagePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try {
        const stVerify = fs.fstatSync(verifyStageFd, { bigint: true });
        const hashed = sha256Fd(verifyStageFd);
        if (stVerify.ino.toString() !== stageIno || hashed.sha256 !== newSha256) {
          throw new ArtifactError('STAGE_INTEGRITY_MISMATCH', 'ステージングファイルの整合性検証に失敗しました。', 409);
        }
      } finally {
        fs.closeSync(verifyStageFd);
      }

      this.db.db
        .prepare("UPDATE artifact_commit_journal SET state = 'replacing', updated_at = ? WHERE commit_id = ?")
        .run(Date.now(), commitId);

      await this.commitFaultHook?.('after_T3', faultCtx);
      await this.commitFaultHook?.('before_T4', faultCtx);

      // ---- T4: Atomic placement via O_NOFOLLOW verified parent directory ----
      const segments = normalizedRel.split('/');
      const leafName = segments.pop()!;
      const parentRel = segments.join('/');
      const { dirFd, absDirPath } = ensureContainedDirectoryNoFollow(params.rootDir, parentRel, {
        createMissing: true,
      });
      const verifiedTargetViaProc = `/proc/self/fd/${dirFd}/${leafName}`;
      try {
        const checker = this.sameFsCheckOverride ?? checkSameFilesystem;
        if (!checker(stagingDir, absDirPath)) {
          throw new ArtifactError(
            'UNSUPPORTED_CROSS_FS_STORAGE',
            'artifact-history とワークスペース/プロジェクトが異なるファイルシステム上にあるため、安全な原子的保存を実行できません。同一ファイルシステムに配置してください。',
            503
          );
        }
        if (params.isCreate) {
          try {
            // link(2) atomically fails with EEXIST if file already exists
            fs.linkSync(privateStagePath, verifiedTargetViaProc);
          } catch (err) {
            const code = (err as NodeJS.ErrnoException).code;
            if (code === 'EEXIST') {
              throw artifactConflictError('指定パスにすでにファイルが存在します。', { relPath: normalizedRel });
            }
            if (code === 'EXDEV') {
              throw new ArtifactError(
                'UNSUPPORTED_CROSS_FS_STORAGE',
                'artifact-history とワークスペース/プロジェクトが異なるファイルシステム上にあるため、安全な原子的保存を実行できません。同一ファイルシステムに配置してください。',
                503
              );
            }
            throw err;
          }
          fs.fsyncSync(dirFd);
          // Non-isolated post-placement check (SEC-10)
          if (stagingIsolation === 'non_isolated_same_uid') {
            this.verifyPostPlacementOrQuarantine(
              commitId,
              params.artifactId,
              params.userId,
              params.idempotencyScopeKey ?? null,
              params.idempotencyKey ?? null,
              true,
              params.rootDir,
              normalizedRel,
              stageIno,
              newSha256
            );
          }
          fs.unlinkSync(privateStagePath);
          fsyncDir(stagingDir);
        } else {
          try {
            fs.renameSync(privateStagePath, verifiedTargetViaProc);
          } catch (err) {
            if ((err as NodeJS.ErrnoException).code === 'EXDEV') {
              throw new ArtifactError(
                'UNSUPPORTED_CROSS_FS_STORAGE',
                'artifact-history とワークスペース/プロジェクトが異なるファイルシステム上にあるため、安全な原子的保存を実行できません。同一ファイルシステムに配置してください。',
                503
              );
            }
            throw err;
          }
          fs.fsyncSync(dirFd);
          fsyncDir(stagingDir);
          if (stagingIsolation === 'non_isolated_same_uid') {
            this.verifyPostPlacementOrQuarantine(
              commitId,
              params.artifactId,
              params.userId,
              params.idempotencyScopeKey ?? null,
              params.idempotencyKey ?? null,
              false,
              params.rootDir,
              normalizedRel,
              stageIno,
              newSha256
            );
          }
        }
      } finally {
        fs.closeSync(dirFd);
        void absDirPath;
      }

      await this.commitFaultHook?.('after_T4', faultCtx);
      await this.commitFaultHook?.('before_T5', faultCtx);

      // ---- T5: Persist state='file_replaced' ----
      this.db.db
        .prepare("UPDATE artifact_commit_journal SET state = 'file_replaced', updated_at = ? WHERE commit_id = ?")
        .run(Date.now(), commitId);

      await this.commitFaultHook?.('after_T5', faultCtx);
      await this.commitFaultHook?.('before_T6', faultCtx);

      // ---- T6: Single BEGIN IMMEDIATE transaction committing DB + revisions + deps + idempotency + outbox + batch item ----
      const journalObj: ArtifactCommitJournalRow = {
        commitId,
        finalization,
        artifactId: params.artifactId,
        userId: params.userId,
        chatId: params.chatId,
        projectId: params.projectId,
        scopeKind: params.scopeKind,
        relPath: normalizedRel,
        isCreate: params.isCreate,
        targetRevision: params.targetRevision,
        parentRevision: params.parentRevision,
        expectedPrevSha256: params.expectedPrevSha256,
        expectedPrevIno: params.expectedPrevFingerprint ? params.expectedPrevFingerprint.ino.toString() : null,
        newSha256,
        newDependencyManifestHash: depScan.manifestHash,
        newDeps: depScan.deps,
        newSizeBytes: params.newBuffer.length,
        prevBlobSha256,
        newBlobSha256: newLease.sha256,
        privateStagePath,
        stageIno,
        actorKind: params.actorKind,
        actorId: params.actorId,
        operationType: params.operationType,
        operationSummary: params.operationSummary,
        operationPayloadJson: params.operationPayload ? JSON.stringify(params.operationPayload) : null,
        batchId: params.batchId ?? null,
        batchSeq: params.batchSeq ?? null,
        stagingIsolationMode: stagingIsolation,
        idempotencyScopeKey: params.idempotencyScopeKey ?? null,
        idempotencyKey: params.idempotencyKey ?? null,
        requestFingerprint: params.requestFingerprint ?? null,
        diffPatch,
        state: 'file_replaced',
        auditNote: null,
        syncEventSeq: null,
        createdAt: t1Now,
        updatedAt: Date.now(),
      };

      let committedArtifact!: ArtifactRecord;
      let envelopes: SyncEventEnvelope[] = [];
      this.db.db.exec('BEGIN IMMEDIATE;');
      try {
        const res = this.finalizeStageT6InTx(journalObj);
        committedArtifact = res.artifact;
        envelopes = res.envelopes;
        this.db.db.exec('COMMIT;');
      } catch (err) {
        this.db.db.exec('ROLLBACK;');
        throw err;
      }

      await this.commitFaultHook?.('after_T6', faultCtx);
      await this.commitFaultHook?.('before_T7', faultCtx);

      // ---- T7: Broadcast persisted outbox events and remove completed journal ----
      for (const env of envelopes) {
        this.hub.broadcastPersistedEvent(env);
      }
      this.db.db.prepare('DELETE FROM artifact_commit_journal WHERE commit_id = ?').run(commitId);

      await this.commitFaultHook?.('after_T7', faultCtx);

      this.notifyUpdateListeners(committedArtifact);
      committed = true;
      return { artifact: committedArtifact, noOp: false };
    } catch (err) {
      // If we failed cleanly BEFORE replacing (journal is still 'prepared'), or with kernel-guaranteed
      // no-op EXDEV / cross-FS refusal during T4 before any placement occurred, clean up stage & abort.
      if (journalInserted && !this.commitFaultHook) {
        const row = this.db.db
          .prepare('SELECT state FROM artifact_commit_journal WHERE commit_id = ?')
          .get(commitId) as { state: string } | undefined;
        const isSafeNoOpCrossFs =
          row?.state === 'replacing' &&
          err instanceof ArtifactError &&
          err.code === 'UNSUPPORTED_CROSS_FS_STORAGE';
        if (row?.state === 'prepared' || isSafeNoOpCrossFs) {
          this.db.db.exec('BEGIN IMMEDIATE;');
          try {
            if (params.isCreate) {
              this.db.db
                .prepare("DELETE FROM artifacts WHERE id = ? AND lifecycle_state = 'pending_create'")
                .run(params.artifactId);
            }
            this.db.db.prepare("UPDATE artifact_commit_journal SET state = 'aborted', audit_note = ?, updated_at = ? WHERE commit_id = ?")
              .run(JSON.stringify({ recoveryCleanup: 'aborted_before_replace', needsExternalSync: false }), Date.now(), commitId);
            this.db.db.exec('COMMIT;');
          } catch {
            this.db.db.exec('ROLLBACK;');
            throw err;
          }
          try {
            removeStageAndSync(privateStagePath);
            this.inImmediateTransaction(() => {
              this.db.db.prepare('DELETE FROM artifact_idempotency WHERE user_id = ? AND commit_id = ?')
                .run(params.userId, commitId);
              this.db.db.prepare('UPDATE artifact_commit_journal SET audit_note = ? WHERE commit_id = ?')
                .run('aborted_before_replace', commitId);
            });
          } catch {
            // Startup can finish the durably recorded cleanup.
          }
        }
      }
      throw err;
    } finally {
      for (const l of leases) l.release();
      if (committed) {
        this.runGcSafe(params.userId);
      }
    }
  }

  private verifyPostPlacementOrQuarantine(
    commitId: string,
    artifactId: string,
    userId: string,
    idempotencyScopeKey: string | null,
    idempotencyKey: string | null,
    isCreate: boolean,
    rootDir: string,
    relPath: string,
    expectedIno: string,
    expectedSha256: string
  ): void {
    let ok = false;
    try {
      const opened = openContainedRegularFileNoFollow(rootDir, relPath, { allowHardlinks: isCreate });
      try {
        const hashed = sha256Fd(opened.fd);
        ok = opened.stat.ino.toString() === expectedIno && hashed.sha256 === expectedSha256;
      } finally {
        fs.closeSync(opened.fd);
      }
    } catch {
      ok = false;
    }

    if (!ok) {
      const now = Date.now();
      this.db.db.exec('BEGIN IMMEDIATE;');
      try {
        if (isCreate) {
          this.db.db
            .prepare("DELETE FROM artifacts WHERE id = ? AND lifecycle_state = 'pending_create'")
            .run(artifactId);
        }
        if (idempotencyScopeKey && idempotencyKey) {
          this.db.db
            .prepare(
              `UPDATE artifact_idempotency
               SET status = 'ambiguous_quarantined', updated_at = ?
               WHERE user_id = ? AND scope_key = ? AND idempotency_key = ?`
            )
            .run(now, userId, idempotencyScopeKey, idempotencyKey);
        }
        this.db.db
          .prepare(
            "UPDATE artifact_commit_journal SET state = 'ambiguous_quarantined', audit_note = 'post_placement_hash_mismatch_non_isolated', updated_at = ? WHERE commit_id = ?"
          )
          .run(now, commitId);
        this.db.db.exec('COMMIT;');
      } catch (err) {
        this.db.db.exec('ROLLBACK;');
        throw err;
      }
      throw new ArtifactError(
        'ARTIFACT_AMBIGUOUS_QUARANTINED',
        '配置直後の整合性検証で異常を検出したため隔離しました。',
        409
      );
    }
  }

  // =========================================================================
  // Public Gateway Methods (ALL mutations & ingestions pass through here)
  // =========================================================================

  private readPdfMergeSources(
    userId: string, chatId: string | null | undefined, sourceIds: unknown
  ): Buffer[] {
    if (!chatId || !Array.isArray(sourceIds) || !sourceIds.length || sourceIds.length > 10 ||
        sourceIds.some((id) => typeof id !== 'string' || !id.length)) {
      throw new ArtifactError('INVALID_PDF_SOURCES', 'Specify one to ten PDF artifacts from this chat.', 422);
    }
    let remaining = DOCUMENT_WORKER_MAX_INPUT_BYTES;
    return sourceIds.map((id) => {
      const artifact = this.db.getArtifact(userId, id);
      if (!artifact || artifact.chatId !== chatId || artifact.previewKind !== 'pdf') {
        throw new ArtifactError('NOT_FOUND', 'A source PDF was not found in this chat.', 404);
      }
      const source = this.readActiveArtifactBytes(artifact, remaining);
      if (!source) throw new ArtifactError('INVALID_PDF_SOURCE', 'A source PDF is missing or exceeds the merge limit.', 422);
      remaining -= source.length;
      return source;
    });
  }

  async createArtifact(params: {
    userId: string;
    scopeKind: ArtifactScopeKind;
    chatId?: string | null;
    projectId?: string | null;
    relPath: string;
    filename?: string;
    mimeType?: string | null;
    content?: Buffer;
    createParams?: Record<string, unknown>;
    source?: ArtifactRecord['source'];
    messageId?: string | null;
    runId?: string | null;
    sourceArtifactId?: string | null;
    sourceBaseRevision?: number | null;
    actorKind: ActorKind;
    actorId?: string | null;
    idempotencyKey?: string;
    preclaimedIdempotency?: { scopeKey: string; idempotencyKey: string; fingerprint: string };
    operationSummary?: string;
    enforceCreateCapability?: boolean;
    assertAuthorized?: () => void | Promise<void>;
  }): Promise<{ artifact: ArtifactRecord; noOp: boolean }> {
    const scopeId = params.scopeKind === 'chat' ? params.chatId ?? '' : params.projectId ?? '';
    const relPath = normalizeRelPath(params.relPath);
    const filename = params.filename ?? path.basename(relPath);
    const detected = detectMimeAndPreviewKind(filename, params.mimeType);
    const scopeKey = params.preclaimedIdempotency?.scopeKey ?? `create:${params.scopeKind}:${scopeId}`;

    const reverifyAuth = async () => {
      await params.assertAuthorized?.();
      const rootDir = this.resolveScopeRootDir(
        params.userId,
        params.scopeKind,
        params.chatId ?? null,
        params.projectId ?? null
      );
      if (!rootDir) {
        throw new ArtifactError('NOT_FOUND', '対象のチャットまたはプロジェクトが見つからないか権限がありません。', 404);
      }
    };

    const adapter = this.registry.resolve(filename, detected.previewKind);
    if (params.enforceCreateCapability) {
      const caps = this.registry.buildCapabilitiesResponse({
        filename,
        previewKind: detected.previewKind,
        runtimeProfile: this.governor.getRuntimeProfile(),
        sandboxIsolation: this.sandboxWorker.getIsolationStatus(),
        stagingIsolation: this.getStagingIsolation(),
        content: params.content,
      });
      const createCap = caps.operations.find((op) => op.operation === 'create');
      if (!createCap || createCap.availability === 'unsupported_by_format') {
        throw unsupportedOperationError(
          'create',
          'unsupported_by_format',
          createCap?.notes ?? `Cannot create '${adapter.format}'.`
        );
      }
      if (createCap.availability === 'disabled_by_resource_tier') {
        if (caps.runtimeProfile !== 'base_chatui' && caps.sandboxIsolation === 'sandbox_required_blocked') {
          throw new ArtifactError(
            'SANDBOX_REQUIRED',
            '外部ドキュメントワーカーの実行には bubblewrap (bwrap) サンドボックスが必要です。開発/CI環境で明示許可する場合のみ ALLOW_UNSANDBOXED_DOC_WORKERS=1 を設定してください。',
            503
          );
        }
        throw unsupportedOperationError(
          'create',
          'disabled_by_resource_tier',
          createCap.notes ?? `Cannot create '${adapter.format}' in current runtime profile.`,
          createCap.remediation
        );
      }
    }
    const workerCreateFormat = isDocumentFormat(adapter.format) && adapter.format !== 'media' ? adapter.format : null;
    const createParams = params.createParams ?? {};
    const fileMeta = { filename, relPath, mimeType: detected.mimeType };
    const contentBuf = params.content ?? (!workerCreateFormat ? adapter.create?.(createParams, fileMeta) : undefined);
    if (!contentBuf && !workerCreateFormat) {
      throw unsupportedOperationError('create', 'unsupported_by_format', `Cannot create '${adapter.format}'.`);
    }

    const fingerprint = params.preclaimedIdempotency?.fingerprint ?? computeRequestFingerprint({
      actorKind: params.actorKind,
      actorId: params.actorId ?? null,
      operationType: 'create',
      target: { scopeKind: params.scopeKind, scopeId, relPath },
      operations: contentBuf
        ? { sha256: crypto.createHash('sha256').update(contentBuf).digest('hex') }
        : { filename, mimeType: detected.mimeType, createParams },
      baseRevision: 0,
    });
    const effectiveIdempotencyKey = params.preclaimedIdempotency?.idempotencyKey ?? params.idempotencyKey;

    const runCreate = async () => {
        const pathLockKey = `path:${params.userId}:${params.scopeKind}:${scopeId}:${relPath}`;
        const out = await this.lockManager.withLocks([
          pathLockKey,
          ...(params.sourceArtifactId ? [`artifact:${params.sourceArtifactId}`] : []),
        ], async () => {
          const rootDir = this.resolveScopeRootDir(
            params.userId,
            params.scopeKind,
            params.chatId ?? null,
            params.projectId ?? null
          );
          if (!rootDir) throw new ArtifactError('NOT_FOUND', '対象スコープが見つかりません。', 404);

          const existing =
            params.scopeKind === 'chat' && params.chatId
              ? this.db.findArtifactByRelPath(params.userId, params.chatId, relPath)
              : params.scopeKind === 'project' && params.projectId
                ? this.db.findProjectArtifactByRelPath(params.userId, params.projectId, relPath)
                : null;
          if (existing) {
            throw artifactConflictError('同一パスの成果物がすでに存在します。', {
              artifactId: existing.id,
              currentRevision: existing.revision,
            });
          }

          const mergeSources = !contentBuf && workerCreateFormat === 'pdf' && createParams.sourceArtifactIds !== undefined
            ? this.readPdfMergeSources(params.userId, params.scopeKind === 'chat' ? params.chatId : null, createParams.sourceArtifactIds)
            : [];
          const buffer = workerCreateFormat && !contentBuf
            ? await this.documentWorker.run(workerCreateFormat, filename, undefined, { action: 'create', params: createParams }, mergeSources)
            : contentBuf!;
          const artifactId = crypto.randomUUID();
          return this.commitFileMutation({
            userId: params.userId,
            scopeKind: params.scopeKind,
            chatId: params.scopeKind === 'chat' ? (params.chatId ?? null) : null,
            projectId: params.scopeKind === 'project' ? (params.projectId ?? null) : null,
            rootDir,
            relPath,
            filename,
            mimeType: detected.mimeType,
            previewKind: detected.previewKind,
            source:
              params.source ??
              (params.scopeKind === 'project'
                ? 'project_upload'
                : params.actorKind === 'ai'
                  ? 'mcp'
                  : 'user_edit'),
            isCreate: true,
            artifactId,
            parentRevision: null,
            targetRevision: 1,
            expectedPrevSha256: null,
            expectedPrevFingerprint: null,
            prevBuffer: null,
            prevDepHash: null,
            newBuffer: buffer,
            actorKind: params.actorKind,
            actorId: params.actorId ?? null,
            operationType: 'create',
            operationSummary: params.operationSummary ?? `Created ${filename}`,
            idempotencyScopeKey: effectiveIdempotencyKey ? scopeKey : null,
            idempotencyKey: effectiveIdempotencyKey ?? null,
            requestFingerprint: fingerprint,
            messageId: params.messageId,
            runId: params.runId,
            sourceArtifactId: params.sourceArtifactId,
            sourceBaseRevision: params.sourceBaseRevision,
            assertAuthorizedBeforeCommit: reverifyAuth,
          });
        });
        return {
          result: out,
          alreadyCommittedInTx: !out.noOp,
          artifactId: out.artifact.id,
          committedRevision: out.artifact.revision,
          noOp: out.noOp,
        };
    };

    const result = params.preclaimedIdempotency
      ? (await runCreate()).result
      : await this.idempotency.execute<{ artifact: ArtifactRecord; noOp: boolean }>({
          userId: params.userId,
          scopeKey,
          idempotencyKey: effectiveIdempotencyKey,
          actorKind: params.actorKind,
          actorId: params.actorId ?? null,
          fingerprint,
          reverifyAuth,
          run: runCreate,
        });

    if (!result.noOp) {
      await this.drainDepPropagationQueue();
    }
    return result;
  }

  /**
   * Unified registration/sync contract for an existing file already on disk (chat or project scope).
   * Caller must already hold the appropriate ArtifactLockManager lock(s).
   */
  private ingestExistingDiskFileLocked(params: {
    userId: string;
    scopeKind: ArtifactScopeKind;
    chatId: string | null;
    projectId: string | null;
    rootDir: string;
    relPath: string;
    absPath?: string;
    artifactId?: string;
    filename?: string;
    mimeType?: string | null;
    previewKind?: ArtifactRecord['previewKind'];
    source?: ArtifactRecord['source'];
    messageId?: string | null;
    runId?: string | null;
    diffPatch?: string | null;
    sourceArtifactId?: string | null;
    sourceBaseRevision?: number | null;
    actorKind?: ActorKind;
    operationSummary?: string;
    suppressDependencyPropagation?: boolean;
    lockedArtifactId?: string | null;
    requireMatchingLockedArtifactId?: boolean;
    preserveUnchangedManagedOwner?: boolean;
    expectedWorkspaceSha256?: string;
    unattributedWorkspaceChange?: boolean;
  }): { artifact: ArtifactRecord; created: boolean; changed: boolean; preservedManagedOwner?: true } | { retryWithArtifactId: string } {
    const existing =
      params.scopeKind === 'chat' && params.chatId
        ? this.db.findArtifactByRelPath(params.userId, params.chatId, params.relPath)
        : params.scopeKind === 'project' && params.projectId
          ? this.db.findProjectArtifactByRelPath(params.userId, params.projectId, params.relPath)
          : null;
    if (params.requireMatchingLockedArtifactId && existing && params.lockedArtifactId !== existing.id) {
      return { retryWithArtifactId: existing.id };
    }

    const filename =
      existing?.source === 'attachment'
        ? existing.filename
        : params.filename ?? existing?.filename ?? path.basename(params.relPath);
    const detected = params.mimeType
      ? detectMimeAndPreviewKind(filename, params.mimeType)
      : existing
        ? { mimeType: existing.mimeType, previewKind: existing.previewKind }
        : detectMimeAndPreviewKind(filename);
    const mimeType = params.mimeType && existing?.source !== 'attachment' ? params.mimeType : detected.mimeType;
    const previewKind = params.previewKind ?? detected.previewKind;

    const read =
      params.absPath && path.isAbsolute(params.relPath)
        ? readContainedRegularFileNoFollowStable(path.dirname(params.absPath), path.basename(params.absPath))
        : readContainedRegularFileNoFollowStable(params.rootDir, params.relPath);
    const buf = read.buffer;
    const sha256 = read.sha256;
    const sizeBytes = read.sizeBytes;
    const mtimeMs = Number(read.fingerprint.mtimeNs / 1_000_000n);
    if (params.expectedWorkspaceSha256 && params.expectedWorkspaceSha256 !== sha256) {
      throw new ArtifactError('ARTIFACT_CONFLICT', '取り込み時に作業フォルダのファイルが変更されました。', 409);
    }

    const depScan = !path.isAbsolute(params.relPath)
      ? scanArtifactDependencies({
          rootDir: params.rootDir,
          relPath: params.relPath,
          previewKind,
          contentBuffer: buf,
        })
      : { deps: [], depBuffers: new Map<string, Buffer>(), manifestHash: null };

    const contentChanged =
      !existing ||
      existing.sha256 !== sha256 ||
      existing.dependencyManifestHash !== depScan.manifestHash ||
      existing.sizeBytes !== sizeBytes;
    // The workspace snapshot only identifies candidates. Re-check stable bytes
    // against the managed row *under the lock*, so a later user upload/edit
    // cannot be relabelled as this ACP run's generated output. Dependencies
    // may still require a new revision, but cannot change content ownership.
    const preservedOwner =
      params.preserveUnchangedManagedOwner && existing?.lifecycleState === 'active' &&
      !existing.deletedOnDisk && existing.sha256 === sha256 && existing.sizeBytes === sizeBytes &&
      Boolean(params.messageId || params.runId) &&
      (existing.messageId !== (params.messageId ?? null) || existing.runId !== (params.runId ?? null));
    const metaChanged =
      !existing ||
      (!preservedOwner && (
        existing.filename !== filename ||
        existing.mimeType !== mimeType ||
        existing.previewKind !== previewKind ||
        (params.messageId && existing.messageId !== params.messageId)
      ));

    if (existing && !contentChanged && !metaChanged) {
      return {
        artifact: existing, created: false, changed: false,
        ...(preservedOwner ? { preservedManagedOwner: true as const } : {}),
      };
    }

    const leases: BlobLease[] = [];
    try {
      const mainLease = this.blobManager.putBlobWithLease(params.userId, buf);
      leases.push(mainLease);
      for (const depBuf of depScan.depBuffers.values()) {
        leases.push(this.blobManager.putBlobWithLease(params.userId, depBuf));
      }

      const now = Math.max(Date.now(), Math.ceil(mtimeMs));
      const nextRev = existing ? (contentChanged ? existing.revision + 1 : existing.revision) : 1;
      const artifactId = existing?.id ?? params.artifactId ?? crypto.randomUUID();
      const actorKind = params.actorKind ?? (preservedOwner || params.unattributedWorkspaceChange ? 'system' : 'ai');
      let envelope: SyncEventEnvelope | null = null;
      let projectEnvelope: SyncEventEnvelope | null = null;

      this.db.db.exec('BEGIN IMMEDIATE;');
      try {
        let saved = this.db.upsertArtifact({
          id: artifactId,
          userId: params.userId,
          scopeKind: params.scopeKind,
          chatId: params.scopeKind === 'chat' ? params.chatId : null,
          projectId: params.scopeKind === 'project' ? params.projectId : null,
          messageId: preservedOwner ? existing!.messageId : params.messageId ?? existing?.messageId ?? null,
          runId: preservedOwner ? existing!.runId : params.runId ?? existing?.runId ?? null,
          relPath: params.relPath,
          filename: preservedOwner ? existing!.filename : filename,
          mimeType: preservedOwner ? existing!.mimeType : mimeType,
          sizeBytes,
          sha256,
          source:
            preservedOwner ? existing!.source : params.source ??
            existing?.source ??
            (params.scopeKind === 'project'
              ? 'project_upload'
              : params.relPath.startsWith('.project-context/')
                ? 'project_copy'
                : 'generated'),
          previewKind: preservedOwner ? existing!.previewKind : previewKind,
          diffPatch: preservedOwner ? existing!.diffPatch : params.diffPatch ?? null,
          revision: nextRev,
          dependencyManifestHash: depScan.manifestHash,
          sourceArtifactId: params.sourceArtifactId ?? existing?.sourceArtifactId ?? null,
          sourceBaseRevision: params.sourceBaseRevision ?? existing?.sourceBaseRevision ?? null,
          minUpdatedAt: now,
        });

        if (params.unattributedWorkspaceChange && contentChanged && (saved.messageId || saved.runId)) {
          // A newer revision with unknown provenance cannot inherit an earlier turn's ownership.
          this.db.db.prepare('UPDATE artifacts SET message_id = NULL, run_id = NULL WHERE id = ? AND user_id = ?')
            .run(saved.id, params.userId);
          saved = this.db.getArtifact(params.userId, saved.id)!;
        }
        if (!existing || contentChanged) {
          this.db.db
            .prepare(
              `INSERT OR IGNORE INTO artifact_revisions (
                 id, artifact_id, user_id, chat_id, project_id, revision, parent_revision,
                 sha256, dependency_manifest_hash, size_bytes, blob_sha256, blob_available,
                 actor_kind, actor_id, operation_type, operation_summary, diff_patch, created_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, NULL, ?, ?, ?, ?)`
            )
            .run(
              crypto.randomUUID(),
              saved.id,
              params.userId,
              saved.chatId,
              saved.projectId,
              nextRev,
              existing ? existing.revision : null,
              sha256,
              depScan.manifestHash,
              sizeBytes,
              mainLease.sha256,
              actorKind,
              existing ? 'workspace_sync' : 'create',
              params.operationSummary ?? (params.unattributedWorkspaceChange
                ? `Unattributed workspace change: ${filename}`
                : existing ? `Workspace updated ${filename}` : `Generated ${filename}`),
              params.diffPatch ?? null,
              now
            );

          for (const dep of depScan.deps) {
            this.db.db
              .prepare(
                `INSERT OR REPLACE INTO artifact_revision_deps (
                   artifact_id, revision, user_id, scope_kind, chat_id, project_id,
                   rel_path, status, sha256, blob_sha256, size_bytes, mime_type
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
              )
              .run(
                saved.id,
                nextRev,
                params.userId,
                saved.scopeKind,
                saved.chatId,
                saved.projectId,
                dep.relPath,
                dep.status,
                dep.sha256,
                dep.blobSha256,
                dep.sizeBytes,
                dep.mimeType
              );
          }

          if (!params.suppressDependencyPropagation && !path.isAbsolute(params.relPath)) {
            this.db.db
              .prepare(
                `INSERT INTO artifact_dep_propagation_queue (
                   id, user_id, scope_kind, chat_id, project_id, changed_rel_path,
                   source_artifact_id, source_revision, batch_id, exclude_artifact_ids_json, state, created_at, updated_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, '[]', 'pending', ?, ?)`
              )
              .run(
                crypto.randomUUID(),
                params.userId,
                saved.scopeKind,
                saved.chatId,
                saved.projectId,
                params.relPath,
                saved.id,
                nextRev,
                now,
                now
              );
          }
        }

        projectEnvelope = this.syncProjectMetadataInTx(saved, now);
        envelope = this.db.insertSyncEventInTx({
          userId: params.userId,
          eventId: crypto.randomUUID(),
          type: existing ? 'artifact.updated' : 'artifact.created',
          chatId: saved.chatId,
          projectId: saved.projectId,
          runId: params.runId ?? null,
          payload: { artifact: saved },
          createdAt: now,
        });

        this.db.db.exec('COMMIT;');
      } catch (err) {
        this.db.db.exec('ROLLBACK;');
        throw err;
      }

      const finalArt = this.db.getArtifact(params.userId, artifactId)!;
      if (projectEnvelope) this.hub.broadcastPersistedEvent(projectEnvelope);
      if (envelope) this.hub.broadcastPersistedEvent(envelope);
      if (contentChanged) {
        this.notifyUpdateListeners(finalArt);
      }
      return {
        artifact: finalArt, created: !existing, changed: contentChanged,
        ...(preservedOwner ? { preservedManagedOwner: true as const } : {}),
      };
    } finally {
      for (const l of leases) l.release();
      if (contentChanged) {
        this.runGcSafe(params.userId);
      }
    }
  }

  /**
   * Unified ingestion for files already created/updated on disk inside a chat workspace (ACP / link-resolver / inline assets).
   * Serialized per-artifact/path via ArtifactLockManager (`ARCH-03` & Section 3.2) without ever restricting external ACP writes.
   */
  async ingestWorkspaceFile(params: {
    userId: string;
    chatId: string;
    workspaceDir: string;
    relPath: string;
    absPath?: string;
    filename?: string;
    mimeType?: string | null;
    previewKind?: ArtifactRecord['previewKind'];
    source?: ArtifactRecord['source'];
    messageId?: string | null;
    runId?: string | null;
    diffPatch?: string | null;
    sourceArtifactId?: string | null;
    sourceBaseRevision?: number | null;
    preserveUnchangedManagedOwner?: boolean;
    expectedWorkspaceSha256?: string;
    unattributedWorkspaceChange?: boolean;
  }): Promise<{ artifact: ArtifactRecord; created: boolean; changed: boolean; preservedManagedOwner?: true }> {
    const pathLockKey = `path:${params.userId}:chat:${params.chatId}:${params.relPath}`;

    const initialExisting = this.db.findArtifactByRelPath(params.userId, params.chatId, params.relPath);
    let targetArtifactId = initialExisting?.id ?? null;
    let outcome: { artifact: ArtifactRecord; created: boolean; changed: boolean; preservedManagedOwner?: true } | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const lockKeys = targetArtifactId ? [`artifact:${targetArtifactId}`, pathLockKey] : [pathLockKey];
      const res = await this.lockManager.withLocks(lockKeys, async () =>
        this.ingestExistingDiskFileLocked({
          userId: params.userId,
          scopeKind: 'chat',
          chatId: params.chatId,
          projectId: null,
          rootDir: params.workspaceDir,
          relPath: params.relPath,
          absPath: params.absPath,
          filename: params.filename,
          mimeType: params.mimeType,
          previewKind: params.previewKind,
          source: params.source,
          messageId: params.messageId,
          runId: params.runId,
          diffPatch: params.diffPatch,
          sourceArtifactId: params.sourceArtifactId,
          sourceBaseRevision: params.sourceBaseRevision,
          lockedArtifactId: targetArtifactId,
          requireMatchingLockedArtifactId: true,
          preserveUnchangedManagedOwner: params.preserveUnchangedManagedOwner,
          expectedWorkspaceSha256: params.expectedWorkspaceSha256,
          unattributedWorkspaceChange: params.unattributedWorkspaceChange,
        })
      );
      if ('retryWithArtifactId' in res) {
        targetArtifactId = res.retryWithArtifactId;
        continue;
      }
      outcome = res;
      break;
    }
    if (!outcome) {
      throw new ArtifactError('ARTIFACT_LOCK_CONTENTION', 'ファイル取り込みの排他取得に失敗しました。', 409);
    }
    if (outcome.changed) {
      await this.drainDepPropagationQueue();
    }
    return outcome;
  }

  /**
   * Synchronize a file that existed before an ACP turn/background sync and vanished afterward.
   * Marks tracked artifacts as deleted_on_disk and enqueues dependency propagation (even for untracked dependency files).
   */
  async syncExternalDeletionIfTracked(params: {
    userId: string;
    chatId: string;
    workspaceDir: string;
    relPath: string;
  }): Promise<boolean> {
    const relPath = normalizeRelPath(params.relPath);
    const pathLockKey = `path:${params.userId}:chat:${params.chatId}:${relPath}`;
    const existing = this.db.findArtifactByRelPath(params.userId, params.chatId, relPath);
    const lockKeys = existing ? [`artifact:${existing.id}`, pathLockKey] : [pathLockKey];

    const changed = await this.lockManager.withLocks(lockKeys, async () => {
      const current = this.db.findArtifactByRelPath(params.userId, params.chatId, relPath);
      if (current) {
        return this.recordExternalSyncOnRecovery({
          userId: params.userId,
          artifactId: current.id,
          rootDir: params.workspaceDir,
          relPath,
        });
      }
      // Even if the vanished file was never registered as its own artifact row,
      // propagate deletion if any active artifact in this chat references it as a dependency.
      try {
        readContainedRegularFileNoFollowStable(params.workspaceDir, relPath);
        return false; // file exists again
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return false;
      }
      const hasParent = this.db.db
        .prepare(
          `SELECT 1
           FROM artifact_revision_deps d
           JOIN artifacts a ON a.id = d.artifact_id AND a.revision = d.revision
           WHERE d.user_id = ? AND d.scope_kind = 'chat' AND d.chat_id = ? AND d.rel_path = ?
             AND d.status = 'present' AND a.lifecycle_state = 'active'
           LIMIT 1`
        )
        .get(params.userId, params.chatId, relPath);
      if (!hasParent) return false;
      const now = Date.now();
      this.inImmediateTransaction(() => {
        this.db.db
          .prepare(
            `INSERT INTO artifact_dep_propagation_queue (
               id, user_id, scope_kind, chat_id, project_id, changed_rel_path,
               source_artifact_id, source_revision, batch_id, exclude_artifact_ids_json, state, created_at, updated_at
             ) VALUES (?, ?, 'chat', ?, NULL, ?, '', 0, NULL, '[]', 'pending', ?, ?)`
          )
          .run(crypto.randomUUID(), params.userId, params.chatId, relPath, now, now);
      });
      return true;
    });

    if (changed) {
      await this.drainDepPropagationQueue();
    }
    return changed;
  }

  /**
   * Synchronize external disk changes before serving a legacy unpinned URL (`/content` or `/sandbox` without `?rev=`)
   * so delivered bytes, X-Artifact-Revision, ETag, Content-Location, and PPTX render cache keys always match a single committed revision.
   */
  async syncExternalIfChangedForLegacyRead(params: {
    userId: string;
    artifactId: string;
    hostAbsPath?: string | null;
  }): Promise<ArtifactRecord> {
    const initial = this.db.getArtifact(params.userId, params.artifactId);
    if (!initial) throw new ArtifactError('NOT_FOUND', '成果物が見つかりません。', 404);
    const rootDir = path.isAbsolute(initial.relPath)
      ? (params.hostAbsPath ? path.dirname(params.hostAbsPath) : path.dirname(initial.relPath))
      : this.resolveScopeRootDir(params.userId, initial.scopeKind, initial.chatId, initial.projectId);
    if (!rootDir) return initial;

    const relPath = path.isAbsolute(initial.relPath)
      ? (params.hostAbsPath ?? initial.relPath)
      : initial.relPath;

    let synced = false;
    const updated = await this.lockManager.withLock(`artifact:${initial.id}`, async () => {
      const current = this.db.getArtifact(params.userId, initial.id);
      if (!current) throw new ArtifactError('NOT_FOUND', '成果物が見つかりません。', 404);
      const migrated = this.ensureLegacyHistoryMigrated(current);
      synced = this.recordExternalSyncOnRecovery({
        userId: params.userId,
        artifactId: migrated.id,
        rootDir,
        relPath,
      });
      return this.db.getArtifact(params.userId, migrated.id) ?? migrated;
    });
    if (synced) {
      await this.drainDepPropagationQueue();
    }
    return updated;
  }

  /**
   * Persist an inline ACP-generated binary/text asset into chat workspace strictly via ArtifactService + ArtifactLockManager.
   */
  async saveInlineGeneratedAsset(params: {
    userId: string;
    chatId: string;
    relPath: string;
    filename: string;
    mimeType: string;
    data: Buffer;
    messageId?: string | null;
    runId?: string | null;
  }): Promise<{ artifact: ArtifactRecord }> {
    const normalizedRel = normalizeRelPath(params.relPath);
    const chat = this.db.getChat(params.userId, params.chatId);
    if (!chat) {
      throw new ArtifactError('NOT_FOUND', '対象チャットが見つかりません。', 404);
    }
    const existing = this.db.findArtifactByRelPath(params.userId, params.chatId, normalizedRel);
    const hash = crypto.createHash('sha256').update(params.data).digest('hex');
    if (existing) {
      let needsDrain = false;
      const resolved = await this.lockManager.withLocks([`artifact:${existing.id}`], async () => {
        let current = this.db.getArtifact(params.userId, existing.id);
        if (!current) return null;

        let diskRead: ReturnType<typeof readContainedRegularFileNoFollowStable> | null = null;
        try {
          diskRead = readContainedRegularFileNoFollowStable(chat.workspaceDir, normalizedRel);
        } catch (err) {
          if (err instanceof ExternalConcurrentWriteError) throw err;
          if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err;
          diskRead = null;
        }

        if (diskRead && !current.deletedOnDisk && diskRead.sha256 === hash && current.sha256 === hash) {
          return current;
        }

        if (diskRead && (diskRead.sha256 !== current.sha256 || current.deletedOnDisk)) {
          if (
            this.recordExternalSyncOnRecovery({
              userId: params.userId,
              artifactId: current.id,
              rootDir: chat.workspaceDir,
              relPath: current.relPath,
            })
          ) {
            needsDrain = true;
          }
          current = this.db.getArtifact(params.userId, current.id)!;
          if (!current.deletedOnDisk && current.sha256 === hash) {
            return current;
          }
        }

        const updated = await this.replaceArtifactBytes({
          userId: params.userId,
          artifactId: current.id,
          expectedRevision: current.revision,
          newBuffer: params.data,
          actorKind: 'ai',
          actorId: null,
          operationType: 'workspace_sync',
          operationSummary: diskRead
            ? `Updated generated asset ${params.filename}`
            : `Regenerated missing asset ${params.filename}`,
          allowMissingOnDisk: true,
          alreadyLocked: true,
        });
        if (!updated.noOp) {
          needsDrain = true;
        }
        return updated.artifact;
      });

      if (needsDrain) {
        await this.drainDepPropagationQueue();
      }
      if (resolved) {
        return { artifact: resolved };
      }
    }
    try {
      const created = await this.createArtifact({
        userId: params.userId,
        scopeKind: 'chat',
        chatId: params.chatId,
        relPath: normalizedRel,
        filename: params.filename,
        mimeType: params.mimeType,
        content: params.data,
        source: 'generated',
        actorKind: 'ai',
        actorId: null,
        messageId: params.messageId ?? null,
        runId: params.runId ?? null,
        operationSummary: `Generated ${params.filename}`,
      });
      return { artifact: created.artifact };
    } catch (err) {
      // If file already exists on disk (e.g. concurrent same-hash write), ingest it cleanly under ArtifactLockManager
      if (err instanceof ArtifactError && err.statusCode === 409) {
        const chat = this.db.getChat(params.userId, params.chatId);
        if (chat) {
          const ingested = await this.ingestWorkspaceFile({
            userId: params.userId,
            chatId: params.chatId,
            workspaceDir: chat.workspaceDir,
            relPath: normalizedRel,
            filename: params.filename,
            mimeType: params.mimeType,
            source: 'generated',
            messageId: params.messageId ?? null,
            runId: params.runId ?? null,
          });
          return { artifact: ingested.artifact };
        }
      }
      throw err;
    }
  }

  /**
   * Upload chat attachment via ArtifactService (replaces direct fs.writeFile + db.upsertArtifact in chat-routes.ts).
   */
  private lastAttachmentTs = 0;

  async uploadChatAttachment(params: {
    userId: string;
    chatId: string;
    filename: string;
    mimeType?: string | null;
    buffer: Buffer;
    assertAuthorized?: () => void | Promise<void>;
  }): Promise<ArtifactRecord> {
    await params.assertAuthorized?.();
    const safeName = sanitizeFileName(params.filename || 'attachment.bin');
    const ts = Math.max(Date.now(), this.lastAttachmentTs + 1);
    this.lastAttachmentTs = ts;
    const relPath = `attachments/${ts}-${safeName}`;
    const res = await this.createArtifact({
      userId: params.userId,
      scopeKind: 'chat',
      chatId: params.chatId,
      relPath,
      filename: safeName,
      mimeType: params.mimeType,
      content: params.buffer,
      source: 'attachment',
      actorKind: 'user',
      actorId: params.userId,
      operationSummary: `Uploaded attachment ${safeName}`,
      assertAuthorized: params.assertAuthorized,
    });
    return res.artifact;
  }

  /**
   * Upload or update a project file via ArtifactService (unifies project_files & artifacts).
   */
  async uploadProjectFile(params: {
    userId: string;
    projectId: string;
    filename: string;
    mimeType?: string | null;
    buffer: Buffer;
    allowOverwrite?: boolean;
    idempotencyKey?: string;
    assertAuthorized?: () => void | Promise<void>;
  }): Promise<{ artifact: ArtifactRecord; file: ProjectFileRecord }> {
    await params.assertAuthorized?.();
    const project = this.db.getProject(params.userId, params.projectId);
    if (!project) {
      throw new ArtifactError('NOT_FOUND', 'プロジェクトが見つかりません。', 404);
    }
    fs.mkdirSync(project.storageDir, { recursive: true, mode: 0o700 });
    const safeName = sanitizeFileName(params.filename || 'file.bin');
    const relPath = normalizeRelPath(safeName);
    const existing = this.db.findProjectArtifactByRelPath(params.userId, params.projectId, relPath);

    let artifact: ArtifactRecord;
    if (!existing) {
      const created = await this.createArtifact({
        userId: params.userId,
        scopeKind: 'project',
        projectId: params.projectId,
        relPath,
        filename: safeName,
        mimeType: params.mimeType,
        content: params.buffer,
        source: 'project_upload',
        actorKind: 'user',
        actorId: params.userId,
        idempotencyKey: params.idempotencyKey,
        operationSummary: `Uploaded project file ${safeName}`,
        assertAuthorized: params.assertAuthorized,
      });
      artifact = created.artifact;
    } else if (params.allowOverwrite === false) {
      throw artifactConflictError('同名のプロジェクト資料が既に存在します。別のファイル名を指定してください。', {
        conflictKind: 'filename_exists',
        relPath,
        existingArtifactId: existing.id,
        existingRevision: existing.revision,
      });
    } else {
      const updated = await this.replaceArtifactBytes({
        userId: params.userId,
        artifactId: existing.id,
        expectedRevision: existing.revision,
        newBuffer: params.buffer,
        actorKind: 'user',
        actorId: params.userId,
        operationType: 'project_upload_overwrite',
        operationSummary: `Updated project file ${safeName}`,
        idempotencyKey: params.idempotencyKey,
        assertAuthorized: params.assertAuthorized,
      });
      artifact = updated.artifact;
    }

    const file = this.db
      .listProjectFiles(params.userId, params.projectId)
      .find((f) => f.relPath === relPath)!;
    return { artifact, file };
  }

  private parseDeleteJournalPayload(journal: ArtifactCommitJournalRow): DeleteJournalPayload | null {
    if (!journal.operationPayloadJson) return null;
    try {
      const parsed = JSON.parse(journal.operationPayloadJson) as Record<string, unknown>;
      if (
        parsed.kind === 'delete_project_file' ||
        parsed.kind === 'delete_project' ||
        parsed.kind === 'delete_sync_file' ||
        parsed.kind === 'delete_chat'
      ) {
        return parsed as DeleteJournalPayload;
      }
      return null;
    } catch {
      return null;
    }
  }

  private captureFileTargetIdentityNoFollow(rootDir: string, relPath: string): DeleteFileTargetIdentity {
    if (!fs.existsSync(rootDir)) {
      return {
        existedAtT1: false,
        dev: null,
        ino: null,
        sizeBytes: null,
        sha256: null,
        mtimeNs: null,
        ctimeNs: null,
      };
    }
    let opened: ReturnType<typeof openContainedRegularFileNoFollow>;
    try {
      opened = openContainedRegularFileNoFollow(rootDir, relPath, { allowHardlinks: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return {
          existedAtT1: false,
          dev: null,
          ino: null,
          sizeBytes: null,
          sha256: null,
          mtimeNs: null,
          ctimeNs: null,
        };
      }
      throw err;
    }
    try {
      const { sha256 } = sha256Fd(opened.fd);
      return {
        existedAtT1: true,
        dev: opened.stat.dev.toString(),
        ino: opened.stat.ino.toString(),
        sizeBytes: Number(opened.stat.size),
        sha256,
        mtimeNs: opened.stat.mtimeNs.toString(),
        ctimeNs: opened.stat.ctimeNs.toString(),
      };
    } finally {
      fs.closeSync(opened.fd);
    }
  }

  private captureSubtreeSnapshotNoFollow(parentRootDir: string, relSubtreePath: string | null): DeleteSubtreeSnapshot {
    if (!relSubtreePath || relSubtreePath.startsWith('..') || path.isAbsolute(relSubtreePath)) {
      return {
        existedAtT1: false,
        rootDev: null,
        rootIno: null,
        rootMtimeNs: null,
        rootCtimeNs: null,
        captureComplete: false,
        entries: [],
      };
    }
    if (!fs.existsSync(parentRootDir)) {
      return {
        existedAtT1: false,
        rootDev: null,
        rootIno: null,
        rootMtimeNs: null,
        rootCtimeNs: null,
        captureComplete: true,
        entries: [],
      };
    }

    const normalized = normalizeRelPath(relSubtreePath);
    const segments = normalized.split('/');
    const targetName = segments.pop()!;
    const parentRel = segments.join('/');

    let parentFd: number;
    try {
      ({ dirFd: parentFd } = ensureContainedDirectoryNoFollow(parentRootDir, parentRel, { createMissing: false }));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return {
          existedAtT1: false,
          rootDev: null,
          rootIno: null,
          rootMtimeNs: null,
          rootCtimeNs: null,
          captureComplete: true,
          entries: [],
        };
      }
      return {
        existedAtT1: true,
        rootDev: null,
        rootIno: null,
        rootMtimeNs: null,
        rootCtimeNs: null,
        captureComplete: false,
        entries: [],
      };
    }

    const { O_RDONLY, O_DIRECTORY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
    try {
      const targetPath = `/proc/self/fd/${parentFd}/${targetName}`;
      let rootLst: fs.BigIntStats;
      try {
        rootLst = fs.lstatSync(targetPath, { bigint: true });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          return {
            existedAtT1: false,
            rootDev: null,
            rootIno: null,
            rootMtimeNs: null,
            rootCtimeNs: null,
            captureComplete: true,
            entries: [],
          };
        }
        return {
          existedAtT1: true,
          rootDev: null,
          rootIno: null,
          rootMtimeNs: null,
          rootCtimeNs: null,
          captureComplete: false,
          entries: [],
        };
      }

      if (rootLst.isSymbolicLink() || !rootLst.isDirectory()) {
        return {
          existedAtT1: true,
          rootDev: null,
          rootIno: null,
          rootMtimeNs: null,
          rootCtimeNs: null,
          captureComplete: false,
          entries: [],
        };
      }

      let rootDirFd: number;
      try {
        rootDirFd = fs.openSync(targetPath, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
      } catch {
        return {
          existedAtT1: true,
          rootDev: null,
          rootIno: null,
          rootMtimeNs: null,
          rootCtimeNs: null,
          captureComplete: false,
          entries: [],
        };
      }

      const entries: DeleteSubtreeEntryIdentity[] = [];
      let captureComplete = true;
      let totalHashedBytes = 0;

      try {
        const rootSt = fs.fstatSync(rootDirFd, { bigint: true });
        const walkDir = (dirFd: number, relPrefix: string) => {
          if (!captureComplete) return;
          const dirProc = `/proc/self/fd/${dirFd}`;
          let dirents: fs.Dirent[];
          try {
            dirents = fs.readdirSync(dirProc, { withFileTypes: true });
          } catch {
            captureComplete = false;
            return;
          }
          for (const entry of dirents) {
            if (entries.length >= MAX_SUBTREE_SNAPSHOT_ENTRIES) {
              captureComplete = false;
              return;
            }
            const childPath = `${dirProc}/${entry.name}`;
            const childRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
            let lst: fs.BigIntStats;
            try {
              lst = fs.lstatSync(childPath, { bigint: true });
            } catch (err) {
              if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
              captureComplete = false;
              return;
            }
            if (lst.isSymbolicLink() || (!lst.isDirectory() && !lst.isFile())) {
              entries.push({
                relPath: childRel,
                kind: 'other',
                dev: lst.dev.toString(),
                ino: lst.ino.toString(),
                mtimeNs: lst.mtimeNs.toString(),
                ctimeNs: lst.ctimeNs.toString(),
              });
              continue;
            }
            if (lst.isDirectory()) {
              let childFd: number;
              try {
                childFd = fs.openSync(childPath, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
              } catch (err) {
                if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
                captureComplete = false;
                return;
              }
              try {
                const st = fs.fstatSync(childFd, { bigint: true });
                entries.push({
                  relPath: childRel,
                  kind: 'dir',
                  dev: st.dev.toString(),
                  ino: st.ino.toString(),
                });
                walkDir(childFd, childRel);
              } finally {
                try {
                  fs.closeSync(childFd);
                } catch {
                  // ignore
                }
              }
              continue;
            }
            // Regular file
            let fileFd: number;
            try {
              fileFd = fs.openSync(childPath, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
            } catch (err) {
              if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
              captureComplete = false;
              return;
            }
            try {
              const st = fs.fstatSync(fileFd, { bigint: true });
              if (!st.isFile()) {
                captureComplete = false;
                return;
              }
              const sizeBytes = Number(st.size);
              let sha256: string | null = null;
              if (sizeBytes <= MAX_SUBTREE_HASH_FILE_BYTES && totalHashedBytes + sizeBytes <= MAX_SUBTREE_HASH_TOTAL_BYTES) {
                sha256 = sha256Fd(fileFd).sha256;
                totalHashedBytes += sizeBytes;
              }
              entries.push({
                relPath: childRel,
                kind: 'file',
                dev: st.dev.toString(),
                ino: st.ino.toString(),
                sizeBytes,
                sha256,
                mtimeNs: st.mtimeNs.toString(),
                ctimeNs: st.ctimeNs.toString(),
              });
            } finally {
              try {
                fs.closeSync(fileFd);
              } catch {
                // ignore
              }
            }
          }
        };

        walkDir(rootDirFd, '');
        return {
          existedAtT1: true,
          rootDev: rootSt.dev.toString(),
          rootIno: rootSt.ino.toString(),
          rootMtimeNs: rootSt.mtimeNs.toString(),
          rootCtimeNs: rootSt.ctimeNs.toString(),
          captureComplete,
          entries,
        };
      } finally {
        try {
          fs.closeSync(rootDirFd);
        } catch {
          // ignore
        }
      }
    } finally {
      try {
        fs.closeSync(parentFd);
      } catch {
        // ignore
      }
    }
  }

  private inspectSingleFileDeleteTarget(
    rootDir: string,
    relPath: string,
    targetIdentity: DeleteFileTargetIdentity | undefined,
    journalState: ArtifactCommitJournalRow['state']
  ): DeleteTargetInspection {
    const absentAtT1 = targetIdentity ? !targetIdentity.existedAtT1 : undefined;
    if (!fs.existsSync(rootDir)) {
      return { status: 'deleted', detail: 'root_dir_absent', absentAtT1 };
    }

    let opened: ReturnType<typeof openContainedRegularFileNoFollow>;
    try {
      opened = openContainedRegularFileNoFollow(rootDir, relPath, { allowHardlinks: true });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        return { status: 'deleted', detail: 'target_absent', absentAtT1 };
      }
      return { status: 'indeterminate', detail: `target_unreadable_or_non_regular:${code ?? 'containment'}`, absentAtT1 };
    }

    let liveDev: string;
    let liveIno: string;
    let liveSize: number;
    let liveSha256: string;
    let liveMtimeNs: string;
    let liveCtimeNs: string;
    try {
      const { sha256 } = sha256Fd(opened.fd);
      liveDev = opened.stat.dev.toString();
      liveIno = opened.stat.ino.toString();
      liveSize = Number(opened.stat.size);
      liveSha256 = sha256;
      liveMtimeNs = opened.stat.mtimeNs.toString();
      liveCtimeNs = opened.stat.ctimeNs.toString();
    } catch (err) {
      return { status: 'indeterminate', detail: `target_read_error:${(err as NodeJS.ErrnoException).code ?? 'error'}`, absentAtT1 };
    } finally {
      fs.closeSync(opened.fd);
    }

    if (!targetIdentity) {
      return { status: 'indeterminate', detail: 'missing_t1_file_identity' };
    }
    if (!targetIdentity.existedAtT1) {
      return { status: 'externally_recreated', detail: 'absent_at_t1_now_exists', absentAtT1: true };
    }

    const exactMatch =
      liveDev === targetIdentity.dev &&
      liveIno === targetIdentity.ino &&
      liveSize === targetIdentity.sizeBytes &&
      liveSha256 === targetIdentity.sha256 &&
      liveMtimeNs === targetIdentity.mtimeNs &&
      liveCtimeNs === targetIdentity.ctimeNs;

    if (exactMatch) {
      return { status: 'intact', detail: 'exact_t1_file_identity_match', absentAtT1: false };
    }

    if (liveDev !== targetIdentity.dev || liveIno !== targetIdentity.ino) {
      return { status: 'externally_recreated', detail: 'file_dev_ino_changed', absentAtT1: false };
    }

    // Same dev+ino, but content/size/timestamps changed:
    // If T5 ('file_replaced') already confirmed T4 unlinked the original, this reused-inode file is provably a recreation.
    // Otherwise ('replacing'/'prepared'), it is ambiguous between an in-place edit before unlink vs unlink + inode-reused recreate.
    if (journalState === 'file_replaced') {
      return { status: 'externally_recreated', detail: 'post_t5_reused_ino_changed', absentAtT1: false };
    }
    return { status: 'indeterminate', detail: 'same_ino_content_or_timestamp_changed', absentAtT1: false };
  }

  private inspectSubtreeDeleteTarget(
    parentRootDir: string,
    relSubtreePath: string | null,
    snapshot: DeleteSubtreeSnapshot | undefined,
    journalState: ArtifactCommitJournalRow['state']
  ): DeleteTargetInspection {
    const absentAtT1 = snapshot ? !snapshot.existedAtT1 : undefined;
    if (!relSubtreePath || relSubtreePath.startsWith('..') || path.isAbsolute(relSubtreePath)) {
      return { status: 'indeterminate', detail: 'invalid_subtree_rel', absentAtT1 };
    }
    if (!fs.existsSync(parentRootDir)) {
      return { status: 'deleted', detail: 'parent_root_absent', absentAtT1 };
    }

    const normalized = normalizeRelPath(relSubtreePath);
    const segments = normalized.split('/');
    const targetName = segments.pop()!;
    const parentRel = segments.join('/');

    let parentFd: number;
    try {
      ({ dirFd: parentFd } = ensureContainedDirectoryNoFollow(parentRootDir, parentRel, { createMissing: false }));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return { status: 'deleted', detail: 'parent_dir_absent', absentAtT1 };
      }
      return { status: 'indeterminate', detail: 'parent_dir_inaccessible', absentAtT1 };
    }

    try {
      const targetPath = `/proc/self/fd/${parentFd}/${targetName}`;
      let rootLst: fs.BigIntStats;
      try {
        rootLst = fs.lstatSync(targetPath, { bigint: true });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          return { status: 'deleted', detail: 'subtree_root_absent', absentAtT1 };
        }
        return { status: 'indeterminate', detail: 'subtree_root_stat_error', absentAtT1 };
      }
      if (rootLst.isSymbolicLink() || !rootLst.isDirectory()) {
        return { status: 'indeterminate', detail: 'subtree_root_not_directory', absentAtT1 };
      }
    } finally {
      try {
        fs.closeSync(parentFd);
      } catch {
        // ignore
      }
    }

    if (!snapshot || !snapshot.captureComplete) {
      return { status: 'indeterminate', detail: 'missing_or_incomplete_t1_subtree_snapshot', absentAtT1 };
    }
    if (!snapshot.existedAtT1) {
      return { status: 'externally_recreated', detail: 'subtree_absent_at_t1_now_exists', absentAtT1: true };
    }

    const live = this.captureSubtreeSnapshotNoFollow(parentRootDir, relSubtreePath);
    if (!live.existedAtT1) {
      return { status: 'deleted', detail: 'subtree_removed_during_scan', absentAtT1: false };
    }
    if (!live.captureComplete) {
      return { status: 'indeterminate', detail: 'live_subtree_scan_incomplete', absentAtT1: false };
    }

    if (live.rootDev !== snapshot.rootDev || live.rootIno !== snapshot.rootIno) {
      return { status: 'externally_recreated', detail: 'subtree_root_dev_ino_changed', absentAtT1: false };
    }

    const t1Map = new Map<string, DeleteSubtreeEntryIdentity>();
    for (const e of snapshot.entries) t1Map.set(e.relPath, e);
    const liveMap = new Map<string, DeleteSubtreeEntryIdentity>();
    for (const e of live.entries) liveMap.set(e.relPath, e);

    let matchedT1 = 0;
    let mismatchedT1 = 0;
    let unexpectedLive = 0;

    for (const [rel, liveE] of liveMap.entries()) {
      const t1E = t1Map.get(rel);
      if (!t1E) {
        unexpectedLive += 1;
        continue;
      }
      if (liveE.kind !== t1E.kind || liveE.dev !== t1E.dev || liveE.ino !== t1E.ino) {
        mismatchedT1 += 1;
        continue;
      }
      if (t1E.kind === 'file') {
        const hashMatches = t1E.sha256 == null || liveE.sha256 === t1E.sha256;
        if (
          liveE.sizeBytes !== t1E.sizeBytes ||
          liveE.mtimeNs !== t1E.mtimeNs ||
          liveE.ctimeNs !== t1E.ctimeNs ||
          !hashMatches
        ) {
          mismatchedT1 += 1;
          continue;
        }
      } else if (t1E.kind === 'other') {
        if (liveE.mtimeNs !== t1E.mtimeNs || liveE.ctimeNs !== t1E.ctimeNs) {
          mismatchedT1 += 1;
          continue;
        }
      }
      matchedT1 += 1;
    }

    const missingT1 = t1Map.size - (matchedT1 + mismatchedT1);

    if (unexpectedLive > 0 || mismatchedT1 > 0) {
      if (matchedT1 === 0) {
        return {
          status: 'externally_recreated',
          detail: `subtree_external_entries(unexpected=${unexpectedLive},mismatched=${mismatchedT1})`,
          absentAtT1: false,
        };
      }
      return {
        status: 'indeterminate',
        detail: `subtree_mixed_entries(matched=${matchedT1},missing=${missingT1},unexpected=${unexpectedLive},mismatched=${mismatchedT1})`,
        absentAtT1: false,
      };
    }

    // Zero unexpected entries and zero mismatched entries
    if (t1Map.size === 0) {
      if (live.rootMtimeNs === snapshot.rootMtimeNs && live.rootCtimeNs === snapshot.rootCtimeNs) {
        return { status: 'intact', detail: 'empty_subtree_root_untouched', absentAtT1: false };
      }
      if (journalState === 'file_replaced') {
        return { status: 'externally_recreated', detail: 'post_t5_empty_subtree_recreated_reused_ino', absentAtT1: false };
      }
      return { status: 'indeterminate', detail: 'empty_subtree_timestamps_changed', absentAtT1: false };
    }

    if (missingT1 === 0) {
      return { status: 'intact', detail: `all_t1_entries_intact(${matchedT1})`, absentAtT1: false };
    }

    if (journalState === 'file_replaced') {
      if (liveMap.size === 0) {
        return { status: 'externally_recreated', detail: 'post_t5_empty_dir_recreated_reused_ino', absentAtT1: false };
      }
      return { status: 'indeterminate', detail: `post_t5_t1_entries_still_present(${matchedT1})`, absentAtT1: false };
    }

    return {
      status: 'partially_deleted',
      detail: `subtree_partial_delete(missing=${missingT1},remaining=${matchedT1})`,
      absentAtT1: false,
    };
  }

  private inspectDeleteTarget(journal: ArtifactCommitJournalRow): DeleteTargetInspection {
    const payload = this.parseDeleteJournalPayload(journal);
    if (!payload) {
      return { status: 'indeterminate', detail: 'missing_or_invalid_delete_payload' };
    }
    if (payload.kind === 'delete_project_file') {
      return this.inspectSingleFileDeleteTarget(payload.storageDir, payload.relPath, payload.targetIdentity, journal.state);
    }
    if (payload.kind === 'delete_sync_file') {
      return this.inspectSingleFileDeleteTarget(payload.workspaceDir, payload.relPath, payload.targetIdentity, journal.state);
    }
    if (payload.kind === 'delete_project') {
      return this.inspectSubtreeDeleteTarget(
        this.config.projectsRoot,
        payload.projectSubtreeRel,
        payload.subtreeSnapshot,
        journal.state
      );
    }
    if (payload.kind === 'delete_chat') {
      return this.inspectSubtreeDeleteTarget(
        this.config.workspacesRoot,
        payload.chatSubtreeRel,
        payload.subtreeSnapshot,
        journal.state
      );
    }
    return { status: 'indeterminate', detail: 'unknown_delete_kind' };
  }

  /**
   * Completes a verified mid-way subtree deletion during crash recovery.
   * NEVER uses recursive deletion: every remaining file/entry/directory is individually verified
   * against its T1 snapshot identity (`dev`, `ino`, `sizeBytes`, `sha256`, `mtimeNs`, `ctimeNs`)
   * before unlinking or non-recursive `rmdirSync`. Any mismatch or unexpected entry aborts immediately.
   */
  private performVerifiedPartialDeleteCleanup(journal: ArtifactCommitJournalRow): { ok: true } | { ok: false; reason: string } {
    const payload = this.parseDeleteJournalPayload(journal);
    if (!payload || (payload.kind !== 'delete_project' && payload.kind !== 'delete_chat')) {
      return { ok: false, reason: 'not_subtree_delete' };
    }
    const parentRootDir = payload.kind === 'delete_project' ? this.config.projectsRoot : this.config.workspacesRoot;
    const relSubtreePath = payload.kind === 'delete_project' ? payload.projectSubtreeRel : payload.chatSubtreeRel;
    const snapshot = payload.subtreeSnapshot;

    if (!relSubtreePath || relSubtreePath.startsWith('..') || path.isAbsolute(relSubtreePath)) {
      return { ok: false, reason: 'invalid_subtree_rel' };
    }
    if (!snapshot || !snapshot.captureComplete || !snapshot.existedAtT1 || !snapshot.rootDev || !snapshot.rootIno) {
      return { ok: false, reason: 'incomplete_t1_snapshot' };
    }

    const normalized = normalizeRelPath(relSubtreePath);
    const segments = normalized.split('/');
    const targetName = segments.pop()!;
    const parentRel = segments.join('/');

    let parentFd: number;
    let parentRootReal: string;
    try {
      const opened = ensureContainedDirectoryNoFollow(parentRootDir, parentRel, { createMissing: false });
      parentFd = opened.dirFd;
      parentRootReal = opened.rootReal;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { ok: true };
      return { ok: false, reason: 'parent_dir_inaccessible' };
    }

    try {
      const rootTargetPath = `/proc/self/fd/${parentFd}/${targetName}`;
      let rootLst: fs.BigIntStats;
      try {
        rootLst = fs.lstatSync(rootTargetPath, { bigint: true });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { ok: true };
        return { ok: false, reason: 'subtree_root_stat_error' };
      }
      if (
        rootLst.isSymbolicLink() ||
        !rootLst.isDirectory() ||
        rootLst.dev.toString() !== snapshot.rootDev ||
        rootLst.ino.toString() !== snapshot.rootIno
      ) {
        return { ok: false, reason: 'subtree_root_identity_mismatch' };
      }

      const subtreeRootAbs = path.join(parentRootReal, ...segments, targetName);
      const depthOf = (rel: string) => rel.split('/').length;

      // 1. Verify and unlink remaining T1 non-directory entries (deepest first)
      const nonDirs = snapshot.entries
        .filter((e) => e.kind !== 'dir')
        .sort((a, b) => depthOf(b.relPath) - depthOf(a.relPath));

      for (const entry of nonDirs) {
        if (entry.kind === 'file') {
          let openedFile: ReturnType<typeof openContainedRegularFileNoFollow>;
          try {
            openedFile = openContainedRegularFileNoFollow(subtreeRootAbs, entry.relPath, { allowHardlinks: true });
          } catch (err) {
            if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
            return { ok: false, reason: `file_open_failed:${entry.relPath}` };
          }
          let matches = false;
          try {
            const st = openedFile.stat;
            const hashMatches = entry.sha256 == null || sha256Fd(openedFile.fd).sha256 === entry.sha256;
            matches =
              st.dev.toString() === entry.dev &&
              st.ino.toString() === entry.ino &&
              Number(st.size) === entry.sizeBytes &&
              st.mtimeNs.toString() === entry.mtimeNs &&
              st.ctimeNs.toString() === entry.ctimeNs &&
              hashMatches;
          } finally {
            fs.closeSync(openedFile.fd);
          }
          if (!matches) {
            return { ok: false, reason: `file_identity_mismatch:${entry.relPath}` };
          }
          unlinkContainedRegularFileNoFollow(subtreeRootAbs, entry.relPath);
        } else {
          const entrySegs = normalizeRelPath(entry.relPath).split('/');
          const leaf = entrySegs.pop()!;
          const entryParentRel = entrySegs.join('/');
          let entryParentFd: number;
          try {
            ({ dirFd: entryParentFd } = ensureContainedDirectoryNoFollow(subtreeRootAbs, entryParentRel, { createMissing: false }));
          } catch (err) {
            if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
            return { ok: false, reason: `entry_parent_inaccessible:${entry.relPath}` };
          }
          try {
            const leafPath = `/proc/self/fd/${entryParentFd}/${leaf}`;
            let lst: fs.BigIntStats;
            try {
              lst = fs.lstatSync(leafPath, { bigint: true });
            } catch (err) {
              if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
              return { ok: false, reason: `entry_stat_failed:${entry.relPath}` };
            }
            if (
              lst.isDirectory() ||
              lst.dev.toString() !== entry.dev ||
              lst.ino.toString() !== entry.ino ||
              lst.mtimeNs.toString() !== entry.mtimeNs ||
              lst.ctimeNs.toString() !== entry.ctimeNs
            ) {
              return { ok: false, reason: `entry_identity_mismatch:${entry.relPath}` };
            }
            try {
              fs.unlinkSync(leafPath);
              fs.fsyncSync(entryParentFd);
            } catch (err) {
              if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
                return { ok: false, reason: `entry_unlink_failed:${entry.relPath}` };
              }
            }
          } finally {
            try {
              fs.closeSync(entryParentFd);
            } catch {
              // ignore
            }
          }
        }
      }

      // 2. Verify and rmdir (non-recursive!) remaining T1 subdirectories (deepest first)
      const dirs = snapshot.entries
        .filter((e) => e.kind === 'dir')
        .sort((a, b) => depthOf(b.relPath) - depthOf(a.relPath));

      for (const entry of dirs) {
        const entrySegs = normalizeRelPath(entry.relPath).split('/');
        const leaf = entrySegs.pop()!;
        const entryParentRel = entrySegs.join('/');
        let entryParentFd: number;
        try {
          ({ dirFd: entryParentFd } = ensureContainedDirectoryNoFollow(subtreeRootAbs, entryParentRel, { createMissing: false }));
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
          return { ok: false, reason: `dir_parent_inaccessible:${entry.relPath}` };
        }
        try {
          const dirPath = `/proc/self/fd/${entryParentFd}/${leaf}`;
          let lst: fs.BigIntStats;
          try {
            lst = fs.lstatSync(dirPath, { bigint: true });
          } catch (err) {
            if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
            return { ok: false, reason: `dir_stat_failed:${entry.relPath}` };
          }
          if (
            lst.isSymbolicLink() ||
            !lst.isDirectory() ||
            lst.dev.toString() !== entry.dev ||
            lst.ino.toString() !== entry.ino
          ) {
            return { ok: false, reason: `dir_identity_mismatch:${entry.relPath}` };
          }
          try {
            fs.rmdirSync(dirPath);
            fs.fsyncSync(entryParentFd);
          } catch (err) {
            const code = (err as NodeJS.ErrnoException).code;
            if (code === 'ENOENT') continue;
            return { ok: false, reason: `dir_rmdir_failed:${code ?? 'error'}:${entry.relPath}` };
          }
        } finally {
          try {
            fs.closeSync(entryParentFd);
          } catch {
            // ignore
          }
        }
      }

      // 3. Re-verify subtree root identity and non-recursively rmdir it (fails if any unexpected file exists)
      try {
        const finalLst = fs.lstatSync(rootTargetPath, { bigint: true });
        if (
          finalLst.isSymbolicLink() ||
          !finalLst.isDirectory() ||
          finalLst.dev.toString() !== snapshot.rootDev ||
          finalLst.ino.toString() !== snapshot.rootIno
        ) {
          return { ok: false, reason: 'subtree_root_changed_before_rmdir' };
        }
        fs.rmdirSync(rootTargetPath);
        fs.fsyncSync(parentFd);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== 'ENOENT') {
          return { ok: false, reason: `subtree_root_rmdir_failed:${code ?? 'error'}` };
        }
      }
      return { ok: true };
    } finally {
      try {
        fs.closeSync(parentFd);
      } catch {
        // ignore
      }
    }
  }

  private performDeleteFsCleanup(journal: ArtifactCommitJournalRow): void {
    const payload = this.parseDeleteJournalPayload(journal);
    if (!payload) return;
    if (payload.kind === 'delete_project_file') {
      if (payload.targetIdentity && !payload.targetIdentity.existedAtT1) return;
      unlinkContainedRegularFileNoFollow(payload.storageDir, payload.relPath);
      return;
    }
    if (payload.kind === 'delete_sync_file') {
      if (payload.targetIdentity && !payload.targetIdentity.existedAtT1) return;
      unlinkContainedRegularFileNoFollow(payload.workspaceDir, payload.relPath);
      return;
    }
    if (payload.kind === 'delete_project') {
      if (payload.subtreeSnapshot && !payload.subtreeSnapshot.existedAtT1) return;
      if (fs.existsSync(payload.storageDir)) {
        for (const rel of payload.fileRelPaths) {
          unlinkContainedRegularFileNoFollow(payload.storageDir, rel);
        }
      }
      if (
        payload.projectSubtreeRel &&
        !payload.projectSubtreeRel.startsWith('..') &&
        !path.isAbsolute(payload.projectSubtreeRel)
      ) {
        removeContainedSubtreeNoFollow(this.config.projectsRoot, payload.projectSubtreeRel);
      }
      return;
    }
    if (payload.kind === 'delete_chat') {
      if (payload.subtreeSnapshot && !payload.subtreeSnapshot.existedAtT1) return;
      if (
        payload.chatSubtreeRel &&
        !payload.chatSubtreeRel.startsWith('..') &&
        !path.isAbsolute(payload.chatSubtreeRel)
      ) {
        removeContainedSubtreeNoFollow(this.config.workspacesRoot, payload.chatSubtreeRel);
      }
    }
  }

  /**
   * Shared Stage T6 transactional finalization for journaled deletions (normal commit & crash recovery roll-forward).
   */
  private finalizeDeleteStageT6InTx(journal: ArtifactCommitJournalRow): { envelopes: SyncEventEnvelope[] } {
    const payload = this.parseDeleteJournalPayload(journal);
    const now = Date.now();
    const envelopes: SyncEventEnvelope[] = [];

    if (payload?.kind === 'delete_project_file' && journal.projectId) {
      this.db.db
        .prepare('DELETE FROM project_files WHERE id = ? AND user_id = ?')
        .run(payload.fileId, journal.userId);
      const artId = payload.artifactId;
      if (artId) {
        this.db.db
          .prepare("UPDATE artifacts SET lifecycle_state = 'deleted', deleted_on_disk = 1, updated_at = ? WHERE id = ? AND user_id = ?")
          .run(now, artId, journal.userId);
        this.db.db
          .prepare(
            `INSERT INTO artifact_dep_propagation_queue (
               id, user_id, scope_kind, chat_id, project_id, changed_rel_path,
               source_artifact_id, source_revision, batch_id, exclude_artifact_ids_json, state, created_at, updated_at
             ) VALUES (?, ?, 'project', NULL, ?, ?, ?, 0, NULL, '[]', 'pending', ?, ?)`
          )
          .run(crypto.randomUUID(), journal.userId, journal.projectId, payload.relPath, artId, now, now);
        envelopes.push(
          this.db.insertSyncEventInTx({
            userId: journal.userId,
            eventId: crypto.randomUUID(),
            type: 'artifact.deleted',
            projectId: journal.projectId,
            payload: { artifactId: artId, relPath: payload.relPath, scopeKind: 'project' },
            createdAt: now,
          })
        );
      }
      const liveProj = this.db.getProject(journal.userId, journal.projectId);
      if (liveProj) {
        this.db.db
          .prepare('UPDATE projects SET context_version = context_version + 1, updated_at = ? WHERE id = ? AND user_id = ?')
          .run(now, journal.projectId, journal.userId);
        const latestProj = this.db.getProject(journal.userId, journal.projectId)!;
        envelopes.push(
          this.db.insertSyncEventInTx({
            userId: journal.userId,
            eventId: crypto.randomUUID(),
            type: 'project.updated',
            projectId: journal.projectId,
            payload: {
              project: {
                ...latestProj,
                files: this.db.listProjectFiles(journal.userId, journal.projectId),
              },
            },
            createdAt: now,
          })
        );
      }
    } else if (payload?.kind === 'delete_project') {
      for (const art of payload.artifacts) {
        this.db.db
          .prepare("UPDATE artifacts SET lifecycle_state = 'deleted', deleted_on_disk = 1, updated_at = ? WHERE id = ? AND user_id = ?")
          .run(now, art.id, journal.userId);
        envelopes.push(
          this.db.insertSyncEventInTx({
            userId: journal.userId,
            eventId: crypto.randomUUID(),
            type: 'artifact.deleted',
            projectId: payload.projectId,
            payload: { artifactId: art.id, relPath: art.relPath, scopeKind: 'project' },
            createdAt: now,
          })
        );
      }
      this.db.deleteProject(journal.userId, payload.projectId);
      envelopes.push(
        this.db.insertSyncEventInTx({
          userId: journal.userId,
          eventId: crypto.randomUUID(),
          type: 'project.deleted',
          projectId: payload.projectId,
          payload: { projectId: payload.projectId },
          createdAt: now,
        })
      );
    } else if (payload?.kind === 'delete_sync_file') {
      const liveArt =
        (payload.artifactId ? this.db.getArtifact(journal.userId, payload.artifactId) : null) ??
        this.db.findArtifactByRelPath(journal.userId, payload.chatId, payload.relPath);
      if (liveArt) {
        this.db.db
          .prepare("UPDATE artifacts SET lifecycle_state = 'deleted', deleted_on_disk = 1, updated_at = ? WHERE id = ? AND user_id = ?")
          .run(now, liveArt.id, journal.userId);
        this.db.db
          .prepare(
            `INSERT INTO artifact_dep_propagation_queue (
               id, user_id, scope_kind, chat_id, project_id, changed_rel_path,
               source_artifact_id, source_revision, batch_id, exclude_artifact_ids_json, state, created_at, updated_at
             ) VALUES (?, ?, 'chat', ?, NULL, ?, ?, 0, NULL, '[]', 'pending', ?, ?)`
          )
          .run(crypto.randomUUID(), journal.userId, payload.chatId, payload.relPath, liveArt.id, now, now);
        envelopes.push(
          this.db.insertSyncEventInTx({
            userId: journal.userId,
            eventId: crypto.randomUUID(),
            type: 'artifact.deleted',
            chatId: payload.chatId,
            payload: { artifactId: liveArt.id, relPath: payload.relPath, scopeKind: 'chat' },
            createdAt: now,
          })
        );
      }
    } else if (payload?.kind === 'delete_chat') {
      for (const art of payload.artifacts) {
        envelopes.push(
          this.db.insertSyncEventInTx({
            userId: journal.userId,
            eventId: crypto.randomUUID(),
            type: 'artifact.deleted',
            chatId: payload.chatId,
            payload: { artifactId: art.id, relPath: art.relPath, scopeKind: 'chat' },
            createdAt: now,
          })
        );
      }
      this.db.deleteChat(journal.userId, payload.chatId);
      envelopes.push(
        this.db.insertSyncEventInTx({
          userId: journal.userId,
          eventId: crypto.randomUUID(),
          type: 'chat.deleted',
          chatId: payload.chatId,
          payload: { chatId: payload.chatId },
          createdAt: now,
        })
      );
    }

    const firstSeq = envelopes.length > 0 ? envelopes[0].seq : null;
    const seqAudit = JSON.stringify({ syncEvents: envelopes.map(({ seq, eventId }) => ({ seq, eventId })) });
    this.db.db
      .prepare(
        `UPDATE artifact_commit_journal
         SET state = 'db_committed', sync_event_seq = ?, audit_note = ?, updated_at = ?
         WHERE commit_id = ?`
      )
      .run(firstSeq, seqAudit, now, journal.commitId);

    return { envelopes };
  }

  /**
   * Executes a crash-recoverable deletion through the existing `artifact_commit_journal` T1 -> T3 -> T4 -> T5 -> T6 -> T7 pipeline.
   */
  private async executeJournaledDelete(params: {
    userId: string;
    scopeKind: ArtifactScopeKind;
    chatId: string | null;
    projectId: string | null;
    artifactId: string;
    relPath: string;
    operationSummary: string;
    assertAuthorized?: () => void | Promise<void>;
    payload: NonNullable<ReturnType<ArtifactService['parseDeleteJournalPayload']>>;
  }): Promise<{ envelopes: SyncEventEnvelope[] }> {
    if (this.hasUnresolvedFileCommit(params)) {
      throw new ArtifactError('IDEMPOTENCY_IN_PROGRESS', '前回の保存処理の復旧が完了していません。', 409);
    }
    const commitId = crypto.randomUUID();
    const now = Date.now();
    const stagingIsolation = this.getStagingIsolation();
    const payloadJson = JSON.stringify(params.payload);
    const faultCtx = {
      commitId,
      artifactId: params.artifactId,
      isCreate: false,
      privateStagePath: '',
      finalTargetPath: params.relPath,
    };

    const expectedPrevSha256 =
      params.payload.kind === 'delete_project_file' || params.payload.kind === 'delete_sync_file'
        ? params.payload.targetIdentity?.sha256 ?? null
        : null;
    const expectedPrevIno =
      params.payload.kind === 'delete_project_file' || params.payload.kind === 'delete_sync_file'
        ? params.payload.targetIdentity?.ino ?? null
        : params.payload.subtreeSnapshot?.rootIno ?? null;

    const journalObj: ArtifactCommitJournalRow = {
      commitId,
      artifactId: params.artifactId,
      userId: params.userId,
      chatId: params.chatId,
      projectId: params.projectId,
      scopeKind: params.scopeKind,
      relPath: params.relPath,
      isCreate: false,
      targetRevision: 0,
      parentRevision: null,
      expectedPrevSha256,
      expectedPrevIno,
      newSha256: '',
      newDependencyManifestHash: null,
      newDeps: [],
      newSizeBytes: 0,
      prevBlobSha256: null,
      newBlobSha256: '',
      privateStagePath: '',
      stageIno: null,
      actorKind: 'user',
      actorId: params.userId,
      operationType: params.payload.kind,
      operationSummary: params.operationSummary,
      operationPayloadJson: payloadJson,
      batchId: null,
      batchSeq: null,
      stagingIsolationMode: stagingIsolation,
      idempotencyScopeKey: null,
      idempotencyKey: null,
      requestFingerprint: null,
      diffPatch: null,
      state: 'prepared',
      auditNote: null,
      syncEventSeq: null,
      createdAt: now,
      updatedAt: now,
    };

    let journalInserted = false;
    try {
      await this.commitFaultHook?.('before_T1', faultCtx);
      // T1: Persist delete intent + target identity snapshot in artifact_commit_journal BEFORE any filesystem unlink
      this.db.db
        .prepare(
          `INSERT INTO artifact_commit_journal (
             commit_id, artifact_id, user_id, chat_id, project_id, scope_kind, rel_path,
             is_create, target_revision, parent_revision, expected_prev_sha256, expected_prev_ino,
             new_sha256, new_dependency_manifest_hash, new_deps_json, new_size_bytes,
             prev_blob_sha256, new_blob_sha256, private_stage_path, stage_ino,
             actor_kind, actor_id, operation_type, operation_summary, operation_payload_json,
             batch_id, batch_seq, staging_isolation_mode, idempotency_scope_key, idempotency_key,
             request_fingerprint, diff_patch, state, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, NULL, ?, ?, '', NULL, '[]', 0, NULL, '', '', NULL,
                     'user', ?, ?, ?, ?, NULL, NULL, ?, NULL, NULL, NULL, NULL, 'prepared', ?, ?)`
        )
        .run(
          commitId,
          params.artifactId,
          params.userId,
          params.chatId,
          params.projectId,
          params.scopeKind,
          params.relPath,
          expectedPrevSha256,
          expectedPrevIno,
          params.userId,
          params.payload.kind,
          params.operationSummary,
          payloadJson,
          stagingIsolation,
          now,
          now
        );
      journalInserted = true;
      await this.commitFaultHook?.('after_T1', faultCtx);

      await this.commitFaultHook?.('before_T3', faultCtx);
      await params.assertAuthorized?.();
      // T3: Transition to 'replacing' immediately before FS deletion
      this.db.db
        .prepare("UPDATE artifact_commit_journal SET state = 'replacing', updated_at = ? WHERE commit_id = ?")
        .run(Date.now(), commitId);
      journalObj.state = 'replacing';
      await this.commitFaultHook?.('after_T3', faultCtx);

      await this.commitFaultHook?.('before_T4', faultCtx);
      // T4: Strict O_NOFOLLOW filesystem unlink / subtree removal (tolerate ONLY ENOENT)
      this.performDeleteFsCleanup(journalObj);
      await this.commitFaultHook?.('after_T4', faultCtx);

      await this.commitFaultHook?.('before_T5', faultCtx);
      // T5: Persist state = 'file_replaced' confirming FS removal succeeded
      this.db.db
        .prepare("UPDATE artifact_commit_journal SET state = 'file_replaced', updated_at = ? WHERE commit_id = ?")
        .run(Date.now(), commitId);
      journalObj.state = 'file_replaced';
      await this.commitFaultHook?.('after_T5', faultCtx);

      await this.commitFaultHook?.('before_T6', faultCtx);
      // T6: Single BEGIN IMMEDIATE transaction committing DB deletion + dep queue + durable outbox events
      let envelopes: SyncEventEnvelope[] = [];
      this.db.db.exec('BEGIN IMMEDIATE;');
      try {
        const res = this.finalizeDeleteStageT6InTx(journalObj);
        envelopes = res.envelopes;
        this.db.db.exec('COMMIT;');
      } catch (err) {
        this.db.db.exec('ROLLBACK;');
        throw err;
      }
      await this.commitFaultHook?.('after_T6', faultCtx);

      await this.commitFaultHook?.('before_T7', faultCtx);
      // T7: Broadcast persisted outbox events and remove completed journal row
      for (const env of envelopes) {
        this.hub.broadcastPersistedEvent(env);
      }
      this.db.db.prepare('DELETE FROM artifact_commit_journal WHERE commit_id = ?').run(commitId);
      await this.commitFaultHook?.('after_T7', faultCtx);

      return { envelopes };
    } catch (err) {
      // If a real non-fault-injected FS error (e.g. EACCES / PathContainmentError) failed BEFORE target removal,
      // abort the journal cleanly so DB and FS remain consistent and startup recovery does not delete untouched data.
      if (journalInserted && !this.commitFaultHook) {
        const row = this.db.db
          .prepare('SELECT state FROM artifact_commit_journal WHERE commit_id = ?')
          .get(commitId) as { state: string } | undefined;
        if (
          row &&
          (row.state === 'prepared' ||
            (row.state === 'replacing' && this.inspectDeleteTarget(journalObj).status === 'intact'))
        ) {
          this.db.db
            .prepare("UPDATE artifact_commit_journal SET state = 'aborted', audit_note = ?, updated_at = ? WHERE commit_id = ?")
            .run(`delete_fs_error:${err instanceof Error ? err.message.slice(0, 120) : 'error'}`, Date.now(), commitId);
        }
      }
      throw err;
    }
  }

  private parseRenameJournalPayload(journal: ArtifactCommitJournalRow): {
    kind: 'rename_project_file';
    fileId: string;
    storageDir: string;
    oldRelPath: string;
    newRelPath: string;
    newFilename: string;
    newMimeType: string;
    newPreviewKind: ArtifactRecord['previewKind'];
    oldIno: string;
    sha256: string;
    sizeBytes: number;
    blobSha256: string;
    dependencyManifestHash: string | null;
    dependencies: ArtifactDependencyEntry[];
  } | null {
    if (!journal.operationPayloadJson) return null;
    try {
      const parsed = JSON.parse(journal.operationPayloadJson) as Record<string, unknown>;
      if (parsed.kind !== 'rename_project_file') return null;
      return parsed as ReturnType<ArtifactService['parseRenameJournalPayload']>;
    } catch {
      return null;
    }
  }

  private inspectRenameTarget(journal: ArtifactCommitJournalRow): {
    status: 'not_started' | 'linked_both' | 'renamed' | 'indeterminate';
    detail: string;
  } {
    const payload = this.parseRenameJournalPayload(journal);
    if (!payload) return { status: 'indeterminate', detail: 'missing_rename_payload' };

    const inspectOne = (relPath: string): { exists: boolean; ino: string | null; sha256: string | null; tampered: boolean } => {
      try {
        const { fd, stat } = openContainedRegularFileNoFollow(payload.storageDir, relPath);
        try {
          const hashed = sha256Fd(fd);
          return { exists: true, ino: stat.ino.toString(), sha256: hashed.sha256, tampered: false };
        } finally {
          fs.closeSync(fd);
        }
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code === 'ENOENT') return { exists: false, ino: null, sha256: null, tampered: false };
        return { exists: true, ino: null, sha256: null, tampered: true };
      }
    };

    const oldState = inspectOne(payload.oldRelPath);
    const newState = inspectOne(payload.newRelPath);
    if (oldState.tampered || newState.tampered) {
      return { status: 'indeterminate', detail: 'unreadable_or_symlink' };
    }
    const oldMatches = oldState.exists && oldState.ino === payload.oldIno && oldState.sha256 === payload.sha256;
    const newMatches = newState.exists && newState.ino === payload.oldIno && newState.sha256 === payload.sha256;
    if (oldMatches && !newState.exists) {
      return { status: 'not_started', detail: 'old_intact_new_absent' };
    }
    if (oldMatches && newMatches) {
      return { status: 'linked_both', detail: 'new_linked_old_still_present' };
    }
    if (!oldState.exists && newMatches) {
      return { status: 'renamed', detail: 'new_present_old_absent' };
    }
    return { status: 'indeterminate', detail: 'unexpected_old_or_new_state' };
  }

  private completeRenameUnlinkOld(journal: ArtifactCommitJournalRow): { ok: true } | { ok: false; reason: string } {
    const payload = this.parseRenameJournalPayload(journal);
    if (!payload) return { ok: false, reason: 'missing_rename_payload' };
    try {
      const { fd, stat } = openContainedRegularFileNoFollow(payload.storageDir, payload.oldRelPath);
      try {
        if (stat.ino.toString() !== payload.oldIno) {
          return { ok: false, reason: 'old_ino_mismatch' };
        }
      } finally {
        fs.closeSync(fd);
      }
      unlinkContainedRegularFileNoFollow(payload.storageDir, payload.oldRelPath);
      return { ok: true };
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return { ok: true };
      return { ok: false, reason: err instanceof Error ? err.message : 'unlink_failed' };
    }
  }

  private finalizeRenameStageT6InTx(journal: ArtifactCommitJournalRow): {
    artifact: ArtifactRecord;
    envelopes: SyncEventEnvelope[];
  } {
    const payload = this.parseRenameJournalPayload(journal);
    if (!payload || !journal.projectId) {
      throw new ArtifactError('INTERNAL_ERROR', 'リネームジャーナル情報が不正です。', 500);
    }
    const now = Date.now();
    const current = this.db.getArtifact(journal.userId, journal.artifactId);
    if (!current) {
      throw new ArtifactError('NOT_FOUND', 'リネーム対象の成果物が見つかりません。', 404);
    }

    const nextRev = journal.targetRevision;
    this.db.db
      .prepare(
        `UPDATE artifacts
         SET rel_path = ?, filename = ?, mime_type = ?, preview_kind = ?,
             revision = ?, dependency_manifest_hash = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`
      )
      .run(
        payload.newRelPath,
        payload.newFilename,
        payload.newMimeType,
        payload.newPreviewKind,
        nextRev,
        payload.dependencyManifestHash,
        now,
        current.id,
        journal.userId
      );

    this.db.db
      .prepare(
        `INSERT OR IGNORE INTO artifact_revisions (
           id, artifact_id, user_id, chat_id, project_id, revision, parent_revision,
           sha256, dependency_manifest_hash, size_bytes, blob_sha256, blob_available,
           actor_kind, actor_id, operation_type, operation_summary, diff_patch, created_at
         ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 'rename', ?, NULL, ?)`
      )
      .run(
        crypto.randomUUID(),
        current.id,
        journal.userId,
        journal.projectId,
        nextRev,
        journal.parentRevision,
        payload.sha256,
        payload.dependencyManifestHash,
        payload.sizeBytes,
        payload.blobSha256,
        journal.actorKind,
        journal.actorId,
        journal.operationSummary ?? `Renamed ${payload.oldRelPath} to ${payload.newRelPath}`,
        now
      );

    for (const dep of payload.dependencies) {
      this.db.db
        .prepare(
          `INSERT OR REPLACE INTO artifact_revision_deps (
             artifact_id, revision, user_id, scope_kind, chat_id, project_id,
             rel_path, status, sha256, blob_sha256, size_bytes, mime_type
           ) VALUES (?, ?, ?, 'project', NULL, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          current.id,
          nextRev,
          journal.userId,
          journal.projectId,
          dep.relPath,
          dep.status,
          dep.sha256,
          dep.blobSha256,
          dep.sizeBytes,
          dep.mimeType
        );
    }

    this.db.db
      .prepare(
        `UPDATE project_files
         SET rel_path = ?, filename = ?, mime_type = ?, size_bytes = ?, sha256 = ?
         WHERE id = ? AND user_id = ?`
      )
      .run(
        payload.newRelPath,
        payload.newFilename,
        payload.newMimeType,
        payload.sizeBytes,
        payload.sha256,
        payload.fileId,
        journal.userId
      );

    this.db.db
      .prepare('UPDATE projects SET context_version = context_version + 1, updated_at = ? WHERE id = ? AND user_id = ?')
      .run(now, journal.projectId, journal.userId);

    // Enqueue dependency propagation for BOTH old path (missing propagation) and new path (resolved propagation)
    for (const changedPath of [payload.oldRelPath, payload.newRelPath]) {
      this.db.db
        .prepare(
          `INSERT INTO artifact_dep_propagation_queue (
             id, user_id, scope_kind, chat_id, project_id, changed_rel_path,
             source_artifact_id, source_revision, batch_id, exclude_artifact_ids_json, state, created_at, updated_at
           ) VALUES (?, ?, 'project', NULL, ?, ?, ?, ?, NULL, ?, 'pending', ?, ?)`
        )
        .run(
          crypto.randomUUID(),
          journal.userId,
          journal.projectId,
          changedPath,
          current.id,
          nextRev,
          JSON.stringify([current.id]),
          now,
          now
        );
    }

    const updatedArt = this.db.getArtifact(journal.userId, current.id)!;
    const latestProj = this.db.getProject(journal.userId, journal.projectId)!;
    const updatedFiles = this.db.listProjectFiles(journal.userId, journal.projectId);
    const updatedPf = updatedFiles.find((f) => f.id === payload.fileId)!;
    const fullProject = { ...latestProj, files: updatedFiles };

    const envelopes: SyncEventEnvelope[] = [];
    envelopes.push(
      this.db.insertSyncEventInTx({
        userId: journal.userId,
        eventId: crypto.randomUUID(),
        type: 'project.updated',
        projectId: journal.projectId,
        payload: { project: fullProject },
        createdAt: now,
      })
    );
    envelopes.push(
      this.db.insertSyncEventInTx({
        userId: journal.userId,
        eventId: crypto.randomUUID(),
        type: 'artifact.updated',
        projectId: journal.projectId,
        payload: { artifact: updatedArt },
        createdAt: now,
      })
    );

    if (journal.idempotencyKey && journal.idempotencyScopeKey) {
      this.db.db
        .prepare(
          `UPDATE artifact_idempotency
           SET status = 'completed',
               artifact_id = ?,
               committed_revision = ?,
               response_json = ?,
               updated_at = ?
           WHERE user_id = ? AND scope_key = ? AND idempotency_key = ?`
        )
        .run(
          updatedArt.id,
          updatedArt.revision,
          JSON.stringify({ artifact: updatedArt, file: updatedPf, project: fullProject }),
          now,
          journal.userId,
          journal.idempotencyScopeKey,
          journal.idempotencyKey
        );
    }

    const syncEventSeq = envelopes[0]?.seq ?? null;
    this.db.db
      .prepare(
        `UPDATE artifact_commit_journal
         SET state = 'db_committed',
             sync_event_seq = ?,
             audit_note = ?,
             updated_at = ?
         WHERE commit_id = ?`
      )
      .run(
        syncEventSeq,
        JSON.stringify({ syncEvents: envelopes.map((e) => ({ seq: e.seq, eventId: e.eventId })) }),
        now,
        journal.commitId
      );

    return { artifact: updatedArt, envelopes };
  }

  async renameProjectFile(params: {
    userId: string;
    projectId: string;
    fileId: string;
    newRelPath?: string;
    newFilename?: string;
    expectedRevision?: number;
    idempotencyKey?: string;
    actorKind?: ActorKind;
    actorId?: string | null;
    assertAuthorized?: () => void | Promise<void>;
  }): Promise<{
    artifact: ArtifactRecord;
    file: ProjectFileRecord;
    project: NonNullable<ReturnType<AppDatabase['getProject']>> & { files: ProjectFileRecord[] };
  }> {
    const actorKind = params.actorKind ?? 'user';
    const actorId = params.actorId ?? params.userId;
    if (actorKind === 'ai') {
      throw new ArtifactError('FORBIDDEN', 'AI/内蔵MCPからプロジェクト原本をリネームすることは禁止されています。', 403);
    }
    await params.assertAuthorized?.();

    const initialProj = this.db.getProject(params.userId, params.projectId);
    if (!initialProj) {
      throw new ArtifactError('NOT_FOUND', 'プロジェクトが見つかりません。', 404);
    }
    const initialPf = this.db.getProjectFileById(params.userId, params.projectId, params.fileId);
    if (!initialPf) {
      throw new ArtifactError('NOT_FOUND', 'ファイルが見つかりません。', 404);
    }
    const artifactId =
      initialPf.artifactId ??
      this.db.findProjectArtifactByRelPath(params.userId, params.projectId, initialPf.relPath)?.id;
    if (!artifactId) {
      throw new ArtifactError('NOT_FOUND', 'プロジェクト原本の成果物が見つかりません。', 404);
    }

    let targetRelPath: string;
    if (params.newRelPath !== undefined) {
      const raw = params.newRelPath.trim();
      if (!raw || raw.startsWith('/') || raw.includes('\0') || raw.includes('\\')) {
        throw new ArtifactError('INVALID_PATH', 'リネーム先パスが不正です。', 400);
      }
      const segments = raw.split('/').filter((s) => s.length > 0);
      if (segments.length === 0 || segments.some((s) => s === '.' || s === '..')) {
        throw new ArtifactError('INVALID_PATH', 'リネーム先パスが不正です。', 400);
      }
      targetRelPath = normalizeRelPath(segments.join('/'));
    } else if (params.newFilename !== undefined) {
      const safeName = sanitizeFileName(params.newFilename.trim());
      if (!safeName || safeName === '.' || safeName === '..') {
        throw new ArtifactError('INVALID_PATH', 'リネーム先ファイル名が不正です。', 400);
      }
      const parentDir = path.posix.dirname(initialPf.relPath);
      targetRelPath = parentDir && parentDir !== '.'
        ? normalizeRelPath(`${parentDir}/${safeName}`)
        : normalizeRelPath(safeName);
    } else {
      throw new ArtifactError('INVALID_INPUT', 'newRelPath または newFilename の指定が必要です。', 400);
    }
    const targetFilename = path.posix.basename(targetRelPath);

    const scopeKey = `artifact:${artifactId}`;
    const reverifyAuth = async () => {
      await params.assertAuthorized?.();
      const proj = this.db.getProject(params.userId, params.projectId);
      if (!proj) throw new ArtifactError('NOT_FOUND', 'プロジェクトが見つからないか権限がありません。', 404);
      const art = this.db.getArtifact(params.userId, artifactId);
      if (!art || art.scopeKind !== 'project' || art.projectId !== params.projectId) {
        throw new ArtifactError('NOT_FOUND', '対象の成果物が見つからないか権限がありません。', 404);
      }
    };

    const fingerprint = computeRequestFingerprint({
      actorKind,
      actorId,
      operationType: 'rename_project_file',
      target: { projectId: params.projectId, fileId: params.fileId, artifactId, targetRelPath },
      operations: null,
      baseRevision: params.expectedRevision ?? null,
    });

    const outcome = await this.idempotency.execute<{
      artifact: ArtifactRecord;
      file: ProjectFileRecord;
      project: NonNullable<ReturnType<AppDatabase['getProject']>> & { files: ProjectFileRecord[] };
    }>({
      userId: params.userId,
      scopeKey,
      idempotencyKey: params.idempotencyKey,
      actorKind,
      actorId,
      fingerprint,
      reverifyAuth,
      run: async () => {
        const oldPathLockKey = `path:${params.userId}:project:${params.projectId}:${initialPf.relPath}`;
        const newPathLockKey = `path:${params.userId}:project:${params.projectId}:${targetRelPath}`;
        const lockKeys = Array.from(new Set([`artifact:${artifactId}`, oldPathLockKey, newPathLockKey]));

        return this.lockManager.withLocks(lockKeys, async () => {
          await reverifyAuth();
          const liveProj = this.db.getProject(params.userId, params.projectId)!;
          const livePf = this.db.getProjectFileById(params.userId, params.projectId, params.fileId);
          let liveArt = this.db.getArtifact(params.userId, artifactId);
          if (!livePf || !liveArt || liveArt.deletedOnDisk || liveArt.lifecycleState === 'deleted') {
            throw artifactConflictError('リネーム対象のプロジェクト原本が削除されています。', {
              artifactId,
              fileId: params.fileId,
            });
          }

          if (liveArt.relPath === targetRelPath) {
            if (params.expectedRevision !== undefined && liveArt.revision !== params.expectedRevision) {
              throw artifactConflictError(
                `成果物の版が競合しています（期待: ${params.expectedRevision}, 現在: ${liveArt.revision}）。`,
                { artifactId: liveArt.id, expectedRevision: params.expectedRevision, currentRevision: liveArt.revision }
              );
            }
            const full = { ...liveProj, files: this.db.listProjectFiles(params.userId, params.projectId) };
            return {
              result: { artifact: liveArt, file: livePf, project: full },
              alreadyCommittedInTx: false,
              artifactId: liveArt.id,
              committedRevision: liveArt.revision,
              noOp: true,
            };
          }

          // Ensure target path is not already occupied in DB
          const targetExistingArt = this.db.findProjectArtifactByRelPath(params.userId, params.projectId, targetRelPath);
          if (targetExistingArt && targetExistingArt.id !== liveArt.id) {
            throw artifactConflictError('リネーム先パスにすでにファイルが存在します。', {
              relPath: targetRelPath,
              existingArtifactId: targetExistingArt.id,
            });
          }

          // Read current disk file with O_NOFOLLOW + stability check
          let prevRead: ReturnType<typeof readContainedRegularFileNoFollowStable>;
          try {
            prevRead = readContainedRegularFileNoFollowStable(liveProj.storageDir, liveArt.relPath);
          } catch (err) {
            if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
              throw artifactConflictError('リネーム対象のファイル実体が見つかりません。', {
                artifactId: liveArt.id,
                relPath: liveArt.relPath,
              });
            }
            throw err;
          }

          // If externally modified before rename, ingest external_sync first
          if (prevRead.sha256 !== liveArt.sha256) {
            this.recordExternalSyncOnRecovery({
              userId: params.userId,
              artifactId: liveArt.id,
              rootDir: liveProj.storageDir,
              relPath: liveArt.relPath,
            });
            liveArt = this.db.getArtifact(params.userId, liveArt.id)!;
          }

          if (params.expectedRevision !== undefined && liveArt.revision !== params.expectedRevision) {
            throw artifactConflictError(
              `成果物の版が競合しています（期待: ${params.expectedRevision}, 現在: ${liveArt.revision}）。`,
              { artifactId: liveArt.id, expectedRevision: params.expectedRevision, currentRevision: liveArt.revision }
            );
          }

          const detected = detectMimeAndPreviewKind(targetFilename, null);
          const mainLease = this.blobManager.putBlobWithLease(params.userId, prevRead.buffer);
          const leases: BlobLease[] = [mainLease];
          const commitId = crypto.randomUUID();
          const now = Date.now();
          let envelopes: SyncEventEnvelope[] = [];
          let updatedArt: ArtifactRecord;

          try {
            const depScan = scanArtifactDependencies({
              rootDir: liveProj.storageDir,
              relPath: targetRelPath,
              previewKind: detected.previewKind,
              contentBuffer: prevRead.buffer,
            });
            for (const depBuf of depScan.depBuffers.values()) {
              leases.push(this.blobManager.putBlobWithLease(params.userId, depBuf));
            }

            const oldIno = prevRead.fingerprint.ino.toString();
            const payload = {
              kind: 'rename_project_file' as const,
              fileId: livePf.id,
              storageDir: liveProj.storageDir,
              oldRelPath: liveArt.relPath,
              newRelPath: targetRelPath,
              newFilename: targetFilename,
              newMimeType: detected.mimeType,
              newPreviewKind: detected.previewKind,
              oldIno,
              sha256: prevRead.sha256,
              sizeBytes: prevRead.sizeBytes,
              blobSha256: mainLease.sha256,
              dependencyManifestHash: depScan.manifestHash,
              dependencies: depScan.deps,
            };

            const nextRev = liveArt.revision + 1;
            const summary = `Renamed ${liveArt.relPath} to ${targetRelPath}`;

            // T1: Insert prepared journal
            this.db.db.exec('BEGIN IMMEDIATE;');
            try {
              this.db.db
                .prepare(
                  `INSERT INTO artifact_commit_journal (
                     commit_id, user_id, scope_kind, chat_id, project_id, artifact_id, rel_path,
                     is_create, parent_revision, target_revision, expected_prev_sha256, expected_prev_ino, new_sha256,
                     new_size_bytes, new_blob_sha256, new_dependency_manifest_hash, new_deps_json,
                     private_stage_path, stage_ino, staging_isolation_mode, state,
                     actor_kind, actor_id, operation_type, operation_summary, operation_payload_json,
                     idempotency_scope_key, idempotency_key, request_fingerprint, created_at, updated_at
                   ) VALUES (?, ?, 'project', NULL, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 'prepared', ?, ?, 'rename_project_file', ?, ?, ?, ?, ?, ?, ?)`
                )
                .run(
                  commitId,
                  params.userId,
                  params.projectId,
                  liveArt.id,
                  targetRelPath,
                  liveArt.revision,
                  nextRev,
                  prevRead.sha256,
                  oldIno,
                  prevRead.sha256,
                  prevRead.sizeBytes,
                  mainLease.sha256,
                  depScan.manifestHash,
                  JSON.stringify(depScan.deps),
                  '',
                  this.getStagingIsolation(),
                  actorKind,
                  actorId,
                  summary,
                  JSON.stringify(payload),
                  params.idempotencyKey ? scopeKey : null,
                  params.idempotencyKey ?? null,
                  fingerprint,
                  now,
                  now
                );
              if (params.idempotencyKey) {
                this.db.db
                  .prepare(
                    `UPDATE artifact_idempotency
                     SET commit_id = ?, updated_at = ?
                     WHERE user_id = ? AND scope_key = ? AND idempotency_key = ?`
                  )
                  .run(commitId, now, params.userId, scopeKey, params.idempotencyKey);
              }
              this.db.db.exec('COMMIT;');
            } catch (err) {
              this.db.db.exec('ROLLBACK;');
              throw err;
            }

            // T3: Re-verify live auth + source fingerprint before mutating filesystem
            await reverifyAuth();
            const latestDisk = readContainedRegularFileNoFollowStable(liveProj.storageDir, liveArt.relPath);
            if (
              !fingerprintsMatch(latestDisk.fingerprint, prevRead.fingerprint) ||
              latestDisk.sha256 !== prevRead.sha256
            ) {
              throw new ExternalConcurrentWriteError('リネーム直前にファイルの外部変更を検出しました。');
            }

            this.db.db
              .prepare("UPDATE artifact_commit_journal SET state = 'replacing', updated_at = ? WHERE commit_id = ?")
              .run(Date.now(), commitId);

            // T4: Atomic no-overwrite link(old, new) + fsync(newDir) + unlink(old) + fsync(oldDir)
            const oldSegs = liveArt.relPath.split('/');
            const oldLeaf = oldSegs.pop()!;
            const oldParentRel = oldSegs.join('/');
            const newSegs = targetRelPath.split('/');
            const newLeaf = newSegs.pop()!;
            const newParentRel = newSegs.join('/');

            const oldDir = ensureContainedDirectoryNoFollow(liveProj.storageDir, oldParentRel, { createMissing: false });
            let newDir: ReturnType<typeof ensureContainedDirectoryNoFollow> | null = null;
            try {
              newDir = ensureContainedDirectoryNoFollow(liveProj.storageDir, newParentRel, { createMissing: true });
              const checker = this.sameFsCheckOverride ?? checkSameFilesystem;
              if (!checker(oldDir.absDirPath, newDir.absDirPath)) {
                this.inImmediateTransaction(() => {
                  this.db.db.prepare("UPDATE artifact_commit_journal SET state = 'aborted', audit_note = 'cross_fs_rename_refused', updated_at = ? WHERE commit_id = ?").run(Date.now(), commitId);
                  this.db.db.prepare('DELETE FROM artifact_idempotency WHERE user_id = ? AND commit_id = ?').run(params.userId, commitId);
                });
                throw new ArtifactError(
                  'UNSUPPORTED_CROSS_FS_STORAGE',
                  'リネーム元とリネーム先が異なるファイルシステム上にあるため、安全な原子的リネームを実行できません。同一ファイルシステムに配置してください。',
                  503
                );
              }
              const oldProcPath = `/proc/self/fd/${oldDir.dirFd}/${oldLeaf}`;
              const newProcPath = `/proc/self/fd/${newDir.dirFd}/${newLeaf}`;
              try {
                fs.linkSync(oldProcPath, newProcPath);
              } catch (err) {
                const code = (err as NodeJS.ErrnoException)?.code;
                if (code === 'EEXIST') {
                  throw artifactConflictError('リネーム先パスにすでにファイルが存在します。', {
                    relPath: targetRelPath,
                  });
                }
                if (code === 'EXDEV') {
                  this.inImmediateTransaction(() => {
                    this.db.db.prepare("UPDATE artifact_commit_journal SET state = 'aborted', audit_note = 'cross_fs_rename_refused', updated_at = ? WHERE commit_id = ?").run(Date.now(), commitId);
                    this.db.db.prepare('DELETE FROM artifact_idempotency WHERE user_id = ? AND commit_id = ?').run(params.userId, commitId);
                  });
                  throw new ArtifactError(
                    'UNSUPPORTED_CROSS_FS_STORAGE',
                    'リネーム元とリネーム先が異なるファイルシステム上にあるため、安全な原子的リネームを実行できません。同一ファイルシステムに配置してください。',
                    503
                  );
                }
                throw err;
              }
              fs.fsyncSync(newDir.dirFd);
              fs.unlinkSync(oldProcPath);
              fs.fsyncSync(oldDir.dirFd);
            } finally {
              if (newDir) fs.closeSync(newDir.dirFd);
              fs.closeSync(oldDir.dirFd);
            }

            // T5: Mark file_replaced
            this.db.db
              .prepare("UPDATE artifact_commit_journal SET state = 'file_replaced', updated_at = ? WHERE commit_id = ?")
              .run(Date.now(), commitId);

            // T6: Transactional DB commit
            const journalRow = this.db.db
              .prepare('SELECT * FROM artifact_commit_journal WHERE commit_id = ?')
              .get(commitId) as Record<string, unknown>;
            const mappedJournal: ArtifactCommitJournalRow = {
              commitId: String(journalRow.commit_id),
              userId: String(journalRow.user_id),
              scopeKind: journalRow.scope_kind as ArtifactScopeKind,
              chatId: journalRow.chat_id ? String(journalRow.chat_id) : null,
              projectId: journalRow.project_id ? String(journalRow.project_id) : null,
              artifactId: String(journalRow.artifact_id),
              relPath: String(journalRow.rel_path),
              isCreate: false,
              parentRevision: Number(journalRow.parent_revision),
              targetRevision: Number(journalRow.target_revision),
              expectedPrevSha256: journalRow.expected_prev_sha256 ? String(journalRow.expected_prev_sha256) : null,
              expectedPrevIno: oldIno,
              newSha256: String(journalRow.new_sha256),
              newSizeBytes: Number(journalRow.new_size_bytes),
              newBlobSha256: String(journalRow.new_blob_sha256),
              prevBlobSha256: null,
              newDependencyManifestHash: journalRow.new_dependency_manifest_hash ? String(journalRow.new_dependency_manifest_hash) : null,
              newDeps: depScan.deps,
              diffPatch: null,
              privateStagePath: '',
              stageIno: null,
              stagingIsolationMode: this.getStagingIsolation(),
              state: 'file_replaced',
              actorKind,
              actorId,
              operationType: 'rename_project_file',
              operationSummary: summary,
              operationPayloadJson: JSON.stringify(payload),
              batchId: null,
              batchSeq: null,
              idempotencyScopeKey: params.idempotencyKey ? scopeKey : null,
              idempotencyKey: params.idempotencyKey ?? null,
              requestFingerprint: fingerprint,
              syncEventSeq: null,
              auditNote: null,
              createdAt: now,
              updatedAt: Date.now(),
            };

            this.db.db.exec('BEGIN IMMEDIATE;');
            try {
              const finalized = this.finalizeRenameStageT6InTx(mappedJournal);
              updatedArt = finalized.artifact;
              envelopes = finalized.envelopes;
              this.db.db.exec('COMMIT;');
            } catch (err) {
              this.db.db.exec('ROLLBACK;');
              throw err;
            }

            for (const env of envelopes) {
              this.hub.broadcastPersistedEvent(env);
            }
            this.db.db.prepare('DELETE FROM artifact_commit_journal WHERE commit_id = ?').run(commitId);
            this.notifyUpdateListeners(updatedArt);

            const latestProj = this.db.getProject(params.userId, params.projectId)!;
            const latestFiles = this.db.listProjectFiles(params.userId, params.projectId);
            const latestPf = latestFiles.find((f) => f.id === livePf.id)!;
            return {
              result: {
                artifact: updatedArt,
                file: latestPf,
                project: { ...latestProj, files: latestFiles },
              },
              alreadyCommittedInTx: true,
              artifactId: updatedArt.id,
              committedRevision: updatedArt.revision,
              noOp: false,
            };
          } catch (err) {
            // Abort journal if still in prepared/replacing and file wasn't renamed
            const jState = this.db.db
              .prepare('SELECT state FROM artifact_commit_journal WHERE commit_id = ?')
              .get(commitId) as { state?: string } | undefined;
            if (jState && (jState.state === 'prepared' || jState.state === 'replacing')) {
              this.db.db
                .prepare("UPDATE artifact_commit_journal SET state = 'aborted', audit_note = ?, updated_at = ? WHERE commit_id = ?")
                .run(err instanceof Error ? err.message : 'rename_aborted', Date.now(), commitId);
              if (params.idempotencyKey) {
                this.db.db
                  .prepare('DELETE FROM artifact_idempotency WHERE commit_id = ? AND user_id = ?')
                  .run(commitId, params.userId);
              }
            }
            throw err;
          } finally {
            for (const l of leases) l.release();
          }
        });
      },
    });

    await this.drainDepPropagationQueue();
    return outcome;
  }

  async deleteProjectFile(params: {
    userId: string;
    projectId: string;
    fileId: string;
    assertAuthorized?: () => void | Promise<void>;
  }): Promise<{ deleted: ProjectFileRecord; project: ReturnType<AppDatabase['getProject']> & { files: ProjectFileRecord[] } }> {
    await params.assertAuthorized?.();
    const project = this.db.getProject(params.userId, params.projectId);
    if (!project) {
      throw new ArtifactError('NOT_FOUND', 'プロジェクトが見つかりません。', 404);
    }
    const existingPf = this.db.getProjectFileById(params.userId, params.projectId, params.fileId);
    if (!existingPf) {
      throw new ArtifactError('NOT_FOUND', 'ファイルが見つかりません。', 404);
    }

    const pathLockKey = `path:${params.userId}:project:${params.projectId}:${existingPf.relPath}`;
    const lockKeys = existingPf.artifactId ? [`artifact:${existingPf.artifactId}`, pathLockKey] : [pathLockKey];

    await this.lockManager.withLocks(lockKeys, async () => {
      await params.assertAuthorized?.();
      const liveProj = this.db.getProject(params.userId, params.projectId);
      const livePf = this.db.getProjectFileById(params.userId, params.projectId, params.fileId);
      if (!liveProj || !livePf) {
        throw new ArtifactError('NOT_FOUND', 'ファイルが見つかりません。', 404);
      }

      const targetIdentity = this.captureFileTargetIdentityNoFollow(liveProj.storageDir, livePf.relPath);
      await this.executeJournaledDelete({
        userId: params.userId,
        scopeKind: 'project',
        chatId: null,
        projectId: params.projectId,
        artifactId: livePf.artifactId ?? livePf.id,
        relPath: livePf.relPath,
        operationSummary: `Delete project file ${livePf.relPath}`,
        payload: {
          kind: 'delete_project_file',
          fileId: livePf.id,
          storageDir: liveProj.storageDir,
          relPath: livePf.relPath,
          artifactId: livePf.artifactId ?? null,
          targetIdentity,
        },
      });
    });

    await this.drainDepPropagationQueue();

    const latest = this.db.getProject(params.userId, params.projectId)!;
    return {
      deleted: existingPf,
      project: { ...latest, files: this.db.listProjectFiles(params.userId, params.projectId) },
    };
  }

  /**
   * Unified gateway for deleting an entire project, its project artifacts, storage subtree, and durable notifications (`ARCH-01`, `ARCH-03`, `SEC-02`).
   */
  async deleteProject(params: {
    userId: string;
    projectId: string;
    assertAuthorized?: () => void | Promise<void>;
  }): Promise<{ affectedChatIds: string[] }> {
    await params.assertAuthorized?.();
    const existing = this.db.getProject(params.userId, params.projectId);
    if (!existing) {
      throw new ArtifactError('NOT_FOUND', 'プロジェクトが見つかりません。', 404);
    }

    const projectArtifacts = this.db.listArtifactsForProject(params.userId, params.projectId);
    const projectFiles = this.db.listProjectFiles(params.userId, params.projectId);
    const lockKeys = [
      `project:${params.projectId}`,
      ...projectArtifacts.map((a) => `artifact:${a.id}`),
      ...projectFiles.map((f) => `path:${params.userId}:project:${params.projectId}:${f.relPath}`),
    ];

    let affectedChatIds: string[] = [];

    await this.lockManager.withLocks(lockKeys, async () => {
      await params.assertAuthorized?.();
      const liveProj = this.db.getProject(params.userId, params.projectId);
      if (!liveProj) {
        throw new ArtifactError('NOT_FOUND', 'プロジェクトが見つかりません。', 404);
      }
      affectedChatIds = this.db.listChatIdsForProject(params.userId, params.projectId);
      const liveArtifacts = this.db.listArtifactsForProject(params.userId, params.projectId);
      const liveFiles = this.db.listProjectFiles(params.userId, params.projectId);

      const projDir = path.dirname(liveProj.storageDir);
      const relProjSubtree = path.relative(this.config.projectsRoot, projDir);
      const safeSubtreeRel =
        relProjSubtree && !relProjSubtree.startsWith('..') && !path.isAbsolute(relProjSubtree)
          ? relProjSubtree
          : null;

      const subtreeSnapshot = this.captureSubtreeSnapshotNoFollow(this.config.projectsRoot, safeSubtreeRel);
      await this.executeJournaledDelete({
        userId: params.userId,
        scopeKind: 'project',
        chatId: null,
        projectId: params.projectId,
        artifactId: `project:${params.projectId}`,
        relPath: safeSubtreeRel ?? params.projectId,
        operationSummary: `Delete project ${params.projectId}`,
        assertAuthorized: params.assertAuthorized,
        payload: {
          kind: 'delete_project',
          projectId: params.projectId,
          storageDir: liveProj.storageDir,
          projectSubtreeRel: safeSubtreeRel,
          fileRelPaths: liveFiles.map((f) => f.relPath),
          artifacts: liveArtifacts.map((a) => ({ id: a.id, relPath: a.relPath })),
          subtreeSnapshot,
        },
      });
    });

    return { affectedChatIds };
  }

  /**
   * Unified gateway for deleting a chat, its artifacts, workspace subtree, and durable notifications (`ARCH-01`, `SEC-02`).
   */
  async deleteChat(params: {
    userId: string;
    chatId: string;
    assertAuthorized?: () => void | Promise<void>;
  }): Promise<void> {
    await params.assertAuthorized?.();
    const existing = this.db.getChat(params.userId, params.chatId);
    if (!existing) {
      throw new ArtifactError('NOT_FOUND', 'チャットが見つかりません。', 404);
    }

    const chatArtifacts = this.db.listArtifactsForChat(params.userId, params.chatId);
    const lockKeys = [
      `chat:${params.chatId}`,
      ...chatArtifacts.map((a) => `artifact:${a.id}`),
    ];

    await this.lockManager.withLocks(lockKeys, async () => {
      await params.assertAuthorized?.();
      const liveChat = this.db.getChat(params.userId, params.chatId);
      if (!liveChat) {
        throw new ArtifactError('NOT_FOUND', 'チャットが見つかりません。', 404);
      }
      const liveArtifacts = this.db.listArtifactsForChat(params.userId, params.chatId);
      const relChatSubtree = path.relative(this.config.workspacesRoot, liveChat.workspaceDir);
      const safeSubtreeRel =
        relChatSubtree && !relChatSubtree.startsWith('..') && !path.isAbsolute(relChatSubtree)
          ? relChatSubtree
          : null;

      const subtreeSnapshot = this.captureSubtreeSnapshotNoFollow(this.config.workspacesRoot, safeSubtreeRel);
      await this.executeJournaledDelete({
        userId: params.userId,
        scopeKind: 'chat',
        chatId: params.chatId,
        projectId: null,
        artifactId: `chat:${params.chatId}`,
        relPath: safeSubtreeRel ?? params.chatId,
        operationSummary: `Delete chat ${params.chatId}`,
        payload: {
          kind: 'delete_chat',
          chatId: params.chatId,
          workspaceDir: liveChat.workspaceDir,
          chatSubtreeRel: safeSubtreeRel,
          artifacts: liveArtifacts.map((a) => ({ id: a.id, relPath: a.relPath })),
          subtreeSnapshot,
        },
      });
    });
  }

  private readArtifactBytesStrictly(artifact: ArtifactRecord): Buffer {
    const rootDir = this.resolveScopeRootDir(artifact.userId, artifact.scopeKind, artifact.chatId, artifact.projectId);
    if (!rootDir) {
      throw new ArtifactError('FILE_MISSING', 'コピー元ファイルが見つかりません。', 404);
    }
    try {
      return readContainedRegularFileNoFollowStable(rootDir, artifact.relPath).buffer;
    } catch (err) {
      if (err instanceof PathContainmentError) {
        throw new ArtifactError('FORBIDDEN', err.message, 403);
      }
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        throw new ArtifactError('FILE_MISSING', 'コピー元ファイルが見つかりません。', 404);
      }
      throw err;
    }
  }

  async copyArtifactToProject(params: {
    userId: string;
    artifactId: string;
    projectId: string;
    targetFilename?: string;
    assertAuthorized?: () => void | Promise<void>;
  }): Promise<{ artifact: ArtifactRecord; file: ProjectFileRecord }> {
    await params.assertAuthorized?.();
    const srcArtifact = this.db.getArtifact(params.userId, params.artifactId);
    if (!srcArtifact) {
      throw new ArtifactError('ARTIFACT_NOT_FOUND', 'コピー元の成果物が見つかりません。', 404);
    }
    const buf = this.readArtifactBytesStrictly(srcArtifact);
    return this.uploadProjectFile({
      userId: params.userId,
      projectId: params.projectId,
      filename: params.targetFilename ?? srcArtifact.filename,
      mimeType: srcArtifact.mimeType,
      buffer: buf,
      allowOverwrite: false,
      assertAuthorized: params.assertAuthorized,
    });
  }

  async saveArtifactAs(params: {
    userId: string;
    artifactId: string;
    filename: string;
    baseRevision?: number;
    operations?: AdapterOperation[];
    idempotencyKey?: string;
    assertAuthorized?: () => void | Promise<void>;
  }): Promise<{ artifact: ArtifactRecord }> {
    await params.assertAuthorized?.();
    const srcArtifact = this.db.getArtifact(params.userId, params.artifactId);
    if (!srcArtifact) {
      throw new ArtifactError('ARTIFACT_NOT_FOUND', '保存元の成果物が見つかりません。', 404);
    }
    const safeName = sanitizeFileName(params.filename || '');
    if (!safeName) {
      throw new ArtifactError('INVALID_INPUT', '保存先のファイル名を指定してください。', 400);
    }

    const parentDir = path.posix.dirname(srcArtifact.relPath);
    const relPath = normalizeRelPath(
      srcArtifact.scopeKind === 'project' || parentDir === '.' || parentDir === ''
        ? safeName
        : `${parentDir}/${safeName}`
    );
    const scopeId = srcArtifact.scopeKind === 'project' ? srcArtifact.projectId : srcArtifact.chatId;
    if (!scopeId) {
      throw new ArtifactError('INVALID_INPUT', '保存先スコープが見つかりません。', 400);
    }

    const ops = params.operations ?? [];
    const scopeKey = `create:${srcArtifact.scopeKind}:${scopeId}`;
    const fingerprint = computeRequestFingerprint({
      actorKind: 'user',
      actorId: params.userId,
      operationType: 'save_as',
      target: {
        sourceArtifactId: srcArtifact.id,
        scopeKind: srcArtifact.scopeKind,
        scopeId,
        relPath,
      },
      operations: ops,
      baseRevision: params.baseRevision ?? null,
    });

    const reverifyAuth = async () => {
      await params.assertAuthorized?.();
      const rootDir = this.resolveScopeRootDir(
        params.userId,
        srcArtifact.scopeKind,
        srcArtifact.chatId ?? null,
        srcArtifact.projectId ?? null
      );
      if (!rootDir) {
        throw new ArtifactError('NOT_FOUND', '対象のチャットまたはプロジェクトが見つからないか権限がありません。', 404);
      }
      const liveSrc = this.db.getArtifact(params.userId, params.artifactId);
      if (!liveSrc) {
        throw new ArtifactError('ARTIFACT_NOT_FOUND', '保存元の成果物が見つかりません。', 404);
      }
    };

    const runSaveAs = async () => {
      const existing =
        srcArtifact.scopeKind === 'project' && srcArtifact.projectId
          ? this.db.findProjectArtifactByRelPath(params.userId, srcArtifact.projectId, relPath)
          : srcArtifact.chatId
            ? this.db.findArtifactByRelPath(params.userId, srcArtifact.chatId, relPath)
            : null;
      if (existing) {
        throw artifactConflictError('同名のファイルが既に存在します。別のファイル名を指定してください。', {
          conflictKind: 'filename_exists',
          relPath,
          existingArtifactId: existing.id,
          existingRevision: existing.revision,
        });
      }

      const singleReplaceSource =
        ops.length === 1 && ops[0].op === 'replace_source' && typeof ops[0].content === 'string'
          ? ops[0].content
          : null;

      let initialBuffer: Buffer | null = null;
      if (singleReplaceSource !== null) {
        initialBuffer = Buffer.from(singleReplaceSource, 'utf8');
      } else {
        if (params.baseRevision !== undefined) {
          const revRow = this.db.db
            .prepare('SELECT blob_sha256, blob_available FROM artifact_revisions WHERE artifact_id = ? AND user_id = ? AND revision = ?')
            .get(srcArtifact.id, params.userId, params.baseRevision) as
            | { blob_sha256: string | null; blob_available: number }
            | undefined;
          if (revRow?.blob_sha256 && revRow.blob_available) {
            initialBuffer = this.blobManager.readBlob(params.userId, revRow.blob_sha256);
          }
          if (!initialBuffer) {
            if (params.baseRevision === srcArtifact.revision) {
              initialBuffer = this.readArtifactBytesStrictly(srcArtifact);
            } else {
              throw new ArtifactError('REVISION_SNAPSHOT_UNAVAILABLE', '指定された版のスナップショットが利用できません。', 422);
            }
          }
        } else {
          initialBuffer = this.readArtifactBytesStrictly(srcArtifact);
        }
      }

      let finalBuffer = initialBuffer;
      if (singleReplaceSource === null && ops.length > 0) {
        const adapter = this.registry.resolve(safeName, srcArtifact.previewKind);
        if (isDocumentFormat(adapter.format)) {
          const supported = DOCUMENT_ACTIONS[adapter.format];
          const unsupported = ops.find(({ op }) => !supported.includes(op) || !op.includes('.') || op.endsWith('.get_structure'));
          if (unsupported) {
            throw unsupportedOperationError(
              unsupported.op,
              'unsupported_by_format',
              `Cannot apply '${unsupported.op}' to '${adapter.format}'.`
            );
          }
          finalBuffer = await this.documentWorker.run(adapter.format, safeName, initialBuffer, {
            action: 'edit',
            operations: ops,
          });
        } else {
          const edited = adapter.applyOperations(initialBuffer, ops, {
            ...srcArtifact,
            filename: safeName,
            relPath,
          });
          finalBuffer = edited.buffer;
        }
      }

      const created = await this.createArtifact({
        userId: params.userId,
        scopeKind: srcArtifact.scopeKind,
        chatId: srcArtifact.chatId,
        projectId: srcArtifact.projectId,
        relPath,
        filename: safeName,
        mimeType: srcArtifact.mimeType,
        content: finalBuffer,
        source: srcArtifact.scopeKind === 'project' ? 'project_upload' : 'user_edit',
        actorKind: 'user',
        actorId: params.userId,
        preclaimedIdempotency: params.idempotencyKey
          ? { scopeKey, idempotencyKey: params.idempotencyKey, fingerprint }
          : undefined,
        operationSummary: `Saved copy as ${safeName}`,
        assertAuthorized: params.assertAuthorized,
      });

      return {
        result: { artifact: created.artifact },
        committedRevision: created.artifact.revision,
        noOp: created.noOp,
      };
    };

    return this.idempotency.execute<{ artifact: ArtifactRecord }>({
      userId: params.userId,
      scopeKey,
      idempotencyKey: params.idempotencyKey,
      actorKind: 'user',
      actorId: params.userId,
      fingerprint,
      reverifyAuth,
      run: runSaveAs,
    });
  }

  /**
   * Creates or refreshes a chat working copy `.project-context/<relPath>` from a project original artifact,
   * recording `source_artifact_id` and `source_base_revision` (`PIN-03`, `NEG-10`).
   */
  private async assertProjectSource(
    original: ArtifactRecord,
    observedSha256: string,
    assertAuthorized?: () => void | Promise<void>,
  ): Promise<void> {
    await assertAuthorized?.();
    const live = this.db.getArtifact(original.userId, original.id);
    const project = live?.projectId ? this.db.getProject(original.userId, live.projectId) : null;
    if (live && project && !live.deletedOnDisk && live.revision === original.revision && observedSha256 === live.sha256) {
      try {
        if (readContainedRegularFileNoFollowStable(project.storageDir, live.relPath).sha256 === observedSha256) return;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    throw artifactConflictError('同期元のプロジェクト原本が変更されました。', { artifactId: original.id });
  }

  async createProjectWorkingCopyInChat(params: {
    userId: string;
    projectId: string;
    projectArtifactId: string;
    chatId: string;
    assertAuthorized?: () => void | Promise<void>;
  }): Promise<{ artifact: ArtifactRecord }> {
    await params.assertAuthorized?.();
    const project = this.db.getProject(params.userId, params.projectId);
    const chat = this.db.getChat(params.userId, params.chatId);
    if (!project || !chat) {
      throw new ArtifactError('NOT_FOUND', 'プロジェクトまたはチャットが見つかりません。', 404);
    }
    const projArt = this.db.getArtifact(params.userId, params.projectArtifactId);
    if (!projArt || projArt.scopeKind !== 'project' || projArt.projectId !== params.projectId) {
      throw new ArtifactError('NOT_FOUND', 'プロジェクト原本ファイルが見つかりません。', 404);
    }
    const read = readContainedRegularFileNoFollowStable(project.storageDir, projArt.relPath);
    const assertAuthorized = () => this.assertProjectSource(projArt, read.sha256, params.assertAuthorized);
    const workingRelPath = normalizeRelPath(`.project-context/${projArt.relPath}`);
    const existingWorkingCopy = this.db.findArtifactByRelPath(params.userId, params.chatId, workingRelPath);

    if (!existingWorkingCopy) {
      const created = await this.createArtifact({
        userId: params.userId,
        scopeKind: 'chat',
        chatId: params.chatId,
        relPath: workingRelPath,
        filename: projArt.filename,
        mimeType: projArt.mimeType,
        content: read.buffer,
        source: 'project_copy',
        sourceArtifactId: projArt.id,
        sourceBaseRevision: projArt.revision,
        actorKind: 'user',
        actorId: params.userId,
        operationSummary: `Created chat working copy of project file ${projArt.relPath}`,
        assertAuthorized,
      });
      return { artifact: created.artifact };
    }

    const updated = await this.replaceArtifactBytes({
      userId: params.userId,
      artifactId: existingWorkingCopy.id,
      expectedRevision: existingWorkingCopy.revision,
      newBuffer: read.buffer,
      actorKind: 'user',
      actorId: params.userId,
      operationType: 'project_sync',
      operationSummary: `Refreshed working copy from project rev ${projArt.revision}`,
      sourceArtifactId: projArt.id,
      sourceBaseRevision: projArt.revision,
      assertAuthorized,
    });
    return { artifact: updated.artifact };
  }

  /**
   * Synchronizes all project files into chat `.project-context/` via ArtifactService.
   */
  async syncProjectFilesToChat(params: {
    userId: string;
    projectId: string;
    chatId: string;
    assertAuthorized?: () => void | Promise<void>;
  }): Promise<string[]> {
    await params.assertAuthorized?.();
    const project = this.db.getProject(params.userId, params.projectId);
    const chat = this.db.getChat(params.userId, params.chatId);
    if (!project || !chat) {
      throw new ArtifactError('NOT_FOUND', 'プロジェクトまたはチャットが見つかりません。', 404);
    }

    const projectFiles = this.db.listProjectFiles(params.userId, params.projectId);
    const expectedRels = new Set(projectFiles.map((f) => normalizeRelPath(`.project-context/${f.relPath}`)));

    // Clean removed files inside .project-context using O_NOFOLLOW enumeration + unlink, ArtifactLockManager, dep propagation, and SyncHub events
    const diskContextFiles = listContainedFilesNoFollow(chat.workspaceDir, '.project-context');
    const dbContextArtifacts = this.db
      .listArtifactsForChat(params.userId, params.chatId)
      .filter((a) => a.relPath.startsWith('.project-context/'));

    const obsoleteRels = new Set<string>();
    for (const rel of diskContextFiles) {
      const normalized = normalizeRelPath(rel);
      if (!expectedRels.has(normalized)) obsoleteRels.add(normalized);
    }
    for (const art of dbContextArtifacts) {
      const normalized = normalizeRelPath(art.relPath);
      if (!expectedRels.has(normalized)) obsoleteRels.add(normalized);
    }

    let deletedAny = false;
    for (const wsRel of obsoleteRels) {
      const oldArt = this.db.findArtifactByRelPath(params.userId, params.chatId, wsRel);
      const pathLockKey = `path:${params.userId}:chat:${params.chatId}:${wsRel}`;
      const lockKeys = oldArt ? [`artifact:${oldArt.id}`, pathLockKey] : [pathLockKey];

      await this.lockManager.withLocks(lockKeys, async () => {
        await params.assertAuthorized?.();
        const liveArt = this.db.findArtifactByRelPath(params.userId, params.chatId, wsRel);
        const targetIdentity = this.captureFileTargetIdentityNoFollow(chat.workspaceDir, wsRel);
        const { envelopes } = await this.executeJournaledDelete({
          userId: params.userId,
          scopeKind: 'chat',
          chatId: params.chatId,
          projectId: null,
          artifactId: liveArt?.id ?? `sync:${params.chatId}:${wsRel}`,
          relPath: wsRel,
          operationSummary: `Remove obsolete synced project file ${wsRel}`,
          assertAuthorized: params.assertAuthorized,
          payload: {
            kind: 'delete_sync_file',
            chatId: params.chatId,
            workspaceDir: chat.workspaceDir,
            relPath: wsRel,
            artifactId: liveArt?.id ?? null,
            targetIdentity,
          },
        });
        if (envelopes.length > 0) deletedAny = true;
      });
    }

    if (deletedAny) {
      await this.drainDepPropagationQueue();
    }

    const syncedPaths: string[] = [];
    for (const pf of projectFiles) {
      let projArt = pf.artifactId ? this.db.getArtifact(params.userId, pf.artifactId) : null;
      if (!projArt) {
        projArt = this.db.findProjectArtifactByRelPath(params.userId, params.projectId, pf.relPath);
      }
      if (!projArt || projArt.scopeKind !== 'project' || projArt.projectId !== params.projectId) continue;
      const original = projArt;

      const workingRelPath = normalizeRelPath(`.project-context/${pf.relPath}`);
      let read: ReturnType<typeof readContainedRegularFileNoFollowStable>;
      try {
        read = readContainedRegularFileNoFollowStable(project.storageDir, pf.relPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw error;
      }
      const assertAuthorized = () => this.assertProjectSource(original, read.sha256, params.assertAuthorized);
      const existing = this.db.findArtifactByRelPath(params.userId, params.chatId, workingRelPath);
      if (!existing) {
        await this.createArtifact({
          userId: params.userId,
          scopeKind: 'chat',
          chatId: params.chatId,
          relPath: workingRelPath,
          filename: pf.filename,
          mimeType: pf.mimeType,
          content: read.buffer,
          source: 'project_copy',
          sourceArtifactId: projArt.id,
          sourceBaseRevision: projArt.revision,
          assertAuthorized,
          actorKind: 'system',
          actorId: null,
          operationSummary: `Synced project file ${pf.relPath}`,
        });
      } else if (existing.sha256 !== read.sha256 || existing.sourceBaseRevision !== projArt.revision || existing.sourceArtifactId !== projArt.id) {
        // Ensure disk file reflects updated project original and record revision
        await this.replaceArtifactBytes({
          userId: params.userId,
          artifactId: existing.id,
          expectedRevision: existing.revision,
          newBuffer: read.buffer,
          actorKind: 'system',
          actorId: null,
          operationType: 'project_sync',
          operationSummary: `Synced project file ${pf.relPath} (rev ${projArt.revision})`,
          sourceArtifactId: projArt.id,
          sourceBaseRevision: projArt.revision,
          assertAuthorized,
        });
      }
      syncedPaths.push(workingRelPath);
    }
    return syncedPaths;
  }

  /**
   * Reflects a chat working copy back to its source project original artifact (`PIN-03`, `NEG-10`).
   * Strictly checks `expectedProjectRevision` (defaulting to `workingCopy.sourceBaseRevision`) against
   * the current project original revision; rejects with `409 ARTIFACT_CONFLICT` if the project original
   * was modified or deleted since the working copy was created/synced!
   */
  async reflectWorkingCopyToProject(params: {
    userId: string;
    workingCopyArtifactId: string;
    expectedProjectRevision?: number;
    actorKind: ActorKind;
    actorId?: string | null;
    idempotencyKey?: string;
    assertAuthorized?: () => void | Promise<void>;
  }): Promise<{ projectArtifact: ArtifactRecord; workingCopy: ArtifactRecord }> {
    await params.assertAuthorized?.();
    if (params.actorKind === 'ai') {
      throw new ArtifactError('FORBIDDEN', '内蔵MCPまたはAIからプロジェクト原本へ直接反映することは禁止されています。', 403);
    }

    const workingCopy = this.db.getArtifact(params.userId, params.workingCopyArtifactId);
    if (!workingCopy || workingCopy.scopeKind !== 'chat') {
      throw new ArtifactError('NOT_FOUND', '作業コピー成果物が見つかりません。', 404);
    }
    if (!workingCopy.sourceArtifactId || workingCopy.sourceBaseRevision === null) {
      if (workingCopy.source === 'project_copy') {
        throw artifactConflictError('反映先のプロジェクト原本を確認できません。', { conflictKind: 'project_original_deleted' });
      }
      throw new ArtifactError('NOT_A_PROJECT_WORKING_COPY', 'この成果物はプロジェクト原本の作業コピーではありません。', 400);
    }

    const projectArtifactId = workingCopy.sourceArtifactId;
    const expectedProjRev = params.expectedProjectRevision ?? workingCopy.sourceBaseRevision;

    const projectOriginal = this.db.getArtifact(params.userId, projectArtifactId);
    if (!projectOriginal || projectOriginal.deletedOnDisk || projectOriginal.scopeKind !== 'project' || !projectOriginal.projectId) {
      throw artifactConflictError('反映先のプロジェクト原本が削除されているため反映できません。', {
        conflictKind: 'project_original_deleted',
        sourceArtifactId: projectArtifactId,
        expectedProjectRevision: expectedProjRev,
      });
    }

    const workingBuf = this.readActiveArtifactBytes(workingCopy);
    if (!workingBuf) {
      throw new ArtifactError('FILE_MISSING', '作業コピーのファイル実体が見つかりません。', 404);
    }

    const res = await this.replaceArtifactBytes({
      userId: params.userId,
      artifactId: projectOriginal.id,
      expectedRevision: expectedProjRev,
      newBuffer: workingBuf,
      actorKind: 'user',
      actorId: params.actorId ?? params.userId,
      operationType: 'reflect_from_chat_working_copy',
      operationSummary: `Reflected changes from chat working copy ${workingCopy.id}`,
      idempotencyKey: params.idempotencyKey,
      updateWorkingCopyId: workingCopy.id,
      requestedProjectRevision: params.expectedProjectRevision,
      allowMissingOnDisk: false,
      assertAuthorized: async () => {
        await params.assertAuthorized?.();
        const live = this.db.getArtifact(params.userId, workingCopy.id);
        if (!live || live.deletedOnDisk || live.revision !== workingCopy.revision ||
            live.sourceArtifactId !== projectOriginal.id ||
            !this.readActiveArtifactBytes(live)?.equals(workingBuf)) {
          throw artifactConflictError('反映元の作業コピーが変更されました。', { artifactId: workingCopy.id });
        }
      },
    });

    const updatedWorkingCopy = this.db.getArtifact(params.userId, workingCopy.id)!;
    return {
      projectArtifact: res.artifact,
      workingCopy: updatedWorkingCopy,
    };
  }

  /**
   * Low-level locked byte replacement for an existing artifact with expectedRevision check and T0..T7 durability.
   */
  async replaceArtifactBytes(params: {
    userId: string;
    artifactId: string;
    actorKind: ActorKind;
    actorId: string | null;
    operationType: string;
    batchId?: string | null;
    batchSeq?: number | null;
    suppressDependencyPropagation?: boolean;
    idempotencyKey?: string;
    sourceArtifactId?: string | null;
    sourceBaseRevision?: number | null;
    updateWorkingCopyId?: string;
    requestedProjectRevision?: number;
    allowMissingOnDisk?: boolean;
    alreadyLocked?: boolean;
    assertAuthorized?: () => void | Promise<void>;
  } & ({
    expectedRevision: number;
    newBuffer: Buffer;
    operationSummary: string;
    operationPayload?: Record<string, unknown> | null;
    historyDirection?: never;
  } | {
    historyDirection: 'undo' | 'redo';
  })): Promise<{ artifact: ArtifactRecord; noOp: boolean }> {
    const scopeKey = `artifact:${params.artifactId}`;
    const reverifyAuth = async () => {
      await params.assertAuthorized?.();
      const art = this.db.getArtifact(params.userId, params.artifactId);
      if (!art) throw new ArtifactError('NOT_FOUND', '対象の成果物が見つからないか権限がありません。', 404);
      if (art.scopeKind === 'chat' && (!art.chatId || !this.db.getChat(params.userId, art.chatId))) {
        throw new ArtifactError('NOT_FOUND', '対象チャットが見つからないか権限がありません。', 404);
      }
      if (art.scopeKind === 'project' && (!art.projectId || !this.db.getProject(params.userId, art.projectId))) {
        throw new ArtifactError('NOT_FOUND', '対象プロジェクトが見つからないか権限がありません。', 404);
      }
      if (params.actorKind === 'ai' && art.scopeKind === 'project') {
        throw new ArtifactError('FORBIDDEN', 'AI/内蔵MCPからプロジェクト原本への書き込みは禁止されています。', 403);
      }
    };

    const fingerprint = computeRequestFingerprint({
      actorKind: params.actorKind,
      actorId: params.actorId,
      operationType: params.operationType,
      target: { artifactId: params.artifactId, workingCopyId: params.updateWorkingCopyId },
      operations: params.historyDirection || params.updateWorkingCopyId
        ? null : { sha256: crypto.createHash('sha256').update(params.newBuffer).digest('hex') },
      baseRevision: params.historyDirection ? null : params.updateWorkingCopyId
        ? params.requestedProjectRevision ?? null : params.expectedRevision,
    });

    let externalSynced = false;
    const executeLocked = async () => {
      let current = this.db.getArtifact(params.userId, params.artifactId);
      if (!current) throw new ArtifactError('NOT_FOUND', '成果物が見つかりません。', 404);
      if (params.actorKind === 'ai' && current.scopeKind === 'project') {
        throw new ArtifactError('FORBIDDEN', 'AI/内蔵MCPからプロジェクト原本への書き込みは禁止されています。', 403);
      }
      if (params.allowMissingOnDisk === false && (current.deletedOnDisk || current.lifecycleState === 'deleted')) {
        if (params.updateWorkingCopyId) {
          throw artifactConflictError('反映先のプロジェクト原本が削除されているため反映できません。', {
            conflictKind: 'project_original_deleted',
            sourceArtifactId: current.id,
            expectedProjectRevision: params.historyDirection ? current.revision : params.expectedRevision,
          });
        }
        throw artifactConflictError('更新対象のファイルが削除されているため更新できません。', {
          artifactId: current.id,
        });
      }
      current = this.ensureLegacyHistoryMigrated(current);

      const rootDir = this.resolveScopeRootDir(current.userId, current.scopeKind, current.chatId, current.projectId);
      if (!rootDir) throw new ArtifactError('NOT_FOUND', '作業ディレクトリが見つかりません。', 404);

      // Read current disk state with single O_NOFOLLOW FD stability check
      let prevRead: ReturnType<typeof readContainedRegularFileNoFollowStable> | null = null;
      try {
        prevRead = readContainedRegularFileNoFollowStable(rootDir, current.relPath);
      } catch (err) {
        if (err instanceof ExternalConcurrentWriteError) throw err;
        const errCode = (err as NodeJS.ErrnoException)?.code;
        if (errCode === 'ENOENT') {
          if (params.allowMissingOnDisk === false) {
            if (params.updateWorkingCopyId) {
              throw artifactConflictError('反映先のプロジェクト原本が削除されているため反映できません。', {
                conflictKind: 'project_original_deleted',
                sourceArtifactId: current.id,
                expectedProjectRevision: params.historyDirection ? current.revision : params.expectedRevision,
              });
            }
            throw artifactConflictError('更新対象のファイル実体が見つかりません。', {
              artifactId: current.id,
            });
          }
          prevRead = null;
        } else {
          throw err;
        }
      }

      // If disk diverged externally before edit started, ingest external_sync first
      if (prevRead && prevRead.sha256 !== current.sha256) {
        if (
          this.recordExternalSyncOnRecovery({
            userId: params.userId,
            artifactId: current.id,
            rootDir,
            relPath: current.relPath,
          })
        ) {
          externalSynced = true;
        }
        current = this.db.getArtifact(params.userId, params.artifactId)!;
      }

      const mutation = params.historyDirection
        ? await this.planActorHistoryMutation(current, prevRead, params.actorKind, params.actorId, params.historyDirection)
        : params;
      if (current.revision !== mutation.expectedRevision) {
        throw artifactConflictError(
          `成果物の版が競合しています（期待: ${mutation.expectedRevision}, 現在: ${current.revision}）。`,
          {
            artifactId: current.id,
            expectedRevision: mutation.expectedRevision,
            currentRevision: current.revision,
            currentSha256: current.sha256,
            ...(params.updateWorkingCopyId ? {
              conflictKind: 'project_original_modified', sourceArtifactId: current.id,
              expectedProjectRevision: mutation.expectedRevision, currentProjectRevision: current.revision,
              currentProjectSha256: current.sha256,
            } : {}),
          }
        );
      }

      return this.commitFileMutation({
        userId: params.userId,
        scopeKind: current.scopeKind,
        chatId: current.chatId,
        projectId: current.projectId,
        rootDir,
        relPath: current.relPath,
        filename: current.filename,
        mimeType: current.mimeType,
        previewKind: current.previewKind,
        source: current.source,
        isCreate: false,
        artifactId: current.id,
        parentRevision: current.revision,
        targetRevision: current.revision + 1,
        expectedPrevSha256: prevRead?.sha256 ?? current.sha256,
        expectedPrevFingerprint: prevRead?.fingerprint ?? null,
        prevBuffer: prevRead?.buffer ?? null,
        prevDepHash: current.dependencyManifestHash,
        newBuffer: mutation.newBuffer,
        actorKind: params.actorKind,
        actorId: params.actorId,
        operationType: params.operationType,
        operationSummary: mutation.operationSummary,
        operationPayload: mutation.operationPayload,
        batchId: params.batchId,
        batchSeq: params.batchSeq,
        idempotencyScopeKey: params.idempotencyKey ? scopeKey : null,
        idempotencyKey: params.idempotencyKey ?? null,
        requestFingerprint: fingerprint,
        sourceArtifactId: params.sourceArtifactId,
        sourceBaseRevision: params.sourceBaseRevision,
        suppressDependencyPropagation: params.suppressDependencyPropagation,
        updateWorkingCopyId: params.updateWorkingCopyId,
        assertAuthorizedBeforeCommit: reverifyAuth,
      });
    };

    let outcome: { artifact: ArtifactRecord; noOp: boolean } | undefined;
    try {
      outcome = await this.idempotency.execute<{ artifact: ArtifactRecord; noOp: boolean }>({
        userId: params.userId,
        scopeKey,
        idempotencyKey: params.idempotencyKey,
        actorKind: params.actorKind,
        actorId: params.actorId,
        fingerprint,
        reverifyAuth,
        run: async () => {
          const out = params.alreadyLocked
            ? await executeLocked()
            : await this.lockManager.withLocks([
              `artifact:${params.artifactId}`,
              ...(params.updateWorkingCopyId ? [`artifact:${params.updateWorkingCopyId}`] : []),
              ...(params.sourceArtifactId ? [`artifact:${params.sourceArtifactId}`] : []),
            ], executeLocked);
          return {
            result: out,
            alreadyCommittedInTx: !out.noOp,
            artifactId: out.artifact.id,
            committedRevision: out.artifact.revision,
            noOp: out.noOp,
          };
        },
      });
    } finally {
      if (externalSynced && !params.alreadyLocked && !params.suppressDependencyPropagation && (!outcome || outcome.noOp)) {
        await this.drainDepPropagationQueue();
      }
    }

    if (!outcome.noOp && !params.alreadyLocked && !params.suppressDependencyPropagation) {
      await this.drainDepPropagationQueue();
    }
    return outcome;
  }

  /**
   * High-level format-adapter edit / batch-edit with verification and T0..T7 persistence.
   */
  async editArtifact(params: {
    userId: string;
    artifactId: string;
    expectedRevision: number;
    operations: AdapterOperation[];
    editRequestIds?: string[];
    assertEditRequestsCurrent?: () => void;
    actorKind: ActorKind;
    actorId?: string | null;
    idempotencyKey?: string;
    operationSummary?: string;
    assertAuthorized?: () => void | Promise<void>;
  }): Promise<{ artifact: ArtifactRecord; noOp: boolean; summary: string }> {
    const scopeKey = `artifact:${params.artifactId}`;
    const reverifyAuth = async () => {
      await params.assertAuthorized?.();
      const art = this.db.getArtifact(params.userId, params.artifactId);
      if (!art) throw new ArtifactError('NOT_FOUND', '成果物が見つからないか権限がありません。', 404);
      if (art.scopeKind === 'chat' && (!art.chatId || !this.db.getChat(params.userId, art.chatId))) {
        throw new ArtifactError('NOT_FOUND', '対象チャットが見つからないか権限がありません。', 404);
      }
      if (art.scopeKind === 'project' && (!art.projectId || !this.db.getProject(params.userId, art.projectId))) {
        throw new ArtifactError('NOT_FOUND', '対象プロジェクトが見つからないか権限がありません。', 404);
      }
      if (params.actorKind === 'ai' && art.scopeKind === 'project') {
        throw new ArtifactError('FORBIDDEN', 'AI/内蔵MCPからプロジェクト原本への書き込みは禁止されています。', 403);
      }
    };

    const fingerprint = computeRequestFingerprint({
      actorKind: params.actorKind,
      actorId: params.actorId ?? null,
      operationType: params.operations.length > 1 ? 'batch_edit' : 'edit',
      target: { artifactId: params.artifactId, ...(params.editRequestIds?.length && { editRequestIds: [...params.editRequestIds].sort() }) },
      operations: params.operations,
      baseRevision: params.expectedRevision,
    });

    let externalSynced = false;
    let outcome: { artifact: ArtifactRecord; noOp: boolean; summary: string } | undefined;
    try {
      outcome = await this.idempotency.execute<{ artifact: ArtifactRecord; noOp: boolean; summary: string }>({
        userId: params.userId,
        scopeKey,
        idempotencyKey: params.idempotencyKey,
        actorKind: params.actorKind,
        actorId: params.actorId ?? null,
        fingerprint,
        reverifyAuth,
        run: async () => {
          const out = await this.lockManager.withLock(`artifact:${params.artifactId}`, async () => {
            let current = this.db.getArtifact(params.userId, params.artifactId);
            if (!current) throw new ArtifactError('NOT_FOUND', '成果物が見つかりません。', 404);
            if (params.actorKind === 'ai' && current.scopeKind === 'project') {
              throw new ArtifactError('FORBIDDEN', 'AI/内蔵MCPからプロジェクト原本への書き込みは禁止されています。', 403);
            }
            current = this.ensureLegacyHistoryMigrated(current);

            const rootDir = this.resolveScopeRootDir(current.userId, current.scopeKind, current.chatId, current.projectId);
            if (!rootDir) throw new ArtifactError('NOT_FOUND', '作業ディレクトリが見つかりません。', 404);

            const adapter = this.registry.resolve(current.filename, current.previewKind);
            const maxBytes = isDocumentFormat(adapter.format) ? DOCUMENT_WORKER_MAX_INPUT_BYTES : undefined;
            const prevRead = readContainedRegularFileNoFollowStable(rootDir, current.relPath, { maxBytes });
            if (prevRead.sha256 !== current.sha256) {
              if (
                this.recordExternalSyncOnRecovery({
                  userId: params.userId,
                  artifactId: current.id,
                  rootDir,
                  relPath: current.relPath,
                })
              ) {
                externalSynced = true;
              }
              current = this.db.getArtifact(params.userId, params.artifactId)!;
            }

          if (current.revision !== params.expectedRevision) {
            throw artifactConflictError(
              `成果物の版が競合しています（期待: ${params.expectedRevision}, 現在: ${current.revision}）。`,
              {
                artifactId: current.id,
                expectedRevision: params.expectedRevision,
                currentRevision: current.revision,
                currentSha256: current.sha256,
              }
            );
          }

          params.assertEditRequestsCurrent?.();
          if (isDocumentFormat(adapter.format)) {
            const supported = DOCUMENT_ACTIONS[adapter.format];
            const unsupported = params.operations.find(({ op }) => !supported.includes(op) || !op.includes('.') || op.endsWith('.get_structure'));
            if (unsupported) {
              throw unsupportedOperationError(unsupported.op, 'unsupported_by_format', `Cannot apply '${unsupported.op}' to '${adapter.format}'.`);
            }
          }
          const editResult = isDocumentFormat(adapter.format)
            ? {
                buffer: await this.documentWorker.run(adapter.format, current.filename, prevRead.buffer, {
                  action: 'edit',
                  operations: params.operations,
                }),
                summary: 'Updated document',
              }
            : adapter.applyOperations(prevRead.buffer, params.operations, current);

          if (params.actorKind === 'ai' && adapter.getMandatoryStructuralChecks && adapter.verify) {
            const mandatorySyntaxChecks = new Set<string>(adapter.getMandatoryStructuralChecks(current));
            if (mandatorySyntaxChecks.size > 0) {
              const verification = adapter.verify(editResult.buffer, current);
              const failedChecks = (verification.checks ?? []).filter(
                (c) => mandatorySyntaxChecks.has(c.id) && c.status === 'failed'
              );
              if (failedChecks.length > 0) {
                throw new ArtifactError(
                  'STRUCTURAL_VALIDATION_FAILED',
                  `構造構文検証に失敗したため保存を中止しました: ${failedChecks.map((c) => c.evidence).join('; ')}`,
                  422,
                  {
                    checks: failedChecks,
                    issues: verification.issues.filter((i) => i.severity === 'error'),
                  }
                );
              }
            }
          }

          const committed = await this.commitFileMutation({
            userId: params.userId,
            scopeKind: current.scopeKind,
            chatId: current.chatId,
            projectId: current.projectId,
            rootDir,
            relPath: current.relPath,
            filename: current.filename,
            mimeType: current.mimeType,
            previewKind: current.previewKind,
            source: current.source,
            isCreate: false,
            artifactId: current.id,
            parentRevision: current.revision,
            targetRevision: current.revision + 1,
            expectedPrevSha256: prevRead.sha256,
            expectedPrevFingerprint: prevRead.fingerprint,
            prevBuffer: prevRead.buffer,
            prevDepHash: current.dependencyManifestHash,
            newBuffer: editResult.buffer,
            actorKind: params.actorKind,
            actorId: params.actorId ?? null,
            operationType: params.operations.length > 1 ? 'batch_edit' : 'edit',
            operationSummary: params.operationSummary ?? editResult.summary,
            responseSummary: editResult.summary,
            operationPayload: {
              semanticScope: editResult.semanticScope ??
                (adapter.format === 'pdf' ? provePdfRotationScope(prevRead.buffer, editResult.buffer, params.operations)
                  : proveOfficeEditScope(adapter.format, prevRead.buffer, editResult.buffer, params.operations)) ?? null,
              operations: params.operations,
              editRequestIds: params.editRequestIds,
            },
            idempotencyScopeKey: params.idempotencyKey ? scopeKey : null,
            idempotencyKey: params.idempotencyKey ?? null,
            requestFingerprint: fingerprint,
            assertAuthorizedBeforeCommit: async () => {
              await reverifyAuth();
              params.assertEditRequestsCurrent?.();
            },
          });

          return {
            artifact: committed.artifact,
            noOp: committed.noOp,
            summary: editResult.summary,
          };
        });
          return {
            result: out,
            alreadyCommittedInTx: !out.noOp,
            artifactId: out.artifact.id,
            committedRevision: out.artifact.revision,
            noOp: out.noOp,
          };
        },
      });
    } finally {
      if (externalSynced && (!outcome || outcome.noOp)) {
        await this.drainDepPropagationQueue();
      }
    }

    if (!outcome.noOp) {
      await this.drainDepPropagationQueue();
    }
    return outcome;
  }

  private readCapabilityInspectionBytes(userId: string, artifactId: string, maxBytes: number): Buffer | undefined {
    try {
      const pinned = this.openPinnedBlobMeta(userId, artifactId);
      try {
        const toRead = Math.min(pinned.sizeBytes, maxBytes);
        const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
        const fd = fs.openSync(pinned.blobPath, flags);
        try {
          const st = fs.fstatSync(fd);
          if (!st.isFile() || st.size !== pinned.sizeBytes) return undefined;
          const buf = Buffer.allocUnsafe(toRead);
          let filled = 0;
          while (filled < toRead) {
            const n = fs.readSync(fd, buf, filled, toRead - filled, filled);
            if (n <= 0) break;
            filled += n;
          }
          return filled === toRead ? buf : buf.subarray(0, filled);
        } finally {
          fs.closeSync(fd);
        }
      } finally {
        pinned.releasePin();
      }
    } catch {
      return undefined;
    }
  }

  getCapabilities(userId: string, artifactId: string): ArtifactCapabilitiesResponse {
    const artifact = this.db.getArtifact(userId, artifactId);
    if (!artifact) throw new ArtifactError('NOT_FOUND', '成果物が見つかりません。', 404);
    const format = this.registry.resolve(artifact.filename, artifact.previewKind).format;
    const ext = path.extname(artifact.filename).toLowerCase();
    let content: Buffer | undefined;
    let imageAnimation: ImageAnimationInspection | undefined;
    if (format === 'mermaid') {
      content = this.readCapabilityInspectionBytes(userId, artifactId, 64 * 1024);
    } else if (format === 'image') {
      if (ext === '.gif' || artifact.mimeType === 'image/gif') {
        imageAnimation = 'indeterminate';
        try {
          const snapshot = this.getCurrentRevisionSnapshot(userId, artifactId);
          const fd = fs.openSync(snapshot.blobPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
          try {
            imageAnimation = inspectGifAnimationFd(fd);
          } finally {
            fs.closeSync(fd);
          }
        } catch {
          imageAnimation = 'indeterminate';
        }
      } else if (['.png', '.webp'].includes(ext) || artifact.mimeType === 'image/png' || artifact.mimeType === 'image/webp') {
        content = this.readCapabilityInspectionBytes(userId, artifactId, 64 * 1024);
        imageAnimation = content
          ? inspectImageAnimationFromBuffer(content, artifact.sizeBytes > content.length)
          : 'indeterminate';
      }
    }
    return this.registry.buildCapabilitiesResponse({
      filename: artifact.filename,
      previewKind: artifact.previewKind,
      runtimeProfile: this.governor.getRuntimeProfile(),
      sandboxIsolation: this.sandboxWorker.getIsolationStatus(),
      stagingIsolation: this.getStagingIsolation(),
      content,
      imageAnimation,
    });
  }

  private getCurrentRevisionSnapshot(userId: string, artifactId: string) {
    const current = this.db.getArtifact(userId, artifactId);
    if (!current) throw new ArtifactError('NOT_FOUND', '成果物が見つかりません。', 404);
    const artifact = this.ensureLegacyHistoryMigrated(current);
    return this.getRevisionContentBlob(userId, artifactId, artifact.revision);
  }

  getRevisionDependencyBlob(
    userId: string,
    artifactId: string,
    revision: number,
    depRelPath: string
  ): {
    artifact: ArtifactRecord;
    relPath: string;
    sha256: string;
    blobPath: string;
    sizeBytes: number;
    mimeType: string;
    dependencyManifestHash: string | null;
  } {
    const artifact = this.db.getArtifact(userId, artifactId);
    if (!artifact) {
      throw new ArtifactError('NOT_FOUND', '成果物が見つかりません。', 404);
    }
    let normalizedDep: string;
    try {
      normalizedDep = normalizeRelPath(depRelPath);
    } catch {
      throw new ArtifactError('INVALID_PATH', '依存パスが不正です。', 400);
    }
    const row = this.db.db
      .prepare(
        `SELECT rel_path, status, sha256, blob_sha256, size_bytes, mime_type
         FROM artifact_revision_deps
         WHERE user_id = ? AND artifact_id = ? AND revision = ? AND rel_path = ?`
      )
      .get(userId, artifactId, revision, normalizedDep) as
      | {
          rel_path: string;
          status: string;
          sha256: string | null;
          blob_sha256: string | null;
          size_bytes: number;
          mime_type: string;
        }
      | undefined;

    if (!row || row.status !== 'present' || !row.blob_sha256 || !row.sha256) {
      throw new ArtifactError('NOT_FOUND', '指定版の依存ファイルが見つかりません。', 404);
    }
    if (!this.blobManager.hasBlob(userId, row.blob_sha256)) {
      throw new ArtifactError('REVISION_SNAPSHOT_UNAVAILABLE', '依存ファイルのスナップショットが利用できません。', 422);
    }
    const revRow = this.db.db
      .prepare('SELECT dependency_manifest_hash FROM artifact_revisions WHERE artifact_id = ? AND user_id = ? AND revision = ?')
      .get(artifactId, userId, revision) as { dependency_manifest_hash: string | null } | undefined;

    return {
      artifact,
      relPath: row.rel_path,
      sha256: row.sha256,
      blobPath: this.blobManager.getBlobPath(userId, row.blob_sha256),
      sizeBytes: Number(row.size_bytes),
      mimeType: row.mime_type || detectMimeAndPreviewKind(path.basename(row.rel_path)).mimeType,
      dependencyManifestHash: revRow?.dependency_manifest_hash ?? null,
    };
  }

  private readCurrentRevision(userId: string, artifactId: string, maxBytes?: number) {
    return this.readRevisionSnapshot(this.getCurrentRevisionSnapshot(userId, artifactId), maxBytes);
  }

  private readRevisionSnapshot(snapshot: ReturnType<ArtifactService['getRevisionContentBlob']>, maxBytes?: number) {
    if (maxBytes !== undefined && snapshot.sizeBytes > maxBytes) {
      throw new ArtifactError('DOC_WORKER_INPUT_TOO_LARGE', 'Document input exceeds the worker size limit.', 413);
    }
    const bytes = fs.readFileSync(snapshot.blobPath);
    if (crypto.createHash('sha256').update(bytes).digest('hex') !== snapshot.revision.sha256) {
      throw new ArtifactError('REVISION_SNAPSHOT_UNAVAILABLE', 'Revision snapshot failed integrity verification.', 422);
    }
    return { artifact: snapshot.artifact, bytes, revision: snapshot.revision };
  }

  private readRenderDependencies(artifact: ArtifactRecord, revision: number, byteBudget: number) {
    const rows = this.db.db.prepare(
      `SELECT rel_path, blob_sha256, size_bytes, mime_type
       FROM artifact_revision_deps WHERE user_id = ? AND artifact_id = ? AND revision = ? AND status = 'present'`
    ).all(artifact.userId, artifact.id, revision) as Array<{
      rel_path: string; blob_sha256: string | null; size_bytes: number; mime_type: string;
    }>;
    if (rows.length > 2000) {
      throw new ArtifactError('DOC_WORKER_INPUT_TOO_LARGE', 'Too many render dependencies.', 413);
    }
    return rows.map((row) => {
      byteBudget -= row.size_bytes;
      if (byteBudget < 0) {
        throw new ArtifactError('DOC_WORKER_INPUT_TOO_LARGE', 'Render dependencies exceed the worker size limit.', 413);
      }
      const bytes = row.blob_sha256 && this.blobManager.readBlob(artifact.userId, row.blob_sha256);
      if (!bytes || bytes.length !== row.size_bytes ||
          crypto.createHash('sha256').update(bytes).digest('hex') !== row.blob_sha256) {
        throw new ArtifactError('REVISION_SNAPSHOT_UNAVAILABLE', 'A render dependency snapshot is unavailable.', 422);
      }
      return { relPath: row.rel_path, mimeType: row.mime_type, bytes };
    });
  }

  async getStructure(userId: string, artifactId: string): Promise<Record<string, unknown>> {
    const artifact = this.db.getArtifact(userId, artifactId);
    if (!artifact) throw new ArtifactError('NOT_FOUND', '成果物が見つかりません。', 404);
    const adapter = this.registry.resolve(artifact.filename, artifact.previewKind);
    const format = adapter.format;
    if (format === 'media' && !this.documentWorker.available) return this.readRange(userId, artifactId, { targetMetadata: true });
    if (isDocumentFormat(format) && ['xlsx', 'docx', 'pptx', 'pdf'].includes(format)) {
      const pinned = this.openPinnedBlobMeta(userId, artifactId);
      try {
        const { artifact: liveArtifact, revision, blobPath, sizeBytes } = pinned;
        let structure: Record<string, unknown>;
        if (this.documentWorker.available && !documentFormatConstraint(format, liveArtifact.filename, 'input')) {
          if (sizeBytes > DOCUMENT_WORKER_MAX_INPUT_BYTES) {
            throw new ArtifactError('DOC_WORKER_INPUT_TOO_LARGE', 'Document input exceeds the worker size limit.', 413);
          }
          structure = JSON.parse(
            (await this.documentWorker.run(format, liveArtifact.filename, { path: blobPath, sizeBytes }, { action: 'structure' })).toString('utf8')
          ) as Record<string, unknown>;
        } else {
          structure = await inspectArtifactTarget<Record<string, unknown>>({
            file: liveArtifact,
            range: { officeStructure: true },
            snapshot: { path: blobPath, sha256: revision.sha256, sizeBytes },
            maxBytes: DOCUMENT_WORKER_MAX_INPUT_BYTES,
          });
        }
        return {
          ...structure,
          artifactId: liveArtifact.id,
          revision: revision.revision,
          sha256: revision.sha256,
        };
      } finally {
        pinned.releasePin();
      }
    }
    const maxBytes = isDocumentFormat(format) ? DOCUMENT_WORKER_MAX_INPUT_BYTES : undefined;
    const { bytes: buf, revision } = this.readCurrentRevision(userId, artifactId, maxBytes);
    const structure: Record<string, unknown> = this.documentWorker.available && isDocumentFormat(format) &&
      !documentFormatConstraint(format, artifact.filename, 'input')
      ? JSON.parse((await this.documentWorker.run(format, artifact.filename, buf, { action: 'structure' })).toString('utf8'))
      : adapter.getStructure(buf, artifact);
    if (format === 'media') {
      const target = await this.readRange(userId, artifactId, { targetMetadata: true });
      if (target.revision !== revision.revision) {
        throw new ArtifactError('ARTIFACT_CONFLICT', 'File revision changed during media inspection.', 409);
      }
      structure.durationSeconds = target.durationSeconds;
    }
    return {
      ...structure,
      artifactId: artifact.id,
      revision: revision.revision,
      sha256: revision.sha256,
    };
  }

  private openPinnedBlobMeta(userId: string, artifactId: string): {
    artifact: ArtifactRecord;
    revision: ArtifactRevisionRecord;
    blobPath: string;
    sizeBytes: number;
    releasePin: () => void;
  } {
    const current = this.db.getArtifact(userId, artifactId);
    if (!current) throw new ArtifactError('NOT_FOUND', '成果物が見つかりません。', 404);
    const artifact = this.ensureLegacyHistoryMigrated(current);
    const snapshot = this.getRevisionContentBlob(userId, artifactId, artifact.revision);
    const releasePin = this.blobManager.pinBlob(userId, snapshot.revision.sha256);
    try {
      const st = fs.lstatSync(snapshot.blobPath);
      if (!st.isFile() || st.isSymbolicLink() || st.size !== snapshot.sizeBytes) {
        throw new ArtifactError('REVISION_SNAPSHOT_UNAVAILABLE', 'Revision snapshot failed integrity verification.', 422);
      }
      return {
        artifact,
        revision: snapshot.revision,
        blobPath: snapshot.blobPath,
        sizeBytes: snapshot.sizeBytes,
        releasePin,
      };
    } catch (err) {
      releasePin();
      if (err instanceof ArtifactError) throw err;
      throw new ArtifactError('REVISION_SNAPSHOT_UNAVAILABLE', 'Revision snapshot is unavailable.', 422);
    }
  }

  private readByteRangeFromBlob(blobPath: string, totalBytes: number, range: Record<string, unknown>): Record<string, unknown> {
    const MAX_BYTE_WINDOW = 512 * 1024;
    const rawOffset = Number(range.offsetBytes ?? 0);
    const offsetBytes = Number.isFinite(rawOffset) ? Math.max(0, Math.min(totalBytes, Math.floor(rawOffset))) : 0;
    const rawMax = Number(range.maxBytes ?? 64 * 1024);
    const requestedBytes = Number.isFinite(rawMax) ? Math.max(1, Math.min(MAX_BYTE_WINDOW, Math.floor(rawMax))) : 64 * 1024;
    const toRead = Math.max(0, Math.min(requestedBytes, totalBytes - offsetBytes));
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
    const fd = fs.openSync(blobPath, flags);
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.size !== totalBytes) {
        throw new ArtifactError('REVISION_SNAPSHOT_UNAVAILABLE', 'Revision snapshot failed integrity verification.', 422);
      }
      const chunk = Buffer.allocUnsafe(toRead);
      let filled = 0;
      while (filled < toRead) {
        const n = fs.readSync(fd, chunk, filled, toRead - filled, offsetBytes + filled);
        if (n <= 0) break;
        filled += n;
      }
      const slice = filled === toRead ? chunk : chunk.subarray(0, filled);
      return {
        offsetBytes,
        byteLength: slice.length,
        totalBytes,
        hasMore: offsetBytes + slice.length < totalBytes,
        truncated: offsetBytes + slice.length < totalBytes,
        text: slice.toString('utf8'),
      };
    } finally {
      fs.closeSync(fd);
    }
  }

  private async streamLineRangeFromBlob(blobPath: string, totalBytes: number, range: Record<string, unknown>): Promise<Record<string, unknown>> {
    const MAX_RESPONSE_BYTES = 512 * 1024;
    const rawStart = Number(range.startLine ?? 1);
    const startLine = Number.isFinite(rawStart) ? Math.max(1, Math.floor(rawStart)) : 1;
    const hasExplicitEnd = range.endLine !== undefined && range.endLine !== null;
    const rawEnd = hasExplicitEnd ? Number(range.endLine) : startLine + 499;
    const targetEndLine = Number.isFinite(rawEnd) ? Math.max(startLine, Math.floor(rawEnd)) : startLine + 499;
    const rawMaxBytes = Number(range.maxBytes ?? MAX_RESPONSE_BYTES);
    const maxResponseBytes = Number.isFinite(rawMaxBytes)
      ? Math.max(1024, Math.min(MAX_RESPONSE_BYTES, Math.floor(rawMaxBytes)))
      : MAX_RESPONSE_BYTES;

    if (totalBytes === 0) {
      return { startLine: 1, endLine: 1, totalLines: 1, totalBytes: 0, hasMore: false, truncated: false, text: '' };
    }

    return new Promise((resolve, reject) => {
      const stream = fs.createReadStream(blobPath, { highWaterMark: 64 * 1024 });
      const decoder = new StringDecoder('utf8');
      let lineNo = 1;
      let pending = '';
      const collected: string[] = [];
      let collectedBytes = 0;
      let truncated = false;
      let stoppedEarly = false;
      let reachedEof = false;
      let settled = false;

      const finish = () => {
        if (settled) return;
        settled = true;
        const actualEndLine = collected.length > 0 ? startLine + collected.length - 1 : Math.min(startLine, lineNo);
        resolve({
          startLine,
          endLine: actualEndLine,
          ...(reachedEof ? { totalLines: lineNo } : {}),
          totalBytes,
          hasMore: stoppedEarly || !reachedEof,
          truncated,
          text: collected.join('\n'),
        });
      };

      const pushLine = (line: string) => {
        if (lineNo >= startLine && lineNo <= targetEndLine) {
          const remaining = maxResponseBytes - collectedBytes;
          if (remaining <= 0) {
            truncated = true;
            stoppedEarly = true;
            return false;
          }
          const lineBytes = Buffer.byteLength(line, 'utf8') + (collected.length > 0 ? 1 : 0);
          if (lineBytes > remaining) {
            const sliceBuf = Buffer.from(line, 'utf8').subarray(0, Math.max(0, remaining - (collected.length > 0 ? 1 : 0)));
            collected.push(sliceBuf.toString('utf8'));
            collectedBytes = maxResponseBytes;
            truncated = true;
            stoppedEarly = true;
            return false;
          }
          collected.push(line);
          collectedBytes += lineBytes;
        }
        return true;
      };

      stream.on('data', (chunk: Buffer | string) => {
        if (settled) return;
        const text = typeof chunk === 'string' ? chunk : decoder.write(chunk);
        let cursor = 0;
        while (cursor < text.length) {
          const nlIdx = text.indexOf('\n', cursor);
          if (nlIdx === -1) {
            if (lineNo >= startLine && lineNo <= targetEndLine) {
              const tail = text.slice(cursor);
              if (pending.length + tail.length > maxResponseBytes) {
                pending += tail.slice(0, Math.max(0, maxResponseBytes - pending.length));
                truncated = true;
                stoppedEarly = true;
                pushLine(pending);
                pending = '';
                stream.destroy();
                finish();
                return;
              }
              pending += tail;
            }
            break;
          }
          const segment = text.slice(cursor, nlIdx);
          const fullLine = lineNo >= startLine && lineNo <= targetEndLine ? pending + segment : '';
          pending = '';
          const ok = pushLine(fullLine.endsWith('\r') ? fullLine.slice(0, -1) : fullLine);
          lineNo += 1;
          cursor = nlIdx + 1;
          if (!ok || lineNo > targetEndLine) {
            stoppedEarly = true;
            stream.destroy();
            finish();
            return;
          }
        }
      });

      stream.on('end', () => {
        if (settled) return;
        // Match splitLines() used by source adapters and structure/target
        // coordinates. A final LF opens an empty logical line at EOF.
        pushLine(pending + decoder.end());
        reachedEof = true;
        finish();
      });

      stream.on('close', () => {
        if (!settled) finish();
      });

      stream.on('error', (err) => {
        if (settled) return;
        settled = true;
        reject(err);
      });
    });
  }

  private async streamCsvRangeFromBlob(
    blobPath: string,
    totalBytes: number,
    filename: string,
    range: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    const MAX_RESPONSE_BYTES = 512 * 1024;
    const fullCell = range.gridCell === true || range.gridCell === 'true';
    const dimensionsOnly = range.gridDimensions === true || range.gridDimensions === 'true';
    const searchQuery = typeof range.gridSearch === 'string' ? range.gridSearch.trim() : '';
    const filter = typeof range.gridFilter === 'string' ? range.gridFilter.trim() : '';
    if (filter && (searchQuery || fullCell)) throw new ArtifactError('INVALID_INPUT', 'Invalid filter request.', 400);
    // Stream a case-insensitive substring matcher independently of the value
    // response budget. A large field never needs to be retained to find a hit.
    const needle = [...Array.from(searchQuery || filter, ch => ch.toLowerCase()).join('')];
    const prefix = new Array<number>(needle.length).fill(0);
    for (let i=1,j=0;i<needle.length;i++) {
      while (j && needle[i]!==needle[j]) j=prefix[j-1];
      if (needle[i]===needle[j]) j++;
      prefix[i]=j;
    }
    const delimiter = filename.toLowerCase().endsWith('.tsv') ? '\t' : ',';
    const safeIndex = (value: unknown, fallback: number) => {
      const number = Number(value ?? fallback);
      return Number.isSafeInteger(number) && number >= 0 ? number : fallback;
    };
    const startRow = safeIndex(range.startRow, 0);
    const afterRow = safeIndex(range.afterRow, -1), afterCol = safeIndex(range.afterCol, -1);
    const targetEndRow = dimensionsOnly || searchQuery ? Number.MAX_SAFE_INTEGER
      : Math.max(startRow, safeIndex(range.endRow, startRow + 99));
    const startCol = safeIndex(range.startCol, 0);
    const requestedEndCol = range.endCol == null ? Number.MAX_SAFE_INTEGER
      : Math.max(startCol, safeIndex(range.endCol, startCol));
    if (fullCell && ([range.startRow, range.endRow, range.startCol, range.endCol].some(value => safeIndex(value, -1) < 0) ||
        Number(range.endRow) !== startRow || Number(range.endCol) !== startCol || dimensionsOnly || needle.length)) {
      throw new ArtifactError('INVALID_INPUT', 'Specify one cell to read its complete value.', 400);
    }
    const stream = fs.createReadStream(blobPath, { highWaterMark: 64 * 1024 });
    const decoder = new StringDecoder('utf8');
    let rowIndex = 0, observedMaxCols = 0, fieldCount = 0;
    let field = '', fieldHasValue = false;
    let csvState: 'field_start' | 'in_quoted' | 'after_closing_quote' | 'in_unquoted' = 'field_start';
    let expectLfAfterCr = false;
    let currentRow: string[] = [];
    const cellChunks: string[] = [];
    let cellBytes = 0;
    let cellText: string | null = null;
    const rows: string[][] = [];
    const sourceRows: number[] = [];
    let matchedRows = 0, rowMatches = false;
    let truncatedSourceRow: number | undefined;
    const visibleRow = () => filter ? matchedRows : rowIndex;
    // Count actual JSON bytes, including escaping, before retaining values.
    // Never emit a partial cell/row as if it were the persisted value.
    let collectedBytes = 2, rowBytes = 2, fieldBytes = 0, rowTruncated = false;
    let truncated = false, stoppedEarly = false, firstChar = true;
    const fitsField = (bytes:number) => collectedBytes + (rows.length?1:0) + rowBytes + (currentRow.length?1:0) + 2 + bytes <= MAX_RESPONSE_BYTES;
    let matchLength=0, fieldMatched=false;
    let firstMatch:{row:number;col:number}|null=null, nextMatch:{row:number;col:number}|null=null;
    const targetHashes = range.targetHashes === true || range.targetHashes === 'true';
    const hashOnly = range.hashOnly === true && targetHashes && !filter && !fullCell && !searchQuery && !dimensionsOnly;
    const valuesDigest = crypto.createHash('sha256').update('[');
    const headerDigest = crypto.createHash('sha256').update('[');
    let hashedRows = 0, hashedFields = 0;
    let headerFieldOpen = false;
    let hashRowOpen = false, hashFieldOpen = false;
    const HASH_FLUSH_CHARS = 4096;
    const MAX_SNIPPET_CHARS = 50_000;
    const snippetParts: string[] = [];
    let snippetChars = 0;
    const appendSnippet = (text: string) => {
      if (snippetChars >= MAX_SNIPPET_CHARS || !text) return;
      const remaining = MAX_SNIPPET_CHARS - snippetChars;
      const piece = text.length <= remaining ? text : text.slice(0, remaining);
      snippetParts.push(piece);
      snippetChars += piece.length;
    };
    const collectHeader = () => targetHashes && rowIndex === 0 && !filter;
    let headerField = '';
    const collectRow = () => !fullCell && !dimensionsOnly && !searchQuery && visibleRow() >= startRow && visibleRow() <= targetEndRow;
    const collectField = () => collectRow() && fieldCount >= startCol && fieldCount <= requestedEndCol;
    const isRequestedCell = () => fullCell && rowIndex === startRow && fieldCount === startCol;
    function ensureHashRowOpen() {
      if (!hashRowOpen) {
        valuesDigest.update(hashedRows ? ',[' : '[');
        if (hashedRows > 0) appendSnippet('\n');
        hashRowOpen = true;
      }
    }
    function append(ch: string) {
      fieldHasValue = true;
      if(needle.length&&!fieldMatched){
        for(const c of ch.toLowerCase()){
          while(matchLength&&needle[matchLength]!==c)matchLength=prefix[matchLength-1];
          if(needle[matchLength]===c)matchLength++;
          if(matchLength===needle.length){fieldMatched=true;break;}
        }
      }
      if (isRequestedCell()) {
        const cp = ch.codePointAt(0)!;
        const utf8Bytes = cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4;
        cellBytes += utf8Bytes;
        if (cellBytes > MAX_RESPONSE_BYTES) {
          throw new ArtifactError('RESPONSE_TOO_LARGE', 'セルの内容が読み取り上限を超えています。', 413);
        }
        field += ch;
        return;
      }
      if (collectHeader()) {
        if (!headerFieldOpen) {
          headerDigest.update(fieldCount ? ',"' : '"');
          headerFieldOpen = true;
        }
        headerField += ch;
        if (headerField.length >= HASH_FLUSH_CHARS) {
          headerDigest.update(JSON.stringify(headerField).slice(1, -1));
          headerField = '';
        }
      }
      if (hashOnly) {
        if (collectField()) {
          ensureHashRowOpen();
          if (!hashFieldOpen) {
            if (hashedFields > 0) appendSnippet('\t');
            valuesDigest.update(hashedFields++ ? ',"' : '"');
            hashFieldOpen = true;
          }
          field += ch;
          if (field.length >= HASH_FLUSH_CHARS) {
            appendSnippet(field);
            valuesDigest.update(JSON.stringify(field).slice(1, -1));
            field = '';
          }
        }
        return;
      }
      if (collectField() && !rowTruncated) {
        const cp=ch.codePointAt(0)!;
        const bytes=cp===34||cp===92||[8,9,10,12,13].includes(cp)?2:cp<32?6:cp<128?1:cp<2048?2:cp<65536?3:4;
        if (fitsField(fieldBytes+bytes)) {field+=ch;fieldBytes+=bytes;}
        else {rowTruncated=true;field='';}
      }
    }
    function commitField() {
      if (isRequestedCell()) {
        cellChunks.push(field);
        cellText = cellChunks.join('');
        stoppedEarly = true;
      }
      if(filter&&fieldMatched)rowMatches=true;
      if(searchQuery&&fieldMatched){
        const hit={row:rowIndex,col:fieldCount};
        firstMatch??=hit;
        if(rowIndex>afterRow||(rowIndex===afterRow&&fieldCount>afterCol)){
          nextMatch=hit;stoppedEarly=true;
        }
      }
      matchLength=0;fieldMatched=false;
      if (collectHeader()) {
        if (!headerFieldOpen) {
          headerDigest.update(fieldCount ? ',"' : '"');
        }
        if (headerField) {
          headerDigest.update(JSON.stringify(headerField).slice(1, -1));
          headerField = '';
        }
        headerDigest.update('"');
        headerFieldOpen = false;
      }
      if (hashOnly) {
        if (fieldCount === 0 && collectRow()) {
          ensureHashRowOpen();
        }
        if (collectField()) {
          ensureHashRowOpen();
          if (!hashFieldOpen) {
            if (hashedFields > 0) appendSnippet('\t');
            valuesDigest.update(hashedFields++ ? ',"' : '"');
          }
          if (field) {
            appendSnippet(field);
            valuesDigest.update(JSON.stringify(field).slice(1, -1));
          }
          valuesDigest.update('"');
          hashFieldOpen = false;
        }
      }
      if (!hashOnly && collectField()&&!rowTruncated) {
        if(fitsField(fieldBytes)){rowBytes+=(currentRow.length?1:0)+2+fieldBytes;currentRow.push(field);}
        else rowTruncated=true;
      }
      fieldCount++;
      field = ''; fieldBytes=0; fieldHasValue = false;
    }
    function commitRow(): boolean {
      commitField();
      observedMaxCols = Math.max(observedMaxCols, fieldCount);
      if (hashOnly && collectRow()) {
        ensureHashRowOpen();
        valuesDigest.update(']');
        hashRowOpen = false;
        hashedRows++;
        hashedFields = 0;
      } else if (collectRow() && (!filter || rowMatches)) {
        if (rowTruncated) {truncated = true; stoppedEarly = true; truncatedSourceRow = rowIndex;}
        else {
          collectedBytes += rowBytes+(rows.length?1:0);
          rows.push(currentRow);
          if (filter) sourceRows.push(rowIndex);
        }
      }
      if (rowMatches) matchedRows++;
      currentRow = []; rowBytes=2; rowTruncated=false; rowMatches=false; fieldCount = 0; rowIndex++;
      if (!targetHashes && visibleRow() > targetEndRow) stoppedEarly = true;
      return !stoppedEarly;
    }
    function feed(ch: string): boolean {
      if (expectLfAfterCr) {
        expectLfAfterCr = false;
        if (ch === '\n') return !stoppedEarly;
      }
      if (csvState === 'in_quoted') {
        if (ch === '"') {
          csvState = 'after_closing_quote';
        } else {
          append(ch);
        }
        return !stoppedEarly;
      }
      if (csvState === 'after_closing_quote') {
        if (ch === '"') {
          append('"');
          csvState = 'in_quoted';
        } else if (ch === delimiter) {
          commitField();
          csvState = 'field_start';
        } else if (ch === '\r') {
          csvState = 'field_start';
          expectLfAfterCr = true;
          return commitRow();
        } else if (ch === '\n') {
          csvState = 'field_start';
          return commitRow();
        } else {
          append(ch);
          csvState = 'in_unquoted';
        }
        return !stoppedEarly;
      }
      if (csvState === 'field_start') {
        if (ch === '"') {
          csvState = 'in_quoted';
          fieldHasValue = true;
        } else if (ch === delimiter) {
          commitField();
        } else if (ch === '\r') {
          expectLfAfterCr = true;
          return commitRow();
        } else if (ch === '\n') {
          return commitRow();
        } else {
          append(ch);
          csvState = 'in_unquoted';
        }
        return !stoppedEarly;
      }
      // csvState === 'in_unquoted'
      if (ch === delimiter) {
        commitField();
        csvState = 'field_start';
      } else if (ch === '\r') {
        csvState = 'field_start';
        expectLfAfterCr = true;
        return commitRow();
      } else if (ch === '\n') {
        csvState = 'field_start';
        return commitRow();
      } else {
        append(ch);
      }
      return !stoppedEarly;
    }
    // Preserve quoted CR/LF/CRLF verbatim while treating unquoted CR/LF/CRLF as record delimiters.
    // Count skipped rows/columns without retaining their values, even in huge files.
    function processText(text: string): boolean {
      for (const ch of text) {
        if (firstChar) { firstChar = false; if (ch === '\uFEFF') continue; }
        if (!feed(ch)) return false;
      }
      return true;
    }
    try {
      for await (const chunk of stream) {
        if (!processText(decoder.write(chunk as Buffer))) break;
        if (isRequestedCell() && field) {
          cellChunks.push(field);
          field = '';
        }
      }
      if (!stoppedEarly) {
        processText(decoder.end());
        if (!stoppedEarly && (fieldHasValue || fieldCount > 0)) commitRow();
      }
    } finally {
      stream.destroy();
    }
    if (hashOnly) return {
      totalRows: rowIndex, totalCols: observedMaxCols,
      headerHash: headerDigest.update(']').digest('hex'), valuesHash: valuesDigest.update(']').digest('hex'),
      snippet: snippetParts.join(''),
    };
    if (fullCell) return { cellText };
    if (searchQuery) return {match:nextMatch??firstMatch,totalBytes};
    if (dimensionsOnly) return { totalRows: visibleRow(), totalCols: observedMaxCols, totalBytes };
    const actualEndCol = Math.min(Math.max(0, observedMaxCols - 1), requestedEndCol);
    return {
      startRow,
      endRow: rows.length ? startRow + rows.length - 1 : Math.min(startRow, Math.max(0, visibleRow() - 1)),
      startCol, endCol: actualEndCol,
      ...(!stoppedEarly ? { totalRows: visibleRow() } : {}),
      totalCols: observedMaxCols, totalBytes, hasMore: stoppedEarly, truncated, rows,
      ...(filter ? { sourceRows, truncatedSourceRow } : {}),
      ...(targetHashes ? { headerHash: headerDigest.update(']').digest('hex') } : {}),
      valuesHash: crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex'),
    };
  }

  async readRange(userId: string, artifactId: string, range: Record<string, unknown>): Promise<Record<string, unknown>> {
    const pinned = this.openPinnedBlobMeta(userId, artifactId);
    try {
      const { artifact, revision, blobPath, sizeBytes } = pinned;
      const adapter = this.registry.resolve(artifact.filename, artifact.previewKind);
      const format = adapter.format;

      const inspectionChannel = getTargetInspectionChannelForRequest(format, range);
      if (inspectionChannel === 'worker_target_metadata') {
        const data = await inspectArtifactTarget<Record<string, unknown>>({
          file: artifact,
          range: format === 'media' ? { mediaStructure: true } : range,
          snapshot: { path: blobPath, sha256: revision.sha256, sizeBytes },
        });
        return { ...data, artifactId: artifact.id, revision: revision.revision, sha256: revision.sha256 };
      }

      if (inspectionChannel === 'worker_source_hashes') {
        const data = await inspectArtifactTarget<Record<string, unknown>>({
          file: artifact,
          range: {
            sourceTarget: true,
            startLine: Number(range.startLine),
            endLine: Number(range.endLine),
            ...(format === 'code' && (range.startCol !== undefined || range.endCol !== undefined)
              ? { startCol: Number(range.startCol), endCol: Number(range.endCol) } : {}),
          },
          snapshot: { path: blobPath, sha256: revision.sha256, sizeBytes },
        });
        return { ...data, artifactId: artifact.id, revision: revision.revision, sha256: revision.sha256 };
      }

      if (inspectionChannel === 'stream_csv_hash_only') {
        const slice = range.axis === 'row' || range.axis === 'col';
        if (slice) {
          const start = Number(range.start), end = Number(range.end);
          if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) {
            throw new ArtifactError('INVALID_INPUT', 'Invalid CSV row or column range.', 400);
          }
          const bounds = range.axis === 'row'
            ? { startRow: start, endRow: end }
            : { startCol: start, endCol: end, endRow: Number.MAX_SAFE_INTEGER };
          const data = await this.streamCsvRangeFromBlob(blobPath, sizeBytes, artifact.filename, { ...bounds, targetHashes: true, hashOnly: true });
          const limit = range.axis === 'row' ? Number(data.totalRows) : Number(data.totalCols);
          const target = !data.truncated && end < limit ? {
            axis: range.axis, start, end, expectedRowCount: data.totalRows, expectedColCount: data.totalCols,
            expectedHeaderHash: data.headerHash, expectedRangeValuesHash: data.valuesHash,
          } : null;
          return { target, snippet: target ? data.snippet : undefined, artifactId: artifact.id, revision: revision.revision, sha256: revision.sha256 };
        }
        const startRow = Number(range.startRow), endRow = Number(range.endRow);
        const startCol = Number(range.startCol), endCol = Number(range.endCol);
        if (
          !Number.isSafeInteger(startRow) || !Number.isSafeInteger(endRow) || startRow < 0 || endRow < startRow ||
          !Number.isSafeInteger(startCol) || !Number.isSafeInteger(endCol) || startCol < 0 || endCol < startCol
        ) {
          throw new ArtifactError('INVALID_INPUT', 'Invalid CSV cell range.', 400);
        }
        const data = await this.streamCsvRangeFromBlob(blobPath, sizeBytes, artifact.filename, {
          startRow, endRow, startCol, endCol, targetHashes: true, hashOnly: true,
        });
        const totalRows = Number(data.totalRows);
        const totalCols = Number(data.totalCols);
        const target = !data.truncated && endRow < totalRows && endCol < totalCols ? {
          startRow, endRow, startCol, endCol,
          expectedRowCount: totalRows, expectedColCount: totalCols,
          expectedHeaderHash: data.headerHash, expectedRangeValuesHash: data.valuesHash,
        } : null;
        return { target, snippet: target ? data.snippet : undefined, artifactId: artifact.id, revision: revision.revision, sha256: revision.sha256 };
      }

      if (isDocumentFormat(format) && ['xlsx', 'docx', 'pptx', 'pdf'].includes(format)) {
        if (this.documentWorker.available) {
          if (sizeBytes > DOCUMENT_WORKER_MAX_INPUT_BYTES) {
            throw new ArtifactError('DOC_WORKER_INPUT_TOO_LARGE', 'Document input exceeds the worker size limit.', 413);
          }
          const data = JSON.parse(
            (await this.documentWorker.run(format, artifact.filename, { path: blobPath, sizeBytes }, { action: 'range', range })).toString('utf8')
          ) as Record<string, unknown>;
          return { ...data, artifactId: artifact.id, revision: revision.revision, sha256: revision.sha256 };
        }
        if ((format === 'docx' && /\.docx$/i.test(artifact.filename)) ||
            (format === 'xlsx' && /\.xlsx$/i.test(artifact.filename))) {
          const fallback = await inspectArtifactTarget<Record<string, unknown>>({
            file: artifact,
            range,
            snapshot: { path: blobPath, sha256: revision.sha256, sizeBytes },
            maxBytes: DOCUMENT_WORKER_MAX_INPUT_BYTES,
          });
          return { ...fallback, artifactId: artifact.id, revision: revision.revision, sha256: revision.sha256 };
        }
        try {
          const fallback = adapter.readRange(Buffer.alloc(0), range, artifact);
          return { ...fallback, artifactId: artifact.id, revision: revision.revision, sha256: revision.sha256 };
        } catch (err) {
          if (
            err instanceof ArtifactError &&
            err.code === 'UNSUPPORTED_OPERATION' &&
            this.governor.getRuntimeProfile() !== 'base_chatui' &&
            this.sandboxWorker.getIsolationStatus() === 'sandbox_required_blocked'
          ) {
            throw new ArtifactError(
              'SANDBOX_REQUIRED',
              '外部ドキュメントワーカーの実行には bubblewrap (bwrap) サンドボックスが必要です。開発/CI環境で明示許可する場合のみ ALLOW_UNSANDBOXED_DOC_WORKERS=1 を設定してください。',
              503
            );
          }
          throw err;
        }
      }

      if (format === 'csv') {
        const data = await this.streamCsvRangeFromBlob(blobPath, sizeBytes, artifact.filename, range);
        return { ...data, artifactId: artifact.id, revision: revision.revision, sha256: revision.sha256 };
      }

      if (['code', 'markdown', 'html', 'svg', 'mermaid', 'diff'].includes(format)) {
        const data = range.offsetBytes !== undefined
          ? this.readByteRangeFromBlob(blobPath, sizeBytes, range)
          : await this.streamLineRangeFromBlob(blobPath, sizeBytes, range);
        return { ...data, artifactId: artifact.id, revision: revision.revision, sha256: revision.sha256 };
      }

      const fallback = adapter.readRange(Buffer.alloc(0), range, artifact);
      return { ...fallback, artifactId: artifact.id, revision: revision.revision, sha256: revision.sha256 };
    } finally {
      pinned.releasePin();
    }
  }

  async openCsvCellStream(
    userId: string,
    artifactId: string,
    range: Record<string, unknown>
  ): Promise<
    | { found: true; stream: Readable; revision: number; sha256: string }
    | { found: false; revision: number; sha256: string }
    | null
  > {
    const pinned = this.openPinnedBlobMeta(userId, artifactId);
    let ownershipTransferred = false;
    try {
      const { artifact, revision, blobPath } = pinned;
      const adapter = this.registry.resolve(artifact.filename, artifact.previewKind);
      if (adapter.format !== 'csv') return null;

      const safeIndex = (value: unknown, fallback: number) => {
        const number = Number(value ?? fallback);
        return Number.isSafeInteger(number) && number >= 0 ? number : fallback;
      };
      const dimensionsOnly = range.gridDimensions === true || range.gridDimensions === 'true';
      const searchQuery = typeof range.gridSearch === 'string' ? range.gridSearch.trim() : '';
      const filter = typeof range.gridFilter === 'string' ? range.gridFilter.trim() : '';
      const startRow = safeIndex(range.startRow, -1);
      const endRow = safeIndex(range.endRow, -1);
      const startCol = safeIndex(range.startCol, -1);
      const endCol = safeIndex(range.endCol, -1);
      if (
        startRow < 0 ||
        endRow !== startRow ||
        startCol < 0 ||
        endCol !== startCol ||
        dimensionsOnly ||
        searchQuery.length > 0 ||
        filter.length > 0
      ) {
        throw new ArtifactError('INVALID_INPUT', 'Specify one cell to read its complete value.', 400);
      }

      const delimiter = artifact.filename.toLowerCase().endsWith('.tsv') ? '\t' : ',';
      const CHUNK_FLUSH_CHARS = 16_384;

      async function* streamCell(): AsyncGenerator<string> {
        const fileStream = fs.createReadStream(blobPath, { highWaterMark: 64 * 1024 });
        const decoder = new StringDecoder('utf8');
        let rowIndex = 0;
        let fieldCount = 0;
        let fieldHasValue = false;
        let csvState: 'field_start' | 'in_quoted' | 'after_closing_quote' | 'in_unquoted' = 'field_start';
        let expectLfAfterCr = false;
        let firstChar = true;
        let stoppedEarly = false;
        let outBuf = '';
        let emittedAnyForCell = false;

        const isRequestedCell = () => rowIndex === startRow && fieldCount === startCol;
        const pendingYields: string[] = [];

        function flushOutBuf(forceEmpty = false) {
          if (outBuf.length > 0 || (forceEmpty && !emittedAnyForCell)) {
            pendingYields.push(outBuf);
            outBuf = '';
            emittedAnyForCell = true;
          }
        }

        function append(ch: string) {
          fieldHasValue = true;
          if (isRequestedCell()) {
            outBuf += ch;
            if (outBuf.length >= CHUNK_FLUSH_CHARS) flushOutBuf();
          }
        }

        function commitField() {
          if (isRequestedCell()) {
            flushOutBuf(true);
            stoppedEarly = true;
          }
          fieldCount++;
          fieldHasValue = false;
        }

        function commitRow(): boolean {
          commitField();
          fieldCount = 0;
          rowIndex++;
          if (rowIndex > startRow) stoppedEarly = true;
          return !stoppedEarly;
        }

        function feed(ch: string): boolean {
          if (expectLfAfterCr) {
            expectLfAfterCr = false;
            if (ch === '\n') return !stoppedEarly;
          }
          if (csvState === 'in_quoted') {
            if (ch === '"') {
              csvState = 'after_closing_quote';
            } else {
              append(ch);
            }
            return !stoppedEarly;
          }
          if (csvState === 'after_closing_quote') {
            if (ch === '"') {
              append('"');
              csvState = 'in_quoted';
            } else if (ch === delimiter) {
              commitField();
              csvState = 'field_start';
            } else if (ch === '\r') {
              csvState = 'field_start';
              expectLfAfterCr = true;
              return commitRow();
            } else if (ch === '\n') {
              csvState = 'field_start';
              return commitRow();
            } else {
              append(ch);
              csvState = 'in_unquoted';
            }
            return !stoppedEarly;
          }
          if (csvState === 'field_start') {
            if (ch === '"') {
              fieldHasValue = true;
              csvState = 'in_quoted';
            } else if (ch === delimiter) {
              commitField();
            } else if (ch === '\r') {
              expectLfAfterCr = true;
              return commitRow();
            } else if (ch === '\n') {
              return commitRow();
            } else {
              append(ch);
              csvState = 'in_unquoted';
            }
            return !stoppedEarly;
          }
          // csvState === 'in_unquoted'
          if (ch === delimiter) {
            commitField();
            csvState = 'field_start';
          } else if (ch === '\r') {
            csvState = 'field_start';
            expectLfAfterCr = true;
            return commitRow();
          } else if (ch === '\n') {
            csvState = 'field_start';
            return commitRow();
          } else {
            append(ch);
          }
          return !stoppedEarly;
        }

        function processText(text: string): boolean {
          for (const ch of text) {
            if (firstChar) {
              firstChar = false;
              if (ch === '\uFEFF') continue;
            }
            if (!feed(ch)) return false;
          }
          return true;
        }

        try {
          for await (const chunk of fileStream) {
            const keepGoing = processText(decoder.write(chunk as Buffer));
            if (isRequestedCell() && outBuf.length > 0) flushOutBuf();
            while (pendingYields.length > 0) {
              yield pendingYields.shift()!;
            }
            if (!keepGoing) break;
          }
          if (!stoppedEarly) {
            processText(decoder.end());
            if (!stoppedEarly && (fieldHasValue || fieldCount > 0)) commitRow();
            while (pendingYields.length > 0) {
              yield pendingYields.shift()!;
            }
          }
        } finally {
          fileStream.destroy();
          pinned.releasePin();
        }
      }

      ownershipTransferred = true;
      const iter = streamCell();
      const first = await iter.next();
      if (first.done) {
        return { found: false, revision: revision.revision, sha256: revision.sha256 };
      }
      const readable = Readable.from(
        (async function* () {
          try {
            if (first.value.length > 0) yield first.value;
            for await (const piece of iter) {
              if (piece.length > 0) yield piece;
            }
          } finally {
            await iter.return(undefined);
          }
        })()
      );
      return { found: true, stream: readable, revision: revision.revision, sha256: revision.sha256 };
    } finally {
      if (!ownershipTransferred) {
        pinned.releasePin();
      }
    }
  }

  async readXlsxDraftRange(userId: string, artifactId: string, draft: {
    expectedRevision: number; sheetName: string; rangeA1: string; operations: AdapterOperation[];
  }, assertAuthorized: () => void | Promise<void>): Promise<Record<string, unknown>> {
    await assertAuthorized();
    const { artifact, revision, bytes } = this.readCurrentRevision(userId, artifactId, DOCUMENT_WORKER_MAX_INPUT_BYTES);
    if (!/\.xlsx$/i.test(artifact.filename)) {
      throw unsupportedOperationError('read_range', 'unsupported_by_format', 'An XLSX workbook is required.');
    }
    if (revision.revision !== draft.expectedRevision) {
      throw new ArtifactError('ARTIFACT_CONFLICT', 'ファイルが更新されました。', 409);
    }
    const { operations, sheetName, rangeA1 } = draft;
    const result = await this.documentWorker.run('xlsx', artifact.filename, bytes, {
      action: 'xlsx_draft_range', operations, sheetName, rangeA1,
    });
    await assertAuthorized();
    return { ...JSON.parse(result.toString('utf8')), artifactId, revision: revision.revision, sha256: revision.sha256 };
  }

  /** Revision-pinned, read-only document preview using the isolated document worker.
   * No exported artifact or workspace mutation is created.
   */
  async renderOfficePreviewPdf(userId: string, artifactId: string, revisionNumber: number): Promise<string> {
    const pinned = this.getRevisionContentBlob(userId, artifactId, revisionNumber);
    const { artifact, revision } = pinned;
    const format = this.registry.resolve(artifact.filename, artifact.previewKind).format;
    if (format !== 'docx' && format !== 'xlsx') {
      throw unsupportedOperationError('export:pdf', 'unsupported_by_format', 'A DOCX or XLSX snapshot is required.');
    }
    if (!this.documentWorker.available) {
      if (this.governor.getRuntimeProfile() !== 'base_chatui' && this.sandboxWorker.getIsolationStatus() === 'sandbox_required_blocked') {
        throw new ArtifactError(
          'SANDBOX_REQUIRED',
          '外部ドキュメントワーカーの実行には bubblewrap (bwrap) サンドボックスが必要です。開発/CI環境で明示許可する場合のみ ALLOW_UNSANDBOXED_DOC_WORKERS=1 を設定してください。',
          503
        );
      }
      throw unsupportedOperationError('export:pdf', 'disabled_by_resource_tier', 'Document runtime is unavailable.');
    }
    const snapshot = this.readRevisionSnapshot(pinned, DOCUMENT_WORKER_MAX_INPUT_BYTES);
    const converted = await this.renderCache.getOrRender({
      keyInput: {
        artifactId, revision: revision.revision, sha256: revision.sha256,
        dependencyManifestHash: revision.dependencyManifestHash, variant: `${format}_view_pdf`,
        engineVersion: 'document-worker-v1',
      },
      ext: '.pdf',
      produce: async (output) => {
        const pdf = await this.documentWorker.run(format, artifact.filename, snapshot.bytes, { action: 'export', targetFormat: 'pdf' });
        if (pdf.length < 8 || pdf.length > DOCUMENT_WORKER_MAX_INPUT_BYTES || pdf.subarray(0, 5).toString('ascii') !== '%PDF-') return false;
        fs.writeFileSync(output, pdf, { mode: 0o600 });
        return true;
      },
    });
    if (!converted) throw new ArtifactError('CONVERSION_UNAVAILABLE', '文書のページ表示に失敗しました。読取表示をご利用ください。', 422);
    return converted;
  }

  /** Render an edited sprite from an isolated copy without publishing any revision.
   * The regular edit transaction commits bytes and emits revision events.
   */
  async renderPptxDraftSprite(userId: string, artifactId: string, draft: {
    expectedRevision: number; pageIndex: number; shapeId: number; cropSprite?: boolean; text?: string;
    boundsPt?: [number, number, number, number];
    style?: {bold?:boolean;italic?:boolean;fontSizePt?:number;fontColor?:string;fill?:string};
    cells?: Array<{row:number;column:number;text:string}>;
  }, assertAuthorized?: () => void | Promise<void>): Promise<{png: Buffer; revision: number; sha256: string}> {
    await assertAuthorized?.();
    const snapshot = this.readCurrentRevision(userId, artifactId, DOCUMENT_WORKER_MAX_INPUT_BYTES);
    const {artifact, revision, bytes} = snapshot;
    if (this.registry.resolve(artifact.filename, artifact.previewKind).format !== 'pptx' ||
        documentFormatConstraint('pptx', artifact.filename, 'edit', artifact.previewKind)) {
      throw unsupportedOperationError('render_png', 'unsupported_by_format', 'Editable PPTX required.');
    }
    if (revision.revision !== draft.expectedRevision) {
      throw new ArtifactError('ARTIFACT_CONFLICT', 'ファイルが更新されました。', 409);
    }
    const validBounds = draft.boundsPt === undefined ||
      (draft.boundsPt.length === 4 && draft.boundsPt.every(Number.isFinite) &&
        Math.abs(draft.boundsPt[0]) <= 14400 && Math.abs(draft.boundsPt[1]) <= 14400 &&
        draft.boundsPt[2] >= 1 && draft.boundsPt[2] <= 14400 && draft.boundsPt[3] >= 1 && draft.boundsPt[3] <= 14400);
    if (!Number.isInteger(draft.pageIndex) || draft.pageIndex < 0 ||
        !Number.isSafeInteger(draft.shapeId) || draft.shapeId < 1 || !validBounds ||
        (draft.text !== undefined && (typeof draft.text !== 'string' || draft.text.length > 20000)) ||
        (draft.cells?.some(cell=>!Number.isSafeInteger(cell.row)||cell.row<0||
          !Number.isSafeInteger(cell.column)||cell.column<0||typeof cell.text!=='string'||cell.text.length>20_000)) ||
        (draft.text === undefined && draft.boundsPt === undefined && draft.style === undefined && !draft.cells?.length)) {
      throw new ArtifactError('INVALID_INPUT', 'Invalid draft sprite request.', 400);
    }
    const structure = JSON.parse((await this.documentWorker.run('pptx', artifact.filename, bytes, {action:'structure'})).toString('utf8')) as {slides?:Array<{part:string}>};
    const slidePart = structure.slides?.[draft.pageIndex]?.part;
    if (!slidePart) throw new ArtifactError('INVALID_INPUT', 'Selected slide is unavailable.', 400);
    const operations: AdapterOperation[] = [];
    if (draft.text !== undefined) operations.push({op:'pptx.set_shape_text', slidePart, shapeId:draft.shapeId, text:draft.text});
    if (draft.boundsPt !== undefined) operations.push({op:'pptx.set_shape_bounds', slidePart, shapeId:draft.shapeId, boundsPt:draft.boundsPt});
    for(const {row,column,text} of draft.cells??[]){
      operations.push({op:'pptx.set_table_cell',slidePart,shapeId:draft.shapeId,row,column,text});
    }
    if(draft.style!==undefined){
      const {bold,italic,fontSizePt,fontColor,fill}=draft.style;
      if(Object.keys(draft.style).some(k=>!['bold','italic','fontSizePt','fontColor','fill'].includes(k))||
        (bold!==undefined&&typeof bold!=='boolean')||(italic!==undefined&&typeof italic!=='boolean')||
        (fontSizePt!==undefined&&(!Number.isFinite(fontSizePt)||fontSizePt<6||fontSizePt>200))||
        [fontColor,fill].some(v=>v!==undefined&&!/^#[0-9a-fA-F]{6}$/.test(v))){
        throw new ArtifactError('INVALID_INPUT','Invalid draft style.',400);
      }
      operations.push({op:'pptx.set_shape_style',slidePart,shapeId:draft.shapeId,...draft.style});
    }
    await assertAuthorized?.();
    const edited = await this.documentWorker.run('pptx', artifact.filename, bytes, {action:'edit',operations});
    await assertAuthorized?.();
    const png = await this.documentWorker.run('pptx', artifact.filename, edited, {action:'render',pageIndex:draft.pageIndex,variant:'sprite',shapeId:draft.shapeId,cropSprite:draft.cropSprite});
    await assertAuthorized?.();
    this.assertRenderPng(png);
    return {png,revision:revision.revision,sha256:revision.sha256};
  }

  /** Render the selected slide after applying the ordered draft to an isolated copy. */
  async renderPptxDraftSlide(userId:string,artifactId:string,draft:{
    expectedRevision:number;pageIndex:number;operation?:AdapterOperation;operations?:AdapterOperation[];
    variant?:'background'|'sprite';draftShapeKey?:string;
  },assertAuthorized?:()=>void|Promise<void>):Promise<{png:Buffer;revision:number;sha256:string}>{
    await assertAuthorized?.();
    const {artifact,revision,bytes}=this.readCurrentRevision(userId,artifactId,DOCUMENT_WORKER_MAX_INPUT_BYTES);
    if(this.registry.resolve(artifact.filename,artifact.previewKind).format!=='pptx'||
      documentFormatConstraint('pptx',artifact.filename,'edit',artifact.previewKind)){
      throw unsupportedOperationError('render_png','unsupported_by_format','Editable PPTX required.');
    }
    if(revision.revision!==draft.expectedRevision)throw new ArtifactError('ARTIFACT_CONFLICT','ファイルが更新されました。',409);
    if(!Number.isSafeInteger(draft.pageIndex)||draft.pageIndex<0)throw new ArtifactError('INVALID_INPUT','Invalid slide index.',400);
    const structure=JSON.parse((await this.documentWorker.run('pptx',artifact.filename,bytes,{action:'structure'})).toString('utf8')) as {slides?:Array<{part:string}>;layouts?:Array<{part:string}>};
    if (draft.operations) {
      const parts = new Set(structure.slides?.map(slide => slide.part));
      const layouts = new Set(structure.layouts?.map(layout => layout.part));
      const slides = [...parts];
      const draftSlideKeys = new Set<string>();
      for (const op of draft.operations) {
        const index = Number(op.index);
        switch (op.op) {
          case 'pptx.add_slide': {
            const key = typeof op.draftSlideKey === 'string' ? op.draftSlideKey : '';
            if (!layouts.has(String(op.layoutPart)) || index > slides.length || (key && draftSlideKeys.has(key))) {
              throw new ArtifactError('INVALID_INPUT','Invalid slide insertion.',400);
            }
            if (key) draftSlideKeys.add(key);
            slides.splice(index, 0, key);
            break;
          }
          case 'pptx.remove_slide':
            if (slides.length <= 1 || index >= slides.length) throw new ArtifactError('INVALID_INPUT','Cannot remove this slide.',400);
            slides.splice(index, 1);
            break;
          case 'pptx.reorder_slide': {
            const destination = Number(op.toIndex);
            if (index >= slides.length || destination >= slides.length) throw new ArtifactError('INVALID_INPUT','Invalid destination slide.',400);
            slides.splice(destination, 0, slides.splice(index, 1)[0]);
            break;
          }
          default: {
            const validTarget = typeof op.draftSlideKey === 'string'
              ? op.slidePart === undefined && slides.includes(op.draftSlideKey)
              : parts.has(String(op.slidePart));
            if (!validTarget) throw new ArtifactError('INVALID_INPUT','Slide identity mismatch.',400);
          }
        }
      }
      if (draft.pageIndex >= slides.length) throw new ArtifactError('INVALID_INPUT','Selected slide is unavailable.',400);
      await assertAuthorized?.();
      let png: Buffer;
      if (draft.variant) {
        png = await this.documentWorker.run('pptx', artifact.filename, bytes, {
          action:'pptx_draft_layer', operations:draft.operations, pageIndex:draft.pageIndex,
          variant:draft.variant, draftShapeKey:draft.draftShapeKey,
        });
      } else {
        const edited = await this.documentWorker.run('pptx', artifact.filename, bytes, {action:'edit',operations:draft.operations});
        await assertAuthorized?.();
        png = await this.documentWorker.run('pptx', artifact.filename, edited, {action:'render',pageIndex:draft.pageIndex});
      }
      await assertAuthorized?.(); this.assertRenderPng(png);
      return {png,revision:revision.revision,sha256:revision.sha256};
    }
    const slides=structure.slides??[],slidePart=slides[draft.pageIndex]?.part;
    if(!slidePart)throw new ArtifactError('INVALID_INPUT','Selected slide is unavailable.',400);
    const input=draft.operation;
    if(!input)throw new ArtifactError('INVALID_INPUT','A draft operation is required.',400);
    let operation:AdapterOperation,outputIndex=draft.pageIndex;
    switch(input.op){
      case 'pptx.add_shape':case 'pptx.add_image':case 'pptx.add_table':{
        // Route schema bounds the payload. Rebind target identity server-side.
        if(input.slidePart!==slidePart)throw new ArtifactError('INVALID_INPUT','Slide identity mismatch.',400);
        operation=input;break;
      }
      case 'pptx.remove_shape':{
        if(input.slidePart!==slidePart||!Number.isSafeInteger(input.shapeId)||Number(input.shapeId)<1)throw new ArtifactError('INVALID_INPUT','Invalid shape selection.',400);
        operation={op:input.op,slidePart,shapeId:input.shapeId};break;
      }
      case 'pptx.add_slide':{
        if(input.index!==draft.pageIndex+1||!structure.layouts?.some(layout=>layout.part===input.layoutPart))throw new ArtifactError('INVALID_INPUT','Invalid slide layout or insertion index.',400);
        outputIndex=draft.pageIndex+1;
        operation={op:input.op,index:outputIndex,layoutPart:input.layoutPart};break;
      }
      case 'pptx.remove_slide':{
        if(input.index!==draft.pageIndex||slides.length<2)throw new ArtifactError('INVALID_INPUT','Cannot remove this slide.',400);
        outputIndex=Math.min(draft.pageIndex,slides.length-2);operation={op:input.op,index:draft.pageIndex};break;
      }
      case 'pptx.reorder_slide':{
        const to=Number(input.toIndex);
        if(input.index!==draft.pageIndex||!Number.isInteger(to)||to<0||to>=slides.length)throw new ArtifactError('INVALID_INPUT','Invalid destination slide.',400);
        outputIndex=to;operation={op:input.op,index:draft.pageIndex,toIndex:to};break;
      }
      default:throw new ArtifactError('INVALID_INPUT','Unsupported preview operation.',400);
    }
    await assertAuthorized?.();
    const edited=await this.documentWorker.run('pptx',artifact.filename,bytes,{action:'edit',operations:[operation]});
    await assertAuthorized?.();
    const png=await this.documentWorker.run('pptx',artifact.filename,edited,{action:'render',pageIndex:outputIndex});
    await assertAuthorized?.();this.assertRenderPng(png);
    return {png,revision:revision.revision,sha256:revision.sha256};
  }

  async renderPng(
    userId: string,
    artifactId: string,
    options: { pageIndex?: number; timeSeconds?: number; frameSample?: {timestampSec: number; sha256: string}; variant?: 'background' | 'sprite'; shapeId?: number; cropSprite?: boolean; region?: { x: number; y: number; width: number; height: number; unit?: 'norm' | 'px' | 'pt' } } = {},
    expectedRevision?: number,
  ): Promise<{ png: Buffer; revision: number; sha256: string }> {
    const artifact = this.db.getArtifact(userId, artifactId);
    if (!artifact) throw new ArtifactError('NOT_FOUND', 'Artifact not found.', 404);
    const format = this.registry.resolve(artifact.filename, artifact.previewKind).format;
    if (options.variant && (format !== 'pptx' || (options.variant === 'sprite' && options.shapeId === undefined))) {
      throw new ArtifactError('INVALID_RENDER_VARIANT', 'Choose a PPTX slide and shape for the requested rendition.', 422);
    }
    if (options.cropSprite && (options.variant !== 'sprite' || options.region)) {
      throw new ArtifactError('INVALID_RENDER_VARIANT', 'Crop-to-ink requires a sprite without a region.', 422);
    }
    if (options.region) {
      const { x, y, width, height, unit = 'norm' } = options.region;
      if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0 || x < 0 || y < 0) {
        throw new ArtifactError('INVALID_RENDER_REGION', 'Render region requires finite non-negative x, y and positive width, height.', 400);
      }
      if (unit === 'norm' && (x >= 1 || y >= 1 || x + width > 1.001 || y + height > 1.001)) {
        throw new ArtifactError('INVALID_RENDER_REGION', 'Normalized render region must fall within [0, 1].', 400);
      }
    }
    if (!isDocumentFormat(format) && !isWebRenderFormat(format) && format !== 'svg' && format !== 'csv') {
      throw unsupportedOperationError('render_png', 'unsupported_by_format', 'PNG rendering is unavailable for this format.');
    }
    const constraint = documentFormatConstraint(format, artifact.filename, 'render_png', artifact.previewKind);
    if (constraint) throw unsupportedOperationError('render_png', 'unsupported_by_format', constraint);
    const snapshot = this.readCurrentRevision(userId, artifactId, DOCUMENT_WORKER_MAX_INPUT_BYTES);
    if (expectedRevision !== undefined && snapshot.revision.revision !== expectedRevision) {
      throw artifactConflictError('描画対象の版が変更されました。', { artifactId, expectedRevision });
    }
    const source = snapshot.bytes;
    const cachedPath = await this.renderCache.getOrRender({
      keyInput: {
        artifactId: snapshot.artifact.id,
        revision: snapshot.revision.revision,
        sha256: snapshot.revision.sha256,
        dependencyManifestHash: snapshot.revision.dependencyManifestHash,
        variant: options.variant ? `png_${options.variant}` : 'png',
        pageOrSlide: options.pageIndex ?? (options.timeSeconds !== undefined ? `t:${options.timeSeconds}` : null),
        engineVersion: `doc-worker-${format}-v1`,
        fontConfigHash: this.renderCache.getFontConfigHash(),
        renderOptions: {
          shapeId: options.shapeId ?? null,
          cropSprite: options.cropSprite ?? false,
          region: options.region ?? null,
          frameSample: options.frameSample ?? null,
          timeSeconds: options.timeSeconds ?? null,
        },
      },
      ext: '.png',
      rethrowErrors: true,
      produce: async (tmpTargetPath) => {
        const dependencies = isWebRenderFormat(format) || format === 'svg'
          ? this.readRenderDependencies(snapshot.artifact, snapshot.revision.revision, DOCUMENT_WORKER_MAX_INPUT_BYTES - source.length)
          : [];
        const rendered = artifact.mimeType === 'image/png' && !this.documentWorker.available && !options.region
          ? source
          : await this.documentWorker.run(format, artifact.filename, source, { action: 'render', ...options }, [], { entry: artifact.relPath, dependencies });
        this.assertRenderPng(rendered);
        fs.writeFileSync(tmpTargetPath, rendered);
        return true;
      },
    });
    if (!cachedPath) {
      throw new ArtifactError('INVALID_RENDER_IMAGE', 'PNG rendering failed.', 422);
    }
    const png = fs.readFileSync(cachedPath);
    this.assertRenderPng(png);
    return { png, revision: snapshot.revision.revision, sha256: snapshot.revision.sha256 };
  }

  private assertRenderPng(png: Buffer): void {
    if (png.length < 24 || png.length > 16 * 1024 * 1024 ||
      !png.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ||
      png.toString('ascii', 12, 16) !== 'IHDR' ||
      png.readUInt32BE(16) < 1 || png.readUInt32BE(16) > 8192 ||
      png.readUInt32BE(20) < 1 || png.readUInt32BE(20) > 8192) {
      throw new ArtifactError('INVALID_RENDER_IMAGE', 'Invalid or oversized PNG.', 422);
    }
  }

  async verifyArtifact(
    userId: string,
    artifactId: string,
    options?: DocumentVerifyOptions
  ): Promise<AdapterVerifyResult> {
    const artifact = this.db.getArtifact(userId, artifactId);
    if (!artifact) throw new ArtifactError('NOT_FOUND', '成果物が見つかりません。', 404);
    const adapter = this.registry.resolve(artifact.filename, artifact.previewKind);
    const format = adapter.format;
    const snapshot = this.getCurrentRevisionSnapshot(userId, artifactId);
    const { revision } = snapshot;
    const identity = { revision: revision.revision, sha256: revision.sha256 };
    const browser = (format === 'html' || format === 'svg') && this.documentWorker.browserVerificationAvailable;
    const textLimit = browser ? WEB_VERIFY_MAX_INPUT_BYTES : MAX_TEXT_VERIFY_BYTES;
    const checkIds = format === 'code' ? codeVerificationChecks(artifact.filename)
      : format === 'html' ? HTML_VERIFICATION_CHECKS
        : format === 'svg' ? SVG_VERIFICATION_CHECKS : undefined;
    if (checkIds && snapshot.sizeBytes > textLimit) {
      return {
        ...skippedTextVerification(checkIds, `Source exceeds the ${textLimit}-byte verification budget.`),
        ...identity,
      };
    }
    const maxBytes = checkIds ? textLimit : isDocumentFormat(format) ? DOCUMENT_WORKER_MAX_INPUT_BYTES : undefined;
    const { bytes: buf } = this.readRevisionSnapshot(snapshot, maxBytes);
    if (this.documentWorker.available && isDocumentFormat(format)) {
      let compareDocument: Buffer | undefined;
      if (format === 'pdf' && revision.revision > 1) {
        const previousRev = this.db.db
          .prepare('SELECT blob_sha256 FROM artifact_revisions WHERE artifact_id = ? AND revision = ?')
          .get(artifactId, revision.revision - 1) as { blob_sha256: string | null } | undefined;
        if (previousRev?.blob_sha256) {
          const prevBytes = this.blobManager.readBlob(userId, previousRev.blob_sha256);
          if (prevBytes && prevBytes.length <= DOCUMENT_WORKER_MAX_INPUT_BYTES - buf.length) {
            compareDocument = prevBytes;
          }
        }
      }
      try {
        return {
          ...JSON.parse((await this.documentWorker.run(
            format, artifact.filename, buf, { action: 'verify', ...(options ? { options } : {}) }, [],
            compareDocument ? { entry: artifact.relPath, dependencies: [], compareDocument } : undefined
          )).toString('utf8')),
          ...identity,
        };
      } catch (error) {
        if (!(error instanceof ArtifactError) || error.code !== 'DOCUMENT_WORKER_REJECTED') throw error;
        return { ...identity, ok: false, issues: [{ severity: 'error', code: error.code, message: error.message }] };
      }
    }
    if (format === 'mermaid' && this.documentWorker.fullWebRuntimeAvailable) {
      try {
        const parsedReport = JSON.parse(
          (await this.documentWorker.run('mermaid', artifact.filename, buf, { action: 'verify' })).toString('utf8')
        ) as AdapterVerifyResult;
        return { ...parsedReport, ...identity };
      } catch (error) {
        if (!(error instanceof ArtifactError) || error.code !== 'DOCUMENT_WORKER_REJECTED') throw error;
      }
    }
    let verifyMeta: Parameters<typeof adapter.verify>[1] = artifact;
    if (format === 'html') {
      const depRows = this.db.db
        .prepare(
          `SELECT rel_path, status
           FROM artifact_revision_deps
           WHERE user_id = ? AND artifact_id = ? AND revision = ?
           LIMIT ?`
        )
        .all(userId, artifactId, revision.revision, MAX_VERIFY_NODES + 1) as Array<{
        rel_path: string;
        status: 'present' | 'missing' | 'outside_root';
      }>;
      verifyMeta = {
        ...artifact,
        dependencyManifestTruncated: depRows.length > MAX_VERIFY_NODES,
        dependencies: depRows.slice(0, MAX_VERIFY_NODES).map((row) => ({ relPath: row.rel_path, status: row.status })),
      };
    }
    const staticReport = adapter.verify(buf, verifyMeta);
    if (browser && (format === 'html' || format === 'svg')) {
      try {
        const dependencies = this.readRenderDependencies(snapshot.artifact, revision.revision, WEB_VERIFY_ASSET_BUDGET);
        const browserReport = JSON.parse((await this.documentWorker.run(
          format, artifact.filename, buf, { action: 'verify', options }, [],
          { entry: artifact.relPath, dependencies },
        )).toString('utf8')) as AdapterVerifyResult;
        const confirmed = format === 'svg' ? ['svg_overlap', 'svg_bounds'] : ['html_relative_refs', 'html_csp'];
        const runtime = browserReport.checks ?? [];
        const staticChecks = (staticReport.checks ?? []).filter(({ id, status }) =>
          status !== 'unverified' || !confirmed.includes(id) || browserReport.coverage !== 'complete');
        return {
          ...textVerificationReport([...staticChecks, ...runtime], [...staticReport.issues, ...browserReport.issues],
            { ...staticReport.metrics, ...browserReport.metrics }),
          ...identity,
        };
      } catch (error) {
        if (!(error instanceof ArtifactError) ||
          !['DOCUMENT_WORKER_REJECTED', 'DOC_WORKER_INPUT_TOO_LARGE', 'DOC_WORKER_TIMEOUT', 'DOC_WORKER_RSS_EXCEEDED'].includes(error.code)) throw error;
        return {
          ...textVerificationReport([...(staticReport.checks ?? []), { id: `${format}_browser`, status: 'unverified', evidence: error.message }],
            staticReport.issues, staticReport.metrics),
          ...identity,
        };
      }
    }
    if (options && (options.selector !== undefined || options.elementOffset !== undefined || options.maxElements !== undefined) &&
        (format === 'html' || format === 'svg')) {
      return {
        ...textVerificationReport([...(staticReport.checks ?? []),
          { id: `${format}_browser`, status: 'unverified', evidence: 'Targeted browser verification requires Full Runtime with bwrap.' }],
          staticReport.issues, staticReport.metrics),
        ...identity,
      };
    }
    return { ...staticReport, ...identity };
  }

  async exportArtifact(params: {
    userId: string;
    artifactId: string;
    targetFormat: string;
    outputRelPath?: string;
    actorKind: ActorKind;
    actorId?: string | null;
    idempotencyKey?: string;
    assertAuthorized?: () => void | Promise<void>;
  }): Promise<{ artifact: ArtifactRecord; exported: AdapterExportResult }> {
    const target = params.targetFormat.toLowerCase();
    const normalizedOutputRelPath = params.outputRelPath ? normalizeRelPath(params.outputRelPath) : null;
    if (normalizedOutputRelPath) {
      const formatCheck = validateDeclaredFormatFilename(target, normalizedOutputRelPath);
      if (!formatCheck.ok) {
        throw new ArtifactError('FORMAT_FILENAME_MISMATCH', formatCheck.message, 400, {
          targetFormat: target,
          outputRelPath: normalizedOutputRelPath,
        });
      }
    }
    const scopeKey = `artifact:${params.artifactId}`;

    const reverifyAuth = async () => {
      await params.assertAuthorized?.();
      const src = this.db.getArtifact(params.userId, params.artifactId);
      if (!src) throw new ArtifactError('NOT_FOUND', '成果物が見つかりません。', 404);
      if (params.actorKind === 'ai' && src.scopeKind === 'project') {
        throw new ArtifactError('FORBIDDEN', 'AI/内蔵MCPからプロジェクト原本スコープへのエクスポートは禁止されています。', 403);
      }
      const rootDir = this.resolveScopeRootDir(params.userId, src.scopeKind, src.chatId, src.projectId);
      if (!rootDir) {
        throw new ArtifactError('NOT_FOUND', '対象のチャットまたはプロジェクトが見つからないか権限がありません。', 404);
      }
    };

    const fingerprint = computeRequestFingerprint({
      actorKind: params.actorKind,
      actorId: params.actorId ?? null,
      operationType: 'export',
      target: {
        artifactId: params.artifactId,
        targetFormat: target,
        outputRelPath: normalizedOutputRelPath,
      },
      operations: null,
      baseRevision: null,
    });

    let freshExported: AdapterExportResult | null = null;
    const outcome = await this.idempotency.execute<{ artifact: ArtifactRecord; noOp: boolean }>({
      userId: params.userId,
      scopeKey,
      idempotencyKey: params.idempotencyKey,
      actorKind: params.actorKind,
      actorId: params.actorId ?? null,
      fingerprint,
      reverifyAuth,
      run: async () => {
        const src = this.db.getArtifact(params.userId, params.artifactId);
        if (!src) throw new ArtifactError('NOT_FOUND', '成果物が見つかりません。', 404);
        if (params.actorKind === 'ai' && src.scopeKind === 'project') {
          throw new ArtifactError('FORBIDDEN', 'AI/内蔵MCPからプロジェクト原本スコープへのエクスポートは禁止されています。', 403);
        }
        const adapter = this.registry.resolve(src.filename, src.previewKind);
        const fmt = adapter.format;
        const maxBytes = isDocumentFormat(fmt) ? DOCUMENT_WORKER_MAX_INPUT_BYTES : undefined;
        const snapshot = this.readCurrentRevision(params.userId, params.artifactId, maxBytes);
        const buf = snapshot.bytes;
        let exported: AdapterExportResult;
        const workerMarkdownExport = fmt === 'markdown' && (target === 'pdf' || target === 'docx' || target === 'png');
        const workerMermaidExport = fmt === 'mermaid' && (target === 'svg' || target === 'png');
        const workerSvgOrHtmlPng = (fmt === 'svg' || fmt === 'html') && target === 'png';
        if (adapter.exportAs && !workerMarkdownExport) {
          exported = adapter.exportAs(buf, target, src);
        } else if (workerMarkdownExport || workerMermaidExport || workerSvgOrHtmlPng) {
          const filename = `${path.parse(src.filename).name}.${target}`;
          const dependencies = isWebRenderFormat(fmt) || fmt === 'svg'
            ? this.readRenderDependencies(snapshot.artifact, snapshot.revision.revision, DOCUMENT_WORKER_MAX_INPUT_BYTES - buf.length)
            : [];
          const buffer = fmt === 'svg' && target === 'png'
            ? await this.documentWorker.run('svg', src.filename, buf, { action: 'render' }, [], { entry: src.relPath, dependencies })
            : await this.documentWorker.run(fmt, src.filename, buf, { action: 'export', targetFormat: target }, [], { entry: src.relPath, dependencies });
          exported = {
            filename,
            mimeType: detectMimeAndPreviewKind(filename, null).mimeType,
            buffer,
          };
        } else if (isDocumentFormat(fmt) &&
          DOCUMENT_ACTIONS[fmt].includes(`export:${target}`)) {
          const filename = `${path.parse(src.filename).name}.${target}`;
          exported = {
            filename,
            mimeType: detectMimeAndPreviewKind(filename, null).mimeType,
            buffer: await this.documentWorker.run(fmt, src.filename, buf, {
              action: 'export', targetFormat: target,
            }),
          };
        } else {
          throw unsupportedOperationError(
            `export:${target}`, 'unsupported_by_format',
            `Cannot export '${fmt}' as '${target}'.`
          );
        }
        const outRelPath = normalizedOutputRelPath ?? normalizeRelPath(exported.filename);
        const created = await this.createArtifact({
          userId: params.userId,
          scopeKind: src.scopeKind,
          chatId: src.chatId,
          projectId: src.projectId,
          relPath: outRelPath,
          filename: path.basename(outRelPath),
          mimeType: exported.mimeType,
          content: exported.buffer,
          actorKind: params.actorKind,
          actorId: params.actorId ?? null,
          preclaimedIdempotency: params.idempotencyKey
            ? { scopeKey, idempotencyKey: params.idempotencyKey, fingerprint }
            : undefined,
          operationSummary: `Exported ${src.filename} to ${target}`,
          assertAuthorized: reverifyAuth,
        });
        freshExported = exported;
        return {
          result: created,
          alreadyCommittedInTx: !created.noOp,
          artifactId: created.artifact.id,
          committedRevision: created.artifact.revision,
          noOp: created.noOp,
        };
      },
    });

    const exported: AdapterExportResult = freshExported ?? {
      filename: outcome.artifact.filename,
      mimeType: outcome.artifact.mimeType,
      buffer: this.readActiveArtifactBytes(outcome.artifact) ?? Buffer.alloc(0),
    };
    return { artifact: outcome.artifact, exported };
  }

  withArtifactLock<T>(artifactId: string, run: () => T | Promise<T>): Promise<T> {
    return this.lockManager.withLock(`artifact:${artifactId}`, async () => run());
  }

  matchesCurrentArtifactFile(userId: string, artifactId: string, revision: number): boolean {
    const artifact = this.db.getArtifact(userId, artifactId);
    if (!artifact || artifact.deletedOnDisk || artifact.revision !== revision) return false;
    const root = this.resolveScopeRootDir(userId, artifact.scopeKind, artifact.chatId, artifact.projectId);
    if (!root) return false;
    try {
      const before = openContainedRegularFileNoFollow(root, artifact.relPath);
      try {
        if (sha256Fd(before.fd).sha256 !== artifact.sha256) return false;
        const after = openContainedRegularFileNoFollow(root, artifact.relPath);
        try {
          return fingerprintsMatch(before.fingerprint, after.fingerprint);
        } finally {
          fs.closeSync(after.fd);
        }
      } finally {
        fs.closeSync(before.fd);
      }
    } catch {
      return false;
    }
  }

  async renderTargetRegion(
    userId: string, artifactId: string, expectedRevision: number,
    selector: TargetSelector, resolution: TargetResolutionResult,
  ): Promise<Buffer | null> {
    if (!this.documentWorker.available || resolution.status !== 'resolved' || !resolution.resolvedCoords) return null;
    const coords = resolution.resolvedCoords;
    type Options = Parameters<ArtifactService['renderPng']>[2];
    let options: Options;
    if (selector.kind === 'pptx_element' && Number.isSafeInteger(coords.shapeId) && Number(coords.shapeId) > 0) {
      options = { pageIndex: Number(coords.pageIndex), shapeId: Number(coords.shapeId), variant: 'sprite', cropSprite: true };
    } else if (selector.kind === 'pptx_slide' && selector.pointPt && coords.unit === 'pt') {
      const pageIndex = coords.pageIndex;
      const region = pointRegionPt(coords);
      if (typeof pageIndex !== 'number' || !Number.isSafeInteger(pageIndex) || pageIndex < 0 || !region) return null;
      options = { pageIndex, region };
    } else if (selector.kind === 'pptx_region' && Array.isArray(coords.rectPt)) {
      const [x, y, width, height] = coords.rectPt as number[];
      if (!(width > 0 && height > 0)) return null;
      options = { pageIndex: Number(coords.pageIndex), region: { x, y, width, height, unit: 'pt' as const } };
    } else if ((selector.kind === 'pdf_region' || selector.kind === 'pdf_pin') && Array.isArray(coords.rectPt)) {
      const [x, y, width, height] = coords.rectPt as number[];
      const region = selector.kind === 'pdf_pin' ? pointRegionPt({ ...coords, xPt: x, yPt: y })
        : { x, y, width, height, unit: 'pt' as const };
      if (!region || !(region.width > 0 && region.height > 0)) return null;
      options = { pageIndex: Number(coords.pageIndex), region };
    } else if (selector.kind.startsWith('image_') && coords.region) {
      options = { region: coords.region as NonNullable<Options>['region'] };
    } else {
      return null;
    }
    const result = await this.renderPng(userId, artifactId, options, expectedRevision);
    return result.revision === expectedRevision && validateRegionPng(result.png) ? result.png : null;
  }

  async resolveTargetOnArtifact(
    userId: string,
    artifactId: string,
    selector: TargetSelector,
    baseRevision?: number,
    snippetHint?: string,
  ): Promise<TargetResolutionResult> {
    const artifact = this.db.getArtifact(userId, artifactId);
    if (!artifact) throw new ArtifactError('NOT_FOUND', '成果物が見つかりません。', 404);
    const adapter = this.registry.resolve(artifact.filename, artifact.previewKind);
    if (!adapter.targetPinSupported) {
      throw unsupportedOperationError('target_pin', 'unsupported_by_format', `形式 '${adapter.format}' は対象指定に対応していません。`);
    }
    if (!selectorIsAvailable(selector) || !(selectorsForFormat(adapter.format, artifact.filename, artifact.previewKind) as string[]).includes(selector.kind)) {
      return { status: 'needs_review', reason: 'unsupported_selector_kind' };
    }
    if (!targetSelectorSchema.safeParse(selector).success || !selectorMatchesFormat(selector, adapter.format, artifact.previewKind)) {
      return { status: 'needs_review', reason: 'invalid_target_selector' };
    }
    baseRevision ??= selector.baseRevision;
    if (baseRevision !== selector.baseRevision || baseRevision === undefined || baseRevision > artifact.revision ||
        (baseRevision !== artifact.revision && !this.db.db.prepare(
          'SELECT 1 FROM artifact_revisions WHERE artifact_id = ? AND user_id = ? AND revision = ?'
        ).get(artifactId, userId, baseRevision))) {
      return { status: 'needs_review', reason: 'invalid_base_revision' };
    }
    if (baseRevision !== artifact.revision && selector.kind === 'svg_region') {
      const base = this.db.db.prepare(
        'SELECT dependency_manifest_hash FROM artifact_revisions WHERE artifact_id = ? AND user_id = ? AND revision = ?',
      ).get(artifactId, userId, baseRevision);
      if (!base || base.dependency_manifest_hash !== artifact.dependencyManifestHash) {
        return { status: 'needs_review', reason: 'target_render_dependencies_changed' };
      }
    }
    const rootDir = this.resolveScopeRootDir(artifact.userId, artifact.scopeKind, artifact.chatId, artifact.projectId);
    if (!rootDir) return { status: 'stale', reason: 'artifact_file_missing' };
    let baseSnapshot;
    let releasePin;
    const needsGridBase = baseRevision !== artifact.revision &&
      ['csv_range', 'csv_row_col', 'xlsx_range', 'xlsx_row_col'].includes(selector.kind);
    if (['code_line_range', 'code_char_range', 'md_text_range', 'html_source_range', 'mermaid_source_range'].includes(selector.kind) || needsGridBase) {
      try {
        const base = this.getRevisionContentBlob(userId, artifactId, baseRevision);
        releasePin = this.blobManager.pinBlob(userId, base.revision.sha256);
        baseSnapshot = { path: base.blobPath, sizeBytes: base.sizeBytes, sha256: base.revision.sha256 };
      } catch {
        if (needsGridBase) return { status: 'needs_review', reason: 'base_revision_content_unavailable' };
        // A source request without a base snapshot can still resolve from a hash-verified snippet and context.
      }
    }
    try {
      const resolution = await inspectArtifactTarget<TargetResolutionResult>({
        file: artifact, rootDir, selector, expectedSha256: artifact.sha256, snippetHint, baseSnapshot,
      });
      const latest = this.db.getArtifact(userId, artifactId);
      if (!latest) return { status: 'stale', reason: 'artifact_file_missing' };
      if (latest.revision !== artifact.revision) return { status: 'needs_review', reason: 'revision_changed_during_resolution' };
      return resolution;
    } finally {
      releasePin?.();
    }
  }

  listHistory(userId: string, artifactId: string): ArtifactRevisionRecord[] {
    let artifact = this.db.getArtifact(userId, artifactId);
    if (!artifact) throw new ArtifactError('NOT_FOUND', '成果物が見つかりません。', 404);
    artifact = this.ensureLegacyHistoryMigrated(artifact);
    return this.undoService.listRevisionsAsc(userId, artifact.id).reverse();
  }

  getRevisionContentBlob(userId: string, artifactId: string, revision: number): {
    artifact: ArtifactRecord;
    revision: ArtifactRevisionRecord;
    blobPath: string;
    sizeBytes: number;
  } {
    let artifact = this.db.getArtifact(userId, artifactId);
    if (!artifact) throw new ArtifactError('NOT_FOUND', '成果物が見つかりません。', 404);
    artifact = this.ensureLegacyHistoryMigrated(artifact);
    const revs = this.undoService.listRevisionsAsc(userId, artifact.id);
    const rev = revs.find((r) => r.revision === revision);
    if (!rev) throw new ArtifactError('NOT_FOUND', `Revision ${revision} が見つかりません。`, 404);
    if (!rev.blobAvailable || !rev.blobSha256) {
      throw new ArtifactError(
        'REVISION_SNAPSHOT_UNAVAILABLE',
        `Revision ${revision} のスナップショットは保持されていません。`,
        422
      );
    }
    const blobPath = this.blobManager.getBlobPath(userId, rev.blobSha256);
    if (!fs.existsSync(blobPath)) {
      throw new ArtifactError(
        'REVISION_SNAPSHOT_UNAVAILABLE',
        `Revision ${revision} のブロブが見つかりません。`,
        422
      );
    }
    const st = fs.statSync(blobPath);
    return { artifact, revision: rev, blobPath, sizeBytes: st.size };
  }

  async restoreRevision(params: {
    userId: string;
    artifactId: string;
    targetRevision: number;
    actorKind: ActorKind;
    actorId?: string | null;
    idempotencyKey?: string;
    batchId?: string | null;
    batchSeq?: number | null;
    suppressDependencyPropagation?: boolean;
    alreadyLocked?: boolean;
    assertAuthorized?: () => void | Promise<void>;
  }): Promise<{ artifact: ArtifactRecord; dependencyDiff: Array<{ relPath: string; targetSha256: string | null; currentSha256: string | null }> }> {
    const scopeKey = `artifact:${params.artifactId}`;
    const reverifyAuth = async () => {
      await params.assertAuthorized?.();
      const art = this.db.getArtifact(params.userId, params.artifactId);
      if (!art) throw new ArtifactError('NOT_FOUND', '成果物が見つかりません。', 404);
      if (art.scopeKind === 'chat' && (!art.chatId || !this.db.getChat(params.userId, art.chatId))) {
        throw new ArtifactError('NOT_FOUND', '対象チャットが見つからないか権限がありません。', 404);
      }
      if (art.scopeKind === 'project' && (!art.projectId || !this.db.getProject(params.userId, art.projectId))) {
        throw new ArtifactError('NOT_FOUND', '対象プロジェクトが見つからないか権限がありません。', 404);
      }
      if (params.actorKind === 'ai' && art.scopeKind === 'project') {
        throw new ArtifactError('FORBIDDEN', 'AI/内蔵MCPからプロジェクト原本を復元することは禁止されています。', 403);
      }
    };

    const fingerprint = computeRequestFingerprint({
      actorKind: params.actorKind,
      actorId: params.actorId ?? null,
      operationType: 'restore',
      target: { artifactId: params.artifactId },
      operations: { targetRevision: params.targetRevision },
      baseRevision: null,
    });

    let externalSynced = false;
    let committedNonNoOp = false;

    const executeLocked = async () => {
      let current = this.db.getArtifact(params.userId, params.artifactId);
      if (!current) throw new ArtifactError('NOT_FOUND', '成果物が見つかりません。', 404);
      if (params.actorKind === 'ai' && current.scopeKind === 'project') {
        throw new ArtifactError('FORBIDDEN', 'AI/内蔵MCPからプロジェクト原本を復元することは禁止されています。', 403);
      }
      current = this.ensureLegacyHistoryMigrated(current);

      const rootDir = this.resolveScopeRootDir(current.userId, current.scopeKind, current.chatId, current.projectId);
      if (!rootDir) throw new ArtifactError('NOT_FOUND', '作業ディレクトリが見つかりません。', 404);

      let prevRead: ReturnType<typeof readContainedRegularFileNoFollowStable> | null = null;
      try {
        prevRead = readContainedRegularFileNoFollowStable(rootDir, current.relPath);
      } catch (err) {
        if (err instanceof ExternalConcurrentWriteError) throw err;
        prevRead = null;
      }

      if (prevRead && prevRead.sha256 !== current.sha256) {
        if (
          this.recordExternalSyncOnRecovery({
            userId: params.userId,
            artifactId: current.id,
            rootDir,
            relPath: current.relPath,
          })
        ) {
          externalSynced = true;
        }
        current = this.db.getArtifact(params.userId, params.artifactId)!;
      }

      const revRow = this.db.db
        .prepare(
          `SELECT blob_sha256, blob_available
           FROM artifact_revisions
           WHERE artifact_id = ? AND user_id = ? AND revision = ?`
        )
        .get(current.id, params.userId, params.targetRevision) as
        | { blob_sha256: string | null; blob_available: number }
        | undefined;

      if (!revRow) {
        throw new ArtifactError('NOT_FOUND', `Revision ${params.targetRevision} が見つかりません。`, 404);
      }
      if (!revRow.blob_available || !revRow.blob_sha256) {
        throw new ArtifactError(
          'REVISION_SNAPSHOT_UNAVAILABLE',
          `Revision ${params.targetRevision} のスナップショットは復元できません。`,
          422
        );
      }

      const blobBuf = this.blobManager.readBlob(params.userId, revRow.blob_sha256);
      if (!blobBuf) {
        throw new ArtifactError(
          'REVISION_SNAPSHOT_UNAVAILABLE',
          `Revision ${params.targetRevision} のスナップショットブロブが利用できません。`,
          422
        );
      }

      // Compute dependency diff between target revision and current revision
      const targetDeps = this.db.db
        .prepare('SELECT rel_path, sha256 FROM artifact_revision_deps WHERE artifact_id = ? AND revision = ?')
        .all(current.id, params.targetRevision) as Array<{ rel_path: string; sha256: string | null }>;
      const currentDeps = this.db.db
        .prepare('SELECT rel_path, sha256 FROM artifact_revision_deps WHERE artifact_id = ? AND revision = ?')
        .all(current.id, current.revision) as Array<{ rel_path: string; sha256: string | null }>;
      const curMap = new Map(currentDeps.map((d) => [d.rel_path, d.sha256]));
      const targetMap = new Map(targetDeps.map((d) => [d.rel_path, d.sha256]));
      const dependencyPaths = new Set([...targetMap.keys(), ...curMap.keys()]);
      const dependencyDiff = [...dependencyPaths]
        .sort()
        .filter((relPath) => targetMap.get(relPath) !== curMap.get(relPath))
        .map((relPath) => ({
          relPath,
          targetSha256: targetMap.get(relPath) ?? null,
          currentSha256: curMap.get(relPath) ?? null,
        }));

      const committed = await this.commitFileMutation({
        userId: params.userId,
        scopeKind: current.scopeKind,
        chatId: current.chatId,
        projectId: current.projectId,
        rootDir,
        relPath: current.relPath,
        filename: current.filename,
        mimeType: current.mimeType,
        previewKind: current.previewKind,
        source: current.source,
        isCreate: false,
        artifactId: current.id,
        parentRevision: current.revision,
        targetRevision: current.revision + 1,
        expectedPrevSha256: prevRead?.sha256 ?? current.sha256,
        expectedPrevFingerprint: prevRead?.fingerprint ?? null,
        prevBuffer: prevRead?.buffer ?? null,
        prevDepHash: current.dependencyManifestHash,
        newBuffer: blobBuf,
        actorKind: params.actorKind,
        actorId: params.actorId ?? null,
        operationType: 'restore',
        operationSummary: `Restored from revision ${params.targetRevision}`,
        dependencyDiff,
        operationPayload: { restoredFromRevision: params.targetRevision },
        batchId: params.batchId ?? null,
        batchSeq: params.batchSeq ?? null,
        idempotencyScopeKey: params.idempotencyKey ? scopeKey : null,
        idempotencyKey: params.idempotencyKey ?? null,
        requestFingerprint: fingerprint,
        suppressDependencyPropagation: params.suppressDependencyPropagation,
        assertAuthorizedBeforeCommit: reverifyAuth,
      });

      if (!committed.noOp) {
        committedNonNoOp = true;
      }
      return {
        artifact: committed.artifact,
        dependencyDiff,
        noOp: committed.noOp,
      };
    };

    type RestorePayload = {
      artifact: ArtifactRecord;
      dependencyDiff?: Array<{ relPath: string; targetSha256: string | null; currentSha256: string | null }>;
    };

    let outcome: RestorePayload | undefined;
    try {
      outcome = await this.idempotency.execute<RestorePayload>({
        userId: params.userId,
        scopeKey,
        idempotencyKey: params.idempotencyKey,
        actorKind: params.actorKind,
        actorId: params.actorId ?? null,
        fingerprint,
        reverifyAuth,
        run: async () => {
          const out = params.alreadyLocked
            ? await executeLocked()
            : await this.lockManager.withLock(`artifact:${params.artifactId}`, executeLocked);
          return {
            result: { artifact: out.artifact, dependencyDiff: out.dependencyDiff },
            alreadyCommittedInTx: !out.noOp,
            artifactId: out.artifact.id,
            committedRevision: out.artifact.revision,
            noOp: out.noOp,
          };
        },
      });
    } finally {
      if ((committedNonNoOp || externalSynced) && !params.alreadyLocked && !params.suppressDependencyPropagation) {
        await this.drainDepPropagationQueue();
      }
    }

    return {
      artifact: outcome.artifact,
      dependencyDiff: outcome.dependencyDiff ?? [],
    };
  }

  private async restoreDependencyBlobLocked(params: {
    userId: string;
    scopeKind: ArtifactScopeKind;
    chatId: string | null;
    projectId: string | null;
    artifactId: string;
    relPath: string;
    blobSha256: string;
    mimeType: string | null;
    actorKind: ActorKind;
    actorId: string | null;
    batchId: string;
    batchSeq: number;
    suppressDependencyPropagation: boolean;
    alreadyLocked: boolean;
    assertAuthorized?: () => void | Promise<void>;
  }): Promise<{ artifact: ArtifactRecord }> {
    const relPath = normalizeRelPath(params.relPath);
    const rootDir = this.resolveScopeRootDir(params.userId, params.scopeKind, params.chatId, params.projectId);
    if (!rootDir) throw new ArtifactError('NOT_FOUND', '作業ディレクトリが見つかりません。', 404);

    const blobBuf = this.blobManager.readBlob(params.userId, params.blobSha256);
    if (!blobBuf) {
      throw new ArtifactError(
        'REVISION_SNAPSHOT_UNAVAILABLE',
        `依存ファイル ${relPath} のスナップショットブロブが利用できません。`,
        422
      );
    }

    const existing =
      params.scopeKind === 'chat' && params.chatId
        ? this.db.findArtifactByRelPath(params.userId, params.chatId, relPath)
        : params.scopeKind === 'project' && params.projectId
          ? this.db.findProjectArtifactByRelPath(params.userId, params.projectId, relPath)
          : null;

    if (existing) {
      const res = await this.replaceArtifactBytes({
        userId: params.userId,
        artifactId: existing.id,
        expectedRevision: existing.revision,
        newBuffer: blobBuf,
        actorKind: params.actorKind,
        actorId: params.actorId,
        operationType: 'restore',
        operationSummary: `Restored dependency ${relPath} from bundle`,
        batchId: params.batchId,
        batchSeq: params.batchSeq,
        suppressDependencyPropagation: params.suppressDependencyPropagation,
        alreadyLocked: true,
        assertAuthorized: params.assertAuthorized,
      });
      return { artifact: res.artifact };
    }

    const filename = path.basename(relPath);
    const detected = detectMimeAndPreviewKind(filename, params.mimeType);
    const reverifyAuth = async () => {
      await params.assertAuthorized?.();
      if (!this.resolveScopeRootDir(params.userId, params.scopeKind, params.chatId, params.projectId)) {
        throw new ArtifactError('NOT_FOUND', '対象スコープが見つからないか権限がありません。', 404);
      }
      if (params.actorKind === 'ai' && params.scopeKind === 'project') {
        throw new ArtifactError('FORBIDDEN', 'AI/内蔵MCPからプロジェクト原本を復元することは禁止されています。', 403);
      }
    };

    // If an unregistered file currently exists on disk at relPath, register it in DB first
    // so we can atomically replace it via rename(2) instead of failing link(2) with EEXIST.
    let diskRead: ReturnType<typeof readContainedRegularFileNoFollowStable> | null = null;
    try {
      diskRead = readContainedRegularFileNoFollowStable(rootDir, relPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }

    if (diskRead) {
      await reverifyAuth();
      const ingested = this.ingestExistingDiskFileLocked({
        userId: params.userId,
        scopeKind: params.scopeKind,
        chatId: params.chatId,
        projectId: params.projectId,
        rootDir,
        relPath,
        artifactId: params.artifactId,
        filename,
        mimeType: detected.mimeType,
        previewKind: detected.previewKind,
        source: params.scopeKind === 'project' ? 'project_upload' : 'user_edit',
        actorKind: 'system',
        operationSummary: 'Registered existing dependency before bundle restore',
        suppressDependencyPropagation: params.suppressDependencyPropagation,
      });
      if ('retryWithArtifactId' in ingested) {
        throw new ArtifactError('ARTIFACT_LOCK_CONTENTION', '依存ファイルの登録排他確認に失敗しました。', 409);
      }
      const res = await this.replaceArtifactBytes({
        userId: params.userId,
        artifactId: ingested.artifact.id,
        expectedRevision: ingested.artifact.revision,
        newBuffer: blobBuf,
        actorKind: params.actorKind,
        actorId: params.actorId,
        operationType: 'restore',
        operationSummary: `Restored dependency ${relPath} from bundle`,
        batchId: params.batchId,
        batchSeq: params.batchSeq,
        suppressDependencyPropagation: params.suppressDependencyPropagation,
        alreadyLocked: true,
        assertAuthorized: params.assertAuthorized,
      });
      return { artifact: res.artifact };
    }

    const created = await this.commitFileMutation({
      userId: params.userId,
      scopeKind: params.scopeKind,
      chatId: params.chatId,
      projectId: params.projectId,
      rootDir,
      relPath,
      filename,
      mimeType: detected.mimeType,
      previewKind: detected.previewKind,
      source: params.scopeKind === 'project' ? 'project_upload' : params.actorKind === 'ai' ? 'mcp' : 'user_edit',
      isCreate: true,
      artifactId: params.artifactId,
      parentRevision: null,
      targetRevision: 1,
      expectedPrevSha256: null,
      expectedPrevFingerprint: null,
      prevBuffer: null,
      prevDepHash: null,
      newBuffer: blobBuf,
      actorKind: params.actorKind,
      actorId: params.actorId,
      operationType: 'restore',
      operationSummary: `Restored dependency ${relPath} from bundle`,
      batchId: params.batchId,
      batchSeq: params.batchSeq,
      suppressDependencyPropagation: params.suppressDependencyPropagation,
      assertAuthorizedBeforeCommit: reverifyAuth,
    });
    return { artifact: created.artifact };
  }

  async restoreBundle(params: {
    userId: string;
    parentArtifactId: string;
    targetRevision: number;
    sharedPolicy?: 'overwrite_shared' | 'skip_shared';
    actorKind: ActorKind;
    actorId?: string | null;
    failAfterCommittedCountForTest?: number;
    assertAuthorized?: () => void | Promise<void>;
  }): Promise<ArtifactRestoreBatchRecord> {
    await params.assertAuthorized?.();
    const parent = this.db.getArtifact(params.userId, params.parentArtifactId);
    if (!parent) throw new ArtifactError('NOT_FOUND', '成果物が見つかりません。', 404);
    if (params.actorKind === 'ai' && parent.scopeKind === 'project') {
      throw new ArtifactError('FORBIDDEN', 'AI/内蔵MCPからプロジェクト原本の一括復元は禁止されています。', 403);
    }

    return executeRestoreBundle(
      {
        db: this.db,
        blobManager: this.blobManager,
        lockManager: this.lockManager,
        restoreSingleArtifactLocked: (p) =>
          this.restoreRevision({ ...p, assertAuthorized: params.assertAuthorized }),
        restoreDependencyBlobLocked: (p) =>
          this.restoreDependencyBlobLocked({ ...p, assertAuthorized: params.assertAuthorized }),
        drainDepPropagationQueue: () => this.drainDepPropagationQueue(),
      },
      {
        userId: params.userId,
        parentArtifactId: params.parentArtifactId,
        targetRevision: params.targetRevision,
        sharedPolicy: params.sharedPolicy ?? 'overwrite_shared',
        actorKind: params.actorKind,
        actorId: params.actorId ?? null,
        failAfterCommittedCountForTest: params.failAfterCommittedCountForTest,
      }
    );
  }

  getRestoreBatch(userId: string, batchId: string): ArtifactRestoreBatchRecord | null {
    return getRestoreBatchRecord(this.db, userId, batchId);
  }

  getUndoState(userId: string, artifactId: string, actorKind: ActorKind, actorId: string | null): UndoStateSummary {
    let artifact = this.db.getArtifact(userId, artifactId);
    if (!artifact) throw new ArtifactError('NOT_FOUND', '成果物が見つかりません。', 404);
    artifact = this.ensureLegacyHistoryMigrated(artifact);
    const format = detectArtifactFormat(artifact.filename, artifact.previewKind);
    return this.undoService.getUndoState({ userId, artifactId: artifact.id, format, actorKind, actorId });
  }

  private async planActorHistoryMutation(
    artifact: ArtifactRecord,
    file: ReturnType<typeof readContainedRegularFileNoFollowStable> | null,
    actorKind: ActorKind,
    actorId: string | null,
    direction: 'undo' | 'redo',
  ) {
    if (!file || file.sha256 !== artifact.sha256) {
      throw new ArtifactError('UNDO_SEMANTIC_CONFLICT', '現在のファイルの内容を確認できません。', 409);
    }
    const format = detectArtifactFormat(artifact.filename, artifact.previewKind);
    const plan = this.undoService.plan({ ...artifact, artifactId: artifact.id, format, actorKind, actorId }, direction);
    const { target, parent, direct } = plan;
    if (plan.current.revision !== artifact.revision) {
      throw new ArtifactError('UNDO_SEMANTIC_CONFLICT', '現在の履歴を確認できません。', 409);
    }
    const read = (revision: ArtifactRevisionRecord) => {
      const bytes = revision.blobSha256 && this.blobManager.readBlob(artifact.userId, revision.blobSha256);
      if (!bytes || crypto.createHash('sha256').update(bytes).digest('hex') !== revision.sha256) {
        throw new ArtifactError(direction === 'undo' ? 'UNDO_HISTORY_PRUNED' : 'REDO_HISTORY_PRUNED',
          '履歴スナップショットが利用できません。', 422, { reason: 'history_pruned' });
      }
      return bytes;
    };
    const from = read(direction === 'undo' ? target : parent);
    const to = read(direction === 'undo' ? parent : target);
    const scope = target.operationPayload?.semanticScope as { kind?: string; regionKeys?: string[] } | undefined;
    let newBuffer = to;
    if (!direct) {
      if (format === 'pptx' || format === 'xlsx') {
        newBuffer = replayOfficeEdit(format, file.buffer, from, to, scope?.regionKeys ?? []);
      } else if (format === 'pdf') {
        newBuffer = await replayPdfRotation(file.buffer, from, to, scope?.regionKeys ?? [], operations =>
          this.documentWorker.run('pdf', artifact.filename, file.buffer, { action: 'edit', operations }));
      } else {
        newBuffer = replayCsvCellEdit(artifact.filename, file.buffer, from, to, scope?.regionKeys);
      }
    }
    return {
      expectedRevision: artifact.revision,
      newBuffer,
      operationSummary: `${direction === 'undo' ? 'Undo' : 'Redo'} revision ${target.revision}`,
      operationPayload: {
        operationReplayVersion: 1,
        ...(direction === 'undo' ? { undoOfRevision: target.revision } : { redoOfRevision: target.revision }),
      },
    };
  }

  private async replayActorEdit(params: {
    userId: string;
    artifactId: string;
    actorKind: ActorKind;
    actorId: string | null;
    idempotencyKey?: string;
    assertAuthorized?: () => void | Promise<void>;
  }, direction: 'undo' | 'redo') {
    const { artifact } = await this.replaceArtifactBytes({
      ...params, historyDirection: direction, operationType: direction,
    });
    return {
      artifact,
      undoState: this.getUndoState(params.userId, artifact.id, params.actorKind, params.actorId),
    };
  }

  undo(params: Parameters<ArtifactService['replayActorEdit']>[0]) {
    return this.replayActorEdit(params, 'undo');
  }

  redo(params: Parameters<ArtifactService['replayActorEdit']>[0]) {
    return this.replayActorEdit(params, 'redo');
  }
}
