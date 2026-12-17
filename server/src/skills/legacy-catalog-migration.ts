import fs from 'node:fs';
import path from 'node:path';
import type { AppConfig } from '../config.js';
import type { AppDatabase, LegacyCatalogTargets } from '../db/database.js';
import { formatMcpPermissionRule, getAgyPermissionRules, updateAgyPermissionRules } from '../acp/profile-settings.js';
import { BUILTIN_ARTIFACT_MCP_NAME, BUILTIN_ARTIFACT_TOOLS } from '../mcp/builtin-artifact-mcp.js';
import { isValidSkillSlug, LEGACY_BUILTIN_SYNC_MARKER } from './builtin-skills.js';
import { ensureContainedDirectoryNoFollow, openContainedRegularFileNoFollow, removeContainedSubtreeNoFollow } from '../files/workspace.js';
import { parseSkillMarkdown } from './skill-service.js';

const PROJECT_COPY_MARKER = '.agy-project-skill';
// Only these roots were written by the old profile catalog. The alternate
// discovery paths belong to native Antigravity; remove their old links, not originals.
const PROFILE_SKILLS = [
  ['.gemini', 'config', 'skills'],
  ['.gemini', 'config', 'skills-disabled'],
];
const LEGACY_PROFILE_LINK_SOURCES = [
  ...PROFILE_SKILLS,
  ['.gemini', 'skills'],
  ['.gemini', 'antigravity', 'skills'],
  ['.gemini', 'antigravity-cli', 'skills'],
  ['.gemini', 'jetski', 'skills'],
];
const CHAT_SKILLS = [
  ['.agents', 'skills'], ['.agents', 'skills-disabled'], ['.agent', 'skills'],
];

function stat(file: string): fs.Stats | undefined {
  return fs.lstatSync(file, { throwIfNoEntry: false });
}

function pathPart(part: string): boolean {
  return /^[a-zA-Z0-9_-]+$/.test(part);
}

/** The configured root is trusted, but nothing beneath it may redirect an on-disk deletion. */
function directory(root: string, ...parts: string[]): string | undefined {
  let current = root;
  for (const part of parts) {
    current = path.join(current, part);
    if (!stat(current)?.isDirectory()) return;
  }
  return current;
}

function registeredDirectory(root: string, record: string, ...parts: string[]): string | undefined {
  if (!path.isAbsolute(record) || record !== path.join(root, ...parts)) return;
  if (!fs.existsSync(root)) return;
  return directory(fs.realpathSync(root), ...parts);
}

function purgeSkills(
  trustedRoot: string, root: string,
  shouldPurge: (slug: string, skillDir: string) => boolean,
  artifactPaths?: (slug: string) => string[],
  allowMarkedProjection = false,
): void {
  for (const item of fs.readdirSync(root, { withFileTypes: true })) {
    if (!item.isDirectory() || !isValidSkillSlug(item.name)) continue;
    const dir = path.join(root, item.name);
    if (!stat(dir)?.isDirectory()) continue;
    const markedProjection = allowMarkedProjection && stat(path.join(dir, PROJECT_COPY_MARKER))?.isFile();
    if (!markedProjection && !stat(path.join(dir, 'SKILL.md'))?.isFile()) continue;
    if (stat(path.join(dir, LEGACY_BUILTIN_SYNC_MARKER)) || stat(path.join(dir, '.git'))) continue;
    if (shouldPurge(item.name, dir)) {
      const preserveRelativePaths = new Set(artifactPaths?.(item.name) ?? []);
      if (!preserveRelativePaths.has('')) {
        removeContainedSubtreeNoFollow(trustedRoot, path.relative(trustedRoot, dir), {
          lastRootEntry: markedProjection ? PROJECT_COPY_MARKER : 'SKILL.md',
          preserveRelativePaths,
        });
      }
    }
  }
}

function purgeProjectionLinks(trustedRoot: string, root: string | undefined, isRetiredSource: (source: string) => boolean): void {
  if (!root) return;
  const { dirFd } = ensureContainedDirectoryNoFollow(trustedRoot, path.relative(trustedRoot, root), { createMissing: false });
  const procDir = '/proc/self/fd/' + dirFd;
  try {
    for (const item of fs.readdirSync(procDir, { withFileTypes: true })) {
      if (!item.isSymbolicLink() || !isValidSkillSlug(item.name)) continue;
      const link = path.join(procDir, item.name);
      const dest = path.resolve(root, fs.readlinkSync(link));
      if (path.basename(dest) === item.name && isRetiredSource(path.dirname(dest))) fs.unlinkSync(link);
    }
  } finally {
    fs.closeSync(dirFd);
  }
}

