import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { createTwoFilesPatch } from 'diff';
import type { ArtifactService } from '../artifacts/artifact-service.js';
import type { AppDatabase } from '../db/database.js';
import type { ArtifactRecord } from '../types.js';
import { readContainedRegularFileNoFollowStable, resolveContainedExistingPath, sha256File } from './workspace.js';

export interface FileSnapshotItem {
  sizeBytes: number;
  mtimeMs: number;
  sha256: string;
  textSample: string | null;
}

export type WorkspaceSnapshot = Map<string, FileSnapshotItem>;

const MAX_DIFF_TEXT_BYTES = 256 * 1024;

function maybeReadUtf8Sample(absPath: string, sizeBytes: number): string | null {
  if (sizeBytes > MAX_DIFF_TEXT_BYTES) return null;
  try {
    const buf = fs.readFileSync(absPath);
    if (buf.includes(0)) return null; // binary
    return buf.toString('utf8');
  } catch {
    return null;
  }
}

export function captureWorkspaceSnapshot(workspaceDir: string): WorkspaceSnapshot {
  const snapshot: WorkspaceSnapshot = new Map();
  if (!fs.existsSync(workspaceDir)) return snapshot;
  const rootReal = fs.realpathSync(workspaceDir);

  const walk = (dir: string, prefix = '') => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      if (prefix === '' && (entry.name === '.agents' || entry.name === '.agent')) continue;
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      const real = fs.realpathSync(full);
      if (!real.startsWith(rootReal + path.sep)) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(real, rel);
      } else if (entry.isFile()) {
        const stat = fs.statSync(real);
        let sha256: string;
        try {
          sha256 = sha256File(real);
        } catch (err) {
          const code = (err as NodeJS.ErrnoException).code;
          if (code === 'EACCES' || code === 'EPERM') continue;
          throw err;
        }
        snapshot.set(rel, {
          sizeBytes: stat.size,
          mtimeMs: stat.mtimeMs,
          sha256,
          textSample: maybeReadUtf8Sample(real, stat.size),
        });
      }
    }
  };
  walk(rootReal);
  return snapshot;
}

export type WorkspaceWriteEvidence = Map<string, string>;

export function recordWorkspaceWriteEvidence(
  workspaceDir: string,
  evidence: WorkspaceWriteEvidence,
  candidatePath: string,
  reportedText: string,
): void {
  try {
    const { relPath } = resolveContainedExistingPath(workspaceDir, candidatePath);
    if (!relPath) return;
    // Locations identify a file, not who wrote the bytes currently on disk.
    evidence.set(relPath, createHash('sha256').update(reportedText).digest('hex'));
  } catch {
    // A deleted or unavailable path does not prove ownership of any bytes.
  }
}

export function workspaceEvidenceKey(relPath: string, sha256: string): string {
  return JSON.stringify([relPath, sha256]);
}

export type WorkspaceAttribution = {
  evidence: ReadonlyMap<string, string>;
  competingEvidence: ReadonlySet<string>;
  evidenceOnly?: boolean;
};

