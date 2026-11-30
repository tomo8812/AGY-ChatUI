import React, { useEffect, useMemo, useState } from 'react';
import { diffLines } from 'diff';
import type { ArtifactRecord, ProjectRecord } from '../../types';
import { api } from '../../api/client';
import { workspaceApi } from '../../api/workspace';
import type { DraftEntry } from './types';
import { ModalDialog } from '../ModalDialog';

export type ConflictDialogState =
  | {
      kind: 'direct_edit';
      baseRevision: number;
      currentRevision: number;
      entries: readonly DraftEntry[];
    }
  | {
      kind: 'project_reflect';
      sourceArtifactId: string;
      sourceBaseRevision: number | null;
      latestProjectRevision?: number;
      message?: string;
    };

export interface ConflictResolverDialogProps {
  conflict: ConflictDialogState;
  artifact: ArtifactRecord;
  projects?: ProjectRecord[];
  busy?: boolean;
  onClose: () => void;
  onReloadLatest: () => void;
  onForceApply?: () => void;
  onSaveAs?: (filename: string) => void;
  onOpenSourceOriginal?: (sourceArtifactId: string) => void;
  onSaveToProject?: (projectId: string, filename: string) => void;
}

const TEXT_PREVIEW_KINDS = new Set(['text', 'markdown', 'code', 'html', 'svg', 'csv', 'diff', 'mermaid']);

function suggestCopyFilename(filename: string): string {
  const dot = filename.lastIndexOf('.');
  if (dot > 0 && dot < filename.length - 1) {
    return `${filename.slice(0, dot)}-copy${filename.slice(dot)}`;
  }
  return `${filename}-copy`;
}

function isTextComparable(artifact: ArtifactRecord): boolean {
  return (
    TEXT_PREVIEW_KINDS.has(artifact.previewKind) ||
    artifact.mimeType.startsWith('text/') ||
    artifact.mimeType === 'application/json' ||
    artifact.mimeType === 'application/xml' ||
    artifact.mimeType === 'image/svg+xml'
  );
}

const DiffBlock: React.FC<{
  beforeLabel: string;
  afterLabel: string;
  beforeText: string;
  afterText: string;
}> = ({ beforeLabel, afterLabel, beforeText, afterText }) => {
  const parts = useMemo(() => diffLines(beforeText, afterText), [beforeText, afterText]);
  const hasChanges = parts.some((p) => p.added || p.removed);
  return (
    <div className="workspace-conflict-diff" style={{ marginTop: 8 }}>
      <div className="muted-xs" style={{ marginBottom: 4 }}>
        差分表示: <code>- {beforeLabel}</code> ／ <code>+ {afterLabel}</code>
      </div>
      {!hasChanges ? (
        <div className="muted-xs">テキスト内容に差分はありません。</div>
      ) : (
        <pre
          style={{
            maxHeight: 220,
            overflow: 'auto',
            fontSize: 12,
            lineHeight: 1.45,
            padding: 8,
            borderRadius: 6,
            border: '1px solid var(--border)',
            background: 'var(--bg-subtle, rgba(0,0,0,0.04))',
            margin: 0,
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
          }}
        >
          {parts.map((part, idx) => {
            const prefix = part.added ? '+' : part.removed ? '-' : ' ';
            const bg = part.added
              ? 'rgba(34, 197, 94, 0.16)'
              : part.removed
                ? 'rgba(239, 68, 68, 0.16)'
                : 'transparent';
            const lines = part.value.replace(/\n$/, '').split('\n');
            return (
              <span key={idx} style={{ display: 'block', background: bg }}>
                {lines.map((line, lIdx) => (
                  <span key={lIdx} style={{ display: 'block' }}>
                    {prefix} {line}
                  </span>
                ))}
              </span>
            );
          })}
        </pre>
      )}
    </div>
  );
};