function readToolNames(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const tools: unknown = JSON.parse(raw);
    return Array.isArray(tools) ? tools.filter((tool): tool is string =>
      typeof tool === 'string' && !!tool.trim() && !/[\r\n\0)]/.test(tool)).map(tool => tool.trim()) : [];
  } catch {
    return [];
  }
}

function revokeMcpGrants(profileDir: string, grant: LegacyCatalogTargets['profileMcpGrants'][number]): void {
  const { name } = grant;
  if (!name || /[\r\n\0/()]/.test(name)) return;
  const settingsDir = directory(profileDir, '.gemini', 'antigravity-cli');
  if (!settingsDir || !stat(path.join(settingsDir, 'settings.json'))?.isFile()) return;
  const allowed = new Set(readToolNames(grant.sharedAllowedJson));
  const disabled = new Set(readToolNames(grant.sharedDisabledJson));
  const keep = new Set(grant.sharedEnabled ? readToolNames(grant.sharedToolsJson)
    .filter(tool => (!allowed.size || allowed.has(tool)) && !disabled.has(tool)) : []);
  if (name === BUILTIN_ARTIFACT_MCP_NAME) {
    for (const tool of Object.keys(BUILTIN_ARTIFACT_TOOLS)) keep.add(tool);
  }
  const rules = new Set(readToolNames(grant.toolsJson).filter(tool => !keep.has(tool))
    .map(tool => formatMcpPermissionRule(name, tool)));
  if (rules.size === 0 || !getAgyPermissionRules(profileDir, { strict: true }).allow.some(rule => rules.has(rule))) return;
  updateAgyPermissionRules(profileDir, current => ({ ...current, allow: current.allow.filter(rule => !rules.has(rule)) }));
}

type LegacySkill = LegacyCatalogTargets['skills'][number];
function indexedSkills(skills: LegacySkill[]) {
  const index = new Map<string, Map<string, LegacySkill>>();
  for (const skill of skills) {
    if (!pathPart(skill.userId) || !isValidSkillSlug(skill.slug)) continue;
    const key = JSON.stringify([skill.userId, skill.scope, skill.chatId ?? skill.projectId ?? '']);
    let names = index.get(key);
    if (!names) index.set(key, names = new Map());
    names.set(skill.slug, skill);
  }
  return (userId: string, scope: LegacySkill['scope'], entityId = '') => index.get(JSON.stringify([userId, scope, entityId]));
}

function manifestWasNotReplaced(skillDir: string, evidence: LegacySkill): boolean {
  const manifest = stat(path.join(skillDir, 'SKILL.md'));
  return Boolean(manifest?.isFile() && Math.floor(Math.max(manifest.mtimeMs, manifest.ctimeMs)) <= evidence.recordedAt);
}

function matchesOldRegistration(
  skillDir: string, record: LegacySkill | undefined, enabled: boolean, unambiguous: boolean
): boolean {
  return Boolean(record && manifestWasNotReplaced(skillDir, record)
    && (record.enabled === null ? unambiguous : (record.enabled === 1) === enabled));
}

/**
 * A retired Chat HOME link is independent evidence of projection, not a
 * directory to follow. The source must be exactly this registered owner's
 * canonical old catalog and match the same slug.
 */
function rememberLegacyProjections(
  trustedRoot: string, projection: string | undefined, sourceCatalog: string, proof: Map<string, bigint>
): void {
  if (!projection) return;
  const { dirFd } = ensureContainedDirectoryNoFollow(trustedRoot, path.relative(trustedRoot, projection), { createMissing: false });
  const anchored = '/proc/self/fd/' + dirFd;
  try {
    for (const item of fs.readdirSync(anchored, { withFileTypes: true })) {
      if (!item.isSymbolicLink() || !isValidSkillSlug(item.name)) continue;
      const link = path.join(anchored, item.name);
      const source = path.join(sourceCatalog, item.name);
      if (path.resolve(projection, fs.readlinkSync(link)) !== source) continue;
      const st = fs.lstatSync(link, { bigint: true, throwIfNoEntry: false });
      if (!st?.isSymbolicLink()) continue;
      const previous = proof.get(source);
      if (previous === undefined || st.ctimeNs > previous) proof.set(source, st.ctimeNs);
    }
  } finally {
    fs.closeSync(dirFd);
  }
}

