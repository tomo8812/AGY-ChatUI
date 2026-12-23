import { ShellButton } from '../../mobile/MobileShell';
import React, { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import DOMPurify from 'dompurify';
import {
  PreviewUnavailableFallback,
  TargetInspectionErrorBanner,
  TextRangeTargetControl,
  useRegisteredPinModes,
  type RegisteredUiMode,
} from '../../shared-ui/pin';
import { ResponsiveCommandBar } from '../../shared-ui/layout/ResponsiveCommandBar';
import { UnifiedViewerZoomShell } from '../../UnifiedViewerZoomShell';
import { buildArtifactContentUrl } from '../../../utils/viewerCache';
import { useRevisionResource } from '../useRevisionResource';
import type { WorkspaceModuleProps } from '../types';
import { SourceEditor, type SourceEditorHandle } from '../../shared-ui/editor/SourceEditor';
import { CodeBlock } from '../../MarkdownContent';

let mermaidCounter = 0;

export function MermaidModule({
  artifact,
  capabilities,
  mode,
  draft,
  editingLocked,
  onDraft,
  onTarget,
  beginTargetSelection,
  jumpTarget,
}: WorkspaceModuleProps) {
  const resource = useRevisionResource(artifact, 'mermaid-source', async (signal) => {
    const response = await fetch(buildArtifactContentUrl(artifact), { credentials: 'include', signal });
    if (!response.ok) throw new Error('Mermaid ファイルを取得できませんでした。');
    return new TextDecoder('utf-8', { ignoreBOM: true }).decode(await response.arrayBuffer());
  });
  const downloadUrl = useMemo(() => buildArtifactContentUrl(artifact, { download: true }), [artifact]);
  const [showSource, setShowSource] = useState(false);
  const [renderedSvg, setRenderedSvg] = useState<string | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);
  const editorRef = useRef<SourceEditorHandle | null>(null);

  const pin = useRegisteredPinModes({
    format: 'mermaid',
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
  const deferredValue = useDeferredValue(value);

  useEffect(() => {
    if (!deferredValue.trim() || mode === 'pin') {
      return;
    }
    let cancelled = false;
    setRenderError(null);
    void import('mermaid')
      .then(async (mod) => {
        const mermaid = mod.default;
        const isDark = document.documentElement.dataset.theme === 'dark';
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: isDark ? 'dark' : 'default',
        });
        const id = `agy-mmd-${++mermaidCounter}`;
        const { svg } = await mermaid.render(id, deferredValue);
        if (cancelled) return;
        const clean = DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true } });
        setRenderedSvg(clean);
      })
      .catch((err) => {
        if (!cancelled) {
          setRenderedSvg(null);
          setRenderError(err instanceof Error ? err.message : '図を描画できませんでした。');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [deferredValue, mode]);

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
          kind: 'mermaid_source_range',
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

  const controlsTop =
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
          mode === 'view' ? (
            <ShellButton mobileVariant="secondary" mobileSize="small"
              type="button"
              className="btn btn-secondary btn-xs"
              aria-pressed={showSource}
              onClick={() => setShowSource((v) => !v)}
            >
              {showSource ? '図を表示' : 'ソースを表示'}
            </ShellButton>
          ) : (
            <ShellButton mobileVariant="secondary" mobileSize="small"
              type="button"
              className="btn btn-secondary btn-xs"
              disabled={!resource.ready}
              onClick={() => editorRef.current?.selectAll()}
            >
              全選択
            </ShellButton>
          )
        }
      />
    );

  return (
    <UnifiedViewerZoomShell resetKey={`${artifact.id}:mermaid`} controlsTop={controlsTop}>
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
          {mode !== 'view' && (
            <SourceEditor
              onSelectionChange={pin.selection.invalidate}
              editorRef={editorRef}
              language="markdown"
              value={mode === 'pin' ? text : value}
              readOnly={mode !== 'edit' || editingLocked || !resource.ready}
              onChange={(content) => {
                if (artifact.revision !== undefined) {
                  onDraft(
                    artifact.revision,
                    content === text ? null : { key: 'source', label: '図ソースの変更', operation: { op: 'replace_source', content } },
                    'source'
                  );
                }
              }}
            />
          )}
          {mode === 'view' && showSource ? (
            <div className="workspace-source-preview">
              <CodeBlock code={value} language="mermaid" />
            </div>
          ) : mode !== 'pin' ? (
            <div className="workspace-stage-center">
              {renderError ? (
                <div className="warn-banner">{renderError}</div>
              ) : renderedSvg ? (
                <div
                  className="workspace-mermaid-canvas"
                  dangerouslySetInnerHTML={{ __html: renderedSvg }}
                />
              ) : (
                <p className="muted-xs">図を描画中…</p>
              )}
            </div>
          ) : null}
        </div>
      )}
    </UnifiedViewerZoomShell>
  );
}
