import * as V87ChatKit from '../../../v87/chat.jsx';
import { ShellButton } from '../../mobile/MobileShell';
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
import { SourceTextPreview } from '../SourceTextPreview';

interface SvgTargetMeta {
  expectedViewBox: string;
  viewBoxRect: [number, number, number, number];
  preserveAspectRatio?: string;
  expectedSvgSha256: string;
}

interface NormalizedViewportBox {
  ox: number;
  oy: number;
  ow: number;
  oh: number;
}

/**
 * Computes the normalized [0..1] sub-rectangle inside the rendered <img> viewport where the SVG
 * viewBox is projected, accounting for `preserveAspectRatio` (align + meet/slice/none).
 */
export function computeSvgViewportBox(
  viewBoxRect: readonly [number, number, number, number],
  preserveAspectRatio: string | undefined,
  imgWidth: number,
  imgHeight: number
): NormalizedViewportBox {
  const [, , vw, vh] = viewBoxRect;
  if (vw <= 0 || vh <= 0 || imgWidth <= 0 || imgHeight <= 0) {
    return { ox: 0, oy: 0, ow: 1, oh: 1 };
  }
  const tokens = (preserveAspectRatio ?? 'xMidYMid meet').trim().split(/\s+/);
  const align = tokens[0] === 'defer' ? (tokens[1] ?? 'xMidYMid') : (tokens[0] || 'xMidYMid');
  const meetOrSlice = tokens[0] === 'defer' ? (tokens[2] ?? 'meet') : (tokens[1] || 'meet');
  if (align === 'none') {
    return { ox: 0, oy: 0, ow: 1, oh: 1 };
  }
  const scaleX = imgWidth / vw;
  const scaleY = imgHeight / vh;
  const scale = meetOrSlice === 'slice' ? Math.max(scaleX, scaleY) : Math.min(scaleX, scaleY);
  const renderedW = vw * scale;
  const renderedH = vh * scale;
  const ow = renderedW / imgWidth;
  const oh = renderedH / imgHeight;

  let ox = (1 - ow) / 2;
  if (align.startsWith('xMin')) ox = 0;
  else if (align.startsWith('xMax')) ox = 1 - ow;

  let oy = (1 - oh) / 2;
  if (align.includes('YMin')) oy = 0;
  else if (align.includes('YMax')) oy = 1 - oh;

  return { ox, oy, ow, oh };
}

interface SvgBasicElementInfo {
  index: number;
  tag: string;
  label: string;
  text: string;
  x: string;
  y: string;
  fill: string;
}

const EDITABLE_SVG_TAGS = new Set(['rect', 'circle', 'ellipse', 'line', 'text']);

function parseBasicSvgElements(svgSource: string): SvgBasicElementInfo[] {
  if (!svgSource.trim() || typeof DOMParser === 'undefined') return [];
  try {
    const doc = new DOMParser().parseFromString(svgSource, 'image/svg+xml');
    if (doc.querySelector('parsererror')) return [];
    const root = doc.documentElement;
    if (!root || root.localName.toLowerCase() !== 'svg') return [];
    const list: SvgBasicElementInfo[] = [];
    const all = Array.from(root.querySelectorAll('rect, circle, ellipse, line, text'));
    all.forEach((el, index) => {
      const tag = el.localName.toLowerCase();
      if (!EDITABLE_SVG_TAGS.has(tag)) return;
      const xAttr = tag === 'circle' || tag === 'ellipse' ? 'cx' : tag === 'line' ? 'x1' : 'x';
      const yAttr = tag === 'circle' || tag === 'ellipse' ? 'cy' : tag === 'line' ? 'y1' : 'y';
      const txt = tag === 'text' ? (el.textContent ?? '') : '';
      const id = el.getAttribute('id');
      list.push({
        index,
        tag,
        label: id ? `<${tag}#${id}>` : tag === 'text' && txt ? `<text> ${txt.slice(0, 18)}` : `<${tag}> #${index + 1}`,
        text: txt,
        x: el.getAttribute(xAttr) ?? '0',
        y: el.getAttribute(yAttr) ?? '0',
        fill: el.getAttribute('fill') ?? (tag === 'line' ? el.getAttribute('stroke') ?? '#2563eb' : '#2563eb'),
      });
    });
    return list;
  } catch {
    return [];
  }
}