function isPackagedPath(dir: string, packagedRoot: string): boolean {
  return dir === packagedRoot || dir.startsWith(packagedRoot + path.sep) || packagedRoot.startsWith(dir + path.sep);
}

/** Require a valid old Skill entry, not just a folder under a familiar path. */
function hasScopedFormat(
  root: string, dir: string, slug: string, packagedRoot: string, projectedAt?: bigint,
): boolean {
  // The configured packaged distribution is never a retirement source, even
  // when an administrator has chosen an unusual location for it.
  if (isPackagedPath(dir, packagedRoot)) return false;
  try {
    const file = openContainedRegularFileNoFollow(root, path.relative(root, path.join(dir, 'SKILL.md')), { maxBytes: 153_600 });
    try {
      if (projectedAt !== undefined &&
          (file.stat.mtimeNs > projectedAt || file.stat.ctimeNs > projectedAt)) return false;
      return Boolean(parseSkillMarkdown(fs.readFileSync(file.fd, 'utf8'), slug).description.trim());
    } finally {
      fs.closeSync(file.fd);
    }
  } catch {
    // An unreadable, redirected, unbounded or unknown entry is not proof.
    return false;
  }
}

/** One startup migration for ChatUI's retired catalogs; never promotes private data. */
export function removeLegacyCatalogs(config: AppConfig, db: AppDatabase): void {
  db.runLegacyCatalogPurge(({ profiles, projects, chats, deletedChatIds, skills, profileMcpGrants }) => {
    const lookup = indexedSkills(skills);
    const profilesRoot = fs.realpathSync(config.profilesRoot);
    const projectsRoot = fs.realpathSync(config.projectsRoot);
    const workspacesRoot = fs.realpathSync(config.workspacesRoot);
    const packagedRoot = fs.existsSync(config.builtinSkillsDir) ? fs.realpathSync(config.builtinSkillsDir) : path.resolve(config.builtinSkillsDir);
    const profileDirs = new Map<string, string>();
    for (const { userId, profileDir } of profiles) {
      if (!pathPart(userId)) continue;
      const dir = registeredDirectory(config.profilesRoot, profileDir, userId, 'agy-home');
      if (dir) profileDirs.set(userId, dir);
    }
    const projectDirs = new Map<string, { userId: string; dir: string }>();
    for (const { id, userId, storageDir } of projects) {
      if (!pathPart(userId) || !pathPart(id) || storageDir !== path.join(config.projectsRoot, userId, id, 'files')) continue;
      const dir = registeredDirectory(config.projectsRoot, path.dirname(storageDir), userId, id);
      if (dir) projectDirs.set(id, { userId, dir });
    }
    const projectedAt = new Map<string, bigint>();
    for (const { id, userId, projectId, workspaceDir } of chats) {
      if (!pathPart(id) || !pathPart(userId) || workspaceDir !== path.join(config.workspacesRoot, userId, id)) continue;
      const profile = profileDirs.get(userId);
      const gemini = profile && directory(profile, '.chat-homes', id, '.gemini');
      if (!gemini) continue;
      const project = projectId && projectDirs.get(projectId);
      if (project && project.userId === userId) {
        rememberLegacyProjections(profilesRoot, directory(gemini, 'skills'), path.join(project.dir, 'skills'), projectedAt);
      }
      const canonicalProfile = path.join(profile, '.gemini', 'config', 'skills');
      for (const vendor of ['antigravity', 'antigravity-cli', 'jetski']) {
        rememberLegacyProjections(profilesRoot, directory(gemini, vendor, 'skills'), canonicalProfile, projectedAt);
      }
    }

    for (const [userId, dir] of profileDirs) {
      const records = lookup(userId, 'global');
      const candidates = LEGACY_PROFILE_LINK_SOURCES.map(parts => directory(dir, ...parts));
      const profilesToCheck = PROFILE_SKILLS.map(parts => directory(dir, ...parts));
      for (const [index, catalog] of profilesToCheck.entries()) {
        if (!catalog) continue;
        purgeSkills(profilesRoot, catalog, (slug, skillDir) => {
          if (isPackagedPath(skillDir, packagedRoot)) return false;
          const stamp = projectedAt.get(skillDir);
          // Disabled storage is a specific retired app storage lane, never
          // an Antigravity native discovery directory.
          if ((index === 1 || stamp !== undefined) &&
              hasScopedFormat(profilesRoot, skillDir, slug, packagedRoot, stamp)) return true;
          return matchesOldRegistration(skillDir, records?.get(slug), index === 0,
            candidates.filter(base => base && stat(path.join(base, slug))).length === 1);
        });
      }
    }
    for (const grant of profileMcpGrants) {
      const profileDir = profileDirs.get(grant.ownerUserId);
      if (profileDir) revokeMcpGrants(profileDir, grant);
    }

    for (const [id, { userId, dir }] of projectDirs) {
      const records = lookup(userId, 'project', id);
      const catalogs = ['skills', 'skills-disabled'].map(section => directory(dir, section));
      for (const [index, catalog] of catalogs.entries()) {
        if (!catalog) continue;
        purgeSkills(projectsRoot, catalog, (slug, skillDir) => {
          if (isPackagedPath(skillDir, packagedRoot)) return false;
          const stamp = projectedAt.get(skillDir);
          if ((index === 1 || stamp !== undefined) &&
              hasScopedFormat(projectsRoot, skillDir, slug, packagedRoot, stamp)) return true;
          return matchesOldRegistration(skillDir, records?.get(slug), index === 0,
            catalogs.filter(base => base && stat(path.join(base, slug))).length === 1);
        });
      }
    }

    for (const { id, userId, workspaceDir } of chats) {
      if (!pathPart(userId) || !pathPart(id) || workspaceDir !== path.join(config.workspacesRoot, userId, id)) continue;
      const dir = registeredDirectory(config.workspacesRoot, workspaceDir, userId, id);
      const records = lookup(userId, 'workspace', id);
      if (dir) {
        const authoredInRepository = Boolean(stat(path.join(dir, '.git')));
        const catalogs = CHAT_SKILLS.map(parts => directory(dir, ...parts));
        const unambiguous = new Set<string>();
        for (const slug of records?.keys() ?? []) {
          if (catalogs.filter(catalog => catalog && stat(path.join(catalog, slug))).length === 1) unambiguous.add(slug);
        }
        for (const [index, catalog] of catalogs.entries()) {
          if (!catalog) continue;
          const parts = CHAT_SKILLS[index];
          purgeSkills(workspacesRoot, catalog, (slug, skillDir) => {
            if (isPackagedPath(skillDir, packagedRoot)) return false;
            // A Git workspace can contain an authored directory with this
            // spelling. Use only the explicit old registration/marker there.
            if (index === 1 && !authoredInRepository && hasScopedFormat(workspacesRoot, skillDir, slug, packagedRoot)) return true;
            const markedCopy = stat(path.join(skillDir, PROJECT_COPY_MARKER))?.isFile();
            if (markedCopy) return true;
            const evidence = records?.get(slug);
            return index < 2 && Boolean(evidence && (!authoredInRepository || evidence.enabled !== null)
              && matchesOldRegistration(skillDir, evidence, index === 0, unambiguous.has(slug)));
          }, slug => db.listLegacyWorkspaceSkillArtifactPaths(userId, id, [...parts, slug].join('/')), true);
        }
      }

    }
    // A deleted chat can still have its home projection. A matching deletion
    // event is required; do not scan arbitrary profile directories.
    for (const { id, userId } of [...chats, ...deletedChatIds]) {
      if (!pathPart(userId) || !pathPart(id)) continue;
      const profile = profileDirs.get(userId);
      if (!profile) continue;
      const gemini = directory(profile, '.chat-homes', id, '.gemini');
      if (!gemini) continue;
      // Only remove disposable aliases in the known retired layout, never their targets.
      const ownerProjects = path.join(fs.realpathSync(config.projectsRoot), userId);
      purgeProjectionLinks(fs.realpathSync(config.profilesRoot), directory(gemini, 'skills'), source => {
        const parts = path.relative(ownerProjects, source).split(path.sep);
        return parts.length === 2 && pathPart(parts[0]) && parts[1] === 'skills';
      });
      const sources = new Set(LEGACY_PROFILE_LINK_SOURCES.map(parts => path.join(profile, ...parts)));
      for (const vendor of ['antigravity', 'antigravity-cli', 'jetski']) {
        purgeProjectionLinks(fs.realpathSync(config.profilesRoot), directory(gemini, vendor, 'skills'), source => sources.has(source));
      }
    }
  });
}
