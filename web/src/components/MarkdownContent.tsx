import hljs from 'highlight.js';
import DOMPurify from 'dompurify';
import React, { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import type { RichBlockRecord } from '../../../shared/rich-schema';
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

/** Strict rich rendering must not share a cached result with ordinary chat diagrams. */
function enqueueMermaid<T>(task: () => Promise<T>): Promise<T> {
  const result = mermaidRenderQueue.then(task, task);
  mermaidRenderQueue = result.catch(() => {});
  return result;
}

const AGY_RICH_INLINE_RE =
  /(\[[^\]]*\]\()agy-rich:\/\/([A-Za-z0-9_-]+)(\))|(<)agy-rich:\/\/([A-Za-z0-9_-]+)(>)|\bagy-rich:\/\/([A-Za-z0-9_-]+)/g;

/**
 * Walks Markdown text outside fenced code blocks (backtick/tilde), indented code blocks
 * (4+ spaces or leading tab after blank line / start of text), and inline code spans
 * (arbitrary matching N-backtick delimiters), invoking `transform` only on non-code slices.
 */
function mapMarkdownOutsideCode(markdown: string, transform: (plain: string) => string): string {
  const lines = markdown.split(/(\r?\n)/);
  const out: string[] = [];
  let inFence: { ch: string; len: number } | null = null;
  let prevWasBlank = true;
  let inIndentedCode = false;

  // First pass: classify lines into code-block lines vs normal lines, then run inline-code scanner on normal runs
  let plainBuf = '';
  const flushPlain = () => {
    if (!plainBuf) return;
    out.push(mapOutsideInlineCodeSpans(plainBuf, transform));
    plainBuf = '';
  };

  for (let idx = 0; idx < lines.length; idx += 2) {
    const line = lines[idx];
    const eol = lines[idx + 1] ?? '';
    const isBlank = /^[ \t]*$/.test(line);

    if (inFence) {
      out.push(line, eol);
      const closeRe = new RegExp(`^[ ]{0,3}${inFence.ch}{${inFence.len},}[ \\t]*$`);
      if (closeRe.test(line)) {
        inFence = null;
        prevWasBlank = false;
      }
      continue;
    }

    const fenceOpen = /^[ ]{0,3}(`{3,}|~{3,})([^\n]*)$/.exec(line);
    if (fenceOpen && !(fenceOpen[1][0] === '`' && fenceOpen[2].includes('`'))) {
      flushPlain();
      inIndentedCode = false;
      inFence = { ch: fenceOpen[1][0], len: fenceOpen[1].length };
      out.push(line, eol);
      prevWasBlank = false;
      continue;
    }

    const isIndented = /^(?: {4}|\t)/.test(line);
    if (inIndentedCode) {
      if (isIndented || isBlank) {
        out.push(line, eol);
        prevWasBlank = isBlank;
        continue;
      }
      inIndentedCode = false;
    } else if (prevWasBlank && isIndented && !isBlank) {
      flushPlain();
      inIndentedCode = true;
      out.push(line, eol);
      prevWasBlank = false;
      continue;
    }

    plainBuf += line + eol;
    prevWasBlank = isBlank;
  }
  flushPlain();
  return out.join('');
}

function mapOutsideInlineCodeSpans(text: string, transform: (plain: string) => string): string {
  let result = '';
  let plainStart = 0;
  let i = 0;
  while (i < text.length) {
    if (text[i] === '`') {
      let tickLen = 0;
      while (i + tickLen < text.length && text[i + tickLen] === '`') tickLen += 1;
      let j = i + tickLen;
      let closed = -1;
      while (j < text.length) {
        if (text[j] === '`') {
          let closeLen = 0;
          while (j + closeLen < text.length && text[j + closeLen] === '`') closeLen += 1;
          if (closeLen === tickLen) {
            closed = j + closeLen;
            break;
          }
          j += closeLen;
        } else {
          j += 1;
        }
      }
      if (closed !== -1) {
        if (i > plainStart) result += transform(text.slice(plainStart, i));
        result += text.slice(i, closed);
        i = closed;
        plainStart = i;
        continue;
      }
      i += tickLen;
    } else {
      i += 1;
    }
  }
  if (plainStart < text.length) {
    result += transform(text.slice(plainStart));
  }
  return result;
}

export function extractAgyRichBlockIds(markdown: string): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  if (!markdown || !markdown.includes('agy-rich://')) return ids;
  mapMarkdownOutsideCode(markdown, (plain) => {
    const re = new RegExp(AGY_RICH_INLINE_RE.source, 'g');
    let match: RegExpExecArray | null;
    while ((match = re.exec(plain)) !== null) {
      const id = match[2] || match[5] || match[7];
      if (id && !seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    }
    return plain;
  });
  return ids;
}

