import * as V87ChatKit from '../v87/chat.jsx';
import { ShellButton } from './mobile/MobileShell';
import { SettingsField, SettingsAction, SettingsSegment, SettingsSegments } from './mobile/SettingsChrome';
import { deleteProjectWithConfirmation } from './projectDeletion';
import { ModalDialog, type ModalDialogHandle } from './ModalDialog';
import React, { useLayoutEffect, useRef, useState } from 'react';
import { ApiError, api } from '../api/client';
import type { ArtifactRecord, ProjectRecord } from '../types';
import { CloseIcon, DownloadIcon, FileIcon, PlusIcon, TrashIcon } from './Icons';

type ProjectSettingsTab = 'general' | 'files';

interface ProjectModalProps {
  project: ProjectRecord | null; // null = create mode
  onClose: () => void;
  onUnsavedWorkChange?: (blocked: boolean) => void;
  onSaved: (project: ProjectRecord) => void;
  onDeleted?: (projectId: string) => void;
  onStartChatInProject?: (projectId: string) => void;
  onOpenArtifact?: (artifact: ArtifactRecord) => void;
}

export const ProjectModal: React.FC<ProjectModalProps> = ({
  project,
  onClose,
  onSaved,
  onDeleted,
  onStartChatInProject,
  onOpenArtifact,
  onUnsavedWorkChange,
}) => {
  const [currentProject, setCurrentProject] = useState<ProjectRecord | null>(project);
  const [activeTab, setActiveTab] = useState<ProjectSettingsTab>('general');
  const [name, setName] = useState(project?.name ?? '');
  const [description, setDescription] = useState(project?.description ?? '');
  const [instructions, setInstructions] = useState(project?.instructions ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const dirty =
    name.trim() !== (currentProject?.name ?? '') ||
    description.trim() !== (currentProject?.description ?? '') ||
    instructions !== (currentProject?.instructions ?? '');
  // The embedded configuration editors own their forms, so don't reload while
  // an editor tab is open even when the base project fields are clean.
  const blocksReload = busy || dirty;
  useLayoutEffect(() => {
    onUnsavedWorkChange?.(blocksReload);
  }, [blocksReload, onUnsavedWorkChange]);
  useLayoutEffect(() => () => onUnsavedWorkChange?.(false), [onUnsavedWorkChange]);

  const canClose = () => {
    if (busy) return false;
    return !dirty || window.confirm('保存していない変更を破棄しますか？');
  };
  const dialog=useRef<ModalDialogHandle>(null);
  const requestClose=()=>dialog.current?.requestClose();

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    setStatusNote(null);
    try {
      if (!currentProject) {
        const res = await api.createProject({
          name: name.trim(),
          description: description.trim(),
          instructions,
        });
        onSaved(res.project);
        onStartChatInProject?.(res.project.id);
        dialog.current?.requestClose(true);
        return;
      } else {
        const res = await api.updateProject(currentProject.id, {
          name: name.trim(),
          description: description.trim(),
          instructions,
        });
        setCurrentProject(res.project);
        onSaved(res.project);
        setStatusNote('保存しました。既存のプロジェクト内チャットには「最新化」通知が表示されます。');
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '保存に失敗しました。');
    } finally {
      setBusy(false);
    }
  };

  const handleUploadFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (!currentProject || fileList.length === 0) return;

    const existingNames = new Set(currentProject.files.map((f) => f.filename));
    const duplicates = Array.from(
      new Set(fileList.map((f) => f.name).filter((fname) => existingNames.has(fname)))
    );
    if (duplicates.length > 0) {
      const preview =
        duplicates.length <= 3
          ? duplicates.join('、')
          : `${duplicates.slice(0, 3).join('、')} ほか${duplicates.length - 3}件`;
      if (!window.confirm(`同名の共有資料（${preview}）が既にあります。上書きしますか？`)) {
        return;
      }
    }

    setBusy(true);
    setError(null);
    setStatusNote(null);
    try {
      const res = await api.uploadProjectFiles(currentProject.id, fileList);
      setCurrentProject(res.project);
      onSaved(res.project);
      const overwrittenCount = res.uploaded.filter((u) => existingNames.has(u.filename)).length;
      const addedCount = res.uploaded.length - overwrittenCount;
      if (overwrittenCount > 0 && addedCount > 0) {
        setStatusNote(`${addedCount}件の資料を追加し、${overwrittenCount}件を上書きしました。`);
      } else if (overwrittenCount > 0) {
        setStatusNote(`${overwrittenCount}件の資料を上書きしました。`);
      } else {
        setStatusNote(`${res.uploaded.length}件の資料を追加しました。`);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'アップロードに失敗しました。');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteFile = async (fileId: string, filename: string) => {
    if (!currentProject || !window.confirm(`共有資料「${filename}」を削除しますか？`)) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.deleteProjectFile(currentProject.id, fileId);
      setCurrentProject(res.project);
      onSaved(res.project);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '削除に失敗しました。');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteProject = async () => {
    if (!currentProject) return;
    try {
      if (!await deleteProjectWithConfirmation(currentProject, () => setBusy(true))) return;
      onDeleted?.(currentProject.id);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '削除に失敗しました。');
    } finally {
      setBusy(false);
    }
  };

  const tabs: Array<{ id: ProjectSettingsTab; label: string; count?: number }> = [
    { id: 'general', label: '基本設定' },
    { id: 'files', label: '資料', count: currentProject?.files.length ?? 0 },
  ];

  return (
    <ModalDialog ref={dialog} beforeClose={canClose}
      label={currentProject ? 'プロジェクト設定' : '新しいプロジェクト'}
      size={currentProject ? 'modal-xl project-settings-modal' : 'modal-lg'}
      onClose={onClose}
    >
      <div className="modal-head project-modal-head">
          <ShellButton type="button" className="icon-btn" onClick={requestClose} aria-label="閉じる">
            <CloseIcon size={18} />
          </ShellButton>
        <div className="modal-head-title-wrap">
          <h3
            className="truncate"
            title={currentProject ? `プロジェクト設定: ${currentProject.name}` : '新しいプロジェクト'}
          >
            {currentProject ? `プロジェクト設定: ${currentProject.name}` : '新しいプロジェクト'}
          </h3>
          {currentProject && (
            <span className="muted-xs">コンテキスト Ver.{currentProject.contextVersion}</span>
          )}
        </div>
        <div className="row-actions modal-head-actions">
          {currentProject && onStartChatInProject && (
            <SettingsAction intent="primary"
              type="button"
              className="btn btn-primary btn-xs"
              onClick={() => {
                if (!canClose()) return;
                onStartChatInProject(currentProject.id);
                dialog.current?.requestClose(true);
              }}
            >
              <PlusIcon size={14} /> 新規チャット
            </SettingsAction>
          )}
        </div>
      </div>

      {currentProject && (
        <SettingsSegments className="skills-scope-tabs project-settings-tabs" role="tablist" aria-label="プロジェクト設定タブ">
          {tabs.map((tab) => (
            <SettingsSegment
              key={tab.id} active={activeTab === tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              className={`skills-scope-tab ${activeTab === tab.id ? 'active' : ''}`}
              onClick={() => {
                setActiveTab(tab.id);
                setError(null);
                setStatusNote(null);
              }}
            >
              <span>{tab.label}</span>
              {tab.count !== undefined && <span className="skills-tab-count">{tab.count}</span>}
            </SettingsSegment>
          ))}
        </SettingsSegments>
      )}

      <div className="modal-body stack-gap">
        {(!currentProject || activeTab === 'general') && (
          <form onSubmit={handleSave} className="stack-gap">
            <SettingsField heading={<span>プロジェクト名</span>}>
              <V87ChatKit.Field
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例: Webアプリ開発 / 資格試験対策"
                required
              />
            </SettingsField>

            <SettingsField heading={<span>説明（任意）</span>}>
              <V87ChatKit.Field
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="目的や対象リポジトリなどのメモ"
              />
            </SettingsField>

            <SettingsField heading={<span>共有カスタム指示（System Instructions）</span>}>
              <V87ChatKit.Writing
                rows={5}
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
                placeholder="このプロジェクト内のすべてのチャットで適用したいルール、役割、回答方針などを記述してください。"
              />
            </SettingsField>

            <div className="row-between">
              <div>
                {currentProject && (
                  <SettingsAction intent="destructive"
                    type="button"
                    className="btn btn-danger-outline btn-sm"
                    onClick={handleDeleteProject}
                    disabled={busy}
                  >
                    <TrashIcon size={14} /> プロジェクト削除
                  </SettingsAction>
                )}
              </div>
              <SettingsAction intent="primary" type="submit" className="btn btn-primary btn-sm" disabled={busy || !name.trim()}>
                {busy ? '保存中...' : currentProject ? '変更を保存' : 'プロジェクトを作成'}
              </SettingsAction>
            </div>
          </form>
        )}

        {currentProject && activeTab === 'files' && (
          <section className="settings-section">
            <div className="row-between" style={{ marginBottom: 10 }}>
              <div className="min-w-0">
                <h4>共有資料</h4>
                <p className="muted-xs">このプロジェクトのチャットで参照できます。</p>
              </div>
              <SettingsAction intent="secondary"
                type="button"
                className="btn btn-secondary btn-xs"
                onClick={() => fileInputRef.current?.click()}
                disabled={busy}
              >
                <PlusIcon size={14} /> 資料を追加
              </SettingsAction>
              <V87ChatKit.Field
                ref={fileInputRef}
                type="file"
                multiple
                hidden
                onChange={handleUploadFiles}
              />
            </div>

            {currentProject.files.length === 0 ? (
              <V87ChatKit.EmptyMessage className="empty-box muted-sm">共有資料はまだありません</V87ChatKit.EmptyMessage>
            ) : (
              <div className="project-files-list">
                {currentProject.files.map((f) => (
                  <div key={f.id} className="project-file-row">
                    <div className="project-file-main">
                      <FileIcon size={15} />
                      {onOpenArtifact && f.artifactId ? (
                        <ShellButton
                          type="button"
                          className="btn-link truncate"
                          title={`${f.filename} を開く`}
                          disabled={busy}
                          onClick={async () => {
                            setError(null);
                            try {
                              const { artifact } = await api.getArtifact(f.artifactId!);
                              onOpenArtifact(artifact);
                            } catch (err) {
                              setError(err instanceof Error ? err.message : 'ファイルを開けませんでした。');
                            }
                          }}
                        >
                          {f.filename}
                        </ShellButton>
                      ) : (
                        <span className="truncate" title={f.filename}>
                          {f.filename}
                        </span>
                      )}
                      <span className="muted-xs project-file-size">
                        ({Math.max(1, Math.round(f.sizeBytes / 1024))} KB)
                      </span>
                    </div>
                    <div className="row-actions project-file-actions">
                      <a
                        href={`/api/projects/${currentProject.id}/files/${f.id}/content`}
                        className="icon-btn-sm"
                        title="ダウンロード"
                        aria-label={`「${f.filename}」をダウンロード`}
                        data-agy-download-mime={f.mimeType}
                        download={f.filename}
                      >
                        <DownloadIcon size={14} />
                      </a>
                      <ShellButton mobileVariant="destructive"
                        type="button"
                        className="icon-btn-sm danger"
                        onClick={() => handleDeleteFile(f.id, f.filename)}
                        disabled={busy}
                        aria-label={`「${f.filename}」を削除`}
                        title="削除"
                      >
                        <TrashIcon size={14} />
                      </ShellButton>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {statusNote && (
          <div className="success-box" role="status">
            {statusNote}
          </div>
        )}
        {error && (
          <V87ChatKit.Notice className="error-box" role="alert">
            {error}
          </V87ChatKit.Notice>
        )}
      </div>
    </ModalDialog>
  );
};