export async function syncWorkspaceChangesAsArtifacts(params: {
  artifactService: ArtifactService;
  db: AppDatabase;
  userId: string;
  chatId: string;
  workspaceDir: string;
  messageId: string | null;
  runId: string | null;
  before: WorkspaceSnapshot;
  hintPaths?: string[];
  skipIfAlreadyOwnedByOtherMessage?: boolean;
  attribution?: WorkspaceAttribution;
  onUnattributed?: (relPath: string) => void;
  onError?: (relPath: string, err: unknown) => void;
}): Promise<ArtifactRecord[]> {
  const registered: ArtifactRecord[] = [];
  if (!fs.existsSync(params.workspaceDir)) return registered;
  const rootReal = fs.realpathSync(params.workspaceDir);
  const hintSet = new Set<string>();
  for (const p of params.hintPaths ?? []) {
    try {
      const resolved = resolveContainedExistingPath(rootReal, p);
      hintSet.add(resolved.relPath);
    } catch {
      // ignore out-of-workspace hints
    }
  }

  const attribution = params.attribution;
  const currentMap: WorkspaceSnapshot = attribution?.evidenceOnly
    ? new Map()
    : captureWorkspaceSnapshot(rootReal);
  if (attribution?.evidenceOnly) {
    // An older child must not enumerate or ingest the active parent's files.
    for (const relPath of attribution.evidence.keys()) {
      try {
        const { buffer, sha256, sizeBytes, fingerprint } = readContainedRegularFileNoFollowStable(rootReal, relPath);
        currentMap.set(relPath, {
          sizeBytes, sha256, mtimeMs: Number(fingerprint.mtimeNs / 1_000_000n),
          textSample: sizeBytes <= MAX_DIFF_TEXT_BYTES && !buffer.includes(0) ? buffer.toString('utf8') : null,
        });
      } catch { /* No current bytes to project. */ }
    }
  }
  for (const [relPath, after] of currentMap.entries()) {
    const prev = params.before.get(relPath);
    const changed = !prev || prev.sha256 !== after.sha256;
    const isInitialProjectCopy = relPath.startsWith('.project-context/');
    const claim = attribution?.evidence.get(relPath) === after.sha256;
    const competing = attribution?.competingEvidence.has(workspaceEvidenceKey(relPath, after.sha256));
    if (!changed && (attribution || !hintSet.has(relPath))) continue;
    const neutral = attribution !== undefined && (!claim || Boolean(competing));
    if (attribution?.evidenceOnly && neutral) continue;
    const existing = params.db.findArtifactByRelPath(params.userId, params.chatId, relPath);
    if (
      (neutral || params.skipIfAlreadyOwnedByOtherMessage) &&
      !claim &&
      (!hintSet.has(relPath) || neutral) &&
      existing &&
      (neutral || existing.messageId !== params.messageId) &&
      existing.sha256 === after.sha256
    ) {
      continue;
    }

    let diffPatch: string | null = null;
    if (changed && after.textSample !== null && (!prev || prev.textSample !== null)) {
      diffPatch = createTwoFilesPatch(
        `a/${relPath}`,
        `b/${relPath}`,
        prev?.textSample ?? '',
        after.textSample,
        undefined,
        undefined,
        { context: 3 }
      );
    }

    // Do NOT pass unlocked `filename`/`mimeType`/`previewKind` derived before acquiring ArtifactLockManager:
    // `ingestWorkspaceFile` resolves them atomically inside the lock so concurrent inline generated assets
    // (whose logical filename differs from the hashed relPath basename) are never overwritten.
    // Isolate per-file ingestion failures so one file's error never aborts other files or corrupts ACP turn state.
    try {
      const { artifact, preservedManagedOwner, changed: ingestedChange } = await params.artifactService.ingestWorkspaceFile({
        userId: params.userId,
        chatId: params.chatId,
        workspaceDir: rootReal,
        relPath,
        source: isInitialProjectCopy && !changed ? 'project_copy' : 'generated',
        messageId: neutral ? null : params.messageId,
        runId: neutral ? null : params.runId,
        diffPatch,
        preserveUnchangedManagedOwner: true,
        ...(attribution ? { expectedWorkspaceSha256: after.sha256 } : {}),
        ...(neutral ? { unattributedWorkspaceChange: true } : {}),
      });
      if (neutral) {
        if (ingestedChange) params.onUnattributed?.(relPath);
      } else if (!preservedManagedOwner) {
        registered.push(artifact);
      }
    } catch (err) {
      params.onError?.(relPath, err);
    }
  }

  if (attribution?.evidenceOnly) return registered;
  for (const prevRelPath of params.before.keys()) {
    if (currentMap.has(prevRelPath)) continue;
    try {
      await params.artifactService.syncExternalDeletionIfTracked({
        userId: params.userId,
        chatId: params.chatId,
        workspaceDir: rootReal,
        relPath: prevRelPath,
      });
    } catch (err) {
      params.onError?.(prevRelPath, err);
    }
  }

  return registered;
}

