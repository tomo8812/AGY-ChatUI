import React from 'react';
import { PdfCanvasViewer, type PdfLocation } from '../../shared-ui/document/PdfCanvasCore';
import {
  PinModeToolbar,
  TargetInspectionErrorBanner,
  useRegisteredPinModes,
} from '../../shared-ui/pin';
import { buildArtifactContentUrl } from '../../../utils/viewerCache';
import type { WorkspaceTarget } from '../../../api/workspace';
import type { WorkspaceModuleProps } from '../types';

interface PdfTargetMetaResponse {
  target: {
    pageIndex: number;
    pageCount: number;
    widthPt: number;
    heightPt: number;
    rotate: number;
    pageContentHash: string;
    text: string;
    regionDigest?: string;
  } | null;
}

export function PdfModule({ artifact, mode, capabilities, target, onTarget, beginTargetSelection, jumpTarget }: WorkspaceModuleProps) {
  const pin = useRegisteredPinModes({
    format: 'pdf',
    filename: artifact.filename,
    previewKind: artifact.previewKind,
    capabilities,
    beginWorkspaceSelection: beginTargetSelection,
    jumpTarget,
  });

  async function capture(pageIndex: number, location?: PdfLocation) {
    if (artifact.revision === undefined) return;
    const isCurrent = pin.selection.begin();
    pin.clearPinError();
    try {
      const isPoint = Boolean(location && location.width === 0 && location.height === 0);
      const rectPt = location
        ? [
            location.x * location.pageWidth,
            location.y * location.pageHeight,
            location.width * location.pageWidth,
            location.height * location.pageHeight,
          ]
        : undefined;
      const meta = await pin.inspectTarget<PdfTargetMetaResponse & { revision?: number; sha256?: string }>(artifact, {
        pageIndex,
        ...(rectPt ? { rectPt: JSON.stringify(rectPt) } : {}),
      });
      if (!meta.target || !meta.target.pageContentHash) {
        throw Error('ページの構造を確認できません。');
      }
      const { pageContentHash: pageHash, regionDigest, pageCount: resolvedPageCount, text: snippet } = meta.target;
      const selector: WorkspaceTarget['selector'] = {
        kind: 'pdf_page',
        pageIndex,
        expectedPageCount: resolvedPageCount,
        expectedPageContentHash: pageHash,
      };
      let contentCoords: Record<string, unknown> = {
        pageIndex,
        unit: 'pt',
        widthPt: meta.target.widthPt,
        heightPt: meta.target.heightPt,
        wholePage: true,
      };
      if (location && rectPt) {
        if (!regionDigest) {
          throw Error('指定領域の識別情報を取得できませんでした。再度選択してください。');
        }
        selector.kind = isPoint ? 'pdf_pin' : 'pdf_region';
        contentCoords = {
          pageIndex,
          unit: 'pt',
          widthPt: location.pageWidth,
          heightPt: location.pageHeight,
          ...(isPoint ? { xPt: rectPt[0], yPt: rectPt[1] } : { rectPt }),
        };
        Object.assign(selector, isPoint ? { xPt: rectPt[0], yPt: rectPt[1] } : { rectPt }, { expectedRegionDigest: regionDigest });
      }
      if (!isCurrent()) return;
      onTarget({
        baseRevision: artifact.revision,
        label: 'ページ ' + (pageIndex + 1) + (location ? (selector.kind === 'pdf_pin' ? ' / ピン' : ' / 矩形領域') : ''),
        selectedContentSnapshot: snippet?.slice(0, 50_000),
        selector,
        contentCoords,
      });
    } catch (e) {
      if (isCurrent()) pin.setPinError(e instanceof Error ? e.message : 'ページを選択できませんでした。');
    }
  }

  const spatialSelectionMode =
    mode === 'pin' && pin.activeMode?.primitive === 'point'
      ? 'pin'
      : mode === 'pin' && pin.activeMode?.primitive === 'rect'
        ? 'region'
        : undefined;

  return (
    <div className="workspace-page-view">
      {mode === 'pin' && pin.modes.length > 0 && (
        <PinModeToolbar
          ariaLabel="PDF の対象指定"
          selectLabel="PDF の選択方法"
          options={pin.modes}
          value={pin.activeModeId}
          onChange={pin.setModeId}
        />
      )}
      {pin.pinError && mode === 'pin' && (
        <TargetInspectionErrorBanner message={pin.pinError} onDismiss={pin.clearPinError} />
      )}
      <PdfCanvasViewer
        jumpLocation={jumpTarget?.coords}
        selectedLocation={mode === 'pin' ? target?.contentCoords : undefined}
        url={buildArtifactContentUrl(artifact)}
        downloadUrl={buildArtifactContentUrl(artifact, { download: true })}
        filename={artifact.filename}
        documentKey={artifact.id}
        enhancedNavigation
        selectionMode={spatialSelectionMode}
        onSelectLocation={mode === 'pin' ? (location) => void capture(location.pageIndex, location) : undefined}
        onSelectPage={mode === 'pin' && pin.activeMode?.primitive === 'whole' ? (index) => void capture(index) : undefined}
      />
    </div>
  );
}
