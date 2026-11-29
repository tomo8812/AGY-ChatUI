import React, { useState } from 'react';
import type { ArtifactRecord, ProjectRecord } from '../../types';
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
  onOpenSourceOriginal?: (sourceArtifactId: string) => void;
  onSaveToProject?: (projectId: string) => void;
}

export const ConflictResolverDialog: React.FC<ConflictResolverDialogProps> = ({
  conflict,
  artifact,
  projects = [],
  busy = false,
  onClose,
  onReloadLatest,
  onForceApply,
  onOpenSourceOriginal,
  onSaveToProject,
}) => {
  const [showDetails, setShowDetails] = useState(false);
  const [targetProjectId, setTargetProjectId] = useState<string>(projects[0]?.id ?? '');

  if (conflict.kind === 'direct_edit') {
    return (
      <ModalDialog label="編集の競合" size="workspace-conflict" onClose={onClose}>
        <div className="workspace-conflict-body" role="alertdialog" aria-label="編集の競合">
          <h3>編集内容が競合しました</h3>
          <p>
            編集開始時のバージョン: <strong>{conflict.baseRevision}</strong> ／ 現在の最新バージョン:{' '}
            <strong>{conflict.currentRevision}</strong>
          </p>
          <p className="muted-sm">
            別の操作によりファイルが更新されたため、自動上書きは行いません。内容を確認して処理を選択してください。
          </p>
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            aria-expanded={showDetails}
            onClick={() => setShowDetails((v) => !v)}
          >
            {showDetails ? '未保存の変更を隠す' : `未保存の変更を確認 (${conflict.entries.length} 件)`}
          </button>
          {showDetails && (
            <ul className="workspace-conflict-list">
              {conflict.entries.map((entry) => (
                <li key={entry.key}>{entry.label}</li>
              ))}
            </ul>
          )}
          <div className="row-actions">
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>
              変更を保持して閉じる
            </button>
            <button
              type="button"
              className="btn btn-danger-outline"
              disabled={busy}
              onClick={onReloadLatest}
            >
              変更を破棄して最新を読み込む
            </button>
            {onForceApply && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={onForceApply}
              >
                最新版へ明示上書き
              </button>
            )}
          </div>
        </div>
      </ModalDialog>
    );
  }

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
        <div className="row-actions" style={{ flexWrap: 'wrap', gap: 8 }}>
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
              最新原本を明示上書き
            </button>
          )}
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>
            閉じる
          </button>
        </div>
        {onSaveToProject && projects.length > 0 && (
          <div className="workspace-conflict-save-as">
            <label className="muted-xs" htmlFor="conflict-save-project">
              プロジェクト資料として別名・新規保存:
            </label>
            <div className="row-actions">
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
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                disabled={busy || !targetProjectId}
                onClick={() => onSaveToProject(targetProjectId)}
              >
                {artifact.filename} を保存
              </button>
            </div>
          </div>
        )}
      </div>
    </ModalDialog>
  );
};