function mutateSvgDocument(svgSource: string, mutate: (doc: Document, root: Element) => void): string | null {
  if (typeof DOMParser === 'undefined' || typeof XMLSerializer === 'undefined') return null;
  const doc = new DOMParser().parseFromString(svgSource, 'image/svg+xml');
  if (doc.querySelector('parsererror')) return null;
  const root = doc.documentElement;
  if (!root || root.localName.toLowerCase() !== 'svg') return null;
  mutate(doc, root);
  return new XMLSerializer().serializeToString(doc);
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
  const [imgSize, setImgSize] = useState<{ w: number; h: number } | null>(null);
  const [newShapeKind, setNewShapeKind] = useState<'rect' | 'circle' | 'line' | 'text'>('rect');
  const [newShapeText, setNewShapeText] = useState('ラベル');
  const [newShapeColor, setNewShapeColor] = useState('#2563eb');
  const [selectedElIdx, setSelectedElIdx] = useState<number>(0);
  const [editElText, setEditElText] = useState('');
  const [editElX, setEditElX] = useState('0');
  const [editElY, setEditElY] = useState('0');
  const [editElColor, setEditElColor] = useState('#2563eb');
  const editorRef = useRef<SourceEditorHandle | null>(null);

  const text = resource.data ?? '';
  const value = String(draft?.entries.find((e) => e.key === 'source')?.operation.content ?? text);

  const basicElements = useMemo(() => (mode === 'edit' ? parseBasicSvgElements(value) : []), [mode, value]);
  const selectedEl = basicElements[selectedElIdx] ?? basicElements[0] ?? null;

  useEffect(() => {
    if (!selectedEl) return;
    setEditElText(selectedEl.text);
    setEditElX(selectedEl.x);
    setEditElY(selectedEl.y);
    setEditElColor(/^#[0-9a-fA-F]{6}$/.test(selectedEl.fill) ? selectedEl.fill : '#2563eb');
  }, [selectedEl?.index, selectedEl?.tag, selectedEl?.text, selectedEl?.x, selectedEl?.y, selectedEl?.fill]);

  const commitSvgSource = (nextContent: string) => {
    if (artifact.revision === undefined) return;
    onDraft(
      artifact.revision,
      nextContent === text
        ? null
        : { key: 'source', label: 'SVG の変更', operation: { op: 'replace_source', content: nextContent } },
      'source'
    );
  };

  const addBasicShape = () => {
    if (editingLocked || !resource.ready) return;
    const next = mutateSvgDocument(value, (doc, root) => {
      const ns = 'http://www.w3.org/2000/svg';
      const el = doc.createElementNS(ns, newShapeKind);
      if (newShapeKind === 'rect') {
        el.setAttribute('x', '24');
        el.setAttribute('y', '24');
        el.setAttribute('width', '80');
        el.setAttribute('height', '48');
        el.setAttribute('rx', '4');
        el.setAttribute('fill', newShapeColor);
      } else if (newShapeKind === 'circle') {
        el.setAttribute('cx', '64');
        el.setAttribute('cy', '64');
        el.setAttribute('r', '28');
        el.setAttribute('fill', newShapeColor);
      } else if (newShapeKind === 'line') {
        el.setAttribute('x1', '20');
        el.setAttribute('y1', '20');
        el.setAttribute('x2', '120');
        el.setAttribute('y2', '80');
        el.setAttribute('stroke', newShapeColor);
        el.setAttribute('stroke-width', '3');
      } else if (newShapeKind === 'text') {
        el.setAttribute('x', '24');
        el.setAttribute('y', '48');
        el.setAttribute('fill', newShapeColor);
        el.setAttribute('font-size', '16');
        el.textContent = newShapeText.trim() || 'テキスト';
      }
      root.appendChild(el);
    });
    if (next) commitSvgSource(next);
  };

  const updateSelectedElement = () => {
    if (editingLocked || !resource.ready || !selectedEl) return;
    const next = mutateSvgDocument(value, (_doc, root) => {
      const all = Array.from(root.querySelectorAll('rect, circle, ellipse, line, text'));
      const el = all[selectedEl.index];
      if (!el) return;
      const tag = el.localName.toLowerCase();
      const xAttr = tag === 'circle' || tag === 'ellipse' ? 'cx' : tag === 'line' ? 'x1' : 'x';
      const yAttr = tag === 'circle' || tag === 'ellipse' ? 'cy' : tag === 'line' ? 'y1' : 'y';
      if (editElX.trim()) el.setAttribute(xAttr, editElX.trim());
      if (editElY.trim()) el.setAttribute(yAttr, editElY.trim());
      if (tag === 'line') {
        el.setAttribute('stroke', editElColor);
      } else {
        el.setAttribute('fill', editElColor);
      }
      if (tag === 'text') {
        el.textContent = editElText;
      }
    });
    if (next) commitSvgSource(next);
  };

  const removeSelectedElement = () => {
    if (editingLocked || !resource.ready || !selectedEl) return;
    const next = mutateSvgDocument(value, (_doc, root) => {
      const all = Array.from(root.querySelectorAll('rect, circle, ellipse, line, text'));
      const el = all[selectedEl.index];
      el?.parentNode?.removeChild(el);
    });
    if (next) {
      setSelectedElIdx(0);
      commitSvgSource(next);
    }
  };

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

  const viewportBox = useMemo(() => {
    const meta = svgMetaResource.data;
    if (!meta || !imgSize) return { ox: 0, oy: 0, ow: 1, oh: 1 };
    return computeSvgViewportBox(meta.viewBoxRect, meta.preserveAspectRatio, imgSize.w, imgSize.h);
  }, [svgMetaResource.data, imgSize]);

  const highlightedArea = useMemo<NormalizedArea | null>(() => {
    const sel = jumpTarget?.selector ?? target?.selector;
    const vb = svgMetaResource.data?.viewBoxRect;
    if (!sel || sel.kind !== 'svg_region' || !Array.isArray(sel.rectViewBox) || sel.rectViewBox.length !== 4 || !vb) {
      return null;
    }
    const [vx, vy, vw, vh] = vb;
    const [rx, ry, rw, rh] = sel.rectViewBox as number[];
    if (vw <= 0 || vh <= 0) return null;
    const { ox, oy, ow, oh } = viewportBox;
    const normX = ox + ((rx - vx) / vw) * ow;
    const normY = oy + ((ry - vy) / vh) * oh;
    const normW = (rw / vw) * ow;
    const normH = (rh / vh) * oh;
    return {
      x: Math.max(0, Math.min(1, normX)),
      y: Math.max(0, Math.min(1, normY)),
      width: Math.max(0, Math.min(1 - Math.max(0, normX), normW)),
      height: Math.max(0, Math.min(1 - Math.max(0, normY), normH)),
    };
  }, [jumpTarget, target, svgMetaResource.data, viewportBox]);

  async function commitRegion(area: NormalizedArea) {
    if (artifact.revision === undefined || !activePinMode) return;
    const isCurrent = pin.selection.begin();
    try {
      const result = await pin.inspectTarget<{ target: SvgTargetMeta | null; revision?: number; sha256?: string }>(artifact, {}, activePinMode);
      if (!isCurrent()) return;
      if (!result.target) {
        pin.setPinError('この SVG には有効な viewBox または width/height が設定されていないため領域を指定できません。');
        return;
      }
      const { expectedViewBox, viewBoxRect, preserveAspectRatio, expectedSvgSha256 } = result.target;
      const [vx, vy, vw, vh] = viewBoxRect;
      const box = imgSize
        ? computeSvgViewportBox(viewBoxRect, preserveAspectRatio, imgSize.w, imgSize.h)
        : { ox: 0, oy: 0, ow: 1, oh: 1 };
      const relX1 = Math.max(0, Math.min(1, (area.x - box.ox) / box.ow));
      const relY1 = Math.max(0, Math.min(1, (area.y - box.oy) / box.oh));
      const relX2 = Math.max(0, Math.min(1, (area.x + area.width - box.ox) / box.ow));
      const relY2 = Math.max(0, Math.min(1, (area.y + area.height - box.oy) / box.oh));
      if (relX2 <= relX1 || relY2 <= relY1) {
        pin.setPinError('SVG 描画領域の内側を選択してください。');
        return;
      }
      const rx = Number((vx + relX1 * vw).toFixed(2));
      const ry = Number((vy + relY1 * vh).toFixed(2));
      const rw = Number(((relX2 - relX1) * vw).toFixed(2));
      const rh = Number(((relY2 - relY1) * vh).toFixed(2));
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
            <ShellButton mobileVariant="secondary" mobileSize="small"
              type="button"
              className="btn btn-secondary btn-xs"
              aria-pressed={showSource}
              onClick={() => setShowSource((v) => !v)}
            >
              {showSource ? 'プレビュー表示' : 'ソースを表示'}
            </ShellButton>
          ) : (
            <>
              <V87ChatKit.Choice
                aria-label="追加する図形種別"
                className="workspace-command-input"
                style={{ width: 'auto' }}
                value={newShapeKind}
                disabled={editingLocked || !resource.ready}
                onChange={(e) => setNewShapeKind(e.target.value as 'rect' | 'circle' | 'line' | 'text')}
              >
                <option value="rect">矩形 (rect)</option>
                <option value="circle">円 (circle)</option>
                <option value="line">線 (line)</option>
                <option value="text">文字 (text)</option>
              </V87ChatKit.Choice>
              {newShapeKind === 'text' && (
                <V87ChatKit.Field
                  type="text"
                  aria-label="追加する文字"
                  className="workspace-command-input"
                  value={newShapeText}
                  disabled={editingLocked || !resource.ready}
                  onChange={(e) => setNewShapeText(e.target.value)}
                />
              )}
              <V87ChatKit.Field
                type="color"
                aria-label="図形の色"
                value={newShapeColor}
                disabled={editingLocked || !resource.ready}
                onChange={(e) => setNewShapeColor(e.target.value)}
              />
              <ShellButton mobileVariant="secondary" mobileSize="small"
                type="button"
                className="btn btn-secondary btn-xs"
                disabled={editingLocked || !resource.ready}
                onClick={addBasicShape}
              >
                図形を追加
              </ShellButton>
              <ShellButton mobileSize="small"
                type="button"
                className="btn btn-ghost btn-xs"
                disabled={!resource.ready}
                onClick={() => editorRef.current?.selectAll()}
              >
                全選択
              </ShellButton>
            </>
          )
        }
        secondary={
          mode === 'edit' && basicElements.length > 0 && selectedEl ? (
            <>
              <V87ChatKit.Choice
                aria-label="編集対象のSVG要素"
                className="workspace-command-input"
                style={{ width: 'auto' }}
                value={selectedEl.index}
                disabled={editingLocked}
                onChange={(e) => setSelectedElIdx(Number(e.target.value))}
              >
                {basicElements.map((el) => (
                  <option key={el.index} value={el.index}>
                    {el.label}
                  </option>
                ))}
              </V87ChatKit.Choice>
              <label className="workspace-bound">
                X
                <V87ChatKit.Field
                  type="number"
                  aria-label="要素X"
                  value={editElX}
                  disabled={editingLocked}
                  onChange={(e) => setEditElX(e.target.value)}
                />
              </label>
              <label className="workspace-bound">
                Y
                <V87ChatKit.Field
                  type="number"
                  aria-label="要素Y"
                  value={editElY}
                  disabled={editingLocked}
                  onChange={(e) => setEditElY(e.target.value)}
                />
              </label>
              {selectedEl.tag === 'text' && (
                <V87ChatKit.Field
                  type="text"
                  aria-label="要素のテキスト"
                  className="workspace-command-input"
                  value={editElText}
                  disabled={editingLocked}
                  onChange={(e) => setEditElText(e.target.value)}
                />
              )}
              <V87ChatKit.Field
                type="color"
                aria-label="要素の色"
                value={editElColor}
                disabled={editingLocked}
                onChange={(e) => setEditElColor(e.target.value)}
              />
              <ShellButton mobileVariant="secondary" mobileSize="small"
                type="button"
                className="btn btn-secondary btn-xs"
                disabled={editingLocked}
                onClick={updateSelectedElement}
              >
                要素を更新
              </ShellButton>
              <ShellButton mobileSize="small"
                type="button"
                className="btn btn-ghost btn-xs"
                disabled={editingLocked}
                onClick={removeSelectedElement}
              >
                要素を削除
              </ShellButton>
            </>
          ) : null
        }
      />
    );

  const spatialPreview = mode === 'pin' || (mode === 'view' && !showSource);
  return (
    <UnifiedViewerZoomShell resetKey={`${artifact.id}:svg:${spatialPreview ? 'image' : 'source'}`}
      fitContentToViewport={spatialPreview && resource.data !== null}
      controlsTop={<>{controlsTop}
        {resource.data !== null && resource.error && (
          <TargetInspectionErrorBanner message={resource.error} onRetry={resource.retry} />
        )}
        {pin.pinError && <TargetInspectionErrorBanner message={pin.pinError} onDismiss={pin.clearPinError} />}
      </>}>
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
        <div className={spatialPreview ? 'workspace-svg-preview' : `workspace-source${mode === 'edit' ? ' split' : ''}`}>
          {mode === 'edit' && (
            <SourceEditor
              editorRef={editorRef}
              language="xml"
              value={value}
              readOnly={editingLocked || !resource.ready}
              onChange={(content) => commitSvgSource(content)}
            />
          )}
          {mode === 'view' && showSource ? (
            <div className="workspace-source-preview">
              <SourceTextPreview text={value} />
            </div>
          ) : (
            <div className="workspace-stage-center">
              <div className="workspace-spatial-stage">
                {previewBlobUrl ? (
                  <img
                    src={previewBlobUrl}
                    alt={artifact.filename}
                    className="workspace-image-preview media-zoom-img"
                    onLoad={(e) => {
                      const el = e.currentTarget;
                      const w = el.clientWidth || el.naturalWidth;
                      const h = el.clientHeight || el.naturalHeight;
                      if (w > 0 && h > 0) setImgSize({ w, h });
                    }}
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

