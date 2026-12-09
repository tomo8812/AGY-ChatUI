import { channelApiPath } from '../utils/channel';
import hljs from 'highlight.js';
import DOMPurify from 'dompurify';
import React, { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { splitMarkdownWithDeclarativeUi, type DeclarativeUiSegment } from '../../../shared/rich-declarative-parser';
import type { RichDocumentV1 } from '../../../shared/rich-schema';
import type { ArtifactRecord, MessageRecord } from '../types';
import {
  codeHighlightCache,
  fastTextHash,
  mermaidSvgCache,
  normalizeClientLinkReference,
  peekResolvedLink,
  resolveLinkCached,
  subscribeArtifactUpdates,
} from '../utils/viewerCache';
import { CheckIcon, CopyIcon, DownloadIcon } from './Icons';
import { MarkdownMermaidFullscreen, useMarkdownMermaidFullscreen } from './MarkdownMermaidFullscreen';
import { useMarkdownParagraphMotion } from './useMarkdownParagraphMotion';
import { UnifiedViewerZoomShell } from './UnifiedViewerZoomShell';
import { useHorizontalScrollRegion } from '../hooks/useHorizontalScrollRegion';
import './shared-ui/chart/rich-figures.css';
import './shared-ui/rich-pending.css';
import { copyTextToClipboard } from '../utils/clipboard';
import { deferStreamingTableTail } from '../utils/streamingMarkdown';
import { isValidHttpUrl, validateRichMermaidCode } from './shared-ui/RichExprEvaluator';
import { countHastSvgElements, countSanitizedSvgMarkupElements } from '../../../shared/rich-svg-accounting';
import { addSvgElements, type BlockRenderAccounting } from './shared-ui/runtime';

export interface RichSvgAccountingHook {
  accounting: BlockRenderAccounting;
  scopePath: string;
  deps: readonly string[];
  onExceeded?: () => void;
}

interface HastNode {
  type?: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

function slugifyHeading(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[\s\u3000]+/g, '-')
    .replace(/[^\p{L}\p{N}_-]+/gu, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

function extractHastText(node: HastNode): string {
  if (typeof node.value === 'string') return node.value;
  if (Array.isArray(node.children)) return node.children.map(extractHastText).join('');
  return '';
}

const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

function rehypeUniqueHeadingIds() {
  return (tree: HastNode) => {
    const usedIds = new Set<string>();
    const visit = (node: HastNode) => {
      if (node.type === 'element' && node.tagName && HEADING_TAGS.has(node.tagName)) {
        const props = (node.properties ??= {});
        const existingId = typeof props.id === 'string' && props.id.trim() ? props.id.trim() : null;
        const base = existingId ?? slugifyHeading(extractHastText(node));
        if (base) {
          let candidate = base;
          let suffix = 1;
          while (usedIds.has(candidate)) {
            candidate = `${base}-${suffix}`;
            suffix += 1;
          }
          usedIds.add(candidate);
          props.id = candidate;
        }
      }
      if (Array.isArray(node.children)) {
        for (const child of node.children) visit(child);
      }
    };
    visit(tree);
  };
}

const REMARK_PLUGINS = [remarkGfm, remarkMath];
const REHYPE_PLUGINS = [rehypeKatex, rehypeUniqueHeadingIds];

let mermaidRenderSeq = 0;
let mermaidRenderQueue: Promise<unknown> = Promise.resolve();
// Keep the chart entry lifecycle aligned with the CSS that draws it. If the
// user rotates or disables motion, expose the settled chart once; returning
// to the earlier mode must not replay the entry or hide an available footer.
const CHART_ENTRY_MEDIA = '(prefers-reduced-motion: no-preference) and (forced-colors: none) and (orientation: portrait)';

/** Strict rich rendering must not share a cached result with ordinary chat diagrams. */
function enqueueMermaid<T>(task: () => Promise<T>): Promise<T> {
  const result = mermaidRenderQueue.then(task, task);
  mermaidRenderQueue = result.catch(() => {});
  return result;
}

const markdownUrlTransform = (url: string): string => {
  const trimmed = url.trim();
  if (/^file:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return channelApiPath(defaultUrlTransform(url));
};

function getEffectiveTheme(): 'light' | 'dark' {
  if (typeof document === 'undefined') return 'light';
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

function subscribeTheme(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return () => observer.disconnect();
}

function extForLang(lang: string): string {
  const map: Record<string, string> = {
    typescript: 'ts',
    ts: 'ts',
    tsx: 'tsx',
    javascript: 'js',
    js: 'js',
    jsx: 'jsx',
    python: 'py',
    py: 'py',
    bash: 'sh',
    sh: 'sh',
    zsh: 'sh',
    json: 'json',
    yaml: 'yaml',
    yml: 'yml',
    html: 'html',
    css: 'css',
    sql: 'sql',
    rust: 'rs',
    go: 'go',
    markdown: 'md',
    md: 'md',
  };
  return map[lang.toLowerCase()] || 'txt';
}

function extractReactText(node: React.ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractReactText).join('');
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return extractReactText(node.props.children);
  }
  return '';
}

function useMarkdownCopy<T extends string>() {
  const [copied, setCopied] = useState<T | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const copyAttempt = useRef(0);
  const resetTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => {
    copyAttempt.current += 1;
    window.clearTimeout(resetTimer.current);
  }, []);
  const copy = useCallback(async (text: string, action: T) => {
    const attempt = ++copyAttempt.current;
    window.clearTimeout(resetTimer.current);
    setCopied(null);
    setCopyFailed(false);
    const ok = await copyTextToClipboard(text);
    if (attempt !== copyAttempt.current) return;
    if (!ok) {
      setCopyFailed(true);
      return;
    }
    setCopied(action);
    resetTimer.current = window.setTimeout(() => setCopied(null), 1600);
  }, []);
  return { copy, copied, copyFailed };
}

function MarkdownCopyFailure({ failed }: { failed: boolean }) {
  return failed ? <div role="alert" className="muted-xs">クリップボードにコピーできませんでした。ブラウザの許可を確認するか、画面の本文を選択してコピーしてください。</div> : null;
}

export const MermaidBlock: React.FC<{
  code: string;
  streaming?: boolean;
  zoomable?: boolean;
  awaitingFence?: boolean;
  copyable?: boolean;
  strictRich?: boolean;
  richSvgAccounting?: RichSvgAccountingHook;
  allowFullscreen?: boolean;
  answerCompleted?: boolean;
}> = React.memo(
  ({ code, streaming = false, zoomable = false, awaitingFence = false, copyable = true, strictRich = false, richSvgAccounting, allowFullscreen = false, answerCompleted = false }) => {
    const uid = useId().replace(/:/g, '_');
    const trimmed = code.trim();
    const theme = useSyncExternalStore(subscribeTheme, getEffectiveTheme);
    const cacheKey = `diagram-v3:${strictRich ? 'strict-rich' : 'normal'}:${theme}:${fastTextHash(trimmed)}`;
    const accountingScopePath = richSvgAccounting?.scopePath;
    const accountingInstance = richSvgAccounting?.accounting;
    const accountingRef = useRef(richSvgAccounting);
    accountingRef.current = richSvgAccounting;

    const subscribeAccounting = useCallback(
      (cb: () => void) =>
        strictRich && accountingInstance ? accountingInstance.subscribeInvalidation(cb) : () => {},
      [strictRich, accountingInstance]
    );
    const getAccountingVersion = useCallback(
      () => (strictRich && accountingInstance ? accountingInstance.getInvalidationVersion() : 0),
      [strictRich, accountingInstance]
    );
    const accountingVersion = useSyncExternalStore(subscribeAccounting, getAccountingVersion);

    // When strictRich is active, never bypass accounting via initial cache state.
    const [svgHtml, setSvgHtml] = useState<string | null>(() =>
      strictRich || awaitingFence ? null : (mermaidSvgCache.get(cacheKey) ?? null)
    );
    const renderedCacheKeyRef = useRef<string | null>(
      strictRich || awaitingFence ? null : (mermaidSvgCache.has(cacheKey) ? cacheKey : null)
    );
    const [showSource, setShowSource] = useState(false);
    const [renderError, setRenderError] = useState<string | null>(null);
    const { copied, copy, copyFailed } = useMarkdownCopy<'source'>();

    useEffect(() => {
      return () => {
        const hook = accountingRef.current;
        if (hook && accountingScopePath) {
          hook.accounting.removeScope(accountingScopePath);
        }
      };
    }, [accountingScopePath]);

    // Re-register SVG accounting if BlockRenderAccounting invalidated our scope on a state update
    // while the evaluated Mermaid code (and therefore cacheKey/svgHtml) remained identical.
    useLayoutEffect(() => {
      const hook = accountingRef.current;
      if (!strictRich || !svgHtml || renderedCacheKeyRef.current !== cacheKey) return;
      if (!hook) {
        renderedCacheKeyRef.current = null;
        setSvgHtml(null);
        setRenderError('描画会計コンテキストが不足しているため図を表示できません。');
        return;
      }
      if (hook.accounting.hasScope(hook.scopePath)) return;
      const elementCount = countSanitizedSvgMarkupElements(svgHtml);
      try {
        const cycle = hook.accounting.beginScope(hook.scopePath, hook.deps);
        addSvgElements(cycle, elementCount);
      } catch {
        hook.accounting.removeScope(hook.scopePath);
        renderedCacheKeyRef.current = null;
        setSvgHtml(null);
        setRenderError('SVG要素数の上限を超過したため図を表示できません。');
        hook.onExceeded?.();
      }
    }, [strictRich, accountingScopePath, cacheKey, svgHtml, accountingVersion]);

    useEffect(() => {
      if (awaitingFence) return;
      setRenderError(null);
      const commitSvgWithAccounting = (safeSvg: string): boolean => {
        const hook = accountingRef.current;
        if (!strictRich) {
          renderedCacheKeyRef.current = cacheKey;
          setSvgHtml(safeSvg);
          setRenderError(null);
          return true;
        }
        if (!hook) {
          renderedCacheKeyRef.current = null;
          setSvgHtml(null);
          setRenderError('描画会計コンテキストが不足しているため図を表示できません。');
          return false;
        }
        const elementCount = countSanitizedSvgMarkupElements(safeSvg);
        try {
          const cycle = hook.accounting.beginScope(hook.scopePath, hook.deps);
          addSvgElements(cycle, elementCount);
        } catch {
          hook.accounting.removeScope(hook.scopePath);
          renderedCacheKeyRef.current = null;
          setSvgHtml(null);
          setRenderError('SVG要素数の上限を超過したため図を表示できません。');
          hook.onExceeded?.();
          return false;
        }
        renderedCacheKeyRef.current = cacheKey;
        setSvgHtml(safeSvg);
        setRenderError(null);
        return true;
      };

      const cached = mermaidSvgCache.get(cacheKey);
      if (cached) {
        commitSvgWithAccounting(cached);
        return;
      }
      if (!trimmed) {
        const hook = accountingRef.current;
        if (hook) hook.accounting.removeScope(hook.scopePath);
        renderedCacheKeyRef.current = null;
        setSvgHtml(null);
        return;
      }

      let active = true;
      const delayMs = streaming ? 240 : 0;
      const timer = window.setTimeout(() => {
        const render = async () => {
          try {
            const result = await enqueueMermaid(async () => {
              if (strictRich) {
                const invalid = validateRichMermaidCode(trimmed);
                if (invalid) throw new Error(invalid);
              }
              const mermaid = (await import('mermaid')).default;
              if (!active) return null;
              // Mermaid measures the labels before the strict SVG sanitizer
              // removes its generated stylesheet. Use the same font metrics
              // as the app-owned strict SVG styles at that earlier stage.
              const fontFamily = getComputedStyle(document.documentElement).getPropertyValue('--font-sans').trim() || 'sans-serif';
              mermaid.initialize({
                startOnLoad: false,
                securityLevel: 'strict',
                theme: theme === 'dark' ? 'dark' : 'default',
                fontFamily,
                themeVariables: { fontFamily, fontSize: '16px' },
                htmlLabels: false,
                flowchart: { htmlLabels: false },
              });
              mermaidRenderSeq += 1;
              return mermaid.render(`mmd_${uid}_${mermaidRenderSeq}`, trimmed);
            });
            if (!active || !result) return;
            const safeSvg = DOMPurify.sanitize(result.svg, {
              USE_PROFILES: { svg: true, svgFilters: true },
              ...(strictRich ? {
                FORBID_TAGS: ['image', 'foreignObject', 'use', 'style', 'a', 'script', 'feImage'],
                FORBID_ATTR: ['style', 'href', 'xlink:href', 'src'],
              } : {}),
            });
            mermaidSvgCache.set(cacheKey, safeSvg);
            commitSvgWithAccounting(safeSvg);
          } catch (err) {
            if (!active) return;
            const hook = accountingRef.current;
            if (hook) hook.accounting.removeScope(hook.scopePath);
            if (!streaming) {
              renderedCacheKeyRef.current = null;
              setSvgHtml(null);
              setRenderError(err instanceof Error ? err.message : 'Mermaidの描画に失敗しました');
            }
          }
        };
        void render();
      }, delayMs);

      return () => {
        active = false;
        window.clearTimeout(timer);
      };
    }, [trimmed, cacheKey, theme, streaming, awaitingFence, uid, strictRich, accountingScopePath]);

    const handleCopy = useCallback(() => copy(code, 'source'), [code, copy]);

    const failed = Boolean(renderError && !streaming && !awaitingFence);
    const updatePending = Boolean(svgHtml && renderedCacheKeyRef.current !== cacheKey && !renderError);
    const diagram = svgHtml
      ? <div className="mermaid-svg-wrap" dangerouslySetInnerHTML={{ __html: svgHtml }} />
      : null;
    const sourceVisible = !awaitingFence && (failed || showSource);
    const diagramVisible = Boolean(diagram) && !sourceVisible;
    const fullscreen = useMarkdownMermaidFullscreen(
      allowFullscreen && zoomable && !strictRich, code,
      answerCompleted && diagramVisible && !failed && !awaitingFence && !streaming, updatePending,
    );
    const switchName = sourceVisible ? '図を表示' : 'ソース';
    const copyName = copied ? 'コピー済' : 'コピー';
    const toolbar = <div className="mermaid-toolbar-author">
      <span className="mermaid-toolbar-title">Mermaid<span className="mermaid-toolbar-title-suffix"> 図</span></span>
      {!awaitingFence && <div className="mermaid-author-tools">
        {!failed && diagram && <button type="button" className="mermaid-tool" aria-expanded={sourceVisible}
          aria-controls={uid + '-mermaid-source'} aria-label={switchName} title={switchName}
          onClick={() => setShowSource(value => !value)}>
          <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24">
            <path d={sourceVisible ? 'M5 6h5v5H5zm9 7h5v5h-5zm-4-4h3v6h1' : 'm9 6-6 6 6 6m6-12 6 6-6 6'} />
          </svg>
        </button>}
        {fullscreen.supported && <button type="button" className="mermaid-tool markdown-mermaid-fullscreen-open"
          aria-haspopup="dialog" aria-disabled={fullscreen.openingDisabled || undefined} aria-label="図を全画面表示" title="図を全画面表示" onClick={fullscreen.open}>
          <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24">
            <path d="M9 4H4v5m11-5h5v5m0 6v5h-5M4 15v5h5" />
          </svg>
        </button>}
        {copyable && !streaming && <button type="button" className="mermaid-tool" aria-label={copyName} title={copyName} onClick={handleCopy}>
          <span aria-hidden="true">{copied ? <CheckIcon size={16} /> : <CopyIcon size={16} />}</span>
        </button>}
      </div>}
    </div>;
    const notices = <>
      <MarkdownCopyFailure failed={copyFailed} />
      {failed && <div className="mermaid-warn" role="status">
        {renderError === 'SVG要素数の上限を超過したため図を表示できません。'
          ? renderError : '図を表示できません。ソースで内容を確認できます。'}
      </div>}
      <div id={uid + '-mermaid-source'} hidden={!sourceVisible}>
        {!awaitingFence && <pre className="code-pre"><code>{code}</code></pre>}
      </div>
      {!diagram && !sourceVisible && !renderError && (
        awaitingFence
          ? <span className="mermaid-status-text" role="status">図の内容を受信中</span>
          : <div className="mermaid-first-paint" role="status">
              <span className="mermaid-status-text">図を描画中</span>
              <span className="mermaid-first-paint-spinner" aria-hidden="true" />
            </div>
      )}
      {diagramVisible && updatePending && <span className="mermaid-status-text" role="status">図を更新中</span>}
    </>;
    return <div className={'rich-block mermaid-card' + (strictRich ? ' mermaid-card-strict' : '')}>
      {zoomable
        ? <UnifiedViewerZoomShell resetKey={uid} contentKey={renderedCacheKeyRef.current ?? ''}
          scrollClassName="mermaid-zoom-scroll" fitLabel="幅に合わせる" dragPanMode="direct"
          ownsMessageGestures mermaidToolbar={{ surfaceHidden: !diagramVisible }} toolbarLeft={toolbar} controlsTop={notices}>
          {fullscreen.host
            ? <div ref={fullscreen.inlineRef} style={{ blockSize: fullscreen.active?.inlineHeight }}>
                {createPortal(diagram, fullscreen.host)}
              </div>
            : diagram}
        </UnifiedViewerZoomShell>
        : <>
          <div className="mermaid-toolbar" role="group" aria-label="図の操作">{toolbar}</div>
          {notices}
          {diagram && <div hidden={!diagramVisible} aria-label="Mermaid の図" role="group">{diagram}</div>}
        </>}
      {fullscreen.active && <MarkdownMermaidFullscreen mode={fullscreen.active.mode} code={code} diagramRef={fullscreen.fullRef} onClose={fullscreen.close} />}
    </div>;
  }
);

export const CodeBlock: React.FC<{ language: string; code: string; streaming?: boolean; copyable?: boolean }> = React.memo(
  ({ language, code, streaming = false, copyable = true }) => {
    const { copied, copy, copyFailed } = useMarkdownCopy<'source'>();
    const [wrapped, setWrapped] = useState(false);
    const [collapsed, setCollapsed] = useState(false);

    const normalized = useMemo(() => code.replace(/\n$/, ''), [code]);
    const lineCount = useMemo(() => normalized.split('\n').length, [normalized]);

    const highlightedHtml = useMemo(() => {
      const langKey = (language || 'auto').toLowerCase();
      const cacheKey = `block:${langKey}:${fastTextHash(normalized)}`;
      const cached = codeHighlightCache.get(cacheKey);
      if (cached) return cached.html;

      try {
        if (language && hljs.getLanguage(language) && normalized.length < 100_000) {
          const res = hljs.highlight(normalized, { language });
          if (!streaming) {
            codeHighlightCache.set(cacheKey, { html: res.value, language });
          }
          return res.value;
        }
        if (!streaming && normalized.length < 25_000) {
          const res = hljs.highlightAuto(normalized);
          codeHighlightCache.set(cacheKey, { html: res.value, language: res.language ?? 'auto' });
          return res.value;
        }
      } catch {
        // fallback to plain code
      }
      return '';
    }, [language, normalized, streaming]);

    const codeScroll = useHorizontalScrollRegion<HTMLPreElement>('コードのスクロール領域');
    // Inline <code> doesn't fire ResizeObserver when its text changes width.
    useLayoutEffect(codeScroll.measure, [codeScroll.measure, wrapped, normalized, highlightedHtml]);

    const handleCopy = useCallback(() => copy(normalized, 'source'), [normalized, copy]);

    const handleDownload = useCallback(() => {
      const ext = extForLang(language);
      const blob = new Blob([normalized + '\n'], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `snippet.${ext}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, [language, normalized]);

    return (
      <div className="rich-block code-card">
        <div className="rich-block-head">
          <span className="lang-pill">
            {language || 'text'} ({lineCount}行)
          </span>
          <div className="row-actions code-card-actions">
            <button type="button" className="chip-btn" aria-pressed={wrapped} onClick={() => setWrapped((w) => !w)}>
              折り返し
            </button>
            {lineCount > 14 && (
              <button type="button" className="chip-btn" aria-expanded={!collapsed} onClick={() => setCollapsed((c) => !c)}>
                {collapsed ? '展開' : '畳む'}
              </button>
            )}
            <button type="button" className="chip-btn" onClick={handleDownload} title="ファイルとして保存" aria-label="コードをファイルとして保存">
              <DownloadIcon size={13} />
            </button>
            {copyable && !streaming && <button type="button" className="chip-btn" onClick={handleCopy}>
              {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
              <span>{copied ? 'コピー済' : 'コピー'}</span>
            </button>}
          </div>
        </div>
        <MarkdownCopyFailure failed={copyFailed} />
        {!collapsed && (
          <pre {...codeScroll.scrollProps} className={`code-pre hljs ${wrapped ? 'wrapped' : ''}`}>
            {highlightedHtml ? <code dangerouslySetInnerHTML={{ __html: highlightedHtml }} /> : <code>{normalized}</code>}
          </pre>
        )}
      </div>
    );
  }
);

function tableCellText(cell: Element, format: 'md' | 'csv'): string {
  const read = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
    if (!(node instanceof Element)) return '';
    if (node.matches('.katex, .katex-display')) {
      const source = node.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
      if (source != null) {
        if (format === 'csv') return source;
        const delimiter = node.matches('.katex-display') ? '$$' : '$';
        return delimiter + source + delimiter;
      }
    }
    if (node.matches('br')) return ' ';
    return Array.from(node.childNodes, read).join('');
  };
  return read(cell).replace(/\s+/g, ' ').trim();
}

const CopyableTable: React.FC<{ children: React.ReactNode }> = React.memo(({ children }) => {
  const tableRef = useRef<HTMLTableElement>(null);
  const tableScroll = useHorizontalScrollRegion<HTMLDivElement>('表のスクロール領域');
  const { copied: copiedMode, copy, copyFailed } = useMarkdownCopy<'md' | 'csv'>();

  const extractRows = (format: 'md' | 'csv'): string[][] => {
    const table = tableRef.current;
    if (!table) return [];
    const rows: string[][] = [];
    for (const tr of Array.from(table.querySelectorAll('tr'))) {
      const cells = Array.from(tr.cells, (cell) => tableCellText(cell, format));
      if (cells.length > 0) rows.push(cells);
    }
    return rows;
  };

  const handleCopyMarkdown = async () => {
    const rows = extractRows('md');
    if (rows.length === 0) return;
    const header = `| ${rows[0].map((c) => c.replace(/\|/g, '\\|')).join(' | ')} |`;
    const sep = `| ${rows[0].map(() => '---').join(' | ')} |`;
    const body = rows.slice(1).map((r) => `| ${r.map((c) => c.replace(/\|/g, '\\|')).join(' | ')} |`);
    await copy([header, sep, ...body].join('\n'), 'md');
  };

  const handleCopyCsv = async () => {
    const rows = extractRows('csv');
    if (rows.length === 0) return;
    const csv = rows
      .map((r) =>
        r
          .map((cell) => (/[",\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell))
          .join(',')
      )
      .join('\n');
    await copy(csv, 'csv');
  };

  return (
    <div className="rich-block table-card">
      <div className="rich-block-head">
        <span className="lang-pill">テーブル</span>
        <div className="row-actions">
          <button type="button" className="chip-btn" onClick={handleCopyMarkdown}>
            {copiedMode === 'md' ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
            <span>{copiedMode === 'md' ? 'MDコピー済' : 'Markdown'}</span>
          </button>
          <button type="button" className="chip-btn" onClick={handleCopyCsv}>
            {copiedMode === 'csv' ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
            <span>{copiedMode === 'csv' ? 'CSVコピー済' : 'CSV'}</span>
          </button>
        </div>
      </div>
      <MarkdownCopyFailure failed={copyFailed} />
      <div {...tableScroll.scrollProps} className="md-table-scroll" data-message-scroll-axes="x">
        <table ref={tableRef}>{children}</table>
      </div>
    </div>
  );
});

const CopyableBlockquote: React.FC<{ children: React.ReactNode }> = React.memo(({ children }) => {
  const quoteRef = useRef<HTMLQuoteElement>(null);
  const { copied, copy, copyFailed } = useMarkdownCopy<'quote'>();

  const handleCopy = async () => {
    const txt = quoteRef.current?.innerText?.trim() ?? '';
    if (txt) await copy(txt, 'quote');
  };

  return (
    <div className="quote-wrap">
      <blockquote ref={quoteRef}>{children}</blockquote>
      <button type="button" className="quote-copy-btn" onClick={handleCopy} title={copied ? '引用文をコピー済' : '引用文をコピー'}>
        {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
      </button>
      <MarkdownCopyFailure failed={copyFailed} />
    </div>
  );
});

const DIRECT_URL_RE = /^https?:|^data:|^blob:|^\/(?:beta\/)?api\/files\//i;

export interface MarkdownArtifactContext {
  artifactId: string;
  scopeKind?: 'chat' | 'project';
  relPath: string;
  revision: number;
  dependencyManifestHash?: string | null;
  pinnedRevision?: boolean;
}

export function resolveMarkdownRelativePath(baseRelPath: string, rawRef: string): string | null {
  const trimmed = rawRef.trim();
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return null;
  }
  const stripped = trimmed.split('#')[0].split('?')[0].trim();
  let clean: string;
  try {
    clean = decodeURIComponent(stripped);
  } catch {
    return null;
  }
  if (!clean || /[\\\0]/.test(clean) || clean.startsWith('/')) return null;

  const baseNorm = baseRelPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const lastSlash = baseNorm.lastIndexOf('/');
  const baseSegments = lastSlash >= 0 ? baseNorm.slice(0, lastSlash).split('/').filter(Boolean) : [];
  const rawSegments = clean.split('/');
  const out = [...baseSegments];
  for (const seg of rawSegments) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (out.length === 0) return null;
      out.pop();
    } else {
      out.push(seg);
    }
  }
  return out.length > 0 ? out.join('/') : null;
}

const WorkspaceImage: React.FC<{
  chatId?: string;
  src: string;
  alt?: string;
  messageStatus?: MessageRecord['status'];
  markdownSource?: string;
  artifactContext?: MarkdownArtifactContext;
  onOpenArtifact?: (artifact: ArtifactRecord) => void;
}> = React.memo(({ chatId, src, alt, messageStatus, artifactContext, onOpenArtifact }) => {
  const isDirect = DIRECT_URL_RE.test(src);

  const resolvedArtifactRel = useMemo(() => {
    if (isDirect || !artifactContext || !src) return null;
    return resolveMarkdownRelativePath(artifactContext.relPath, src);
  }, [isDirect, artifactContext?.relPath, src]);

  const pinnedDepUrl = useMemo(() => {
    if (!artifactContext || !resolvedArtifactRel) return null;
    const qs = new URLSearchParams({ path: resolvedArtifactRel });
    if (artifactContext.dependencyManifestHash) {
      qs.set('d', artifactContext.dependencyManifestHash.slice(0, 8));
    }
    return channelApiPath(`/api/files/${encodeURIComponent(artifactContext.artifactId)}/revisions/${artifactContext.revision}/dep?${qs.toString()}`);
  }, [artifactContext?.artifactId, artifactContext?.revision, artifactContext?.dependencyManifestHash, resolvedArtifactRel]);

  const [depFailedUrl, setDepFailedUrl] = useState<string | null>(null);
  const depFailed = Boolean(pinnedDepUrl && depFailedUrl === pinnedDepUrl);

  // For live artifact draft previews where a newly referenced image is not yet in saved revision deps,
  // fall back to resolving the parent-relative path (never the chat root!) only when not pinnedRevision.
  const useLiveLinkLookup =
    !isDirect &&
    Boolean(chatId) &&
    Boolean(src) &&
    (!artifactContext || (!artifactContext.pinnedRevision && depFailed && Boolean(resolvedArtifactRel)));
  const effectiveLookupSrc = artifactContext ? (resolvedArtifactRel ?? '') : src;

  const [resolved, setResolved] = useState<{ url: string; artifact: ArtifactRecord } | null>(() => {
    if (!useLiveLinkLookup || !chatId || !effectiveLookupSrc) return null;
    const hit = peekResolvedLink(chatId, effectiveLookupSrc);
    return hit ? { url: hit.previewUrl, artifact: hit.artifact } : null;
  });
  const [failed, setFailed] = useState(false);
  const [retryToken, setRetryToken] = useState(0);
  const prevStatusRef = useRef<MessageRecord['status'] | undefined>(messageStatus);

  useEffect(() => {
    if (!useLiveLinkLookup || !chatId || !effectiveLookupSrc) {
      setResolved(null);
      setFailed(false);
      return;
    }
    const hit = peekResolvedLink(chatId, effectiveLookupSrc);
    if (hit) {
      setResolved((cur) =>
        cur && cur.url === hit.previewUrl && cur.artifact.updatedAt === hit.artifact.updatedAt
          ? cur
          : { url: hit.previewUrl, artifact: hit.artifact }
      );
      setFailed(false);
    } else {
      setResolved(null);
      setFailed(false);
      setRetryToken(0);
    }
  }, [useLiveLinkLookup, chatId, effectiveLookupSrc]);

  useEffect(() => {
    const prev = prevStatusRef.current;
    prevStatusRef.current = messageStatus;
    if (prev !== 'completed' && messageStatus === 'completed' && !resolved && useLiveLinkLookup && chatId && effectiveLookupSrc) {
      setFailed(false);
      setRetryToken((t) => t + 1);
    }
  }, [messageStatus, resolved, useLiveLinkLookup, chatId, effectiveLookupSrc]);

  useEffect(() => {
    if (!useLiveLinkLookup || !chatId || !effectiveLookupSrc || resolved) return;
    let active = true;
    let retryTimer: number | undefined;

    const attemptResolve = (allowRetry: boolean, forceRefresh = false) => {
      resolveLinkCached(chatId, effectiveLookupSrc, { forceRefresh })
        .then((res) => {
          if (!active) return;
          setFailed(false);
          setResolved({ url: res.previewUrl, artifact: res.artifact });
        })
        .catch(() => {
          if (!active) return;
          if (allowRetry) {
            retryTimer = window.setTimeout(() => {
              if (active) attemptResolve(false, true);
            }, 500);
          } else {
            setFailed(true);
          }
        });
    };

    attemptResolve(true, retryToken > 0);

    return () => {
      active = false;
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
    };
  }, [useLiveLinkLookup, chatId, effectiveLookupSrc, retryToken, resolved]);

  const resolvedRef = useRef(resolved);
  resolvedRef.current = resolved;

  // Keep inline image URL up-to-date for normal chat messages (never for revision-pinned artifact views!)
  useEffect(() => {
    if (isDirect || artifactContext || !chatId || !src) return;
    const normalizedSrc = normalizeClientLinkReference(src);
    return subscribeArtifactUpdates((updated) => {
      if (updated.chatId !== chatId) return;
      const curResolved = resolvedRef.current;
      const matchesCurrent =
        (curResolved && curResolved.artifact.id === updated.id) ||
        (normalizedSrc && (updated.relPath === normalizedSrc || updated.id === normalizedSrc));
      if (matchesCurrent) {
        const refreshed = peekResolvedLink(chatId, updated.relPath);
        const nextUrl =
          refreshed?.previewUrl ??
          (updated.sha256
            ? channelApiPath(`/api/files/${updated.id}/content?v=${updated.sha256.slice(0, 12)}`)
            : channelApiPath(`/api/files/${updated.id}/content`));
        setFailed(false);
        setResolved({ url: nextUrl, artifact: updated });
      }
    });
  }, [chatId, src, isDirect, artifactContext]);

  if (isDirect) {
    return <img src={channelApiPath(src)} alt={alt ?? ''} className="md-inline-img" loading="lazy" decoding="async" />;
  }
  if (!src) {
    return <span className="muted-xs">[画像リンク解決不可: {alt || '空のパス'}]</span>;
  }
  if (artifactContext) {
    if (!pinnedDepUrl) {
      return <span className="muted-xs">[画像リンク解決不可: {alt || src}]</span>;
    }
    if (!depFailed) {
      return (
        <img
          src={pinnedDepUrl}
          alt={alt ?? ''}
          className="md-inline-img"
          loading="lazy"
          decoding="async"
          onError={() => setDepFailedUrl(pinnedDepUrl)}
        />
      );
    }
    if (artifactContext.pinnedRevision || !chatId) {
      return <span className="muted-xs">[画像リンク解決不可: {alt || src}]</span>;
    }
  }
  if (failed) {
    return <span className="muted-xs">[画像リンク解決不可: {alt || src}]</span>;
  }
  if (!resolved) {
    return <span className="muted-xs">画像読込中...</span>;
  }
  return (
    <img
      src={resolved.url}
      alt={alt ?? resolved.artifact.filename}
      className={onOpenArtifact ? 'md-inline-img clickable' : 'md-inline-img'}
      loading="lazy"
      decoding="async"
      role={onOpenArtifact ? 'button' : undefined}
      tabIndex={onOpenArtifact ? 0 : undefined}
      aria-label={onOpenArtifact ? `画像をプレビュー: ${alt || resolved.artifact.filename}` : undefined}
      onClick={onOpenArtifact ? (event) => {
        event.preventDefault();
        event.stopPropagation();
        onOpenArtifact(resolved.artifact);
      } : undefined}
      onKeyDown={onOpenArtifact ? (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        event.stopPropagation();
        onOpenArtifact(resolved.artifact);
      } : undefined}
    />
  );
});

export interface InteractiveUiContext {
  renderDocument: (document: RichDocumentV1, chartRevisions?: readonly RichDocumentV1[], onCommitted?: () => void) => React.ReactNode;
  renderProgressiveChart?: (document: RichDocumentV1, preview: boolean) => React.ReactNode;
}

type PendingMemo = NonNullable<NonNullable<Extract<DeclarativeUiSegment, { kind: 'ui_pending' }>['cardPreview']>['memo']>;

function PendingRichCard({ title, receiving = false, memo }: { title: string; receiving?: boolean; memo?: PendingMemo }) {
  return (
    <div className="rich-pending-card" role="status" data-rich-pending="true"
      data-rich-card-stage={receiving ? 'receiving' : 'loading-renderer'}
      data-rich-memo-embedded={memo?.embedded}
      data-rich-memo-preview={memo ? (memo.count === undefined ? 'field' : 'count') : undefined}>
      <div className="rich-pending-card-frame">
        <div className="rich-card-header"><strong>{title}</strong></div>
        {memo && <div className="rich-pending-memo" aria-hidden="true">
          <div className="field">
            {memo.label}
            <div className="rich-pending-memo-paper">{memo.placeholder}</div>
          </div>
          {memo.count !== undefined && <div className="rich-pending-memo-count">{memo.count}</div>}
        </div>}
        <span className="chat-stream-announcement">表示を準備中…</span>
      </div>
    </div>
  );
}

function PendingRichChart({ title, receiving, statefulScope, live }: { title: string; receiving: boolean; statefulScope: boolean; live: boolean }) {
  return (
    <div className="rich-pending-chart" role="status" data-rich-pending="true"
      data-rich-chart-stateful={statefulScope || undefined} data-rich-chart-live={live || undefined}
      data-rich-chart-stage={receiving ? 'receiving' : 'loading-renderer'}>
      <div className="rich-pending-chart-plot">
        <div className="rich-pending-chart-title">{title}</div>
        <div aria-hidden="true" className="rich-pending-chart-frame" />
      </div>
    </div>
  );
}

type TitledUiSegment = Extract<DeclarativeUiSegment, { kind: 'ui_pending' | 'ui' }>;

function TitledRichSlot({ segment, title, preview, streaming, streamedInView, renderDocument }: {
  segment: TitledUiSegment;
  title: string;
  preview: 'card' | 'chart';
  streaming: boolean;
  streamedInView: boolean;
  renderDocument: InteractiveUiContext['renderDocument'];
}) {
  const committedKey = segment.kind === 'ui' ? segment.key : null;
  const [paintedKey, setPaintedKey] = useState<string | null>(null);
  const [entrance, setEntrance] = useState<{ key: string; start: number; end: number } | null>(null);
  const [flowKey, setFlowKey] = useState<string | null>(null);
  const ready = committedKey !== null && paintedKey === committedKey;
  const activeEntrance = ready && entrance?.key === committedKey ? entrance : null;
  const sawLiveChart = useRef(preview === 'chart' && streamedInView);
  useLayoutEffect(() => {
    if (preview === 'chart' && streaming && !ready) sawLiveChart.current = true;
  }, [preview, streaming, ready]);
  const markCommitted = useCallback(() => {
    if (committedKey !== null) setPaintedKey(committedKey);
  }, [committedKey]);

  const stagedRenderer = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (preview !== 'chart' || committedKey === null || ready) return;
    const staged = stagedRenderer.current;
    if (!staged) return;
    // The inline renderer and its chart are separate lazy boundaries. The
    // outer mount does not mean the first chart has painted its caption.
    const showChartOrFallback = () => {
      const firstChart = staged.querySelector('[data-rich-node-type="chart"]');
      const caption = firstChart?.querySelector('figure.rich-chart > figcaption');
      const failed = staged.querySelector(
        ':scope > [data-rich-fallback], :scope > [role="note"], :scope > .rich-inline-block > .error-box[role="alert"]',
      );
      if (caption?.textContent === title || failed) {
        observer.disconnect();
        const inline = staged.querySelector<HTMLElement>(':scope > .rich-inline-block');
        const reserve = staged.previousElementSibling;
        if (!failed && sawLiveChart.current && inline && reserve?.matches('.rich-pending-chart') &&
            inline.querySelector('[data-chart-restore="true"] [data-chart-phone-frame="true"]') &&
            window.matchMedia(CHART_ENTRY_MEDIA).matches) {
          setEntrance({ key: committedKey, start: reserve.getBoundingClientRect().height,
            end: inline.getBoundingClientRect().height });
          setFlowKey(committedKey);
        }
        sawLiveChart.current = false;
        markCommitted();
      }
    };
    const observer = new MutationObserver(showChartOrFallback);
    observer.observe(staged, { childList: true, subtree: true });
    showChartOrFallback();
    return () => observer.disconnect();
  }, [preview, committedKey, ready, title, markCommitted]);

  // This cleans up visual-only selectors so newly added marks never replay
  // the entrance. It doesn't extend streaming or gate the model response.
  useLayoutEffect(() => {
    if (!activeEntrance) return;
    const media = window.matchMedia(CHART_ENTRY_MEDIA);
    const clear = () => setEntrance(value => value?.key === committedKey ? null : value);
    if (!media.matches) {
      clear();
      return;
    }
    const interrupted = () => {
      // WebKit can retain backwards fill on SVG/control descendants after
      // the media rule stops matching. Cancel only this slot's entry effects.
      if (typeof CSSAnimation !== 'undefined') {
        for (const effect of stagedRenderer.current?.getAnimations?.({ subtree: true }) ?? []) {
          if (effect instanceof CSSAnimation && /^rich-chart-(flow|hit|layer|control|surface)-enter$/.test(effect.animationName)) {
            effect.cancel();
          }
        }
      }
      clear();
    };
    const deadline = window.setTimeout(clear, 1455);
    media.addEventListener('change', interrupted);
    return () => {
      window.clearTimeout(deadline);
      media.removeEventListener('change', interrupted);
    };
  }, [activeEntrance, committedKey]);

  // Keep a single real title in the committed tree across the parser and
  // lazy-renderer boundary. A Suspense fallback can be delayed by a render
  // that starts mounting it; the old title must not disappear meanwhile.
  return <>
    {!ready && (preview === 'chart'
      ? <PendingRichChart title={title} receiving={segment.kind === 'ui_pending'}
        live={streaming || sawLiveChart.current} statefulScope={segment.chartPreview?.statefulScope ?? false} />
      : <PendingRichCard title={title} receiving={segment.kind === 'ui_pending'} memo={segment.cardPreview?.memo} />)}
    {segment.kind === 'ui' && (
      <div key={segment.key} ref={stagedRenderer} className="rich-titled-renderer-slot" data-rich-staging={!ready ? '' : undefined}
        data-rich-titled-card={preview === 'card' || undefined}
        data-rich-memo-embedded={segment.cardPreview?.memo?.embedded}
        data-rich-memo-slot={segment.cardPreview?.memo ? (segment.cardPreview.memo.count === undefined ? 'field' : 'count') : undefined}
        data-rich-chart-flow={ready && flowKey === committedKey ? '' : undefined}
        data-rich-chart-entering={activeEntrance ? '' : undefined}
        style={activeEntrance ? {
          '--chart-enter-from': `${activeEntrance.start}px`, '--chart-enter-to': `${activeEntrance.end}px`,
        } as React.CSSProperties : undefined}
        onFocusCapture={activeEntrance ? () => setEntrance(null) : undefined}
        onClickCapture={activeEntrance ? event => {
          // Touch may activate a button without focusing it. End the first
          // paint before the new keyed bar can inherit its entry delay.
          if (event.target instanceof Element && event.target.closest('button.rich-widget-action')) setEntrance(null);
        } : undefined}
        inert={!ready} aria-hidden={!ready || undefined}>
        {renderDocument(segment.document, segment.chartRevisions, preview === 'card' ? markCommitted : undefined)}
      </div>
    )}
  </>;
}

/** Keep one caption across a streaming shell and the real lazy plot.
 * Prefix widgets are visual only. Root close, not any delay/animation,
 * makes the completely validated local controls usable. */
function ProgressiveChartSlot({ segment, streamedInView, render }: {
  segment: TitledUiSegment; streamedInView: boolean;
  render: NonNullable<InteractiveUiContext['renderProgressiveChart']>;
}) {
  const metadata = segment.progressiveChart!;
  const preview = segment.kind === 'ui_pending';
  const doc = preview ? metadata.document : segment.document;
  const liveMount = useRef(preview || streamedInView).current;
  const [painted, setPainted] = useState(!liveMount);
  const flow = useRef<HTMLDivElement>(null);
  const staged = useRef<HTMLDivElement>(null);
  const reserve = useRef<HTMLDivElement>(null);
  const previousHeight = useRef<number | undefined>(undefined);
  const growth = useRef<Animation | undefined>(undefined);
  useLayoutEffect(() => {
    const shell = staged.current;
    if (!doc || !shell || painted) return;
    const commitIfPaintable = () => {
      if (shell.querySelector('figure.rich-chart > figcaption') ||
          (!preview && shell.querySelector('[data-rich-fallback], [role="alert"], [role="note"]'))) {
        observer.disconnect();
        previousHeight.current = reserve.current?.getBoundingClientRect().height;
        setPainted(true);
      }
    };
    const observer = new MutationObserver(commitIfPaintable);
    observer.observe(shell, { childList: true, subtree: true });
    commitIfPaintable();
    return () => observer.disconnect();
  }, [doc, preview, painted]);
  useLayoutEffect(() => {
    const shell = flow.current;
    if (!shell || !painted) return;
    const rendered = staged.current?.querySelector<HTMLElement>(':scope > .rich-inline-block');
    if (!rendered) return;
    const media = window.matchMedia('(prefers-reduced-motion: no-preference) and (forced-colors: none)');
    const stop = () => {
      growth.current?.cancel();
      growth.current = undefined;
      delete shell.dataset.progressiveChartGrowing;
    };
    const advance = () => {
      const end = rendered.getBoundingClientRect().height;
      const previous = previousHeight.current;
      previousHeight.current = end;
      if (!liveMount || previous === undefined || Math.abs(end - previous) < 1) return;
      const start = growth.current ? shell.getBoundingClientRect().height : previous;
      stop();
      // This affects only the flow box's visual size. A close/stop must not
      // maintain a clip over activated controls, and reduced motion paints
      // the final size without waiting even if the preference flips mid-entry.
      if (!preview || !media.matches || Math.abs(end - start) < 1 || !shell.animate) return;
      shell.dataset.progressiveChartGrowing = '';
      const animation = shell.animate({ height: [`${start}px`, `${end}px`] },
        { duration: 205, easing: 'cubic-bezier(.22,.4,.38,1)', fill: 'both' });
      growth.current = animation;
      animation.onfinish = () => { if (growth.current === animation) stop(); };
    };
    if (!preview) {
      stop();
      return;
    }
    advance();
    // Natural size can change without an ACP chunk: a lazy renderer, line
    // wrap, font or viewport update. Observe the inner flow, not the clip.
    let frame: number | undefined;
    const observer = new ResizeObserver(() => {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        advance();
      });
    });
    observer.observe(rendered);
    const onMedia = () => { if (!media.matches) stop(); };
    media.addEventListener('change', onMedia);
    return () => {
      observer.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
      media.removeEventListener('change', onMedia);
    };
  }, [doc, painted, preview, liveMount]);
  useLayoutEffect(() => () => growth.current?.cancel(), []);
  // Retain one flow box while the reserve and the width-matched renderer
  // exchange paint. Their margins must not participate in that exchange.
  return <div ref={flow} className="rich-progressive-chart-slot"
      data-rich-staging={!painted ? '' : undefined} data-progressive-chart-live={liveMount || undefined}
      data-progressive-chart-preview={preview || undefined}>
    {!painted && <div ref={reserve} className="rich-progressive-chart-reserve">
      <PendingRichChart title={metadata.title} receiving={preview} statefulScope live={liveMount} />
    </div>}
    {doc && <div ref={staged} className="rich-progressive-chart-renderer"
      data-progressive-chart-measuring={!painted ? '' : undefined}
      inert={preview || !painted} aria-hidden={preview || !painted || undefined}>
      {render(doc, preview)}
    </div>}
  </div>;
}

interface MarkdownRenderContextValue {
  strictRich?: boolean;
  allowMermaidFullscreen?: boolean;
  chatId?: string;
  messageStatus?: MessageRecord['status'];
  markdownSource?: string;
  streamParagraphSegment?: number;
  artifactContext?: MarkdownArtifactContext;
  richSvgAccounting?: RichSvgAccountingHook;
  onOpenArtifact?: (artifact: ArtifactRecord) => void;
  onWorkspaceHref: (href: string) => void;
}

const MarkdownRenderContext = React.createContext<MarkdownRenderContextValue>({
  onWorkspaceHref: () => {},
});

const MarkdownPre: React.FC<{ children?: React.ReactNode; node?: { position?: {
  start: { offset?: number }; end: { offset?: number };
}} }> = React.memo(({ children, node }) => {
  const { chatId, messageStatus, markdownSource, strictRich, richSvgAccounting, allowMermaidFullscreen } = useContext(MarkdownRenderContext);
  const preId = useId();
  const first = Array.isArray(children) ? children[0] : children;
  if (React.isValidElement<{ className?: string; children?: React.ReactNode }>(first)) {
    const className = first.props.className ?? '';
    const langMatch = /language-([^\s]+)/.exec(className);
    const lang = langMatch ? langMatch[1] : '';
    const rawCode = extractReactText(first.props.children);
    const isStreaming = messageStatus === 'streaming';
    // A closed fence can render before the turn ends; export actions still
    // follow the actual answer lifecycle, independently of fence completeness.
    const canCopy = !isStreaming && messageStatus !== 'queued';
    if (lang.toLowerCase() === 'mermaid') {
      const scopedAccounting = richSvgAccounting
        ? { ...richSvgAccounting, scopePath: `${richSvgAccounting.scopePath}:mmd:${preId}` }
        : undefined;
      const { start, end } = node?.position ?? {};
      const fragment=typeof start?.offset==='number'&&typeof end?.offset==='number'
        ? markdownSource?.slice(start.offset,end.offset) : undefined;
      const lines=fragment?.split(/\r?\n/);
      const fence=lines?.[0]?.trimStart().match(/^(`{3,}|~{3,})/);
      const trailing=lines?.at(-1)?.replace(/^[\s>]+/, '').trimEnd() ?? '';
      const closed=Boolean(fence&&lines!.length>1&&trailing.length>=fence[1].length&&
        Array.from(trailing).every(ch=>ch===fence[1][0]));
      const awaitingFence=isStreaming&&Boolean(fence)&&!closed;
      return <MermaidBlock key={allowMermaidFullscreen ? chatId : undefined}
        code={rawCode} streaming={awaitingFence} awaitingFence={awaitingFence} copyable={canCopy}
        zoomable={!strictRich} strictRich={strictRich} richSvgAccounting={scopedAccounting}
        allowFullscreen={allowMermaidFullscreen} answerCompleted={messageStatus === 'completed'} />;
    }
    return <CodeBlock language={lang} code={rawCode} streaming={isStreaming} copyable={canCopy} />;
  }
  return <pre className="code-pre">{children}</pre>;
});

const MarkdownCode: React.FC<React.HTMLAttributes<HTMLElement>> = React.memo(
  ({ className, children, ...props }) => (
    <code className={`inline-code ${className ?? ''}`} {...props}>
      {children}
    </code>
  )
);

const FileLinkButton: React.FC<{
  reference: string;
  onOpen: (reference: string) => void;
  children: React.ReactNode;
}> = ({ reference, onOpen, children }) => (
  <button
    type="button"
    className="md-link workspace-file-link"
    onClick={() => onOpen(reference)}
    title={reference ? `ファイルをプレビュー: ${reference}` : '空のリンク'}
  >
    {children}
  </button>
);

const MarkdownLink: React.FC<{ href?: string; children?: React.ReactNode }> = React.memo(({ href, children }) => {
  const { onWorkspaceHref, strictRich } = useContext(MarkdownRenderContext);
  const rawHref = (href ?? '').trim();
  if (strictRich && !isValidHttpUrl(rawHref)) return <span>{children}</span>;
  if (rawHref.startsWith('#')) {
    const rawTarget = rawHref.slice(1);
    let decodedTarget = rawTarget;
    try {
      decodedTarget = decodeURIComponent(rawTarget);
    } catch {
      // keep raw
    }
    const normalizedTarget = slugifyHeading(decodedTarget);
    return (
      <a
        href={rawHref}
        className="md-link md-anchor-link"
        onClick={(e) => {
          e.preventDefault();
          const container = e.currentTarget.closest('.md-body');
          const candidates = container
            ? Array.from(container.querySelectorAll<HTMLElement>('[id]'))
            : [];
          const hit =
            candidates.find(
              (el) =>
                el.id === decodedTarget ||
                el.id === rawTarget ||
                (normalizedTarget && el.id === normalizedTarget)
            );
          if (hit) {
            hit.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }
        }}
      >
        {children}
      </a>
    );
  }
  const isExternal = /^https?:\/\/|^mailto:/i.test(rawHref);
  if (isExternal) {
    return (
      <a href={rawHref} target="_blank" rel="noopener noreferrer" className="md-link external">
        {children}
      </a>
    );
  }
  return (
    <FileLinkButton reference={rawHref} onOpen={onWorkspaceHref}>
      {children}
    </FileLinkButton>
  );
});

const MarkdownImage: React.FC<{ src?: string; alt?: string }> = React.memo(({ src, alt }) => {
  const { chatId, messageStatus, artifactContext, onOpenArtifact, strictRich } = useContext(MarkdownRenderContext);
  // Rich documents load authorized media only through the explicit media_asset node.
  if (strictRich) return <span className="muted-xs">{alt || '画像'}</span>;
  return (
    <WorkspaceImage
      chatId={chatId}
      src={src ?? ''}
      alt={alt}
      messageStatus={messageStatus}
      artifactContext={artifactContext}
      onOpenArtifact={onOpenArtifact}
    />
  );
});

const MarkdownParagraph: NonNullable<Components['p']> = ({ node, ...props }) => {
  const { streamParagraphSegment } = useContext(MarkdownRenderContext);
  const offset = node?.position?.start.offset;
  return <p {...props} data-stream-paragraph-origin={streamParagraphSegment !== undefined && offset !== undefined
    ? `${streamParagraphSegment}:${offset}` : undefined} />;
};

// Hoisted module-level component map so React never unmounts nested viewers (images, code, mermaid) across parent re-renders
const MARKDOWN_COMPONENTS: Components = {
  p: MarkdownParagraph,
  pre: MarkdownPre,
  code: MarkdownCode as Components['code'],
  table: CopyableTable as Components['table'],
  blockquote: CopyableBlockquote as Components['blockquote'],
  a: MarkdownLink as Components['a'],
  img: MarkdownImage as Components['img'],
};

export interface MarkdownContentProps {
  streamedInView?: boolean;
  animateLiveParagraphs?: boolean;
  strictRich?: boolean;
  allowMermaidFullscreen?: boolean;
  content: string;
  chatId?: string;
  messageStatus?: MessageRecord['status'];
  markdownSource?: string;
  artifactContext?: MarkdownArtifactContext;
  richSvgAccounting?: RichSvgAccountingHook;
  interactiveUi?: InteractiveUiContext;
  onOpenArtifact?: (artifact: ArtifactRecord) => void;
  onResolveError?: (message: string) => void;
}

export type FileLinkProps = Pick<MarkdownContentProps, 'chatId' | 'artifactContext' | 'onOpenArtifact' | 'onResolveError'>;

function useOpenFileReference({ chatId, artifactContext, onOpenArtifact, onResolveError }: FileLinkProps) {
  const onResolveErrorRef = useRef(onResolveError);
  onResolveErrorRef.current = onResolveError;

  return useCallback(async (reference: string) => {
    const trimmed = reference.trim();
    if (!trimmed) {
      onResolveErrorRef.current?.('参照されたファイルパスが空のため開けませんでした。');
      return;
    }
    if (!chatId || !onOpenArtifact) return;
    let effectiveRef = trimmed;
    if (artifactContext && !trimmed.startsWith('/') && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
      const rel = resolveMarkdownRelativePath(artifactContext.relPath, trimmed);
      if (!rel) {
        onResolveErrorRef.current?.(
          `参照されたファイル "${reference}" はワークスペース外のパスのため開けませんでした。`
        );
        return;
      }
      effectiveRef = rel;
    }
    try {
      const cached = peekResolvedLink(chatId, effectiveRef);
      const resolved = cached && !cached.artifact.relPath.startsWith('/')
        ? cached
        : await resolveLinkCached(chatId, effectiveRef, { forceRefresh: Boolean(cached) });
      onOpenArtifact(resolved.artifact);
    } catch {
      onResolveErrorRef.current?.(
        `参照されたファイル "${reference}" を開けませんでした（存在しないかアクセス権限がありません）。`
      );
    }
  }, [chatId, artifactContext?.relPath, onOpenArtifact]);
}

export const FileReferenceLink: React.FC<FileLinkProps & { reference: string }> = ({ reference, ...props }) => {
  const onOpen = useOpenFileReference(props);
  return <FileLinkButton reference={reference} onOpen={onOpen}>{reference}</FileLinkButton>;
};

function createStrictRichMathSvgRehypePlugin(hook?: RichSvgAccountingHook) {
  return function rehypeStrictRichMathSvg() {
    return (tree: HastNode) => {
      const svgCount = countHastSvgElements(tree);
      const mathScopePath = hook ? `${hook.scopePath}:math` : undefined;
      if (svgCount <= 0) {
        if (hook && mathScopePath) {
          hook.accounting.removeScope(mathScopePath);
        }
        return;
      }
      if (!hook || !mathScopePath) {
        throw new Error('描画会計コンテキストが不足しているため数式SVGを表示できません。');
      }
      try {
        const cycle = hook.accounting.beginScope(mathScopePath, hook.deps);
        addSvgElements(cycle, svgCount);
      } catch (err) {
        hook.accounting.removeScope(mathScopePath);
        hook.onExceeded?.();
        throw err;
      }
    };
  };
}

export const MarkdownContent: React.FC<MarkdownContentProps> = React.memo(
  ({ content, chatId, messageStatus, streamedInView = false, artifactContext, richSvgAccounting, interactiveUi, onOpenArtifact, onResolveError, strictRich = false, allowMermaidFullscreen, animateLiveParagraphs = false }) => {
    const handleWorkspaceHref = useOpenFileReference({ chatId, artifactContext, onOpenArtifact, onResolveError });
    const accountingInstance = richSvgAccounting?.accounting;
    const mathScopePath = strictRich && richSvgAccounting ? `${richSvgAccounting.scopePath}:math` : undefined;

    const subscribeAccounting = useCallback(
      (cb: () => void) =>
        strictRich && accountingInstance ? accountingInstance.subscribeInvalidation(cb) : () => {},
      [strictRich, accountingInstance]
    );
    const getAccountingVersion = useCallback(
      () => (strictRich && accountingInstance ? accountingInstance.getInvalidationVersion() : 0),
      [strictRich, accountingInstance]
    );
    const accountingVersion = useSyncExternalStore(subscribeAccounting, getAccountingVersion, getAccountingVersion);

    useEffect(() => {
      if (!mathScopePath || !accountingInstance) return;
      return () => {
        accountingInstance.removeScope(mathScopePath);
      };
    }, [accountingInstance, mathScopePath]);

    const rehypePlugins = useMemo(
      () =>
        strictRich
          ? [rehypeKatex, createStrictRichMathSvgRehypePlugin(richSvgAccounting), rehypeUniqueHeadingIds]
          : REHYPE_PLUGINS,
      [strictRich, richSvgAccounting, accountingVersion]
    );

    const isStreaming = messageStatus === 'streaming';
    const body = useRef<HTMLDivElement>(null);
    const canAnimateParagraphs = animateLiveParagraphs && !strictRich;
    useMarkdownParagraphMotion(body, content, canAnimateParagraphs, isStreaming, chatId);
    const segments = useMemo(
      () =>
        !strictRich && interactiveUi
          ? splitMarkdownWithDeclarativeUi(content, { isStreaming })
          : null,
      [content, strictRich, interactiveUi, isStreaming]
    );

    const contextValue = useMemo<MarkdownRenderContextValue>(
      () => ({
        chatId,
        messageStatus,
        artifactContext,
        richSvgAccounting,
        onOpenArtifact,
        onWorkspaceHref: handleWorkspaceHref,
        strictRich,
        allowMermaidFullscreen,
      }),
      [chatId, messageStatus, artifactContext, richSvgAccounting, onOpenArtifact, handleWorkspaceHref, strictRich, allowMermaidFullscreen]
    );

    const urlTransform = strictRich
      ? (url: string, key: string) => (key === 'href' && isValidHttpUrl(url) ? url : '')
      : markdownUrlTransform;

    // Keep the same first Markdown subtree when the first declarative
    // block arrives; a visible diagram's focus and zoom must not reset.
    const renderSegments = segments ?? [{ kind: 'markdown' as const, text: content }];

    return (
      <div className="md-body" ref={body}>
        <MarkdownRenderContext.Provider value={contextValue}>
          {renderSegments.map((seg, idx) => {
            if (seg.kind === 'markdown') {
              return (
                <MarkdownRenderContext.Provider key={`md_${idx}`} value={{...contextValue, markdownSource: seg.text,
                  streamParagraphSegment: canAnimateParagraphs ? idx : undefined}}>
                  <ReactMarkdown
                    skipHtml={strictRich}
                    urlTransform={urlTransform}
                    remarkPlugins={REMARK_PLUGINS}
                    rehypePlugins={rehypePlugins}
                    components={MARKDOWN_COMPONENTS}
                  >
                    {isStreaming && idx === renderSegments.length - 1 ? deferStreamingTableTail(seg.text) : seg.text}
                  </ReactMarkdown>
                </MarkdownRenderContext.Provider>
              );
            }
            if ((seg.kind === 'ui' || seg.kind === 'ui_pending') && seg.progressiveChart &&
                interactiveUi!.renderProgressiveChart) {
              return <ProgressiveChartSlot key={`progressive-chart-${idx}`} segment={seg}
                streamedInView={streamedInView || isStreaming} render={interactiveUi!.renderProgressiveChart} />;
            }
            if ((seg.kind === 'ui' || seg.kind === 'ui_pending') && seg.cardPreview) {
              return <TitledRichSlot key={`titled-rich-${idx}`} segment={seg} preview="card" title={seg.cardPreview.title}
                streaming={isStreaming} streamedInView={streamedInView || isStreaming} renderDocument={interactiveUi!.renderDocument} />;
            }
            if ((seg.kind === 'ui' || seg.kind === 'ui_pending') && seg.chartPreview) {
              return <TitledRichSlot key={`titled-chart-${idx}`} segment={seg} preview="chart"
                streaming={isStreaming} title={seg.chartPreview.title} streamedInView={streamedInView || isStreaming} renderDocument={interactiveUi!.renderDocument} />;
            }
            if (seg.kind === 'ui_pending') {
              // Do not show source, expose unfinished actions, or draw a
              // status card before we know what is being generated. Keep an
              // inert tail marker so the text caret isn't drawn under it.
              return <span key={seg.key} hidden aria-hidden="true" data-rich-pending="true" />;
            }
            if (seg.kind === 'ui_invalid') {
              return (
                <div key={seg.key} className="rich-inline-fallback" role="note" data-rich-fallback="parse">
                  <span className="rich-inline-fallback-label">
                    このインタラクティブUIは表示できませんでした。
                  </span>
                </div>
              );
            }
            return (
              <React.Fragment key={seg.key}>
                {interactiveUi!.renderDocument(seg.document, seg.chartRevisions)}
              </React.Fragment>
            );
          })}
        </MarkdownRenderContext.Provider>
      </div>
    );
  }
);

