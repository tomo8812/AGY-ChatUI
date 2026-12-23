import { ShellButton } from '../../mobile/MobileShell';
import { AdaptiveSegment, AdaptiveSegments } from '../../mobile/AdaptiveControls';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ElementTargetControl,
  PinModeToolbar,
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
import { CodeMirrorMergeDiffView, type MergeNavHandle } from '../../shared-ui/editor/CodeMirrorMergeDiffView';

interface DiffHunkMeta {
  filePath: string;
  hunkHeader: string;
  expectedHunkHash: string;
  headerLine: number;
  startLine: number;
  endLine: number;
  content: string;
}

interface ParsedDiffLine {
  kind: 'header' | 'hunk' | 'add' | 'del' | 'ctx';
  text: string;
  oldNum?: number;
  newNum?: number;
}

function parseDiffLines(patch: string): ParsedDiffLine[] {
  const raw = patch.split(/\r?\n/);
  const out: ParsedDiffLine[] = [];
  let oldNum = 0;
  let newNum = 0;
  let oldRem = 0;
  let newRem = 0;
  for (const line of raw) {
    const inHunk = oldRem > 0 || newRem > 0;
    if (!inHunk && line.startsWith('@@')) {
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (m) {
        oldNum = Number(m[1]);
        oldRem = m[2] !== undefined ? Number(m[2]) : 1;
        newNum = Number(m[3]);
        newRem = m[4] !== undefined ? Number(m[4]) : 1;
      }
      out.push({ kind: 'hunk', text: line });
    } else if (!inHunk && (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ') || line.startsWith('index '))) {
      out.push({ kind: 'header', text: line });
    } else if (inHunk && line.startsWith('\\')) {
      out.push({ kind: 'ctx', text: line });
    } else if (line.startsWith('+')) {
      if (newRem > 0) newRem--;
      out.push({ kind: 'add', text: line, newNum: newNum++ });
    } else if (line.startsWith('-')) {
      if (oldRem > 0) oldRem--;
      out.push({ kind: 'del', text: line, oldNum: oldNum++ });
    } else {
      if (oldRem > 0) oldRem--;
      if (newRem > 0) newRem--;
      out.push({ kind: 'ctx', text: line, oldNum: oldNum++, newNum: newNum++ });
    }
  }
  return out;
}

interface SplitDiffRow {
  left?: { num?: number; text: string; kind: 'del' | 'ctx' | 'header' | 'hunk' };
  right?: { num?: number; text: string; kind: 'add' | 'ctx' | 'header' | 'hunk' };
}

function buildSplitRows(lines: ParsedDiffLine[]): SplitDiffRow[] {
  const rows: SplitDiffRow[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.kind === 'header' || line.kind === 'hunk') {
      rows.push({
        left: { text: line.text, kind: line.kind },
        right: { text: line.text, kind: line.kind },
      });
      i++;
    } else if (line.kind === 'ctx') {
      rows.push({
        left: { num: line.oldNum, text: line.text, kind: 'ctx' },
        right: { num: line.newNum, text: line.text, kind: 'ctx' },
      });
      i++;
    } else {
      const dels: ParsedDiffLine[] = [];
      const adds: ParsedDiffLine[] = [];
      while (i < lines.length && lines[i].kind === 'del') dels.push(lines[i++]);
      while (i < lines.length && lines[i].kind === 'add') adds.push(lines[i++]);
      const maxLen = Math.max(dels.length, adds.length);
      for (let k = 0; k < maxLen; k++) {
        rows.push({
          left: dels[k] ? { num: dels[k].oldNum, text: dels[k].text, kind: 'del' } : undefined,
          right: adds[k] ? { num: adds[k].newNum, text: adds[k].text, kind: 'add' } : undefined,
        });
      }
    }
  }
  return rows;
}

function reconstructBeforeAfter(lines: ParsedDiffLine[]): { original: string; modified: string } {
  const before: string[] = [];
  const after: string[] = [];
  for (const line of lines) {
    if (line.kind === 'del') {
      before.push(line.text.slice(1));
    } else if (line.kind === 'add') {
      after.push(line.text.slice(1));
    } else if (line.kind === 'ctx') {
      const body = line.text.startsWith(' ') ? line.text.slice(1) : line.text;
      before.push(body);
      after.push(body);
    } else if (line.kind === 'hunk' || line.kind === 'header') {
      before.push(line.text);
      after.push(line.text);
    }
  }
  return { original: before.join('\n'), modified: after.join('\n') };
}