function preprocessRichMarkdown(markdown: string): string {
  if (!markdown || !markdown.includes('agy-rich://')) return markdown;
  const counts = new Map<string, number>();
  const nextHref = (id: string) => {
    const occ = counts.get(id) ?? 0;
    counts.set(id, occ + 1);
    return `agy-rich://${id}#occ=${occ}`;
  };
  return mapMarkdownOutsideCode(markdown, (plain) =>
    plain.replace(
      new RegExp(AGY_RICH_INLINE_RE.source, 'g'),
      (full, linkPrefix, linkId, linkSuffix, _angleL, angleId, _angleR, bareId) => {
        if (linkId) return `${linkPrefix}${nextHref(linkId)}${linkSuffix}`;
        if (angleId) return `[${angleId}](${nextHref(angleId)})`;
        if (bareId) return `[${bareId}](${nextHref(bareId)})`;
        return full;
      }
    )
  );
}

const markdownUrlTransform = (url: string): string => {
  const trimmed = url.trim();
  if (/^(?:file|agy-rich):\/\//i.test(trimmed)) {
    return trimmed;
  }
  return defaultUrlTransform(url);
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

export const MermaidBlock: React.FC<{
  code: string;
  streaming?: boolean;
  strictRich?: boolean;
  richSvgAccounting?: RichSvgAccountingHook;
}> = React.memo(
  ({ code, streaming = false, strictRich = false, richSvgAccounting }) => {
    const uid = useId().replace(/:/g, '_');
    const trimmed = code.trim();
    const theme = useSyncExternalStore(subscribeTheme, getEffectiveTheme);
    const cacheKey = `${strictRich ? 'strict-rich' : 'normal'}:${theme}:${fastTextHash(trimmed)}`;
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
      strictRich ? null : (mermaidSvgCache.get(cacheKey) ?? null)
    );
    const renderedCacheKeyRef = useRef<string | null>(
      strictRich ? null : (mermaidSvgCache.has(cacheKey) ? cacheKey : null)
    );
    const [showSource, setShowSource] = useState(false);
    const [renderError, setRenderError] = useState<string | null>(null);
    const [copied, setCopied] = useState(false);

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
              mermaid.initialize({
                startOnLoad: false,
                securityLevel: 'strict',
                theme: theme === 'dark' ? 'dark' : 'default',
                ...(strictRich ? { htmlLabels: false, flowchart: { htmlLabels: false } } : {}),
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
    }, [trimmed, cacheKey, theme, streaming, uid, strictRich, accountingScopePath]);

    const handleCopy = useCallback(async () => {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }, [code]);

    return (
      <div className="rich-block mermaid-card">
        <div className="rich-block-head">
          <span className="lang-pill">Mermaid 図</span>
          <div className="row-actions">
            <button type="button" className="chip-btn" onClick={() => setShowSource((v) => !v)}>
              {showSource ? '図を表示' : 'ソース'}
            </button>
            <button type="button" className="chip-btn" onClick={handleCopy}>
              {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
              <span>{copied ? 'コピー済' : 'コピー'}</span>
            </button>
          </div>
        </div>
        {showSource || (renderError && !streaming) ? (
          <div>
            {renderError && !streaming && <div className="muted-xs mermaid-warn">図の構文エラー: {renderError}</div>}
            <pre className="code-pre">
              <code>{code}</code>
            </pre>
          </div>
        ) : svgHtml ? (
          <div className="mermaid-svg-wrap" dangerouslySetInnerHTML={{ __html: svgHtml }} />
        ) : (
          <div className="mermaid-loading muted-sm">図を描画中...</div>
        )}
      </div>
    );
  }
);

export const CodeBlock: React.FC<{ language: string; code: string; streaming?: boolean; copyable?: boolean }> = React.memo(
  ({ language, code, streaming = false, copyable = true }) => {
    const [copied, setCopied] = useState(false);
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

    const handleCopy = useCallback(async () => {
      await navigator.clipboard.writeText(normalized);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }, [normalized]);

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
          <div className="row-actions">
            <button type="button" className="chip-btn" onClick={() => setWrapped((w) => !w)}>
              {wrapped ? '折返し解除' : '折返し'}
            </button>
            {lineCount > 14 && (
              <button type="button" className="chip-btn" onClick={() => setCollapsed((c) => !c)}>
                {collapsed ? '展開' : '畳む'}
              </button>
            )}
            <button type="button" className="chip-btn" onClick={handleDownload} title="ファイルとして保存">
              <DownloadIcon size={13} />
            </button>
            {copyable && <button type="button" className="chip-btn" onClick={handleCopy}>
              {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
              <span>{copied ? 'コピー済' : 'コピー'}</span>
            </button>}
          </div>
        </div>
        {!collapsed && (
          <pre className={`code-pre hljs ${wrapped ? 'wrapped' : ''}`}>
            {highlightedHtml ? <code dangerouslySetInnerHTML={{ __html: highlightedHtml }} /> : <code>{normalized}</code>}
          </pre>
        )}
      </div>
    );
  }
);

const CopyableTable: React.FC<{ children: React.ReactNode }> = React.memo(({ children }) => {
  const tableRef = useRef<HTMLTableElement>(null);
  const [copiedMode, setCopiedMode] = useState<'md' | 'csv' | null>(null);

  const extractRows = (): string[][] => {
    const table = tableRef.current;
    if (!table) return [];
    const rows: string[][] = [];
    for (const tr of Array.from(table.querySelectorAll('tr'))) {
      const cells = Array.from(tr.querySelectorAll('th, td')).map((c) =>
        (c.textContent ?? '').replace(/\s+/g, ' ').trim()
      );
      if (cells.length > 0) rows.push(cells);
    }
    return rows;
  };

  const handleCopyMarkdown = async () => {
    const rows = extractRows();
    if (rows.length === 0) return;
    const header = `| ${rows[0].map((c) => c.replace(/\|/g, '\\|')).join(' | ')} |`;
    const sep = `| ${rows[0].map(() => '---').join(' | ')} |`;
    const body = rows.slice(1).map((r) => `| ${r.map((c) => c.replace(/\|/g, '\\|')).join(' | ')} |`);
    await navigator.clipboard.writeText([header, sep, ...body].join('\n'));
    setCopiedMode('md');
    setTimeout(() => setCopiedMode(null), 1600);
  };

  const handleCopyCsv = async () => {
    const rows = extractRows();
    if (rows.length === 0) return;
    const csv = rows
      .map((r) =>
        r
          .map((cell) => (/[",\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell))
          .join(',')
      )
      .join('\n');
    await navigator.clipboard.writeText(csv);
    setCopiedMode('csv');
    setTimeout(() => setCopiedMode(null), 1600);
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
      <div className="md-table-scroll">
        <table ref={tableRef}>{children}</table>
      </div>
    </div>
  );
});

const CopyableBlockquote: React.FC<{ children: React.ReactNode }> = React.memo(({ children }) => {
  const quoteRef = useRef<HTMLQuoteElement>(null);
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    const txt = quoteRef.current?.innerText?.trim() ?? '';
    if (!txt) return;
    await navigator.clipboard.writeText(txt);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="quote-wrap">
      <blockquote ref={quoteRef}>{children}</blockquote>
      <button type="button" className="quote-copy-btn" onClick={handleCopy} title="引用文をコピー">
        {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
      </button>
    </div>
  );
});

const DIRECT_URL_RE = /^https?:|^data:|^blob:|^\/api\/files\//i;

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
    return `/api/files/${encodeURIComponent(artifactContext.artifactId)}/revisions/${artifactContext.revision}/dep?${qs.toString()}`;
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
            ? `/api/files/${updated.id}/content?v=${updated.sha256.slice(0, 12)}`
            : `/api/files/${updated.id}/content`);
        setFailed(false);
        setResolved({ url: nextUrl, artifact: updated });
      }
    });
  }, [chatId, src, isDirect, artifactContext]);

  if (isDirect) {
    return <img src={src} alt={alt ?? ''} className="md-inline-img" loading="lazy" decoding="async" />;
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
      className="md-inline-img clickable"
      loading="lazy"
      decoding="async"
      onClick={() => onOpenArtifact?.(resolved.artifact)}
    />
  );
});