export const ConflictResolverDialog: React.FC<ConflictResolverDialogProps> = ({
  conflict,
  artifact,
  projects = [],
  busy = false,
  onClose,
  onReloadLatest,
  onForceApply,
  onSaveAs,
  onOpenSourceOriginal,
  onSaveToProject,
}) => {
  const [showDetails, setShowDetails] = useState(true);
  const [targetProjectId, setTargetProjectId] = useState<string>(projects[0]?.id ?? '');
  const [saveAsFilename, setSaveAsFilename] = useState<string>(() => suggestCopyFilename(artifact.filename));
  const [latestText, setLatestText] = useState<string | null>(null);
  const [workingText, setWorkingText] = useState<string | null>(null);
  const [sourceArtifactMeta, setSourceArtifactMeta] = useState<ArtifactRecord | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);

  useEffect(() => {
    setSaveAsFilename(suggestCopyFilename(artifact.filename));
  }, [artifact.filename, conflict.kind]);

  const draftSourceText = useMemo(() => {
    if (conflict.kind !== 'direct_edit') return null;
    for (let i = conflict.entries.length - 1; i >= 0; i -= 1) {
      const op = conflict.entries[i].operation;
      if (op.op === 'replace_source' && typeof op.content === 'string') {
        return op.content;
      }
    }
    return null;
  }, [conflict]);

  useEffect(() => {
    const controller = new AbortController();
    setLatestText(null);
    setWorkingText(null);
    setSourceArtifactMeta(null);
    setDiffError(null);

    if (conflict.kind === 'direct_edit') {
      if (draftSourceText === null && !isTextComparable(artifact)) return;
      setDiffLoading(true);
      void api
        .getArtifact(artifact.id)
        .then((res) => workspaceApi.text(res.artifact, controller.signal))
        .then((text) => {
          if (!controller.signal.aborted) setLatestText(text);
        })
        .catch(() => {
          if (!controller.signal.aborted) setDiffError('最新版の内容を取得できませんでした。');
        })
        .finally(() => {
          if (!controller.signal.aborted) setDiffLoading(false);
        });
      return () => controller.abort();
    }

    setDiffLoading(true);
    void api
      .getArtifact(conflict.sourceArtifactId)
      .then(async (res) => {
        if (controller.signal.aborted) return;
        setSourceArtifactMeta(res.artifact);
        if (isTextComparable(artifact) && isTextComparable(res.artifact)) {
          const [origText, workText] = await Promise.all([
            workspaceApi.text(res.artifact, controller.signal),
            workspaceApi.text(artifact, controller.signal),
          ]);
          if (!controller.signal.aborted) {
            setLatestText(origText);
            setWorkingText(workText);
          }
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setDiffError('最新原本の比較情報を取得できませんでした。');
      })
      .finally(() => {
        if (!controller.signal.aborted) setDiffLoading(false);
      });
    return () => controller.abort();
  }, [artifact, conflict, draftSourceText]);

  if (conflict.kind === 'direct_edit') {
    const trimmedSaveAs = saveAsFilename.trim();
    return (
      <ModalDialog label="編集の競合" size="workspace-conflict" onClose={onClose}>
        <div className="workspace-conflict-body" role="alertdialog" aria-label="編集の競合">
          <h3>編集内容が競合しました</h3>
          <p>
            編集開始時のバージョン: <strong>{conflict.baseRevision}</strong> ／ 現在の最新バージョン:{' '}
            <strong>{conflict.currentRevision}</strong>
          </p>
          <p className="muted-sm">
            別の操作によりファイルが更新されたため、自動上書きは行いません。差分を確認して処理を選択してください。
          </p>
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            aria-expanded={showDetails}
            onClick={() => setShowDetails((v) => !v)}
          >
            {showDetails ? '差分・変更内容を隠す' : `差分・未保存の変更を確認 (${conflict.entries.length} 件)`}
          </button>
          {showDetails && (
            <div style={{ marginTop: 8 }}>
              {diffLoading && <p className="muted-xs">最新版との差分を読み込み中…</p>}
              {diffError && <p className="muted-xs">{diffError}</p>}
              {!diffLoading && draftSourceText !== null && latestText !== null ? (
                <DiffBlock
                  beforeLabel={`最新版 (v${conflict.currentRevision})`}
                  afterLabel={`未保存の変更 (base v${conflict.baseRevision})`}
                  beforeText={latestText}
                  afterText={draftSourceText}
                />
              ) : (
                <ul className="workspace-conflict-list">
                  {conflict.entries.map((entry) => (
                    <li key={entry.key}>
                      <strong>{entry.label}</strong>
                      <span className="muted-xs" style={{ marginLeft: 6 }}>
                        ({entry.operation.op})
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <div className="row-actions" style={{ flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>
              変更を保持して閉じる
            </button>
            <button
              type="button"
              className="btn btn-danger-outline"
              disabled={busy}
              onClick={onReloadLatest}
            >
              最新を読み直す
            </button>
            {onForceApply && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={onForceApply}
              >
                v{conflict.currentRevision} へ明示上書き
              </button>
            )}
          </div>
          {onSaveAs && (
            <div className="workspace-conflict-save-as" style={{ marginTop: 12 }}>
              <label className="muted-xs" htmlFor="conflict-direct-save-as">
                未保存の変更を別名保存（既存ファイルは上書きしません）:
              </label>
              <div className="row-actions" style={{ gap: 8, marginTop: 4 }}>
                <input
                  id="conflict-direct-save-as"
                  type="text"
                  className="workspace-command-input"
                  value={saveAsFilename}
                  onChange={(e) => setSaveAsFilename(e.target.value)}
                  placeholder="新しいファイル名"
                />
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  disabled={busy || !trimmedSaveAs || trimmedSaveAs === artifact.filename}
                  onClick={() => onSaveAs(trimmedSaveAs)}
                >
                  別名保存
                </button>
              </div>
            </div>
          )}
        </div>
      </ModalDialog>
    );
  }

  const trimmedProjectSaveAs = saveAsFilename.trim();
  return (
    <ModalDialog label="プロジェクト資料への反映競合" size="workspace-conflict" onClose={onClose}>
      <div className="workspace-conflict-body" role="alertdialog" aria-label="プロジェクト資料への反映競合">
        <h3>プロジェクト資料の原本が更新されています</h3>
        <p>
          作業コピー作成時の原本バージョン:{' '}
          <strong>{conflict.sourceBaseRevision ?? '不明'}</strong>
          {conflict.latestProjectRevision !== undefined && (
            <>
              {' '}
              ／ 最新の原本バージョン: <strong>{conflict.latestProjectRevision}</strong>
            </>
          )}
        </p>
        <p className="muted-sm">
          {conflict.message ||
            '作業コピーの作成後にプロジェクト原本が変更または削除されたため、自動上書きを中止しました。'}
        </p>
        <div style={{ marginTop: 8 }}>
          {diffLoading && <p className="muted-xs">最新原本と作業コピーの差分を読み込み中…</p>}
          {diffError && <p className="muted-xs">{diffError}</p>}
          {!diffLoading && latestText !== null && workingText !== null ? (
            <DiffBlock
              beforeLabel={`最新原本 (v${conflict.latestProjectRevision ?? sourceArtifactMeta?.revision ?? '?'})`}
              afterLabel={`作業コピー (v${artifact.revision ?? '?'})`}
              beforeText={latestText}
              afterText={workingText}
            />
          ) : (
            !diffLoading &&
            sourceArtifactMeta && (
              <div className="muted-xs" style={{ marginTop: 4 }}>
                最新原本: {sourceArtifactMeta.filename} (v{sourceArtifactMeta.revision ?? '?'}, {sourceArtifactMeta.sizeBytes} bytes)
                ／ 作業コピー: {artifact.filename} (v{artifact.revision ?? '?'}, {artifact.sizeBytes} bytes)
              </div>
            )
          )}
        </div>
        <div className="row-actions" style={{ flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
          {onOpenSourceOriginal && (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy}
              onClick={() => onOpenSourceOriginal(conflict.sourceArtifactId)}
            >
              最新原本を確認
            </button>
          )}
          {onForceApply && (
            <button
              type="button"
              className="btn btn-danger-outline"
              disabled={busy}
              onClick={onForceApply}
            >
              最新原本 (v{conflict.latestProjectRevision}) を明示上書き
            </button>
          )}
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>
            閉じる
          </button>
        </div>
        {onSaveToProject && projects.length > 0 && (
          <div className="workspace-conflict-save-as" style={{ marginTop: 12 }}>
            <label className="muted-xs" htmlFor="conflict-save-project">
              プロジェクト資料として別名・新規保存（既存の原本は上書きしません）:
            </label>
            <div className="row-actions" style={{ flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
              <select
                id="conflict-save-project"
                className="workspace-command-input"
                value={targetProjectId}
                onChange={(e) => setTargetProjectId(e.target.value)}
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <input
                aria-label="保存先ファイル名"
                type="text"
                className="workspace-command-input"
                value={saveAsFilename}
                onChange={(e) => setSaveAsFilename(e.target.value)}
                placeholder="新しいファイル名"
              />
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                disabled={busy || !targetProjectId || !trimmedProjectSaveAs}
                onClick={() => onSaveToProject(targetProjectId, trimmedProjectSaveAs)}
              >
                別名で新規保存
              </button>
            </div>
          </div>
        )}
      </div>
    </ModalDialog>
  );
};

