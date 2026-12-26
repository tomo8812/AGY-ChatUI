import { ShellButton } from '../../mobile/MobileShell';
import { AdaptiveSegment, AdaptiveSegments } from '../../mobile/AdaptiveControls';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  PreviewUnavailableFallback,
  TargetInspectionErrorBanner,
  TextRangeTargetControl,
  useRegisteredPinModes,
  type RegisteredUiMode,
} from '../../shared-ui/pin';
import { ResponsiveCommandBar } from '../../shared-ui/layout/ResponsiveCommandBar';
import { UnifiedViewerZoomShell } from '../../UnifiedViewerZoomShell';
import { apiFetch } from '../../../api/client';
import { buildArtifactContentUrl, buildArtifactSandboxUrl } from '../../../utils/viewerCache';
import { useRevisionResource } from '../useRevisionResource';
import type { WorkspaceModuleProps } from '../types';
import { SourceEditor, type SourceEditorHandle } from '../../shared-ui/editor/SourceEditor';
import {HTML_SANDBOX_CONTENT_TAP} from '../../../../../shared/html-sandbox-bridge';

type ViewportPreset = 'full' | 'desktop' | 'mobile';

export function HtmlModule({
  artifact,
  capabilities,
  mode,
  draft,
  editingLocked,
  onDraft,
  onTarget,
  beginTargetSelection,
  jumpTarget,
  onContentTap,
}: WorkspaceModuleProps) {
  const resource = useRevisionResource(artifact, 'html-source', async (signal) => {
    const response = await fetch(buildArtifactContentUrl(artifact), { credentials: 'include', signal });
    if (!response.ok) throw new Error('HTML ファイルを取得できませんでした。');
    return new TextDecoder('utf-8', { ignoreBOM: true }).decode(await response.arrayBuffer());
  });
  const sandboxUrl = useMemo(() => buildArtifactSandboxUrl(artifact), [artifact]);
  const downloadUrl = useMemo(() => buildArtifactContentUrl(artifact, { download: true }), [artifact]);
  const [viewport, setViewport] = useState<ViewportPreset>('full');
  const editorRef = useRef<SourceEditorHandle | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const contentTap=useRef({mode,onContentTap});contentTap.current={mode,onContentTap};
  const lastContentTap=useRef(-Infinity);
  const scrollStateRef = useRef<{ artifactId: string; scrollX: number; scrollY: number }>({
    artifactId: artifact.id,
    scrollX: 0,
    scrollY: 0,
  });

  if (scrollStateRef.current.artifactId !== artifact.id) {
    scrollStateRef.current = { artifactId: artifact.id, scrollX: 0, scrollY: 0 };
  }

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const win = iframeRef.current?.contentWindow;
      if (!win || event.source !== win || !event.data || typeof event.data !== 'object') return;
      const msg = event.data as { type?: string; scrollX?: unknown; scrollY?: unknown };
      if(msg.type===HTML_SANDBOX_CONTENT_TAP){
        // This frame is untrusted and has an opaque origin. Accept only
        // the current frame's narrow chrome hint, not an arbitrary command.
        // Real input activation propagates from a frame to its ancestor.
        if(event.origin!=='null'||Object.keys(event.data).length!==1||contentTap.current.mode!=='view'||
          document.hidden||navigator.userActivation?.isActive===false)return;
        const now=performance.now();
        if(now-lastContentTap.current<120)return;
        lastContentTap.current=now;
        contentTap.current.onContentTap?.();
      } else if (msg.type === 'agy-sandbox-scroll') {
        const scrollX = typeof msg.scrollX === 'number' && Number.isFinite(msg.scrollX) ? msg.scrollX : 0;
        const scrollY = typeof msg.scrollY === 'number' && Number.isFinite(msg.scrollY) ? msg.scrollY : 0;
        scrollStateRef.current = { artifactId: artifact.id, scrollX, scrollY };
      } else if (msg.type === 'agy-sandbox-ready') {
        const { scrollX, scrollY } = scrollStateRef.current;
        if (scrollX > 0 || scrollY > 0) {
          win.postMessage({ type: 'agy-sandbox-restore-scroll', scrollX, scrollY }, '*');
        }
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [artifact.id]);

  const pin = useRegisteredPinModes({
    format: 'html',
    filename: artifact.filename,
    previewKind: artifact.previewKind,
    capabilities,
    beginWorkspaceSelection: beginTargetSelection,
    scope: mode,
    jumpTarget,
  });

  useLayoutEffect(() => {
    const range = jumpTarget?.range;
    if (!resource.ready || typeof range?.startLine !== 'number' || typeof range.endLine !== 'number') return;
    editorRef.current?.selectLines(range.startLine, range.endLine);
  }, [jumpTarget, resource.ready]);

  const text = resource.data ?? '';
  const value = String(draft?.entries.find((e) => e.key === 'source')?.operation.content ?? text);
  const [draftPreviewToken, setDraftPreviewToken] = useState<string | null>(null);

  useEffect(() => {
    if (mode !== 'edit' || value === text) {
      setDraftPreviewToken(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void apiFetch<{ previewToken: string }>(
        `/api/files/${encodeURIComponent(artifact.id)}/sandbox-preview`,
        { method: 'POST', body: { html: value } }
      )
        .then((res) => {
          if (!cancelled) setDraftPreviewToken(res.previewToken);
        })
        .catch(() => {
          // keep previous preview token if transient failure occurs
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [artifact.id, mode, text, value]);

  const editPreviewSrc = useMemo(() => {
    if (value !== text && draftPreviewToken) {
      const sep = sandboxUrl.includes('?') ? '&' : '?';
      return `${sandboxUrl}${sep}draftToken=${encodeURIComponent(draftPreviewToken)}`;
    }
    return sandboxUrl;
  }, [draftPreviewToken, sandboxUrl, text, value]);

  async function selectLines(targetMode: RegisteredUiMode) {
    if (!resource.ready || artifact.revision === undefined || !editorRef.current) return;
    const bounds = editorRef.current.getSelection();
    const selectedText = editorRef.current.getSelectedText(false);
    if (!bounds || selectedText === null) {
      pin.setPinError('対象にするソース行を選択してください。');
      return;
    }
    const isCurrent = pin.selection.begin();
    try {
      const result = await pin.inspectTarget<{
        text: string;
        before: string;
        after: string;
        expectedSnippetHash: string;
        contextBeforeHash: string;
        contextAfterHash: string;
        occurrenceIndex: number;
        revision?: number;
        sha256?: string;
      }>(artifact, { ...bounds }, targetMode);
      if (!isCurrent()) return;
      if (!Number.isInteger(result.occurrenceIndex) || result.occurrenceIndex < 0) {
        throw new Error('Invalid occurrenceIndex');
      }
      if (result.text !== selectedText.slice(0, 512 * 1024)) {
        throw new Error('Selected source mismatch');
      }
      onTarget({
        baseRevision: artifact.revision,
        label: `${bounds.startLine}–${bounds.endLine} 行`,
        selector: {
          kind: 'html_source_range',
          startLine: bounds.startLine,
          endLine: bounds.endLine,
          expectedSnippetHash: result.expectedSnippetHash,
          contextBeforeHash: result.contextBeforeHash,
          contextAfterHash: result.contextAfterHash,
          occurrenceIndex: result.occurrenceIndex,
        },
        range: { startLine: bounds.startLine, endLine: bounds.endLine },
        selectedContentSnapshot: result.text.slice(0, 50_000),
        surroundingContext: `${result.before}\n---\n${result.after}`.slice(0, 20_000),
      });
      pin.clearPinError();
    } catch {
      if (isCurrent()) pin.setPinError('選択対象の識別情報を作成できませんでした。');
    }
  }

  const frameWidth = viewport === 'mobile' ? '390px' : viewport === 'desktop' ? '1280px' : '100%';

  const controls =
    mode === 'pin' ? (
      <ResponsiveCommandBar
        primary={
          <>
            <ShellButton mobileVariant="secondary" mobileSize="small"
              type="button"
              className="btn btn-secondary btn-xs"
              disabled={!resource.ready}
              onClick={() => editorRef.current?.selectAll()}
            >
              全選択
            </ShellButton>
            <TextRangeTargetControl
              modes={pin.modes}
              disabled={!resource.ready}
              onSelectMode={(targetMode) => void selectLines(targetMode)}
            />
          </>
        }
      />
    ) : (
      <ResponsiveCommandBar
        primary={
          <>
              <AdaptiveSegments className="workspace-modes" role="group" aria-label="表示幅">
                <AdaptiveSegment type="button" aria-pressed={viewport === 'full'} onClick={() => setViewport('full')}>
                  全幅
                </AdaptiveSegment>
                <AdaptiveSegment type="button" aria-pressed={viewport === 'desktop'} onClick={() => setViewport('desktop')}>
                  PC幅
                </AdaptiveSegment>
                <AdaptiveSegment type="button" aria-pressed={viewport === 'mobile'} onClick={() => setViewport('mobile')}>
                  モバイル幅
                </AdaptiveSegment>
              </AdaptiveSegments>
          </>
        }
      />
    );

  const isSandboxView = mode === 'view';

  return (
    <UnifiedViewerZoomShell
      resetKey={`${artifact.id}:html`}
      controlsTop={mode !== 'view' ? controls : undefined}
      fillViewportHeight={isSandboxView}
    >
      {resource.data !== null && resource.error && (
        <TargetInspectionErrorBanner message={resource.error} onRetry={resource.retry} />
      )}
      {pin.pinError && <TargetInspectionErrorBanner message={pin.pinError} onDismiss={pin.clearPinError} />}
      {resource.loading && mode !== 'view' && <p className="muted-xs">読み込み中…</p>}
      {resource.data === null && !resource.loading && resource.error && mode !== 'view' && (
        <PreviewUnavailableFallback mimeType={artifact.mimeType}
          filename={artifact.filename}
          downloadUrl={downloadUrl}
          reason={resource.error}
          onRetry={resource.retry}
        />
      )}
      {isSandboxView ? (
        <iframe
          ref={iframeRef}
          key={sandboxUrl}
          sandbox="allow-scripts"
          src={sandboxUrl}
          title={artifact.filename}
          className="html-sandbox-frame"
          style={viewport === 'full' ? undefined : { width: frameWidth, maxWidth: '100%', margin: '0 auto', display: 'block' }}
        />
      ) : (
        <div className={`workspace-source${mode === 'edit' ? ' split' : ''}`} style={{ flex: 1, minHeight: 0 }}>
          {resource.data !== null && (
            <SourceEditor
              onSelectionChange={pin.selection.invalidate}
              editorRef={editorRef}
              language="html"
              value={mode === 'pin' ? text : value}
              readOnly={mode !== 'edit' || editingLocked || !resource.ready}
              onChange={(content) => {
                if (artifact.revision !== undefined) {
                  onDraft(
                    artifact.revision,
                    content === text ? null : { key: 'source', label: 'HTML ソースの変更', operation: { op: 'replace_source', content } },
                    'source'
                  );
                }
              }}
            />
          )}
          {mode === 'edit' ? (
            <div className="workspace-html-preview-wrap">
              <iframe
                ref={iframeRef}
                key={editPreviewSrc}
                sandbox="allow-scripts"
                src={editPreviewSrc}
                title={artifact.filename}
                className="html-sandbox-frame"
                style={{ width: frameWidth, maxWidth: '100%', height: '100%', minHeight: '420px', border: 0 }}
              />
            </div>
          ) : null}
        </div>
      )}
    </UnifiedViewerZoomShell>
  );
}
