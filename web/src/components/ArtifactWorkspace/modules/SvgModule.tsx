import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  PinModeToolbar,
  PreviewUnavailableFallback,
  SpatialPinOverlay,
  TargetInspectionErrorBanner,
  useRegisteredPinModes,
  type NormalizedArea,
} from '../../shared-ui/pin';
import { ResponsiveCommandBar } from '../../shared-ui/layout/ResponsiveCommandBar';
import { UnifiedViewerZoomShell } from '../../UnifiedViewerZoomShell';
import { buildArtifactContentUrl } from '../../../utils/viewerCache';
import { useRevisionResource } from '../useRevisionResource';
import type { WorkspaceModuleProps } from '../types';
import { SourceEditor, type SourceEditorHandle } from '../../shared-ui/editor/SourceEditor';
import { CodeBlock } from '../../MarkdownContent';

interface SvgTargetMeta {
  expectedViewBox: string;
  viewBoxRect: [number, number, number, number];
  expectedSvgSha256: string;
}

export function SvgModule({
  artifact,
  capabilities,
  mode,
  draft,
  editingLocked,
  onDraft,
  target,
  onTarget,
  beginTargetSelection,
  jumpTarget,
}: WorkspaceModuleProps) {
  const resource = useRevisionResource(artifact, 'svg-source', async (signal) => {
    const response = await fetch(buildArtifactContentUrl(artifact), { credentials: 'include', signal });
    if (!response.ok) throw new Error('SVG ファイルを取得できませんでした。');
    return new TextDecoder('utf-8', { ignoreBOM: true }).decode(await response.arrayBuffer());
  });
  const downloadUrl = useMemo(() => buildArtifactContentUrl(artifact, { download: true }), [artifact]);
  const [showSource, setShowSource] = useState(false);
  const [previewBlobUrl, setPreviewBlobUrl] = useState<string | null>(null);
  const editorRef = useRef<SourceEditorHandle | null>(null);

  const text = resource.data ?? '';
  const value = String(draft?.entries.find((e) => e.key === 'source')?.operation.content ?? text);

  useEffect(() => {
    if (!value) {
      setPreviewBlobUrl(null);
      return;
    }
    const blob = new Blob([value], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    setPreviewBlobUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [value]);

  const pin = useRegisteredPinModes({
    format: 'svg',
    filename: artifact.filename,
    previewKind: artifact.previewKind,
    capabilities,
    beginWorkspaceSelection: beginTargetSelection,
    scope: mode,
    jumpTarget,
  });

  const activePinMode = pin.activeMode;

  const svgMetaResource = useRevisionResource(artifact, 'svg-meta', async (signal) => {
    if (!activePinMode) return null;
    const res = await pin.inspectTarget<{ target: SvgTargetMeta | null; revision?: number; sha256?: string }>(artifact, {}, activePinMode);
    if (signal.aborted) return null;
    return res.target;
  });

  const highlightedArea = useMemo<NormalizedArea | null>(() => {
    const sel = jumpTarget?.selector ?? target?.selector;
    const vb = svgMetaResource.data?.viewBoxRect;
    if (!sel || sel.kind !== 'svg_region' || !Array.isArray(sel.rectViewBox) || sel.rectViewBox.length !== 4 || !vb) {
      return null;
    }
    const [vx, vy, vw, vh] = vb;
    const [rx, ry, rw, rh] = sel.rectViewBox as number[];
    if (vw <= 0 || vh <= 0) return null;
    return {
      x: Math.max(0, Math.min(1, (rx - vx) / vw)),
      y: Math.max(0, Math.min(1, (ry - vy) / vh)),
      width: Math.max(0, Math.min(1, rw / vw)),
      height: Math.max(0, Math.min(1, rh / vh)),
    };
  }, [jumpTarget, target, svgMetaResource.data]);

  async function commitRegion(area: NormalizedArea) {
    if (artifact.revision === undefined || !activePinMode) return;
    const isCurrent = pin.selection.begin();
    try {
      const result = await pin.inspectTarget<{ target: SvgTargetMeta | null; revision?: number; sha256?: string }>(artifact, {}, activePinMode);
      if (!isCurrent()) return;
      if (!result.target) {
        pin.setPinError('この SVG には有効な viewBox が設定されていないため領域を指定できません。');
        return;
      }
      const { expectedViewBox, viewBoxRect, expectedSvgSha256 } = result.target;
      const [vx, vy, vw, vh] = viewBoxRect;
      const rx = Number((vx + area.x * vw).toFixed(2));
      const ry = Number((vy + area.y * vh).toFixed(2));
      const rw = Number((area.width * vw).toFixed(2));
      const rh = Number((area.height * vh).toFixed(2));
      const rectViewBox = [rx, ry, rw, rh];
      onTarget({
        baseRevision: artifact.revision,
        label: `矩形領域 (${rx}, ${ry}, ${rw}×${rh})`,
        selector: {
          kind: 'svg_region',
          rectViewBox,
          expectedViewBox,
          expectedSvgSha256,
        },
        contentCoords: { rectViewBox },
        selectedContentSnapshot: `${artifact.filename} viewBox(${rx}, ${ry}, ${rw}, ${rh})`,
      });
      pin.clearPinError();
    } catch {
      if (isCurrent()) pin.setPinError('選択対象の識別情報を作成できませんでした。');
    }
  }

  const controlsTop =
    mode === 'pin' ? (
      <PinModeToolbar
        ariaLabel="SVG の対象選択"
        options={pin.modes}
        value={pin.activeModeId}
        onChange={pin.setModeId}
      />
    ) : (
      <ResponsiveCommandBar
        primary={
          mode === 'view' ? (
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              aria-pressed={showSource}
              onClick={() => setShowSource((v) => !v)}
            >
              {showSource ? 'プレビュー表示' : 'ソースを表示'}
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              disabled={!resource.ready}
              onClick={() => editorRef.current?.selectAll()}
            >
              全選択
            </button>
          )
        }
      />
    );

  return (
    <UnifiedViewerZoomShell resetKey={`${artifact.id}:svg`} controlsTop={controlsTop}>
      {resource.data !== null && resource.error && (
        <TargetInspectionErrorBanner message={resource.error} onRetry={resource.retry} />
      )}
      {pin.pinError && <TargetInspectionErrorBanner message={pin.pinError} onDismiss={pin.clearPinError} />}
      {resource.loading && <p className="muted-xs">読み込み中…</p>}
      {resource.data === null && !resource.loading && resource.error && (
        <PreviewUnavailableFallback
          filename={artifact.filename}
          downloadUrl={downloadUrl}
          reason={resource.error}
          onRetry={resource.retry}
        />
      )}
      {resource.data !== null && (
        <div className={`workspace-source${mode === 'edit' ? ' split' : ''}`}>
          {mode === 'edit' && (
            <SourceEditor
              editorRef={editorRef}
              language="xml"
              value={value}
              readOnly={editingLocked || !resource.ready}
              onChange={(content) => {
                if (artifact.revision !== undefined) {
                  onDraft(
                    artifact.revision,
                    content === text ? null : { key: 'source', label: 'SVG ソースの変更', operation: { op: 'replace_source', content } },
                    'source'
                  );
                }
              }}
            />
          )}
          {mode === 'view' && showSource ? (
            <div className="workspace-source-preview">
              <CodeBlock code={value} language="xml" />
            </div>
          ) : (
            <div className="workspace-stage-center">
              <div className="workspace-spatial-stage">
                {previewBlobUrl ? (
                  <img
                    src={previewBlobUrl}
                    alt={artifact.filename}
                    className="workspace-image-preview media-zoom-img"
                  />
                ) : (
                  <p className="muted-xs">プレビューを生成できませんでした。</p>
                )}
                {mode === 'pin' && activePinMode && (
                  <SpatialPinOverlay
                    mode="region"
                    ariaLabel={`${artifact.filename} の SVG 領域`}
                    highlightedArea={highlightedArea}
                    resetKey={`${artifact.id}:${artifact.revision ?? 0}`}
                    onCommit={(area) => void commitRegion(area)}
                  />
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </UnifiedViewerZoomShell>
  );
}
