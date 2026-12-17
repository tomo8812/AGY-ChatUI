import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { globalSkillRoot } from './global-skill-root.js';
import type { AppConfig } from '../config.js';
import type { AppDatabase } from '../db/database.js';
import {
  PathContainmentError,
  resolveContainedExistingPath,
  resolveContainedWriteTarget,
} from '../files/workspace.js';
import type { SyncHub } from '../sync/hub.js';
import type {
  AvailableCommandItem,
  SkillDetail,
  SkillOrigin,
  SkillResourceFile,
  SkillScope,
  SkillSummary,
  SkillTemplate,
} from '../types.js';
import {
  LEGACY_BUILTIN_SYNC_MARKER,
  migrateLegacySyncedBuiltins,
  readBuiltinSkillsCatalog,
  skillsUnavailable,
} from './builtin-skills.js';

const PROJECT_SYNC_MARKER = '.agy-project-skill';
const BUILTIN_SYNC_MARKER = LEGACY_BUILTIN_SYNC_MARKER;

export class SkillValidationError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(code: string, message: string, statusCode = 400) {
    super(message);
    this.name = 'SkillValidationError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export const BUILTIN_SKILL_TEMPLATES: SkillTemplate[] = [
  {
    slug: 'code-review',
    name: 'コードレビュー',
    description: '変更されたコードやファイルをバグ・セキュリティ・保守性・性能の観点でレビューするときに使う。',
    instructions: [
      '# Code Review Skill',
      '',
      '指定されたコード・差分・ファイルをレビューしてください。',
      '',
      '## 観点',
      '1. **正確性・エッジケース**: バグ、境界値、エラーハンドリング漏れがないか',
      '2. **セキュリティ**: 入力検証、インジェクション、機密情報の露出、権限境界の漏れがないか',
      '3. **可読性・保守性**: 責務の分離、命名、不要な複雑さがないか',
      '4. **パフォーマンス**: 不要なループ、N+1、重いI/Oがないか',
      '',
      '## 出力形式',
      '- 重要度（High / Medium / Low）ごとに整理',
      '- 問題箇所と具体的な改善案（コード例つき）を簡潔に提示',
    ].join('\n'),
  },
  {
    slug: 'summarize-doc',
    name: '資料・長文の構造化要約',
    description: '添付資料や長文の仕様書・議事録を要点・決定事項・課題・次のアクションに構造化して整理する。',
    instructions: [
      '# Structured Document Summary Skill',
      '',
      '対象ドキュメントや会話内容を以下の形式で簡潔に構造化してください。',
      '',
      '## 出力構成',
      '1. **一言サマリー**（3行以内）',
      '2. **主要なポイント**（箇条書き）',
      '3. **課題・リスク・未決事項**',
      '4. **次のアクション**（担当・優先度があれば明記）',
    ].join('\n'),
  },
  {
    slug: 'bug-investigation',
    name: '不具合・エラー原因調査',
    description: 'エラーメッセージ、ログ、再現手順から原因仮説を立てて調査・修正方針を特定する。',
    instructions: [
      '# Bug Investigation Skill',
      '',
      'エラーログ・スタックトレース・症状から根本原因を切り分けてください。',
      '',
      '## 手順',
      '1. 観測された事実とエラーメッセージを整理する',
      '2. あり得る原因仮説を優先度順に挙げる',
      '3. ワークスペース内の関連コードやテストを確認して仮説を検証する',
      '4. 根本原因と最小限で安全な修正方針・再発防止策を報告する',
    ].join('\n'),
  },
  {
    slug: 'release-notes',
    name: 'リリースノート作成',
    description: '変更点やコミット・ファイル差分からユーザー向けの分かりやすい日本語リリースノートを作成する。',
    instructions: [
      '# Release Notes Skill',
      '',
      '変更内容をもとにユーザーへ案内しやすい日本語のリリースノートを作成してください。',
      '',
      '## カテゴリ',
      '- **新機能**',
      '- **改善・最適化**',
      '- **不具合修正**',
      '- **注意点・破壊的変更**（該当する場合のみ）',
    ].join('\n'),
  },
];

