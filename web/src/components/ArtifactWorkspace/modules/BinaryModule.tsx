import { WorkspaceCard, WorkspaceLink } from '../WorkspaceChrome';
import React, { useMemo } from 'react';
import { buildArtifactContentUrl } from '../../../utils/viewerCache';
import { DownloadIcon, FileIcon } from '../../Icons';
import type { WorkspaceModuleProps } from '../types';

export function BinaryModule({ artifact }: WorkspaceModuleProps) {
  const downloadUrl = useMemo(() => buildArtifactContentUrl(artifact, { download: true }), [artifact]);
  return (
    <WorkspaceCard className="workspace-binary-card">
      <div className="workspace-binary-icon">
        <FileIcon size={36} />
      </div>
      <h3 className="workspace-binary-name">{artifact.filename}</h3>
      <p className="muted-sm">このファイル形式はプレビューや直接編集に対応していません。ダウンロードして確認してください。</p>
      <dl className="workspace-binary-meta">
        <dt>種類</dt>
        <dd>{artifact.mimeType || 'application/octet-stream'}</dd>
        <dt>サイズ</dt>
        <dd>{artifact.sizeBytes.toLocaleString()} B</dd>
        <dt>SHA-256</dt>
        <dd className="workspace-mono-wrap">{artifact.sha256}</dd>
        {artifact.revision !== undefined && (
          <>
            <dt>バージョン</dt>
            <dd>{artifact.revision}</dd>
          </>
        )}
      </dl>
      <WorkspaceLink className="btn btn-primary" href={downloadUrl} data-agy-download-mime={artifact.mimeType} download={artifact.filename}>
        <DownloadIcon size={16} />
        ダウンロード
      </WorkspaceLink>
    </WorkspaceCard>
  );
}