export function DiffModule({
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
  const resource = useRevisionResource(artifact, 'diff-source', async (signal) => {
    const response = await fetch(buildArtifactContentUrl(artifact), { credentials: 'include', signal });
    if (!response.ok) throw new Error('差分ファイルを取得できませんでした。');
    return new TextDecoder('utf-8', { ignoreBOM: true }).decode(await response.arrayBuffer());
  });
  const downloadUrl = useMemo(() => buildArtifactContentUrl(artifact, { download: true }), [artifact]);
  const [layout, setLayout] = useState<'unified' | 'split'>('unified');
  const [selectedHunkIdx, setSelectedHunkIdx] = useState<number>(0);
  const [viewHunkCount, setViewHunkCount] = useState<number>(0);
  const [viewHunkIdx, setViewHunkIdx] = useState<number>(0);
  const mergeNavRef = useRef<MergeNavHandle | null>(null);
  const editorRef = useRef<SourceEditorHandle | null>(null);

  const pin = useRegisteredPinModes({
    format: 'diff',
    filename: artifact.filename,
    previewKind: artifact.previewKind,
    capabilities,
    beginWorkspaceSelection: beginTargetSelection,
    scope: mode,
    jumpTarget,
  });

  const hunkMode = useMemo(() => pin.modes.find((m) => m.selectorKind === 'diff_hunk') ?? null, [pin.modes]);
  const hunksResource = useRevisionResource(artifact, 'diff-hunks', async (signal) => {
    if (!hunkMode) return [] as DiffHunkMeta[];
    const res = await pin.inspectTarget<{ hunks?: DiffHunkMeta[]; revision?: number; sha256?: string }>(artifact, {}, hunkMode);
    if (signal.aborted) return [] as DiffHunkMeta[];
    return res.hunks ?? [];
  });
  const hunks = hunksResource.data ?? [];

  useLayoutEffect(() => {
    if (!resource.ready || !jumpTarget) return;
    const sel = jumpTarget.selector;
    if (sel.kind === 'diff_hunk') {
      const idx = hunks.findIndex(
        (h) => h.filePath === sel.filePath && h.hunkHeader === sel.hunkHeader
      );
      if (idx >= 0) setSelectedHunkIdx(idx);
    } else if (sel.kind === 'diff_line_range') {
      const range = jumpTarget.range;
      if (typeof range?.startLine === 'number' && typeof range.endLine === 'number') {
        editorRef.current?.selectLines(range.startLine, range.endLine);
      }
    }
  }, [jumpTarget, resource.ready, hunks]);

  const text = resource.data ?? '';
  const value = String(draft?.entries.find((e) => e.key === 'source')?.operation.content ?? text);
  const parsedLines = useMemo(() => parseDiffLines(value), [value]);
  const splitRows = useMemo(() => (layout === 'split' ? buildSplitRows(parsedLines) : []), [layout, parsedLines]);

  function selectHunk() {
    if (artifact.revision === undefined) return;
    const hunk = hunks[selectedHunkIdx];
    if (!hunk) {
      pin.setPinError('対象にするハンクを選択してください。');
      return;
    }
    onTarget({
      baseRevision: artifact.revision,
      label: `${hunk.filePath} ${hunk.hunkHeader}`,
      selector: {
        kind: 'diff_hunk',
        filePath: hunk.filePath,
        hunkHeader: hunk.hunkHeader,
        expectedHunkHash: hunk.expectedHunkHash,
      },
      range: { startLine: hunk.startLine, endLine: hunk.endLine },
      selectedContentSnapshot: hunk.content.slice(0, 50_000),
    });
    pin.clearPinError();
  }

  async function selectDiffLines(targetMode: RegisteredUiMode) {
    if (!resource.ready || artifact.revision === undefined || !editorRef.current) return;
    const bounds = editorRef.current.getSelection();
    const selectedText = editorRef.current.getSelectedText(false);
    if (!bounds || selectedText === null) {
      pin.setPinError('ハンク内の対象行を選択してください。');
      return;
    }
    const containing = hunks.find((h) => bounds.startLine >= h.startLine && bounds.endLine <= h.endLine);
    if (!containing) {
      pin.setPinError('単一のハンク内の行範囲を選択してください。');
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
      onTarget({
        baseRevision: artifact.revision,
        label: `${containing.filePath} (${bounds.startLine}–${bounds.endLine} 行)`,
        selector: {
          kind: 'diff_line_range',
          filePath: containing.filePath,
          hunkHeader: containing.hunkHeader,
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

  const activePinKind = pin.activeMode?.selectorKind;

  const controlsTop =
    mode === 'pin' ? (
      <div className="workspace-toolbar">
        <PinModeToolbar
          ariaLabel="差分の対象選択"
          options={pin.modes}
          value={pin.activeModeId}
          onChange={pin.setModeId}
        />
        {activePinKind === 'diff_hunk' && (
          <ElementTargetControl
            actionLabel="ハンクを対象にする"
            actionDisabled={!hunks[selectedHunkIdx]}
            onConfirm={selectHunk}
          />
        )}
        {activePinKind === 'diff_line_range' && (
          <TextRangeTargetControl
            modes={pin.modes.filter((m) => m.selectorKind === 'diff_line_range')}
            disabled={!resource.ready}
            onSelectMode={(targetMode) => void selectDiffLines(targetMode)}
          />
        )}
      </div>
    ) : (
      <ResponsiveCommandBar
        primary={
          mode === 'view' ? (
            <>
              <AdaptiveSegments className="workspace-modes" role="group" aria-label="差分表示形式">
                <AdaptiveSegment type="button" aria-pressed={layout === 'unified'} onClick={() => setLayout('unified')}>
                  統合表示
                </AdaptiveSegment>
                <AdaptiveSegment type="button" aria-pressed={layout === 'split'} onClick={() => setLayout('split')}>
                  左右比較
                </AdaptiveSegment>
              </AdaptiveSegments>
              {viewHunkCount > 0 && (
                <div className="row-actions" role="group" aria-label="ハンク移動" style={{ gap: 4 }}>
                  <ShellButton mobileVariant="secondary" mobileSize="small"
                    type="button"
                    className="btn btn-secondary btn-xs"
                    onClick={() => {
                      mergeNavRef.current?.prev();
                      setViewHunkIdx((i) => (i <= 0 ? viewHunkCount - 1 : i - 1));
                    }}
                  >
                    前のハンク
                  </ShellButton>
                  <span className="muted-xs" aria-live="polite">
                    {Math.min(viewHunkIdx + 1, viewHunkCount)} / {viewHunkCount}
                  </span>
                  <ShellButton mobileVariant="secondary" mobileSize="small"
                    type="button"
                    className="btn btn-secondary btn-xs"
                    onClick={() => {
                      mergeNavRef.current?.next();
                      setViewHunkIdx((i) => (i + 1 >= viewHunkCount ? 0 : i + 1));
                    }}
                  >
                    次のハンク
                  </ShellButton>
                </div>
              )}
            </>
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

  const beforeAfter = useMemo(() => reconstructBeforeAfter(parsedLines), [parsedLines]);

  return (
    <UnifiedViewerZoomShell resetKey={`${artifact.id}:diff`} controlsTop={controlsTop}>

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

      {resource.data !== null && mode === 'edit' && (
        <div className="workspace-source" style={{ flex: 1, minHeight: 0 }}>
          <SourceEditor
            editorRef={editorRef}
            language="diff"
            value={value}
            readOnly={editingLocked || !resource.ready}
            onChange={(content) => {
              if (artifact.revision !== undefined) {
                onDraft(
                  artifact.revision,
                  content === text ? null : { key: 'source', label: '差分ソースの変更', operation: { op: 'replace_source', content } },
                  'source'
                );
              }
            }}
          />
        </div>
      )}

      {resource.data !== null && mode === 'pin' && activePinKind === 'diff_line_range' && (
        <div className="workspace-source" style={{ flex: 1, minHeight: 0 }}>
          <SourceEditor
            onSelectionChange={pin.selection.invalidate}
            editorRef={editorRef}
            language="diff"
            value={text}
            readOnly
            onChange={() => {}}
          />
        </div>
      )}

      {resource.data !== null && mode === 'pin' && activePinKind === 'diff_hunk' && (
        <div className="workspace-diff-hunk-list" role="listbox" aria-label="差分ハンク一覧">
          {hunks.length === 0 ? (
            <p className="muted-sm">選択可能なハンクが見つかりません。</p>
          ) : (
            hunks.map((hunk, idx) => (
              <ShellButton
                key={`${hunk.filePath}:${hunk.headerLine}`}
                type="button"
                role="option"
                aria-selected={selectedHunkIdx === idx}
                className={`workspace-diff-hunk-item${selectedHunkIdx === idx ? ' active' : ''}`}
                onClick={() => setSelectedHunkIdx(idx)}
              >
                <div className="workspace-diff-hunk-title">
                  <strong>{hunk.filePath}</strong> <code>{hunk.hunkHeader}</code>
                </div>
                <pre className="workspace-diff-hunk-preview">{hunk.content.slice(0, 600)}</pre>
              </ShellButton>
            ))
          )}
        </div>
      )}

      {resource.data !== null && mode === 'view' && (
        <div className={`workspace-diff-view ${layout === 'split' ? 'workspace-diff-split' : 'diff-patch-view'}`}>
          <CodeMirrorMergeDiffView
            original={beforeAfter.original}
            modified={beforeAfter.modified}
            layout={layout}
            navRef={mergeNavRef}
            onChunkInfo={setViewHunkCount}
          />
        </div>
      )}
    </UnifiedViewerZoomShell>
  );
}