export function validateSkillSlug(rawSlug: string): string {
  const normalized = rawSlug.trim().toLowerCase();
  if (!normalized || !/^(?:[a-z0-9]|[a-z0-9][a-z0-9-]{0,62}[a-z0-9])$/.test(normalized)) {
    throw new SkillValidationError(
      'INVALID_SKILL_SLUG',
      'スキルID（スラッグ）は半角英小文字・数字・ハイフン（1〜64文字、先頭と末尾は英数字）で指定してください。'
    );
  }
  return normalized;
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    try {
      return String(JSON.parse(trimmed));
    } catch {
      return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

function formatYamlScalar(value: string): string {
  const cleaned = value.replace(/\r\n/g, '\n').trim();
  if (!cleaned) return '""';
  if (
    cleaned.includes('\n') ||
    cleaned.includes(':') ||
    cleaned.includes('#') ||
    cleaned.includes('"') ||
    cleaned.includes("'") ||
    /^[-?[\]{}&*!|>%@`]/.test(cleaned) ||
    /^(?:true|false|null|yes|no|on|off)$/i.test(cleaned)
  ) {
    return JSON.stringify(cleaned);
  }
  return cleaned;
}

export interface ParsedSkillMarkdown {
  name: string;
  description: string;
  disableModelInvocation: boolean;
  instructions: string;
}

export function parseSkillMarkdown(rawSkillMd: string, fallbackSlug: string): ParsedSkillMarkdown {
  const normalized = rawSkillMd.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const fmMatch = /^---\n([\s\S]*?)\n---(?:\n([\s\S]*))?$/.exec(normalized);
  if (!fmMatch) {
    const firstHeading = /^#\s+(.+)$/m.exec(normalized)?.[1]?.trim() || fallbackSlug;
    return {
      name: firstHeading,
      description: '',
      disableModelInvocation: false,
      instructions: normalized.trim(),
    };
  }

  const frontmatter = fmMatch[1];
  const body = (fmMatch[2] ?? '').replace(/^\n+/, '').trim();
  const lines = frontmatter.split('\n');

  let name = '';
  let description = '';
  let disableModelInvocation = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const kv = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1].toLowerCase();
    const valRaw = kv[2].trim();

    if ((valRaw === '|' || valRaw === '|-' || valRaw === '>' || valRaw === '>-') && i + 1 < lines.length) {
      const collected: string[] = [];
      let j = i + 1;
      while (j < lines.length && (/^\s+/.test(lines[j]) || lines[j].trim() === '')) {
        collected.push(lines[j].replace(/^\s{2}/, ''));
        j += 1;
      }
      i = j - 1;
      const joined = collected.join(valRaw.startsWith('>') ? ' ' : '\n').trim();
      if (key === 'name') name = joined;
      else if (key === 'description') description = joined;
      continue;
    }

    if (key === 'name') {
      name = unquoteYamlScalar(valRaw);
    } else if (key === 'description') {
      description = unquoteYamlScalar(valRaw);
    } else if (key === 'disable-model-invocation') {
      const low = unquoteYamlScalar(valRaw).toLowerCase();
      disableModelInvocation = low === 'true' || low === '1' || low === 'yes';
    }
  }

  return {
    name: name || fallbackSlug,
    description,
    disableModelInvocation,
    instructions: body,
  };
}

export function buildSkillMarkdown(params: {
  slug: string;
  name?: string;
  description: string;
  instructions: string;
  disableModelInvocation?: boolean;
}): string {
  const effectiveName = (params.name?.trim() || params.slug).replace(/\r?\n/g, ' ');
  const desc = params.description.trim();
  const body = params.instructions.replace(/\r\n/g, '\n').trim();

  const lines = [
    '---',
    `name: ${formatYamlScalar(effectiveName)}`,
    `description: ${formatYamlScalar(desc)}`,
  ];
  if (params.disableModelInvocation) {
    lines.push('disable-model-invocation: true');
  }
  lines.push('---', '');
  if (body) {
    lines.push(body, '');
  }
  return lines.join('\n');
}

function listSkillResourceFiles(skillDir: string, generations?: string[]): SkillResourceFile[] {
  const out: SkillResourceFile[] = [];
  if (!fs.existsSync(skillDir)) return out;
  const rootReal = fs.realpathSync(skillDir);

  const walk = (dir: string, prefix = '') => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (
        entry.name === '.git' ||
        entry.name === 'node_modules' ||
        entry.name === '__pycache__' ||
        entry.name === PROJECT_SYNC_MARKER ||
        entry.name === BUILTIN_SYNC_MARKER
      ) {
        continue;
      }
      if (prefix === '' && entry.name === 'SKILL.md') continue;
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      const real = fs.realpathSync(full);
      if (!real.startsWith(rootReal + path.sep)) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(real, rel);
      } else if (entry.isFile()) {
        const stat = fs.statSync(real, { bigint: true });
        generations?.push(JSON.stringify([rel, String(stat.dev), String(stat.ino), String(stat.size), String(stat.ctimeNs), String(stat.mtimeNs)]));
        out.push({
          relPath: rel,
          name: entry.name,
          sizeBytes: Number(stat.size),
          updatedAt: Number(stat.mtimeMs),
        });
      }
    }
  };
  walk(rootReal);
  out.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return out;
}


interface ResolvedScopeRoots {
  enabledDir: string;
  disabledDir: string;
  projectId: string | null;
  chatId: string | null;
}

function inspectSkill(skillDir: string, enabled: boolean) {
  const file = path.join(skillDir, 'SKILL.md');
  const stat = fs.statSync(file, { bigint: true });
  const raw = fs.readFileSync(file, 'utf8');
  const generations: string[] = [];
  const resources = listSkillResourceFiles(skillDir, generations);
  const revision = createHash('sha256')
    .update(JSON.stringify([enabled, String(stat.dev), String(stat.ino), String(stat.ctimeNs), raw, generations.sort()]))
    .digest('hex');
  return { raw, resources, updatedAt: Number(stat.mtimeMs), revision };
}

function assertSkillRevision(skillDir: string, enabled: boolean, expected?: string): void {
  if (expected && inspectSkill(skillDir, enabled).revision !== expected) {
    throw new SkillValidationError('SKILL_CHANGED', '別の場所で変更されています。開き直してから操作してください。', 409);
  }
}

function isReservedSkillResource(skillDir: string, absPath: string, relPath: string): boolean {
  const resolved = path.relative(fs.realpathSync(skillDir), absPath);
  return [relPath, resolved].some(p => ['skill.md', PROJECT_SYNC_MARKER, BUILTIN_SYNC_MARKER].includes(p.toLowerCase()));
}

export class SkillService {
  constructor(
    private readonly config: AppConfig,
    private readonly db: AppDatabase,
    private readonly hub: SyncHub
  ) {}

  private resolveScopeRoots(
    _userId: string,
    scope: SkillScope,
    projectId?: string | null,
    chatId?: string | null
  ): ResolvedScopeRoots {
    if (scope !== 'global' || projectId != null || chatId != null) {
      throw new SkillValidationError('INVALID_SCOPE', 'スキルは全体設定のみ利用できます。');
    }
    // Never treat a user's former "global" directories as shared. They can contain
    // private instructions or resources.
    return {
      enabledDir: globalSkillRoot(this.config),
      disabledDir: globalSkillRoot(this.config, false),
      projectId: null,
      chatId: null,
    };
  }

  private checkManagedSkill(userId: string, roots: ResolvedScopeRoots, slug: string): void {
    if (this.db.findUserById(userId)?.role !== 'admin') {
      throw new SkillValidationError('FORBIDDEN', '管理者のみ変更できます。', 403);
    }
    for (const root of [roots.enabledDir, roots.disabledDir]) {
      const dir = path.join(root, slug);
      if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink() ||
          fs.lstatSync(path.join(dir, 'SKILL.md'), { throwIfNoEntry: false })?.isSymbolicLink()) {
        throw new SkillValidationError('INVALID_SKILL_PATH', 'スキルの保存先が不正です。', 403);
      }
    }
  }

  private notifyChanged(): void {
    for (const { userId } of this.db.listAgyProfiles()) {
      this.hub.emitDurable({ userId, type: 'skills.updated', payload: { scope: 'global' } });
    }
  }

  private readSkillsFromRoots(scope: SkillScope, roots: ResolvedScopeRoots): Array<{
    summary: SkillSummary;
    dir: string;
  }> {
    const items: Array<{ summary: SkillSummary; dir: string }> = [];
    const seenCustom = new Set<string>();
    const builtinCatalog =
      scope === 'global' ? readBuiltinSkillsCatalog(this.config.builtinSkillsDir) : new Map();

    // Always include cataloged Built-in skills first (never excluded by same-name Custom skills)
    if (scope === 'global' && builtinCatalog.size > 0) {
      for (const [slug, builtin] of builtinCatalog.entries()) {
        const skillMdPath = path.join(builtin.dir, 'SKILL.md');
        if (!fs.lstatSync(skillMdPath, { throwIfNoEntry: false })?.isFile()) continue;
        try {
          const { raw, resources, revision, updatedAt } = inspectSkill(builtin.dir, true);
          const parsed = parseSkillMarkdown(raw, slug);
          items.push({
            dir: builtin.dir,
            summary: {
              slug,
              name: parsed.name || slug,
              description: parsed.description,
              scope: 'global',
              origin: 'builtin',
              projectId: null,
              chatId: null,
              enabled: true,
              disableModelInvocation: parsed.disableModelInvocation,
              resourceCount: resources.length,
              updatedAt,
              revision,
              storageKind: 'builtin',
            },
          });
        } catch {
          // ignore unreadable entry
        }
      }
    }

    const scanDir = (
      baseDir: string,
      enabled: boolean,
      storageKind: 'canonical' | 'legacy'
    ) => {
      if (!fs.existsSync(baseDir)) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(baseDir, { withFileTypes: true });
      } catch {
        return;
      }

      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        let slug: string;
        try {
          slug = validateSkillSlug(entry.name);
        } catch {
          continue;
        }
        if (seenCustom.has(slug)) continue;

        const skillDir = path.join(baseDir, entry.name);
        // Ignore legacy built-in synced copies if any remain before migration
        if (scope === 'global' && fs.existsSync(path.join(skillDir, BUILTIN_SYNC_MARKER))) {
          continue;
        }

        const skillMdPath = path.join(skillDir, 'SKILL.md');
        if (!fs.lstatSync(skillMdPath, { throwIfNoEntry: false })?.isFile()) continue;

        try {
          const { raw, resources, revision, updatedAt } = inspectSkill(skillDir, enabled);
          const parsed = parseSkillMarkdown(raw, slug);
          seenCustom.add(slug);
          items.push({
            dir: skillDir,
            summary: {
              slug,
              name: parsed.name || slug,
              description: parsed.description,
              scope,
              origin: 'custom',
              projectId: roots.projectId,
              chatId: roots.chatId,
              enabled,
              disableModelInvocation: parsed.disableModelInvocation,
              resourceCount: resources.length,
              updatedAt,
              revision,
              storageKind,
            },
          });
        } catch {
          // ignore unreadable entry
        }
      }
    };

    scanDir(roots.enabledDir, true, 'canonical');
    scanDir(roots.disabledDir, false, 'canonical');

    items.sort(
      (a, b) =>
        a.summary.slug.localeCompare(b.summary.slug) ||
        (a.summary.origin === b.summary.origin ? 0 : a.summary.origin === 'builtin' ? -1 : 1)
    );
    return items;
  }

  private findSkillDir(
    userId: string,
    params: {
      scope: SkillScope;
      slug: string;
      origin?: SkillOrigin;
      projectId?: string | null;
      chatId?: string | null;
    }
  ): {
    scope: SkillScope;
    slug: string;
    roots: ResolvedScopeRoots;
    skillDir: string;
    enabled: boolean;
    storageKind: 'canonical' | 'legacy' | 'builtin';
    origin: SkillOrigin;
  } {
    const slug = validateSkillSlug(params.slug);
    const roots = this.resolveScopeRoots(userId, params.scope, params.projectId, params.chatId);
    this.checkManagedSkill(userId, roots, slug);
    const builtinCatalog =
      params.scope === 'global' ? readBuiltinSkillsCatalog(this.config.builtinSkillsDir) : new Map();

    // Check Built-in first when origin is 'builtin' or unspecified
    if (params.origin !== 'custom' && params.scope === 'global' && builtinCatalog.has(slug)) {
      const builtin = builtinCatalog.get(slug)!;
      return {
        scope: 'global',
        slug,
        roots,
        skillDir: builtin.dir,
        enabled: true,
        storageKind: 'builtin',
        origin: 'builtin',
      };
    }

    if (params.origin === 'builtin') {
      throw new SkillValidationError('SKILL_NOT_FOUND', `スキル "/${slug}" が見つかりません。`, 404);
    }

    const canonicalEnabled = path.join(roots.enabledDir, slug);
    if (
      fs.existsSync(path.join(canonicalEnabled, 'SKILL.md')) &&
      !(params.scope === 'global' && fs.existsSync(path.join(canonicalEnabled, BUILTIN_SYNC_MARKER)))
    ) {
      return {
        scope: params.scope,
        slug,
        roots,
        skillDir: canonicalEnabled,
        enabled: true,
        storageKind: 'canonical',
        origin: 'custom',
      };
    }

    const canonicalDisabled = path.join(roots.disabledDir, slug);
    if (
      fs.existsSync(path.join(canonicalDisabled, 'SKILL.md')) &&
      !(params.scope === 'global' && fs.existsSync(path.join(canonicalDisabled, BUILTIN_SYNC_MARKER)))
    ) {
      return {
        scope: params.scope,
        slug,
        roots,
        skillDir: canonicalDisabled,
        enabled: false,
        storageKind: 'canonical',
        origin: 'custom',
      };
    }

    throw new SkillValidationError('SKILL_NOT_FOUND', `スキル "/${slug}" が見つかりません。`, 404);
  }

  private buildDetailFromDir(params: {
    scope: SkillScope;
    slug: string;
    roots: ResolvedScopeRoots;
    skillDir: string;
    enabled: boolean;
    storageKind: 'canonical' | 'legacy' | 'builtin';
    origin: SkillOrigin;
  }): SkillDetail {
    const { raw: rawSkillMd, resources, revision, updatedAt } = inspectSkill(params.skillDir, params.enabled);
    const parsed = parseSkillMarkdown(rawSkillMd, params.slug);

    return {
      slug: params.slug,
      name: parsed.name || params.slug,
      description: parsed.description,
      scope: params.scope,
      origin: params.origin,
      projectId: params.roots.projectId,
      chatId: params.roots.chatId,
      enabled: params.enabled,
      disableModelInvocation: parsed.disableModelInvocation,
      resourceCount: resources.length,
      updatedAt,
      revision,
      storageKind: params.storageKind,
      instructions: parsed.instructions,
      rawSkillMd,
      resources,
    };
  }

  listSkills(userId: string): { global: SkillSummary[]; templates: SkillTemplate[] } {
    const roots = this.resolveScopeRoots(userId, 'global');
    const global = this.readSkillsFromRoots('global', roots).map(({ summary }) => summary);
    return { global, templates: BUILTIN_SKILL_TEMPLATES };
  }

  listAvailableSkillCommands(userId: string, global = this.listSkills(userId).global): AvailableCommandItem[] {
    const byName = new Map<string, AvailableCommandItem>();
    // These are ChatUI's synthetic commands; native ACP commands are relayed separately.
    const canReadCatalog = this.db.findUserById(userId)?.role === 'admin';
    // Built-ins come first, even if a same-name custom skill exists.
    for (const skill of global) {
      if (!skill.enabled || byName.has(skill.slug)) continue;
      byName.set(skill.slug, {
        name: skill.slug, description: canReadCatalog ? skill.description || skill.name : '', source: 'skill', scope: 'global',
      });
    }
    return [...byName.values()];
  }

  getSkillDetail(
    userId: string,
    params: {
      scope: SkillScope;
      slug: string;
      origin?: SkillOrigin;
      projectId?: string | null;
      chatId?: string | null;
    }
  ): SkillDetail {
    const found = this.findSkillDir(userId, params);
    return this.buildDetailFromDir(found);
  }

  syncBuiltinSkillsToProfile(profileDir: string): import('./builtin-skills.js').LegacyMigrationResult {
    try {
      return migrateLegacySyncedBuiltins(profileDir);
    } catch (cause) {
      throw skillsUnavailable('以前の構成から内蔵スキルを移行できません。', cause);
    }
  }

  saveSkill(
    userId: string,
    input: {
      scope: SkillScope;
      projectId?: string | null;
      chatId?: string | null;
      slug: string;
      origin?: SkillOrigin;
      name?: string;
      description?: string;
      instructions?: string;
      rawSkillMd?: string;
      disableModelInvocation?: boolean;
      enabled?: boolean;
      createOnly?: boolean;
      existingOnly?: boolean;
      expectedRevision?: string;
    }
  ): { detail: SkillDetail } {
    const slug = validateSkillSlug(input.slug);
    const roots = this.resolveScopeRoots(userId, input.scope, input.projectId, input.chatId);
    this.checkManagedSkill(userId, roots, slug);
    const builtinCatalog =
      input.scope === 'global' ? readBuiltinSkillsCatalog(this.config.builtinSkillsDir) : new Map();

    const isCustomDir = (dirPath: string): boolean =>
      fs.existsSync(path.join(dirPath, 'SKILL.md')) &&
      !(input.scope === 'global' && fs.existsSync(path.join(dirPath, BUILTIN_SYNC_MARKER)));

    const enabledDir = path.join(roots.enabledDir, slug);
    const disabledDir = path.join(roots.disabledDir, slug);
    const existsEnabled = isCustomDir(enabledDir);
    const existsDisabled = isCustomDir(disabledDir);
    const hasExistingCustom = existsEnabled || existsDisabled;

    if (
      !input.createOnly &&
      input.scope === 'global' &&
      builtinCatalog.has(slug) &&
      (input.origin === 'builtin' || !hasExistingCustom)
    ) {
      throw new SkillValidationError(
        'BUILTIN_SKILL_READONLY',
        `Built-in スキル "/${slug}" は編集・差し替えできません。`,
        403
      );
    }

    if (input.createOnly && hasExistingCustom) {
      throw new SkillValidationError('SKILL_EXISTS', `スキル "/${slug}" は既に存在します。`, 409);
    }

    const wantEnabled =
      input.enabled !== undefined
        ? input.enabled
        : !existsDisabled || existsEnabled;
    const targetDir = wantEnabled ? enabledDir : disabledDir;
    const oldDir = existsEnabled
      ? enabledDir
      : existsDisabled
        ? disabledDir
        : null;

    if (input.existingOnly && !oldDir) throw new SkillValidationError('SKILL_NOT_FOUND', 'スキルが見つかりません。', 404);
    if (oldDir) assertSkillRevision(oldDir, existsEnabled, input.expectedRevision);

    let finalSkillMd: string;
    if (typeof input.rawSkillMd === 'string' && input.rawSkillMd.trim()) {
      const parsed = parseSkillMarkdown(input.rawSkillMd, slug);
      if (!parsed.description.trim()) {
        throw new SkillValidationError(
          'DESCRIPTION_REQUIRED',
          'SKILL.md のフロントマターに description を記述してください。'
        );
      }
      finalSkillMd = input.rawSkillMd.replace(/\r\n/g, '\n');
      if (!finalSkillMd.endsWith('\n')) finalSkillMd += '\n';
    } else {
      const desc = (input.description ?? '').trim();
      if (!desc) {
        throw new SkillValidationError(
          'DESCRIPTION_REQUIRED',
          'スキルの説明（いつ・何に使うか）を入力してください。'
        );
      }
      finalSkillMd = buildSkillMarkdown({
        slug,
        name: input.name,
        description: desc,
        instructions: input.instructions ?? '',
        disableModelInvocation: input.disableModelInvocation,
      });
    }

    if (oldDir && oldDir !== targetDir && fs.existsSync(oldDir)) {
      fs.mkdirSync(path.dirname(targetDir), { recursive: true, mode: 0o700 });
      fs.rmSync(targetDir, { recursive: true, force: true });
      fs.renameSync(oldDir, targetDir);
    } else {
      fs.mkdirSync(targetDir, { recursive: true, mode: 0o700 });
    }

    const skillMdTarget = resolveContainedWriteTarget(targetDir, 'SKILL.md');
    fs.writeFileSync(skillMdTarget.absPath, finalSkillMd, 'utf8');

    const detail = this.buildDetailFromDir({
      scope: input.scope,
      slug,
      roots,
      skillDir: targetDir,
      enabled: wantEnabled,
      storageKind: 'canonical',
      origin: 'custom',
    });

    this.notifyChanged();

    return { detail };
  }

  setSkillEnabled(
    userId: string,
    params: {
      scope: SkillScope;
      slug: string;
      expectedRevision?: string;
      origin?: SkillOrigin;
      projectId?: string | null;
      chatId?: string | null;
      enabled: boolean;
    }
  ): { detail: SkillDetail } {
    const found = this.findSkillDir(userId, params);

    if (found.origin === 'builtin') {
      throw new SkillValidationError(
        'BUILTIN_SKILL_READONLY',
        '内蔵スキルは常に利用可能です。有効・無効の設定は変更できません。',
        403
      );
    }

    assertSkillRevision(found.skillDir, found.enabled, params.expectedRevision);
    const dstDir = params.enabled
      ? path.join(found.roots.enabledDir, found.slug)
      : path.join(found.roots.disabledDir, found.slug);

    if (found.skillDir !== dstDir) {
      fs.mkdirSync(path.dirname(dstDir), { recursive: true, mode: 0o700 });
      if (fs.existsSync(dstDir)) {
        fs.rmSync(dstDir, { recursive: true, force: true });
      }
      fs.renameSync(found.skillDir, dstDir);
    }

    const detail = this.buildDetailFromDir({
      scope: params.scope,
      slug: found.slug,
      roots: found.roots,
      skillDir: dstDir,
      enabled: params.enabled,
      storageKind: 'canonical',
      origin: 'custom',
    });

    this.notifyChanged();

    return { detail };
  }

  deleteSkill(
    userId: string,
    params: {
      scope: SkillScope;
      slug: string;
      expectedRevision?: string;
      origin?: SkillOrigin;
      projectId?: string | null;
      chatId?: string | null;
    }
  ): void {
    const found = this.findSkillDir(userId, params);
    if (found.origin === 'builtin') {
      throw new SkillValidationError(
        'BUILTIN_SKILL_READONLY',
        `Built-in スキル "/${found.slug}" は削除できません。`,
        403
      );
    }
    assertSkillRevision(found.skillDir, found.enabled, params.expectedRevision);
    fs.rmSync(found.skillDir, { recursive: true, force: true });

    this.notifyChanged();

  }

  upsertResourceFile(
    userId: string,
    params: {
      scope: SkillScope;
      slug: string;
      expectedRevision?: string;
      origin?: SkillOrigin;
      projectId?: string | null;
      chatId?: string | null;
      relPath: string;
      content: Buffer;
    }
  ): { detail: SkillDetail } {
    const found = this.findSkillDir(userId, params);
    if (found.origin === 'builtin') {
      throw new SkillValidationError(
        'BUILTIN_SKILL_READONLY',
        `Built-in スキル "/${found.slug}" の付属ファイルは編集・差し替えできません。`,
        403
      );
    }
    assertSkillRevision(found.skillDir, found.enabled, params.expectedRevision);
    let target: ReturnType<typeof resolveContainedWriteTarget>;
    try {
      target = resolveContainedWriteTarget(found.skillDir, params.relPath);
    } catch (err) {
      if (err instanceof PathContainmentError) {
        throw new SkillValidationError('INVALID_RESOURCE_PATH', err.message, 403);
      }
      throw err;
    }

    if (isReservedSkillResource(found.skillDir, target.resolvedPath, target.relPath)) {
      throw new SkillValidationError('INVALID_RESOURCE_PATH', '予約済みのファイル名です。');
    }

    fs.mkdirSync(path.dirname(target.absPath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(target.absPath, params.content);
    if (target.relPath.startsWith('scripts/') && /\.(sh|bash|py|js|ts)$/.test(target.relPath)) {
      try {
        fs.chmodSync(target.absPath, 0o755);
      } catch {
        // ignore chmod errors
      }
    }

    const detail = this.buildDetailFromDir(found);
    this.notifyChanged();

    return { detail };
  }

  readResourceFile(
    userId: string,
    params: {
      scope: SkillScope;
      slug: string;
      origin?: SkillOrigin;
      projectId?: string | null;
      chatId?: string | null;
      relPath: string;
    }
  ): { absPath: string; relPath: string } {
    const found = this.findSkillDir(userId, params);
    return resolveContainedExistingPath(found.skillDir, params.relPath);
  }

  deleteResourceFile(
    userId: string,
    params: {
      scope: SkillScope;
      slug: string;
      expectedRevision?: string;
      origin?: SkillOrigin;
      projectId?: string | null;
      chatId?: string | null;
      relPath: string;
    }
  ): { detail: SkillDetail } {
    const found = this.findSkillDir(userId, params);
    if (found.origin === 'builtin') {
      throw new SkillValidationError(
        'BUILTIN_SKILL_READONLY',
        `Built-in スキル "/${found.slug}" の付属ファイルは削除できません。`,
        403
      );
    }
    assertSkillRevision(found.skillDir, found.enabled, params.expectedRevision);
    const resolved = resolveContainedExistingPath(found.skillDir, params.relPath);
    if (isReservedSkillResource(found.skillDir, resolved.absPath, resolved.relPath)) {
      throw new SkillValidationError('CANNOT_DELETE_SKILL_MD', 'SKILL.md 自体はスキル削除から削除してください。');
    }
    fs.rmSync(resolved.absPath, { force: true });

    const detail = this.buildDetailFromDir(found);
    this.notifyChanged();

    return { detail };
  }
}
