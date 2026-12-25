import { ShellButton, ScreenNavigationButton } from '../mobile/MobileShell';
import { WorkspaceLink } from './WorkspaceChrome';
import React, { useEffect, useState, useRef } from 'react';
import { createTwoFilesPatch } from 'diff';
import { workspaceApi, type EditRequestRecord, type WorkspaceRevision } from '../../api/workspace';
import type { ArtifactRecord } from '../../types';
import { buildArtifactContentUrl } from '../../utils/viewerCache';
import { ModalDialog, type ModalDialogHandle } from '../ModalDialog';

function atRevision(artifact: ArtifactRecord, version: WorkspaceRevision): ArtifactRecord {
  const { revision, sha256, sizeBytes, dependencyManifestHash } = version;
  return { ...artifact, revision, sha256, sizeBytes, dependencyManifestHash, diffPatch: null };
}

const maxDiffBytes = 256 * 1024;

function InlineDiffPatch({ patch }: { patch: string }) {
  const lines = patch.split(/\r?\n/);
  return (
    <div className="diff-patch-view" style={{ maxHeight: '45vh', overflow: 'auto', marginTop: 12 }}>
      {lines.map((line, idx) => {
        const cls = line.startsWith('@@')
          ? 'diff-line-hunk'
          : line.startsWith('+++') || line.startsWith('---')
            ? 'diff-line-header'
            : line.startsWith('+')
              ? 'diff-line-add'
              : line.startsWith('-')
                ? 'diff-line-del'
                : 'diff-line-ctx';
        return (
          <div key={idx} className={`diff-line ${cls}`}>
            <span className="diff-text">{line || ' '}</span>
          </div>
        );
      })}
    </div>
  );
}

export function RequestRevisionComparison({
  artifact,
  request,
  onClose,
  onOpenVersion,
}: {
  artifact: ArtifactRecord;
  request: EditRequestRecord;
  onClose: () => void;
  onOpenVersion?: (versionArtifact: ArtifactRecord) => void;
}) {
  const [versions, setVersions] = useState<WorkspaceRevision[]>();
  const [patch, setPatch] = useState<string>();
  const [error, setError] = useState('');
  const text =
    artifact.previewKind === 'markdown' ||
    artifact.previewKind === 'code' ||
    artifact.previewKind === 'html' ||
    artifact.previewKind === 'svg' ||
    artifact.previewKind === 'mermaid' ||
    artifact.previewKind === 'diff' ||
    /\.(csv|tsv)$/i.test(artifact.filename);

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      const { revisions } = await workspaceApi.history(artifact.id, controller.signal);
      const pair = [request.baseRevision, request.appliedRevision].flatMap((revision) => {
        const version = revisions.find((candidate) => candidate.revision === revision);
        return version ? [version] : [];
      });
      if (controller.signal.aborted) return;
      setVersions(pair);
      if (!text || pair.length !== 2 || pair.some((version) => !version.previewable || version.sizeBytes > maxDiffBytes)) {
        return;
      }
      const [before, after] = await Promise.all(
        pair.map(async (version) => {
          const response = await fetch(buildArtifactContentUrl(atRevision(artifact, version)), {
            signal: controller.signal,
            credentials: 'include',
          });
          if (
            !response.ok ||
            response.headers.get('X-Artifact-Revision') !== String(version.revision) ||
            response.headers.get('X-Artifact-Sha256') !== version.sha256
          ) {
            throw new Error('比較用のバージョンを取得できませんでした。');
          }
          return response.text();
        })
      );
      const diff = createTwoFilesPatch(
        'v' + request.baseRevision,
        'v' + request.appliedRevision,
        before,
        after,
        undefined,
        undefined,
        { timeout: 200, maxEditLength: 8000 }
      );
      if (!controller.signal.aborted && diff) setPatch(diff);
    };
    void load().catch((cause: unknown) => {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : 'バージョンを取得できませんでした。');
      }
    });
    return () => controller.abort();
  }, [artifact, request.baseRevision, request.appliedRevision, text]);

  const dialog=useRef<ModalDialogHandle>(null);
  return (
    <ModalDialog ref={dialog} label="変更前後のバージョン" size="workspace-request-version" onClose={onClose}>
      <div>
        <header className="workspace-comparison-header">
          <ScreenNavigationButton kind="back" label="ファイル表示に戻る" onClick={()=>dialog.current?.requestClose()}/>
          <h3>変更前後のバージョン</h3>
        </header>
        {error && <p role="alert">{error}</p>}
        {!versions && !error && <p role="status">読み込み中…</p>}
        {versions && (
          <div className="row-actions">
            {[request.baseRevision, request.appliedRevision].map((number, index) => {
              const version = versions.find((candidate) => candidate.revision === number);
              const snapshot = version ? atRevision(artifact, version) : null;
              return snapshot && onOpenVersion ? (
                <ShellButton mobileVariant="secondary" mobileSize="small"
                  key={index}
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={!version?.previewable}
                  onClick={() => onOpenVersion(snapshot)}
                >
                  {index === 0 ? '依頼時' : '適用時'} v{number}
                </ShellButton>
              ) : (
                <WorkspaceLink
                  key={index}
                  className="btn btn-secondary btn-sm"
                  href={snapshot ? buildArtifactContentUrl(snapshot) : undefined}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {index === 0 ? '依頼時' : '適用時'} v{number}
                </WorkspaceLink>
              );
            })}
            {versions.filter((version) => version.previewable).length < 2 && (
              <p>履歴の一部を表示できません。</p>
            )}
          </div>
        )}
        {patch && <InlineDiffPatch patch={patch} />}
      </div>
    </ModalDialog>
  );
}