export interface RichMarkdownContext {
  userId: string;
  chatId: string;
  messageId: string;
  richBlocks: ReadonlyMap<string, RichBlockRecord>;
  renderRichBlock: (block: RichBlockRecord, variant: 'inline' | 'past_reference') => React.ReactNode;
}

interface MarkdownRenderContextValue {
  strictRich?: boolean;
  chatId?: string;
  messageStatus?: MessageRecord['status'];
  artifactContext?: MarkdownArtifactContext;
  richSvgAccounting?: RichSvgAccountingHook;
  richContext?: RichMarkdownContext;
  onOpenArtifact?: (artifact: ArtifactRecord) => void;
  onWorkspaceHref: (href: string) => void;
}

const MarkdownRenderContext = React.createContext<MarkdownRenderContextValue>({
  onWorkspaceHref: () => {},
});

const MarkdownPre: React.FC<{ children?: React.ReactNode }> = React.memo(({ children }) => {
  const { messageStatus, strictRich, richSvgAccounting } = useContext(MarkdownRenderContext);
  const preId = useId();
  const first = Array.isArray(children) ? children[0] : children;
  if (React.isValidElement<{ className?: string; children?: React.ReactNode }>(first)) {
    const className = first.props.className ?? '';
    const langMatch = /language-([^\s]+)/.exec(className);
    const lang = langMatch ? langMatch[1] : '';
    const rawCode = extractReactText(first.props.children);
    const isStreaming = messageStatus === 'streaming';
    if (lang.toLowerCase() === 'mermaid') {
      const scopedAccounting = richSvgAccounting
        ? { ...richSvgAccounting, scopePath: `${richSvgAccounting.scopePath}:mmd:${preId}` }
        : undefined;
      return <MermaidBlock code={rawCode} streaming={isStreaming} strictRich={strictRich} richSvgAccounting={scopedAccounting} />;
    }
    return <CodeBlock language={lang} code={rawCode} streaming={isStreaming} />;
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
  const { onWorkspaceHref, strictRich, richContext } = useContext(MarkdownRenderContext);
  const rawHref = (href ?? '').trim();
  if (/^agy-rich:\/\//i.test(rawHref)) {
    if (strictRich || !richContext) {
      return <span className="rich-block-unauth-notice">参照ブロックを表示できません。</span>;
    }
    const stripped = rawHref.replace(/^agy-rich:\/\//i, '');
    const [blockId, hashPart] = stripped.split('#');
    const occMatch = /^occ=(\d+)$/.exec(hashPart ?? '');
    const occ = occMatch ? Number(occMatch[1]) : 0;
    const block = richContext.richBlocks.get(blockId);
    if (!block || block.userId !== richContext.userId || block.chatId !== richContext.chatId) {
      return (
        <span className="rich-block-unauth-notice" data-rich-ref-rejected={blockId}>
          このチャットでは表示できない参照です。
        </span>
      );
    }
    if (occ > 0) {
      return (
        <button
          type="button"
          className="rich-block-ref-chip"
          data-rich-ref-chip={block.id}
          onClick={() => {
            const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(block.id) : block.id;
            document.querySelector(`[data-rich-block-id="${escaped}"]`)?.scrollIntoView({
              behavior: 'smooth',
              block: 'center',
            });
          }}
        >
          {typeof block.document?.title === 'string' && block.document.title.trim()
            ? block.document.title
            : block.title || '参照ブロック'}
        </button>
      );
    }
    const isPastRef =
      block.bindingState === 'confirmed_by_tool_call' && block.confirmedMessageId !== richContext.messageId;
    return <>{richContext.renderRichBlock(block, isPastRef ? 'past_reference' : 'inline')}</>;
  }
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
            ) ??
            document.getElementById(decodedTarget) ??
            (normalizedTarget ? document.getElementById(normalizedTarget) : null);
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

// Hoisted module-level component map so React never unmounts nested viewers (images, code, mermaid) across parent re-renders
const MARKDOWN_COMPONENTS: Components = {
  pre: MarkdownPre,
  code: MarkdownCode as Components['code'],
  table: CopyableTable as Components['table'],
  blockquote: CopyableBlockquote as Components['blockquote'],
  a: MarkdownLink as Components['a'],
  img: MarkdownImage as Components['img'],
};

export interface MarkdownContentProps {
  strictRich?: boolean;
  content: string;
  chatId?: string;
  messageStatus?: MessageRecord['status'];
  artifactContext?: MarkdownArtifactContext;
  richSvgAccounting?: RichSvgAccountingHook;
  richContext?: RichMarkdownContext;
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
  ({ content, chatId, messageStatus, artifactContext, richSvgAccounting, richContext, onOpenArtifact, onResolveError, strictRich = false }) => {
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

    const renderedContent = useMemo(
      () => (strictRich ? content : preprocessRichMarkdown(content)),
      [content, strictRich]
    );

    const contextValue = useMemo<MarkdownRenderContextValue>(
      () => ({
        chatId,
        messageStatus,
        artifactContext,
        richSvgAccounting,
        richContext: strictRich ? undefined : richContext,
        onOpenArtifact,
        onWorkspaceHref: handleWorkspaceHref,
        strictRich,
      }),
      [chatId, messageStatus, artifactContext, richSvgAccounting, richContext, onOpenArtifact, handleWorkspaceHref, strictRich]
    );

    return (
      <div className="md-body">
        <MarkdownRenderContext.Provider value={contextValue}>
          <ReactMarkdown
            skipHtml={strictRich}
            urlTransform={strictRich ? (url, key) => key === 'href' && isValidHttpUrl(url) ? url : '' : markdownUrlTransform}
            remarkPlugins={REMARK_PLUGINS}
            rehypePlugins={rehypePlugins}
            components={MARKDOWN_COMPONENTS}
          >
            {renderedContent}
          </ReactMarkdown>
        </MarkdownRenderContext.Provider>
      </div>
    );
  }
);

