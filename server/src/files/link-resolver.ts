import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import mime from 'mime-types';
import {
  collectCustomGlobalSkillsByVendor,
  type CustomGlobalSkillVendorRoot,
  getChatBrainHostDir,
  SANDBOX_HOME_MOUNT,
  SANDBOX_WORKSPACE_MOUNT,
} from '../acp/env-isolation.js';
import type { ArtifactService } from '../artifacts/artifact-service.js';
import { ArtifactError } from '../artifacts/errors.js';
import type { AppDatabase } from '../db/database.js';
import { resolveActiveBuiltinSkillsForProfile } from '../skills/builtin-skills.js';
import type { ArtifactRecord, ChatRecord } from '../types.js';
import {
  detectMimeAndPreviewKind,
  ExternalConcurrentWriteError,
  normalizeRelPath,
  resolveContainedExistingPath,
  sha256File,
} from './workspace.js';

export interface ResolvedWorkspaceLink {
  artifact: ArtifactRecord;
  previewUrl: string;
  downloadUrl: string;
}

export function normalizeLinkCandidatePath(rawReference: string): string | null {
  const raw = rawReference.trim();
  if (!raw || raw.startsWith('http://') || raw.startsWith('https://') || raw.startsWith('mailto:')) {
    return null;
  }

  let candidate = raw;
  if (/^file:\/\//i.test(candidate)) {
    try {
      const parsed = new URL(candidate);
      if (parsed.hostname) return null;
      return decodeURIComponent(parsed.pathname) || null;
    } catch {
      return null;
    }
  }
  // Strip optional line suffix (e.g. path/to/file.ts#L10 or path/to/file.ts:10)
  candidate = candidate.replace(/#L\d+(?:-L?\d+)?$/i, '').replace(/:\d+(?::\d+)?$/, '');
  return candidate.trim() || null;
}

function encodeMarkdownUrl(url: string): string {
  return url.replace(/[()[\]"'<>\s]/g, char =>
    [...Buffer.from(char)].map(byte => `%${byte.toString(16).toUpperCase().padStart(2, '0')}`).join('')
  );
}

export function formatFileLink(filename: string, reference: string, image = false): string {
  const label = filename.replace(/[\\[\]]/g, '\\$&');
  let destination = reference;
  if (!reference.startsWith('~/') && !/^[a-z][a-z\d+.-]*:/i.test(reference)) {
    destination = pathToFileURL(path.posix.resolve(SANDBOX_WORKSPACE_MOUNT, reference)).href;
  }
  return `${image ? '!' : ''}[${label}](${encodeMarkdownUrl(destination)})`;
}

export function detectContentFileType(filename: string, declaredMime?: string | null): ReturnType<typeof detectMimeAndPreviewKind> {
  if (!declaredMime || declaredMime === 'application/octet-stream') {
    return detectMimeAndPreviewKind(filename);
  }
  const extension = mime.extension(declaredMime) || 'bin';
  return { ...detectMimeAndPreviewKind(`content.${extension}`, declaredMime), mimeType: declaredMime };
}

type ResolvedChatFile = { absPath: string; relPath: string };

const BLOCKED_KEY_OR_ENV_EXTENSIONS = new Set([
  '.env',
  '.pem',
  '.key',
  '.p12',
  '.pfx',
  '.jks',
  '.keystore',
  '.kdbx',
  '.ppk',
  '.gpg',
  '.der',
]);

const BLOCKED_PRIVATE_KEY_FILENAMES = new Set([
  'id_rsa',
  'id_ed25519',
  'id_ecdsa',
  'id_dsa',
]);

const ALLOWED_GEMINI_USER_CONTENT_RE =
  /^\.gemini\/(?:(?:config|antigravity|antigravity-cli|jetski)\/)?(?:(?:skills|skills-disabled|workflows|global_workflows|rules|agents|prompts)\/.+|GEMINI\.md)$/i;

/**
 * Structural profile-file boundary (no fragile filename-keyword blocklists):
 * - Under `.gemini/`, allow only user-authored content roots (skills, workflows, rules, agents, prompts, GEMINI.md),
 *   so Antigravity credentials and internal state (`oauth_creds.json`, `settings.json`, `mcp_config.json`, etc.) are denied by default.
 * - Outside `.gemini/`, deny all hidden dotfiles/dotdirs (`.ssh`, `.aws`, `.config`, `.local`, `.env*`, `.chat-*`, `.mock-agy-auth.json`, etc.).
 * - Always deny standard SSH private key files and raw private-key / dotenv extensions (including compound suffixes like `.env.local`).
 */
function isAllowedProfileRelPath(relPath: string): boolean {
  const segments = relPath.split('/').filter(Boolean);
  if (segments.length === 0) return false;

  const basename = segments[segments.length - 1].toLowerCase();
  const dotParts = basename.split('.');
  if (
    BLOCKED_PRIVATE_KEY_FILENAMES.has(dotParts[0]) ||
    dotParts.slice(1).some((part) => BLOCKED_KEY_OR_ENV_EXTENSIONS.has(`.${part}`))
  ) {
    return false;
  }

  if (segments[0].toLowerCase() === '.gemini') {
    if (!ALLOWED_GEMINI_USER_CONTENT_RE.test(relPath)) return false;
    return segments.slice(1).every((seg) => !seg.startsWith('.'));
  }

  return segments.every((seg) => !seg.startsWith('.'));
}

function workspaceRelativePath(candidate: string): string {
  return candidate.startsWith(`${SANDBOX_WORKSPACE_MOUNT}/`)
    ? candidate.slice(SANDBOX_WORKSPACE_MOUNT.length).replace(/^\/+/, '') : candidate;
}

/** Map native paths to this chat's private roots or non-sensitive user profile files without moving them. */
function resolveChatFile(
  db: AppDatabase,
  chat: ChatRecord,
  candidate: string,
  builtinSkillsDir?: string | null,
): ResolvedChatFile | null {
  try {
    const resolved = resolveContainedExistingPath(chat.workspaceDir, workspaceRelativePath(candidate));
    if (fs.statSync(resolved.absPath).isFile()) return resolved;
  } catch {
    // A native Antigravity path may be outside the workspace.
  }

  const profile = db.getAgyProfile(chat.userId);
  if (!profile) return null;
  const home = path.resolve(profile.profileDir);
  const workspaceKey = path.basename(path.resolve(chat.workspaceDir));
  const chatHome = path.join(home, '.chat-homes', workspaceKey);
  const homePrefix = [SANDBOX_HOME_MOUNT, chatHome, home].find(root => candidate.startsWith(`${root}/`));
  const rawRelative = candidate.startsWith('~/') ? candidate.slice(2)
    : homePrefix ? candidate.slice(homePrefix.length + 1) : '';
  if (!rawRelative) return null;

  let relative: string;
  try {
    relative = normalizeRelPath(rawRelative);
  } catch {
    return null;
  }

  const alias = /^\.gemini\/(?:antigravity-cli\/|antigravity\/|jetski\/)?(brain|scratch|playground)\/(.+)$/.exec(relative);
  const directory = alias?.[1] ?? /^\.chat-(brains|scratch|playground)\//.exec(relative)?.[1];
  if (directory) {
    const kind = directory === 'brains' ? 'brain' : directory;
    const root = kind === 'brain' ? getChatBrainHostDir(home, chat.workspaceDir)
      : path.join(home, `.chat-${kind}`, workspaceKey);
    try {
      if (fs.realpathSync(root) !== path.join(fs.realpathSync(home), path.relative(home, root))) return null;
      const resolved = resolveContainedExistingPath(root, alias ? alias[2] : candidate);
      if (!fs.statSync(resolved.absPath).isFile()) return null;
      return { absPath: resolved.absPath, relPath: `${SANDBOX_HOME_MOUNT}/.gemini/${kind}/${resolved.relPath}` };
    } catch {
      return null;
    }
  }

  const chatHomeMatch = /^\.chat-homes\/([^/]+)\/(.+)$/.exec(relative);
  if (chatHomeMatch) {
    if (chatHomeMatch[1] !== workspaceKey) return null;
    const subRelative = chatHomeMatch[2];
    if (!isAllowedProfileRelPath(subRelative)) return null;
    try {
      const homeReal = fs.realpathSync(home);
      const chatHomeReal = fs.realpathSync(chatHome);
      if (chatHomeReal !== path.join(homeReal, '.chat-homes', workspaceKey)) return null;
      const resolved = resolveContainedExistingPath(chatHomeReal, subRelative);
      if (!isAllowedProfileRelPath(resolved.relPath)) return null;
      if (!fs.statSync(resolved.absPath).isFile()) return null;
      return {
        absPath: resolved.absPath,
        relPath: `${SANDBOX_HOME_MOUNT}/.chat-homes/${workspaceKey}/${resolved.relPath}`,
      };
    } catch {
      return null;
    }
  }

  if (!isAllowedProfileRelPath(relative)) return null;

  const resolveFromHome = (): ResolvedChatFile | null => {
    try {
      const resolved = resolveContainedExistingPath(home, relative);
      if (!isAllowedProfileRelPath(resolved.relPath)) return null;
      if (!fs.statSync(resolved.absPath).isFile()) return null;
      return { absPath: resolved.absPath, relPath: `${SANDBOX_HOME_MOUNT}/${resolved.relPath}` };
    } catch {
      return null;
    }
  };

  const resolveFromChatHome = (): ResolvedChatFile | null => {
    try {
      const homeReal = fs.realpathSync(home);
      const chatHomeReal = fs.realpathSync(chatHome);
      if (chatHomeReal !== path.join(homeReal, '.chat-homes', workspaceKey)) return null;
      const resolved = resolveContainedExistingPath(chatHomeReal, relative);
      if (!isAllowedProfileRelPath(resolved.relPath)) return null;
      if (!fs.statSync(resolved.absPath).isFile()) return null;
      return {
        absPath: resolved.absPath,
        relPath: `${SANDBOX_HOME_MOUNT}/.chat-homes/${workspaceKey}/${resolved.relPath}`,
      };
    } catch {
      return null;
    }
  };

  if (homePrefix === chatHome) {
    try {
      const homeReal = fs.realpathSync(home);
      const chatHomeReal = fs.realpathSync(chatHome);
      if (chatHomeReal !== path.join(homeReal, '.chat-homes', workspaceKey)) return null;
      const targetReal = fs.realpathSync(path.resolve(chatHomeReal, relative));
      if (!fs.statSync(targetReal).isFile()) return null;

      if (targetReal.startsWith(chatHomeReal + path.sep)) {
        const resolvedRelPath = path.relative(chatHomeReal, targetReal).split(path.sep).join('/');
        if (!resolvedRelPath || !isAllowedProfileRelPath(resolvedRelPath)) return null;
        return {
          absPath: targetReal,
          relPath: `${SANDBOX_HOME_MOUNT}/.chat-homes/${workspaceKey}/${resolvedRelPath}`,
        };
      }
      if (targetReal.startsWith(homeReal + path.sep)) {
        const resolvedRelPath = path.relative(homeReal, targetReal).split(path.sep).join('/');
        if (!resolvedRelPath || !isAllowedProfileRelPath(resolvedRelPath)) return null;
        return { absPath: targetReal, relPath: `${SANDBOX_HOME_MOUNT}/${resolvedRelPath}` };
      }
      return null;
    } catch {
      return null;
    }
  }

  const resolveFromBuiltinSkills = (): ResolvedChatFile | null => {
    if (!builtinSkillsDir) return null;
    const match = /^\.gemini\/config\/skills\/([^/]+)\/(.+)$/.exec(relative);
    if (!match) return null;
    const [, skillSlug, subPath] = match;
    const { active: activeBuiltins } = resolveActiveBuiltinSkillsForProfile(home, builtinSkillsDir);
    const active = activeBuiltins.find((entry) => entry.slug === skillSlug);
    if (!active) return null;
    try {
      const resolved = resolveContainedExistingPath(active.dir, subPath);
      const canonicalRel = `.gemini/config/skills/${skillSlug}/${resolved.relPath}`;
      if (!isAllowedProfileRelPath(canonicalRel)) return null;
      if (!fs.statSync(resolved.absPath).isFile()) return null;
      return {
        absPath: resolved.absPath,
        relPath: `${SANDBOX_HOME_MOUNT}/${canonicalRel}`,
      };
    } catch {
      return null;
    }
  };

  const resolveFromCustomSkills = (): ResolvedChatFile | null => {
    const match = /^\.gemini\/(antigravity|antigravity-cli|jetski)\/skills\/([^/]+)\/(.+)$/.exec(relative);
    if (!match) return null;
    const [, vendor, skillSlug, subPath] = match;
    const mapped = collectCustomGlobalSkillsByVendor(path.join(home, '.gemini'))
      .get(vendor as CustomGlobalSkillVendorRoot)
      ?.get(skillSlug);
    if (!mapped || !fs.existsSync(mapped)) return null;
    try {
      const resolved = resolveContainedExistingPath(mapped, subPath);
      const canonicalRel = `.gemini/${vendor}/skills/${skillSlug}/${resolved.relPath}`;
      if (!isAllowedProfileRelPath(canonicalRel)) return null;
      if (!fs.statSync(resolved.absPath).isFile()) return null;
      return {
        absPath: resolved.absPath,
        relPath: `${SANDBOX_HOME_MOUNT}/${canonicalRel}`,
      };
    } catch {
      return null;
    }
  };

  const resolveFromProjectSkills = (): ResolvedChatFile | null => {
    if (!chat.projectId) return null;
    const match = /^\.gemini\/skills\/([^/]+)\/(.+)$/.exec(relative);
    if (!match) return null;
    const [, skillSlug, subPath] = match;
    const project = db.getProject(chat.userId, chat.projectId);
    if (!project) return null;
    const projectSkillDir = path.join(path.dirname(project.storageDir), 'skills', skillSlug);
    if (!fs.existsSync(projectSkillDir)) return null;
    try {
      const resolved = resolveContainedExistingPath(projectSkillDir, subPath);
      const canonicalRel = `.gemini/skills/${skillSlug}/${resolved.relPath}`;
      if (!isAllowedProfileRelPath(canonicalRel)) return null;
      if (!fs.statSync(resolved.absPath).isFile()) return null;
      return {
        absPath: resolved.absPath,
        relPath: `${SANDBOX_HOME_MOUNT}/${canonicalRel}`,
      };
    } catch {
      return null;
    }
  };

  if (candidate.startsWith('~/')) {
    return (
      resolveFromBuiltinSkills() ??
      resolveFromProjectSkills() ??
      resolveFromCustomSkills() ??
      resolveFromChatHome() ??
      resolveFromHome()
    );
  }

  if (homePrefix === SANDBOX_HOME_MOUNT) {
    return (
      resolveFromBuiltinSkills() ??
      resolveFromProjectSkills() ??
      resolveFromCustomSkills() ??
      resolveFromHome() ??
      resolveFromChatHome()
    );
  }

  return resolveFromHome();
}

/** Resolve a stored artifact for every file endpoint, using the same chat boundary as link resolution. */
export function resolveArtifactFile(
  db: AppDatabase,
  chat: ChatRecord,
  artifact: Pick<ArtifactRecord, 'relPath'>,
  builtinSkillsDir?: string | null,
): ResolvedChatFile | null {
  return resolveChatFile(db, chat, artifact.relPath, builtinSkillsDir);
}

function buildArtifactUrls(artifact: ArtifactRecord): { previewUrl: string; downloadUrl: string } {
  const versionSuffix = artifact.sha256 ? `?v=${artifact.sha256.slice(0, 12)}` : '';
  return {
    previewUrl: `/api/files/${artifact.id}/content${versionSuffix}`,
    downloadUrl: `/api/files/${artifact.id}/content?download=1`,
  };
}

/** Read-only resolution of an authorized chat file path without DB/FS mutation. */
export function resolveChatFileForReference(params: {
  db: AppDatabase;
  userId: string;
  chatId: string;
  reference: string;
  builtinSkillsDir?: string | null;
}): ResolvedChatFile | null {
  const { db, userId, chatId } = params;
  const chat = db.getChat(userId, chatId);
  if (!chat) return null;
  const candidate = normalizeLinkCandidatePath(params.reference);
  if (!candidate || candidate === SANDBOX_WORKSPACE_MOUNT) return null;

  const byId = db.getArtifact(userId, candidate);
  if (byId?.chatId === chatId) return resolveArtifactFile(db, chat, byId, params.builtinSkillsDir);

  const exact = resolveChatFile(db, chat, candidate, params.builtinSkillsDir);
  if (exact) return exact;

  if (!/^file:\/\//i.test(params.reference.trim()) && /%[a-f0-9]{2}/i.test(candidate)) {
    try {
      const decoded = resolveChatFile(db, chat, decodeURIComponent(candidate), params.builtinSkillsDir);
      if (decoded) return decoded;
    } catch {
      // A literal percent sign is valid in a raw path.
    }
  }

  const workspaceRelative = workspaceRelativePath(candidate);
  // Older chunk-by-chunk rewriting produced generated//brain/<session>/<filename>.
  // Exact workspace paths win. A collision copy only makes recovery ambiguous
  // when it contains different bytes from the original filename.
  const legacy = /^generated\/\/brain\/[^/.][^/]*\/([^/]+)$/.exec(workspaceRelative);
  if (legacy && legacy[1] !== '.' && legacy[1] !== '..') {
    const native = resolveChatFile(db, chat, `${SANDBOX_HOME_MOUNT}/.gemini/brain/${legacy[0].slice('generated//brain/'.length)}`);
    if (native) return native;
    const filename = legacy[1];
    const ext = path.extname(filename);
    const stem = filename.slice(0, filename.length - ext.length);
    try {
      const relPath = `generated/${filename}`;
      const original = resolveContainedExistingPath(chat.workspaceDir, relPath);
      const originalStat = fs.statSync(original.absPath);
      const generated = resolveContainedExistingPath(chat.workspaceDir, 'generated');
      if (originalStat.isFile()) {
        let originalHash: string | undefined;
        const hasCollision = fs.readdirSync(generated.absPath, { withFileTypes: true }).some((entry) => {
          const name = entry.name;
          if (!entry.isFile() || !name.startsWith(`${stem}-`) || !name.endsWith(ext) ||
            !/^[a-f0-9]{8}$/.test(name.slice(stem.length + 1, ext ? -ext.length : undefined))) return false;

          const copy = resolveContainedExistingPath(generated.absPath, name);
          if (fs.statSync(copy.absPath).size !== originalStat.size) return true;
          originalHash ??= sha256File(original.absPath);
          return sha256File(copy.absPath) !== originalHash;
        });
        if (!hasCollision) return resolveChatFile(db, chat, relPath);
      }
    } catch {
      // No legacy workspace file to recover.
    }
  }

  return null;
}

export async function resolveAuthorizedChatFileReference(params: {
  artifactService: ArtifactService;
  db: AppDatabase;
  userId: string;
  chatId: string;
  reference: string;
  label?: string;
  mimeType?: string | null;
  messageId?: string;
  runId?: string;
  builtinSkillsDir?: string | null;
}): Promise<ResolvedWorkspaceLink | null> {
  const { artifactService, db, userId, chatId } = params;
  const chat = db.getChat(userId, chatId);
  if (!chat) return null;
  const file = resolveChatFileForReference({
    db,
    userId,
    chatId,
    reference: params.reference,
    builtinSkillsDir: params.builtinSkillsDir,
  });
  if (!file) return null;

  try {
    const { absPath, relPath } = file;
    const existing = db.findArtifactByRelPath(userId, chatId, relPath);
    const filename =
      existing?.source === 'attachment'
        ? existing.filename
        : params.label ?? existing?.filename ?? path.basename(relPath);
    const { mimeType, previewKind } =
      params.mimeType && existing?.source !== 'attachment'
        ? detectContentFileType(filename, params.mimeType)
        : existing ?? detectMimeAndPreviewKind(path.basename(relPath));

    const { artifact } = await artifactService.ingestWorkspaceFile({
      userId,
      chatId,
      workspaceDir: chat.workspaceDir,
      relPath,
      absPath: path.isAbsolute(relPath) ? absPath : undefined,
      filename,
      mimeType,
      previewKind,
      source: existing?.source ?? (relPath.startsWith('.project-context/') ? 'project_copy' : 'generated'),
      messageId: params.messageId ?? existing?.messageId ?? null,
      runId: params.runId ?? existing?.runId ?? null,
      preserveUnchangedManagedOwner: true,
    });
    return { artifact, ...buildArtifactUrls(artifact) };
  } catch (err) {
    if (err instanceof ExternalConcurrentWriteError || err instanceof ArtifactError) {
      throw err;
    }
    return null;
  }
}
