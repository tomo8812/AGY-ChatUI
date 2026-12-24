import * as V87ChatKit from '../../../v87/chat.jsx';
import { ShellButton } from '../../mobile/MobileShell';
import React, { useEffect, useMemo, useState } from 'react';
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
import { supportsOperation } from '../../../api/workspace';
import type { WorkspaceModuleProps } from '../types';

interface ImageTargetMeta {
  expectedImageSha256: string;
  expectedWidthPx: number;
  expectedHeightPx: number;
  expectedRegionSha256: string;
  region: { x: number; y: number; width: number; height: number; unit: 'px' };
}

export function ImageModule({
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
  onImageDimensions,
}: WorkspaceModuleProps) {
  const src = useMemo(() => buildArtifactContentUrl(artifact), [artifact]);
  const downloadUrl = useMemo(() => buildArtifactContentUrl(artifact, { download: true }), [artifact]);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [rotateDeg, setRotateDeg] = useState<number>(90);
  const [resizeW, setResizeW] = useState<string>('');
  const [resizeH, setResizeH] = useState<string>('');
  const [cropBox, setCropBox] = useState<{ x: string; y: string; w: string; h: string }>({
    x: '0',
    y: '0',
    w: '',
    h: '',
  });
  const [annotate, setAnnotate] = useState<{ x: string; y: string; text: string; color: string }>({
    x: '16',
    y: '16',
    text: '',
    color: '#ef4444',
  });

  useEffect(() => {
    setLoadError(null);
  }, [src]);

  useEffect(() => {
    if (!naturalSize) return;
    setResizeW((prev) => (prev ? prev : String(naturalSize.w)));
    setResizeH((prev) => (prev ? prev : String(naturalSize.h)));
    setCropBox((prev) => (prev.w ? prev : { x: '0', y: '0', w: String(naturalSize.w), h: String(naturalSize.h) }));
  }, [naturalSize]);

  const pin = useRegisteredPinModes({
    format: 'image',
    filename: artifact.filename,
    previewKind: artifact.previewKind,
    capabilities,
    beginWorkspaceSelection: beginTargetSelection,
    scope: mode,
    jumpTarget,
  });

  const activePinMode = pin.activeMode;
  const spatialMode: 'pin' | 'region' = activePinMode?.primitive === 'rect' ? 'region' : 'pin';

  const highlightedArea = useMemo<NormalizedArea | null>(() => {
    const sel = jumpTarget?.selector ?? target?.selector;
    if (!sel) return null;
    if (sel.kind === 'image_pin' && typeof sel.xNorm === 'number' && typeof sel.yNorm === 'number') {
      return { x: sel.xNorm, y: sel.yNorm, width: 0, height: 0 };
    }
    if (
      sel.kind === 'image_rect' &&
      typeof sel.xNorm === 'number' &&
      typeof sel.yNorm === 'number' &&
      typeof sel.wNorm === 'number' &&
      typeof sel.hNorm === 'number'
    ) {
      return { x: sel.xNorm, y: sel.yNorm, width: sel.wNorm, height: sel.hNorm };
    }
    return null;
  }, [jumpTarget, target]);

  async function commitSpatial(area: NormalizedArea) {
    if (artifact.revision === undefined || !activePinMode) return;
    const kind = activePinMode.selectorKind;
    const isRect = kind === 'image_rect';
    const params: Record<string, string | number | boolean> = isRect
      ? { kind, xNorm: area.x, yNorm: area.y, wNorm: area.width, hNorm: area.height }
      : { kind, xNorm: area.x, yNorm: area.y };
    const isCurrent = pin.selection.begin();
    try {
      const result = await pin.inspectTarget<{ target: ImageTargetMeta | null; revision?: number; sha256?: string }>(
        artifact,
        params,
        activePinMode
      );
      if (!isCurrent()) return;
      if (!result.target) throw new Error('画像の対象情報を取得できませんでした。');
      const meta = result.target;
      const selector = isRect
        ? {
            kind: 'image_rect',
            xNorm: area.x,
            yNorm: area.y,
            wNorm: area.width,
            hNorm: area.height,
            expectedWidthPx: meta.expectedWidthPx,
            expectedHeightPx: meta.expectedHeightPx,
            expectedImageSha256: meta.expectedImageSha256,
            expectedRegionSha256: meta.expectedRegionSha256,
          }
        : {
            kind: 'image_pin',
            xNorm: area.x,
            yNorm: area.y,
            expectedWidthPx: meta.expectedWidthPx,
            expectedHeightPx: meta.expectedHeightPx,
            expectedImageSha256: meta.expectedImageSha256,
            expectedRegionSha256: meta.expectedRegionSha256,
          };
      const label = isRect
        ? `矩形領域 (${meta.region.x}, ${meta.region.y}, ${meta.region.width}×${meta.region.height}px)`
        : `ピン (${meta.region.x}, ${meta.region.y}px)`;
      onTarget({
        baseRevision: artifact.revision,
        label,
        selector,
        contentCoords: { region: meta.region },
        selectedContentSnapshot: `${artifact.filename} ${label}`,
      });
      pin.clearPinError();
    } catch {
      if (isCurrent()) pin.setPinError('選択対象の識別情報を作成できませんでした。');
    }
  }

  const canRotate = supportsOperation(capabilities, 'image.rotate');
  const canResize = supportsOperation(capabilities, 'image.resize');
  const canCrop = supportsOperation(capabilities, 'image.crop');
  const canAnnotate = supportsOperation(capabilities, 'image.annotate');

  const applyRotate = () => {
    if (artifact.revision === undefined || editingLocked || !canRotate) return;
    onDraft(
      artifact.revision,
      {
        key: 'image-rotate',
        label: `${rotateDeg}° 回転`,
        operation: { op: 'image.rotate', angle: rotateDeg },
      },
      'image-rotate'
    );
  };

  const applyResize = () => {
    if (artifact.revision === undefined || editingLocked || !canResize) return;
    const width = Math.round(Number(resizeW));
    const height = Math.round(Number(resizeH));
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) return;
    onDraft(
      artifact.revision,
      {
        key: 'image-resize',
        label: `リサイズ (${width}×${height}px)`,
        operation: { op: 'image.resize', width, height },
      },
      'image-resize'
    );
  };

  const applyCrop = () => {
    if (artifact.revision === undefined || editingLocked || !canCrop) return;
    const x = Math.max(0, Math.round(Number(cropBox.x)));
    const y = Math.max(0, Math.round(Number(cropBox.y)));
    const width = Math.round(Number(cropBox.w));
    const height = Math.round(Number(cropBox.h));
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) return;
    onDraft(
      artifact.revision,
      {
        key: 'image-crop',
        label: `切り抜き (${x}, ${y}, ${width}×${height}px)`,
        operation: { op: 'image.crop', x, y, width, height },
      },
      'image-crop'
    );
  };

  const applyAnnotate = () => {
    if (artifact.revision === undefined || editingLocked || !canAnnotate) return;
    const text = annotate.text.trim();
    if (!text) return;
    const maxW = naturalSize ? Math.max(0, naturalSize.w - 1) : 100000;
    const maxH = naturalSize ? Math.max(0, naturalSize.h - 1) : 100000;
    const x = Math.max(0, Math.min(maxW, Math.round(Number(annotate.x) || 0)));
    const y = Math.max(0, Math.min(maxH, Math.round(Number(annotate.y) || 0)));
    const color = /^#[0-9a-fA-F]{6}$/.test(annotate.color) ? annotate.color : '#ef4444';
    const key = `image-annotate-${Date.now()}`;
    onDraft(
      artifact.revision,
      {
        key,
        label: `注釈 (${x}, ${y}): ${text.slice(0, 24)}`,
        operation: { op: 'image.annotate', x, y, text, color },
      },
      key
    );
    setAnnotate((prev) => ({ ...prev, text: '' }));
  };

  const controlsTop =
    mode === 'pin' ? (
      <PinModeToolbar
        ariaLabel="画像の対象選択"
        options={pin.modes}
        value={pin.activeModeId}
        onChange={pin.setModeId}
      />
    ) : mode === 'edit' ? (
      <ResponsiveCommandBar
        primary={
          <>
            {canRotate && (
              <>
                <V87ChatKit.Choice
                  aria-label="回転角度"
                  className="workspace-command-input"
                  style={{ width: 'auto' }}
                  value={rotateDeg}
                  disabled={editingLocked}
                  onChange={(e) => setRotateDeg(Number(e.target.value))}
                >
                  <option value={90}>90°</option>
                  <option value={180}>180°</option>
                  <option value={270}>270°</option>
                </V87ChatKit.Choice>
                <ShellButton mobileVariant="secondary" mobileSize="small"
                  type="button"
                  className="btn btn-secondary btn-xs"
                  disabled={editingLocked}
                  onClick={applyRotate}
                >
                  回転を追加
                </ShellButton>
              </>
            )}
            {canResize && (
              <>
                <label className="workspace-bound">
                  幅
                  <V87ChatKit.Field
                    type="number"
                    min={1}
                    aria-label="リサイズ幅"
                    value={resizeW}
                    disabled={editingLocked}
                    onChange={(e) => setResizeW(e.target.value)}
                  />
                </label>
                <label className="workspace-bound">
                  高さ
                  <V87ChatKit.Field
                    type="number"
                    min={1}
                    aria-label="リサイズ高さ"
                    value={resizeH}
                    disabled={editingLocked}
                    onChange={(e) => setResizeH(e.target.value)}
                  />
                </label>
                <ShellButton mobileVariant="secondary" mobileSize="small"
                  type="button"
                  className="btn btn-secondary btn-xs"
                  disabled={editingLocked}
                  onClick={applyResize}
                >
                  リサイズを追加
                </ShellButton>
              </>
            )}
          </>
        }
        secondary={
          canCrop || canAnnotate ? (
            <>
              {canCrop && (
                <>
                  <label className="workspace-bound">
                    X
                    <V87ChatKit.Field
                      type="number"
                      min={0}
                      aria-label="切り抜きX"
                      value={cropBox.x}
                      disabled={editingLocked}
                      onChange={(e) => setCropBox((p) => ({ ...p, x: e.target.value }))}
                    />
                  </label>
                  <label className="workspace-bound">
                    Y
                    <V87ChatKit.Field
                      type="number"
                      min={0}
                      aria-label="切り抜きY"
                      value={cropBox.y}
                      disabled={editingLocked}
                      onChange={(e) => setCropBox((p) => ({ ...p, y: e.target.value }))}
                    />
                  </label>
                  <label className="workspace-bound">
                    幅
                    <V87ChatKit.Field
                      type="number"
                      min={1}
                      aria-label="切り抜き幅"
                      value={cropBox.w}
                      disabled={editingLocked}
                      onChange={(e) => setCropBox((p) => ({ ...p, w: e.target.value }))}
                    />
                  </label>
                  <label className="workspace-bound">
                    高さ
                    <V87ChatKit.Field
                      type="number"
                      min={1}
                      aria-label="切り抜き高さ"
                      value={cropBox.h}
                      disabled={editingLocked}
                      onChange={(e) => setCropBox((p) => ({ ...p, h: e.target.value }))}
                    />
                  </label>
                  <ShellButton mobileVariant="secondary" mobileSize="small"
                    type="button"
                    className="btn btn-secondary btn-xs"
                    disabled={editingLocked}
                    onClick={applyCrop}
                  >
                    切り抜きを追加
                  </ShellButton>
                </>
              )}
              {canAnnotate && (
                <>
                  <label className="workspace-bound">
                    注釈X
                    <V87ChatKit.Field
                      type="number"
                      min={0}
                      aria-label="注釈X"
                      value={annotate.x}
                      disabled={editingLocked}
                      onChange={(e) => setAnnotate((p) => ({ ...p, x: e.target.value }))}
                    />
                  </label>
                  <label className="workspace-bound">
                    注釈Y
                    <V87ChatKit.Field
                      type="number"
                      min={0}
                      aria-label="注釈Y"
                      value={annotate.y}
                      disabled={editingLocked}
                      onChange={(e) => setAnnotate((p) => ({ ...p, y: e.target.value }))}
                    />
                  </label>
                  <V87ChatKit.Field
                    type="text"
                    aria-label="注釈テキスト"
                    className="workspace-command-input"
                    placeholder="注釈テキスト"
                    maxLength={1000}
                    value={annotate.text}
                    disabled={editingLocked}
                    onChange={(e) => setAnnotate((p) => ({ ...p, text: e.target.value }))}
                  />
                  <V87ChatKit.Field
                    type="color"
                    aria-label="注釈色"
                    value={annotate.color}
                    disabled={editingLocked}
                    onChange={(e) => setAnnotate((p) => ({ ...p, color: e.target.value }))}
                  />
                  <ShellButton mobileVariant="secondary" mobileSize="small"
                    type="button"
                    className="btn btn-secondary btn-xs"
                    disabled={editingLocked || !annotate.text.trim()}
                    onClick={applyAnnotate}
                  >
                    注釈を追加
                  </ShellButton>
                </>
              )}
            </>
          ) : null
        }
      />
    ) : null;

  return (
    <UnifiedViewerZoomShell resetKey={`${artifact.id}:image`} fitContentToViewport showZoomControls={false}
      dragPanMode="direct"
      controlsTop={controlsTop || pin.pinError ? <>{controlsTop}{pin.pinError && <TargetInspectionErrorBanner message={pin.pinError} onDismiss={pin.clearPinError}/>}</> : undefined}
      controlsBottom={draft && draft.entries.length > 0 && mode === 'edit' ? (
        <div className="workspace-draft-summary muted-xs">予定の編集: {draft.entries.map((entry) => entry.label).join(' / ')}</div>
      ) : undefined}>
      {loadError ? (
        <PreviewUnavailableFallback
          filename={artifact.filename}
          downloadUrl={downloadUrl}
          mimeType={artifact.mimeType}
          reason={loadError}
          onRetry={() => setLoadError(null)}
        />
      ) : (
        <div className="workspace-stage-center">
          <div className="workspace-spatial-stage">
            <img
              src={src}
              alt={artifact.filename}
              className="workspace-image-preview media-zoom-img"
              style={{ imageOrientation: 'from-image' }}
              onLoad={(e) => {
                const el = e.currentTarget;
                if (el.naturalWidth > 0 && el.naturalHeight > 0) {
                  setNaturalSize({ w: el.naturalWidth, h: el.naturalHeight });
                  onImageDimensions?.({width:el.naturalWidth,height:el.naturalHeight});
                }
              }}
              onError={() => setLoadError('画像を読み込めませんでした。')}
            />
            {mode === 'pin' && activePinMode && (
              <SpatialPinOverlay
                mode={spatialMode}
                ariaLabel={`${artifact.filename} の画像領域`}
                highlightedArea={highlightedArea}
                resetKey={`${artifact.id}:${artifact.revision ?? 0}:${activePinMode.id}`}
                onCommit={(area) => void commitSpatial(area)}
              />
            )}
          </div>

        </div>
      )}
    </UnifiedViewerZoomShell>
  );
}
