import * as V87ChatKit from '../v87/chat.jsx';
import { ShellButton } from './mobile/MobileShell';
import { SettingsField, SettingsAction, SettingsCatalogRow } from './mobile/SettingsChrome';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, api } from '../api/client';
import type {
  SkillDetail,
  SkillsListResponse,
  SkillSummary,
} from '../types';
import { invalidateSkillFileCache, makeSkillFileCacheKey, skillFileCache } from '../utils/viewerCache';
import { CloseIcon, FileIcon, PlusIcon, TrashIcon } from './Icons';
import { SettingsCatalog, type CatalogNavigation } from './SettingsCatalog';
import { ToggleSwitch } from './ToggleSwitch';

const RESOURCE_FOLDERS = ['scripts', 'references', 'resources', 'assets'] as const;

function formatFormScalar(value: string): string {
  const text = value.trim();
  if (!text || /[\n:#"']/.test(text) || /^[-?[\]{}&*!|>%@`]/.test(text) ||
      /^(?:true|false|null|yes|no|on|off)$/i.test(text)) return JSON.stringify(text);
  return text;
}

function buildRawSkillMd(fields: {
  name: string;
  slug: string;
  description: string;
  instructions: string;
  disableModelInvocation: boolean;
}, format = JSON.stringify): string {
  const fmLines = [
    '---',
    `name: ${format(fields.name.trim() || fields.slug.trim() || 'skill-name')}`,
    `description: ${format(fields.description.trim())}`,
  ];
  if (fields.disableModelInvocation) {
    fmLines.push('disable-model-invocation: true');
  }
  fmLines.push('---', '', fields.instructions.trim(), '');
  return fmLines.join('\n');
}

function canRoundTripForm(raw: string, fields: Parameters<typeof buildRawSkillMd>[0]): boolean {
  const frontmatter = (source: string) =>
    /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(source.replace(/\r\n/g, '\n'))?.[1];
  const header = frontmatter(raw);
  // Extra body whitespace does not make otherwise plain YAML unsafe to edit.
  return header !== undefined && (header === frontmatter(buildRawSkillMd(fields)) ||
    header === frontmatter(buildRawSkillMd(fields, formatFormScalar)));
}

function unquoteYamlScalar(rawVal: string): string {
  const trimmed = rawVal.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    try {
      return String(JSON.parse(trimmed));
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

function parseRawSkillMd(raw: string): {
  name?: string;
  description?: string;
  disableModelInvocation?: boolean;
  instructions: string;
} {
  const normalized = raw.replace(/\r\n/g, '\n');
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)([\s\S]*)$/.exec(normalized);
  if (!match) {
    return { instructions: normalized.trim() };
  }
  const fmText = match[1];
  const body = match[2].trim();
  let parsedName: string | undefined;
  let parsedDesc: string | undefined;
  let parsedDisable: boolean | undefined;

  for (const line of fmText.split('\n')) {
    const kv = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(line.trim());
    if (!kv) continue;
    const key = kv[1].toLowerCase();
    const val = kv[2];
    if (key === 'name') {
      parsedName = unquoteYamlScalar(val);
    } else if (key === 'description') {
      parsedDesc = unquoteYamlScalar(val);
    } else if (key === 'disable-model-invocation') {
      parsedDisable = unquoteYamlScalar(val).toLowerCase() === 'true';
    }
  }

  return {
    name: parsedName,
    description: parsedDesc,
    disableModelInvocation: parsedDisable,
    instructions: body,
  };
}

export function SkillsSettings({ onSkillsChanged, ...navigation }: { onSkillsChanged: () => void } & CatalogNavigation) {
  const scope = 'global';
  const [search, setSearch] = useState('');
  const [skillsData, setSkillsData] = useState<SkillsListResponse | null>(null);
  const [loadingList, setLoadingList] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  // Selected or draft state
  const [editorMode, setEditorMode] = useState<'new' | 'edit' | 'idle'>('idle');
  const [selectedDetail, setSelectedDetail] = useState<SkillDetail | null>(null);
  const [rawMode, setRawMode] = useState(false);
  const [editRevision, setEditRevision] = useState<string | undefined>();
  const formSource = useRef('');

  const [slug, setSlug] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [instructions, setInstructions] = useState('');
  const [disableModelInvocation, setDisableModelInvocation] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const [rawSkillMd, setRawSkillMd] = useState('');

  // Resource management
  const [uploadFolder, setUploadFolder] = useState<(typeof RESOURCE_FOLDERS)[number]>('references');
  const [newFileRelPath, setNewFileRelPath] = useState('');
  const [newFileContent, setNewFileContent] = useState('');
  const [showNewFileBox, setShowNewFileBox] = useState(false);
  const [previewResource, setPreviewResource] = useState<{ relPath: string; content: string } | null>(null);
  const resourceInputRef = useRef<HTMLInputElement>(null);

  const refreshSkills = useCallback(async () => {
    setLoadingList(true);
    setListError(null);
    try {
      const res = await api.listSkills();
      setSkillsData(res);
      return res;
    } catch (err) {
      setListError(err instanceof ApiError ? err.message : 'スキル一覧の読込に失敗しました。');
      return null;
    } finally {
      setLoadingList(false);
    }
  }, []);

  useEffect(() => {
    void refreshSkills();
  }, [refreshSkills]);

  const currentList: SkillSummary[] = useMemo(() => {
    if (!skillsData) return [];
    const query = search.trim().toLocaleLowerCase();
    const raw = skillsData.global.filter(item =>
      item.scope === scope && (!query || [item.name, item.slug].some(value => value?.toLocaleLowerCase().includes(query)))
    );
    // Built-in skills always appear first, followed by custom skills below them
    return [...raw].sort((a, b) => {
      const aRank = a.origin === 'builtin' ? 0 : 1;
      const bRank = b.origin === 'builtin' ? 0 : 1;
      if (aRank !== bRank) return aRank - bRank;
      return a.slug.localeCompare(b.slug);
    });
  }, [skillsData, search]);

  const builtinList = useMemo(
    () => currentList.filter((item) => item.origin === 'builtin'),
    [currentList]
  );
  const customList = useMemo(
    () => currentList.filter((item) => item.origin !== 'builtin'),
    [currentList]
  );

  const openNewDraft = () => {
    setError(null);
    setStatusNote(null);
    setSelectedDetail(null);
    setPreviewResource(null);
    setShowNewFileBox(false);
    setEditorMode('new');
    setRawMode(false);
    formSource.current = '';
    setSlug('');
    setName('');
    setDescription('');
    setInstructions('');
    setDisableModelInvocation(false);
    setEnabled(true);
    setRawSkillMd('');
  };

  const openSkillDetail = async (item: SkillSummary) => {
    setError(null);
    setStatusNote(null);
    setPreviewResource(null);
    setShowNewFileBox(false);
    setLoadingDetail(true);
    setEditorMode('edit');
    setSelectedDetail(null);
    try {
      const res = await api.getSkill(item.scope, item.slug, {
        origin: item.origin,
      });
      const d = res.skill;
      setSelectedDetail(d);
      setEditRevision(d.revision);
      setSlug(d.slug);
      setName(d.name);
      setDescription(d.description);
      setInstructions(d.instructions);
      setDisableModelInvocation(d.disableModelInvocation);
      setEnabled(d.enabled);
      setRawSkillMd(d.rawSkillMd);
      formSource.current = buildRawSkillMd(d);
      setRawMode(d.origin !== 'builtin' && !canRoundTripForm(d.rawSkillMd, d));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'スキルの読込に失敗しました。');
    } finally {
      setLoadingDetail(false);
    }
  };

  const isBuiltinReadOnly = editorMode === 'edit' && selectedDetail?.origin === 'builtin';
  const parsedRaw = rawMode ? parseRawSkillMd(rawSkillMd) : null;
  const rawFields = parsedRaw && {
    slug,
    name: parsedRaw.name ?? name,
    description: parsedRaw.description ?? description,
    instructions: parsedRaw.instructions,
    disableModelInvocation: parsedRaw.disableModelInvocation ?? false,
  };
  // The structured form cannot represent comments, nested keys or multiline YAML.
  // Stay in the lossless editor when they are present.
  const canToggleEditor = isBuiltinReadOnly || !rawMode || (rawFields && canRoundTripForm(rawSkillMd, rawFields));

  const handleSaveSkill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isBuiltinReadOnly) return;
    setError(null);
    setStatusNote(null);

    setBusy(true);
    try {
      let saved: SkillDetail;
      if (editorMode === 'new') {
        const res = await api.createSkill({
          scope,
          slug: slug.trim(),
          name: rawMode ? undefined : name.trim() || undefined,
          description: rawMode ? undefined : description.trim(),
          instructions: rawMode ? undefined : instructions,
          rawSkillMd: rawMode ? rawSkillMd : undefined,
          disableModelInvocation: rawMode ? undefined : disableModelInvocation,
          enabled,
        });
        saved = res.skill;
        setStatusNote(`スキル "/${saved.slug}" を作成しました。`);
      } else {
        const targetScope = selectedDetail?.scope ?? scope;
        const targetSlug = selectedDetail?.slug ?? slug.trim();
        const res = await api.saveSkill(targetScope, targetSlug, {
          expectedRevision: editRevision,
          origin: selectedDetail?.origin,
          name: rawMode ? undefined : name.trim() || undefined,
          description: rawMode ? undefined : description.trim(),
          instructions: rawMode ? undefined : instructions,
          rawSkillMd: rawMode ? rawSkillMd : undefined,
          disableModelInvocation: rawMode ? undefined : disableModelInvocation,
        });
        saved = res.skill;
        setStatusNote(`スキル "/${saved.slug}" を保存しました。`);
      }

      invalidateSkillFileCache({
        scope: saved.scope,
        slug: `${saved.origin ?? 'custom'}:${saved.slug}`,
      });
      setEditorMode('edit');
      setSelectedDetail(saved);
      setEditRevision(saved.revision);
      setSlug(saved.slug);
      setName(saved.name);
      setDescription(saved.description);
      setInstructions(saved.instructions);
      setDisableModelInvocation(saved.disableModelInvocation);
      setEnabled(saved.enabled);
      setRawSkillMd(saved.rawSkillMd);
      formSource.current = buildRawSkillMd(saved);
      setRawMode(!canRoundTripForm(saved.rawSkillMd, saved));
      await refreshSkills();
      onSkillsChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'スキルの保存に失敗しました。');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleItem = async (item: SkillSummary, nextEnabled: boolean) => {
    setError(null);
    setStatusNote(null);
    setBusy(true);
    try {
      const res = await api.toggleSkill(item.scope, item.slug, nextEnabled, {
        origin: item.origin, expectedRevision: item.revision,
      });
      if (
        selectedDetail &&
        selectedDetail.slug === item.slug &&
        selectedDetail.scope === item.scope &&
        selectedDetail.origin === item.origin
      ) {
        setSelectedDetail(res.skill);
        if (editRevision === item.revision) setEditRevision(res.skill.revision);
        setEnabled(res.skill.enabled);
      }
      await refreshSkills();
      onSkillsChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '有効/無効の切替に失敗しました。');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteSkill = async () => {
    if (!selectedDetail) return;
    if (!window.confirm(`スキル "/${selectedDetail.slug}" と同梱ファイルをすべて削除しますか？`)) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.deleteSkill(selectedDetail.scope, selectedDetail.slug, {
        origin: selectedDetail.origin, expectedRevision: editRevision,
      });
      invalidateSkillFileCache({
        scope: selectedDetail.scope,
        slug: `${selectedDetail.origin ?? 'custom'}:${selectedDetail.slug}`,
      });
      setStatusNote(`スキル "/${selectedDetail.slug}" を削除しました。`);
      setSelectedDetail(null);
      setEditorMode('idle');
      await refreshSkills();
      onSkillsChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '削除に失敗しました。');
    } finally {
      setBusy(false);
    }
  };

  const handleUploadResource = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (!selectedDetail || fileList.length === 0) return;

    setBusy(true);
    setError(null);
    try {
      const res = await api.uploadSkillFiles(selectedDetail.scope, selectedDetail.slug, fileList, {
        origin: selectedDetail.origin, expectedRevision: editRevision,
        folder: uploadFolder,
      });
      invalidateSkillFileCache({
        scope: selectedDetail.scope,
        slug: `${selectedDetail.origin ?? 'custom'}:${selectedDetail.slug}`,
      });
      setSelectedDetail(res.skill);
      setEditRevision(res.skill.revision);
      setStatusNote(`${fileList.length}件のリソースを追加しました。`);
      await refreshSkills();
      onSkillsChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'ファイル追加に失敗しました。');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateTextResource = async () => {
    if (!selectedDetail || !newFileRelPath.trim()) return;
    const targetRelPath = newFileRelPath.trim();
    setBusy(true);
    setError(null);
    try {
      const res = await api.saveSkillTextFile(selectedDetail.scope, selectedDetail.slug, {
        relPath: targetRelPath,
        content: newFileContent,
        origin: selectedDetail.origin, expectedRevision: editRevision,
      });
      const cacheKey = makeSkillFileCacheKey({
        scope: selectedDetail.scope,
        slug: `${selectedDetail.origin ?? 'custom'}:${selectedDetail.slug}`,
        relPath: targetRelPath,
      });
      invalidateSkillFileCache({
        scope: selectedDetail.scope,
        slug: `${selectedDetail.origin ?? 'custom'}:${selectedDetail.slug}`,
        relPath: targetRelPath,
      });
      skillFileCache.set(cacheKey, { relPath: targetRelPath, content: newFileContent });
      setSelectedDetail(res.skill);
      setEditRevision(res.skill.revision);
      setPreviewResource({ relPath: targetRelPath, content: newFileContent });
      setNewFileRelPath('');
      setNewFileContent('');
      setShowNewFileBox(false);
      await refreshSkills();
      onSkillsChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'ファイル保存に失敗しました。');
    } finally {
      setBusy(false);
    }
  };

  const handleReadResource = async (relPath: string) => {
    if (!selectedDetail) return;
    setError(null);
    const cacheKey = makeSkillFileCacheKey({
      scope: selectedDetail.scope,
      slug: `${selectedDetail.origin ?? 'custom'}:${selectedDetail.slug}`,
      relPath,
    });
    const cached = skillFileCache.get(cacheKey);
    if (cached) {
      setPreviewResource(cached);
      return;
    }
    try {
      const res = await api.readSkillFile(selectedDetail.scope, selectedDetail.slug, relPath, {
        origin: selectedDetail.origin,
      });
      skillFileCache.set(cacheKey, res);
      setPreviewResource(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'ファイルの読込に失敗しました。');
    }
  };

  const handleDeleteResource = async (relPath: string) => {
    if (!selectedDetail) return;
    if (!window.confirm(`リソース "${relPath}" を削除しますか？`)) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.deleteSkillFile(selectedDetail.scope, selectedDetail.slug, relPath, {
        origin: selectedDetail.origin, expectedRevision: editRevision,
      });
      invalidateSkillFileCache({
        scope: selectedDetail.scope,
        slug: `${selectedDetail.origin ?? 'custom'}:${selectedDetail.slug}`,
        relPath,
      });
      setSelectedDetail(res.skill);
      setEditRevision(res.skill.revision);
      if (previewResource?.relPath === relPath) setPreviewResource(null);
      await refreshSkills();
      onSkillsChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'ファイル削除に失敗しました。');
    } finally {
      setBusy(false);
    }
  };

  const row = (item: SkillSummary) => {
    const label = item.name || item.slug;
    return (
      <SettingsCatalogRow key={`${item.origin}:${item.slug}`} title={label} busy={busy}
        onOpen={() => void openSkillDetail(item)}
        control={item.origin !== 'builtin' &&
          <ToggleSwitch checked={item.enabled} label="" disabled={busy}
            ariaLabel={`スキル「${label}」を有効にする`} onChange={next => void handleToggleItem(item, next)} />}
      />
    );
  };

  return (
    <SettingsCatalog {...navigation}
      search={search} onSearch={setSearch} searchLabel="スキルを検索"
      busy={busy || loadingDetail} error={error} notice={statusNote}
      onBack={() => {
        setError(null);
        setStatusNote(null);
        setEditorMode('idle');
        setSelectedDetail(null);
        setPreviewResource(null);
        setNewFileRelPath('');
        setNewFileContent('');
      }}
      actions={<SettingsAction intent="primary" type="button" className="btn btn-primary btn-sm" disabled={busy}
        onClick={openNewDraft} aria-label="新規スキルを作成"><PlusIcon size={15} />作成</SettingsAction>}
      list={loadingList ? <p role="status">読み込み中…</p> : listError ? (
        <V87ChatKit.Notice className="error-box" role="alert">
          {listError}
          <SettingsAction intent="secondary" type="button" className="btn btn-secondary btn-sm" onClick={() => void refreshSkills()}>再読み込み</SettingsAction>
        </V87ChatKit.Notice>
      ) : currentList.length ? (
        <>
          {customList.length > 0 && <section aria-label="追加したスキル">{customList.map(row)}</section>}
          {builtinList.length > 0 && (
            <section aria-label="内蔵スキル"><h4 className="catalog-subtitle">内蔵</h4>{builtinList.map(row)}</section>
          )}
        </>
      ) : <p className="muted-sm">{search.trim() ? '一致するスキルはありません' : 'スキルはありません'}</p>}
      editor={editorMode === 'idle' ? null : loadingDetail || (editorMode === 'edit' && !selectedDetail) ? (
        <div role="status">{loadingDetail ? '読み込み中…' : null}</div>
      ) : (
        <form onSubmit={handleSaveSkill} className="stack-gap">
          <div className="row-between">
            <div className="row-actions">
              <strong>
                {editorMode === 'new'
                  ? '新規スキル作成'
                  : isBuiltinReadOnly
                    ? `内蔵・読み取り専用：${slug}`
                    : `${slug}`}
              </strong>
            </div>
            <div className="row-actions">
              {canToggleEditor && <ShellButton
                type="button"
                className={`chip-btn ${rawMode ? 'active' : ''}`}
                onClick={() => {
                  if (isBuiltinReadOnly) {
                    setRawMode((v) => !v);
                    return;
                  }
                  if (!rawMode) {
                    const next = buildRawSkillMd({ slug, name, description, instructions, disableModelInvocation });
                    if (next !== formSource.current) setRawSkillMd(next);
                    setRawMode(true);
                  } else if (rawFields) {
                    setName(rawFields.name);
                    setDescription(rawFields.description);
                    setDisableModelInvocation(rawFields.disableModelInvocation);
                    setInstructions(rawFields.instructions);
                    formSource.current = buildRawSkillMd(rawFields);
                    setRawMode(false);
                  }
                }}
              >
                {isBuiltinReadOnly
                  ? (rawMode ? '詳細表示' : 'SKILL.md 原文')
                  : (rawMode ? 'フォーム編集へ' : '直接編集')}
              </ShellButton>}
            </div>
          </div>

          {editorMode === 'new' && (
            <SettingsField heading={<span>コマンド名（半角英小文字・数字・ハイフン）</span>}>
              <V87ChatKit.Field
                type="text"
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                placeholder="例: code-review / daily-report"
                required
              />
            </SettingsField>
          )}

          {rawMode ? (
            <SettingsField heading={<span>スキル定義</span>}>
              <V87ChatKit.Writing
                rows={13}
                className="mono-textarea"
                value={rawSkillMd}
                readOnly={isBuiltinReadOnly}
                onChange={isBuiltinReadOnly ? undefined : (e) => setRawSkillMd(e.target.value)}
                placeholder={`---\nname: code-review\ndescription: いつ・何に使うかを記述（必須）\n---\n\n# 指示内容\nここに詳細な手順を書きます。`}
                required={!isBuiltinReadOnly}
              />
            </SettingsField>
          ) : (
            <>
              <SettingsField heading={<span>表示名（任意）</span>}>
                <V87ChatKit.Field
                  type="text"
                  value={name}
                  readOnly={isBuiltinReadOnly}
                  onChange={isBuiltinReadOnly ? undefined : (e) => setName(e.target.value)}
                  placeholder="例: コードレビュー"
                />
              </SettingsField>

              <SettingsField heading={<span>説明（必須）</span>}>
                <V87ChatKit.Field
                  type="text"
                  value={description}
                  readOnly={isBuiltinReadOnly}
                  onChange={isBuiltinReadOnly ? undefined : (e) => setDescription(e.target.value)}
                  placeholder="例: コードやPRをレビューするときに使う"
                  required={!isBuiltinReadOnly}
                />
              </SettingsField>

              <SettingsField heading={<span>指示内容</span>}>
                <V87ChatKit.Writing
                  rows={8}
                  value={instructions}
                  readOnly={isBuiltinReadOnly}
                  onChange={isBuiltinReadOnly ? undefined : (e) => setInstructions(e.target.value)}
                  placeholder="従わせたいルール・手順・出力形式などを記述してください。"
                />
              </SettingsField>

              <ToggleSwitch
                checked={disableModelInvocation}
                disabled={isBuiltinReadOnly || busy}
                label="手動で選択したときのみ実行"
                onChange={(next) => {
                  if (!isBuiltinReadOnly) setDisableModelInvocation(next);
                }}
              />
            </>
          )}

          {!isBuiltinReadOnly && editorMode === 'new' && (
            <ToggleSwitch
              checked={enabled}
              disabled={busy}
              label="有効"
              onChange={setEnabled}
            />
          )}

          {!isBuiltinReadOnly && (
            <div className="row-between">
              <div>
                {editorMode === 'edit' && (
                  <SettingsAction intent="destructive"
                    type="button"
                    className="btn btn-danger-outline btn-sm"
                    disabled={busy}
                    onClick={() => void handleDeleteSkill()}
                  >
                    <TrashIcon size={14} /> 削除
                  </SettingsAction>
                )}
              </div>
              <SettingsAction intent="primary" type="submit" className="btn btn-primary btn-sm" disabled={busy}>
                {busy ? '保存中...' : editorMode === 'new' ? '全員用に作成' : '変更を保存'}
              </SettingsAction>
            </div>
          )}

          {editorMode === 'edit' && selectedDetail && (
            <section className="settings-section" style={{ marginTop: 4 }}>
              <div className="row-between" style={{ marginBottom: 8 }}>
                <div>
                  <h4>添付ファイル・資料</h4>
                </div>
                {!isBuiltinReadOnly && (
                  <div className="row-actions">
                    <V87ChatKit.Choice
                      className="compact-select" aria-label="保存先フォルダ"
                      value={uploadFolder}
                      onChange={(e) => setUploadFolder(e.target.value as (typeof RESOURCE_FOLDERS)[number])}
                    >
                      {RESOURCE_FOLDERS.map((f) => (
                        <option key={f} value={f}>{f}/</option>
                      ))}
                    </V87ChatKit.Choice>
                    <SettingsAction intent="secondary"
                      type="button"
                      className="btn btn-secondary btn-xs"
                      disabled={busy}
                      onClick={() => resourceInputRef.current?.click()}
                    >
                      <PlusIcon size={13} /> ファイル添付
                    </SettingsAction>
                    <SettingsAction intent="secondary"
                      type="button"
                      className="btn btn-secondary btn-xs"
                      onClick={() => {
                        setShowNewFileBox((v) => !v);
                        if (!newFileRelPath) setNewFileRelPath(`${uploadFolder}/note.md`);
                      }}
                    >
                      新規テキスト
                    </SettingsAction>
                    <V87ChatKit.Field
                      ref={resourceInputRef}
                      type="file"
                      multiple
                      hidden
                      onChange={handleUploadResource}
                    />
                  </div>
                )}
              </div>

              {!isBuiltinReadOnly && showNewFileBox && (
                <div className="skill-new-file-box">
                  <V87ChatKit.Field
                    type="text"
                    value={newFileRelPath}
                    onChange={(e) => setNewFileRelPath(e.target.value)}
                    placeholder="例: scripts/lint.sh または references/style.md"
                  />
                  <V87ChatKit.Writing
                    rows={4}
                    className="mono-textarea"
                    value={newFileContent}
                    onChange={(e) => setNewFileContent(e.target.value)}
                    placeholder="ファイル内容を入力..."
                  />
                  <div className="row-actions" style={{ justifyContent: 'flex-end' }}>
                    <SettingsAction intent="plain"
                      type="button"
                      className="btn btn-ghost btn-xs"
                      onClick={() => setShowNewFileBox(false)}
                    >
                      キャンセル
                    </SettingsAction>
                    <SettingsAction intent="primary"
                      type="button"
                      className="btn btn-primary btn-xs"
                      disabled={busy || !newFileRelPath.trim()}
                      onClick={() => void handleCreateTextResource()}
                    >
                      保存
                    </SettingsAction>
                  </div>
                </div>
              )}

              {selectedDetail.resources.length === 0 ? (
                <V87ChatKit.EmptyMessage className="empty-box muted-xs">同梱ファイルはありません</V87ChatKit.EmptyMessage>
              ) : (
                <div className="project-files-list">
                  {selectedDetail.resources.map((rf) => (
                    <div key={rf.relPath} className="project-file-row">
                      <ShellButton
                        type="button"
                        className="skill-resource-link"
                        onClick={() => void handleReadResource(rf.relPath)}
                      >
                        <FileIcon size={14} />
                        <span>{rf.relPath}</span>
                        <span className="muted-xs">({rf.sizeBytes} B)</span>
                      </ShellButton>
                      {!isBuiltinReadOnly && (
                        <ShellButton mobileVariant="destructive"
                          type="button"
                          className="icon-btn-sm danger"
                          title="削除"
                          onClick={() => void handleDeleteResource(rf.relPath)}
                        >
                          <TrashIcon size={13} />
                        </ShellButton>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {previewResource && (
                <div className="skill-resource-preview">
                  <div className="row-between" style={{ marginBottom: 6 }}>
                    <strong className="muted-xs">{previewResource.relPath}</strong>
                    <ShellButton
                      type="button"
                      className="icon-btn-sm"
                      onClick={() => setPreviewResource(null)}
                      aria-label="閉じる"
                    >
                      <CloseIcon size={13} />
                    </ShellButton>
                  </div>
                  <pre className="cli-log-box">{previewResource.content}</pre>
                </div>
              )}
            </section>
          )}
        </form>
      )}
    />
  );
}
