import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronIcon, CloseIcon, SearchIcon } from './Icons';
import { CHAT_TAIL_THRESHOLD_PX } from '../utils/transcriptScroll';
import '../styles/transcript-find.css';

const maximumMatches = 500;
const excluded = 'button,input,textarea,select,[contenteditable],svg,canvas,pre,code,[hidden],[aria-hidden="true"],[inert],[role="status"],[role="alert"],[data-rich-fallback],.rich-inline-block,.rich-inline-pending,[data-rich-pending]';
const block = 'p,li,h1,h2,h3,h4,h5,h6,td,th,blockquote,br';
const highlightName = 'chat-find-result';
const currentName = 'chat-find-current';

type Hit = { key: string; range: Range; body: HTMLElement };
type Selection = { query: string; key?: string; index: number };
type Highlights = {
  registry: Map<string, unknown>;
  create: new (...ranges: Range[]) => unknown;
};
function getHighlights(): Highlights | null {
  const scope = globalThis as typeof globalThis & { Highlight?: Highlights['create'] };
  const registry = (globalThis.CSS as typeof CSS & { highlights?: Highlights['registry'] })?.highlights;
  return registry && scope.Highlight ? { registry, create: scope.Highlight } : null;
}

function isVisibleText(text: Text, root: HTMLElement, known: Map<Element, boolean>) {
  for (let node = text.parentElement; node; node = node.parentElement) {
    const resolved = known.get(node);
    if (resolved !== undefined) return resolved;
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility !== 'visible' || style.opacity === '0') {
      known.set(node, false);
      return false;
    }
    if (node === root) break;
  }
  if (text.parentElement) known.set(text.parentElement, true);
  return true;
}

function findBodyRanges(body: HTMLElement, rx: RegExp): Hit[] {
  const hits: Hit[] = [];
  const key = body.closest<HTMLElement>('[data-transcript-message]')?.dataset.transcriptMessage;
  if (!key || body.closest('[hidden],[aria-hidden="true"],[inert]')) return hits;
  let occurrence = 0;
  let parts: { source: Text; start: number; end: number }[] = [];
  let value = '';
  let previousBlock: Element | null = null;
  const paint = () => {
    for (const match of value.matchAll(rx)) {
      if (hits.length >= maximumMatches) break;
      const start = match.index;
      const end = start + match[0].length;
      const first = parts.find(p => p.end > start);
      const last = parts.find(p => p.end >= end);
      if (!first || !last) continue;
      const range = document.createRange();
      range.setStart(first.source, start - first.start);
      range.setEnd(last.source, end - last.start);
      hits.push({ key: `${key}:${occurrence++}`, range, body });
    }
    parts = [];
    value = '';
  };
  const visible = new Map<Element, boolean>();
  const advance = (node: Node, descend: boolean): Node | null => {
    if (descend && node.firstChild) return node.firstChild;
    for (let cursor: Node | null = node; cursor && cursor !== body; cursor = cursor.parentNode) {
      if (cursor.nextSibling) return cursor.nextSibling;
    }
    return null;
  };
  const boundary = () => {
    paint();
    previousBlock = null;
  };
  for (let node: Node | null = body.firstChild; node && hits.length < maximumMatches;) {
    if (node instanceof Element && (node.matches(excluded) || node.matches('br'))) {
      // Skip the full subtree and terminate the group. Otherwise two allowed
      // fragments on either side could create a match whose Range also
      // highlights the intervening excluded text or control.
      boundary();
      node = advance(node, false);
      continue;
    }
    const text = node;
    node = advance(node, true);
    if (!(text instanceof Text) || !text.data) continue;
    if (!isVisibleText(text, body, visible)) {
      boundary();
      continue;
    }
    const group = text.parentElement?.closest(block) ?? body;
    if (group !== previousBlock) paint();
    previousBlock = group;
    parts.push({ source: text, start: value.length, end: value.length + text.length });
    value += text.data;
  }
  paint();
  return hits;
}

type TranscriptFindAnchor = { el: HTMLElement; top: number; atTail: boolean };

export function captureTranscriptFindAnchor(el: HTMLElement | null): TranscriptFindAnchor | null {
  if (!el) return null;
  return {
    el,
    top: el.scrollTop,
    // A locally anchored question can reserve space that looks like the
    // geometric tail. Restore that reading point, not the future answer end.
    atTail: !el.matches('[data-desktop-turn-reading],[data-phone-turn-reading],[data-turn-reading-spacer]') &&
      el.scrollHeight - el.clientHeight - el.scrollTop <= CHAT_TAIL_THRESHOLD_PX,
  };
}

export function TranscriptFind({ scroller, initialAnchor, onClose }: {
  scroller: () => HTMLElement | null;
  initialAnchor: TranscriptFindAnchor | null;
  onClose: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState('');
  const [query, setQuery] = useState('');
  const [result, setResult] = useState({ index: 0, count: 0 });
  const selection = useRef<Selection>({ query: '', index: 0 });
  const hitsRef = useRef<Hit[]>([]);
  const previousScroll = useRef<TranscriptFindAnchor | null>(null);
  const composing = useRef(false);
  const fallbackBody = useRef<HTMLElement | null>(null);
  const highlights = useMemo(getHighlights, []);

  function paint(hits: Hit[], index: number, navigate: boolean) {
    const hit = hits[index];
    setResult(prev => prev.index === index && prev.count === hits.length ? prev : { index, count: hits.length });
    if (highlights) {
      highlights.registry.delete(highlightName);
      highlights.registry.delete(currentName);
      if (hits.length) highlights.registry.set(highlightName, new highlights.create(...hits.map(h => h.range)));
      if (hit) highlights.registry.set(currentName, new highlights.create(hit.range));
    } else if (fallbackBody.current !== hit?.body) {
      fallbackBody.current?.removeAttribute('data-transcript-find-fallback');
      fallbackBody.current = hit?.body ?? null;
      hit?.body.setAttribute('data-transcript-find-fallback', '');
    }
    if (!hit || !navigate) return;
    const el = scroller();
    if (!el || !el.contains(hit.body)) return;
    const rect = hit.range.getBoundingClientRect();
    const outer = el.getBoundingClientRect();
    if (rect.top < outer.top + el.clientHeight * .15 || rect.bottom > outer.top + el.clientHeight * .8) {
      el.scrollTop += rect.top - outer.top - el.clientHeight * .35;
    }
  }

  const restore = () => {
    const anchor = previousScroll.current;
    if (anchor && scroller() === anchor.el) {
      anchor.el.scrollTop = anchor.atTail ? anchor.el.scrollHeight : anchor.top;
    }
  };

  useLayoutEffect(() => {
    const el = scroller();
    previousScroll.current = initialAnchor?.el === el ? initialAnchor : captureTranscriptFindAnchor(el);
    input.current?.focus({ preventScroll: true });
    return () => {
      highlights?.registry.delete(highlightName);
      highlights?.registry.delete(currentName);
      fallbackBody.current?.removeAttribute('data-transcript-find-fallback');
    };
  }, [scroller, initialAnchor, highlights]);

  useLayoutEffect(() => {
    const el = scroller();
    if (!el) return;
    let frame: number | undefined;
    const cache = new WeakMap<HTMLElement, Hit[]>();
    const rx = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
    const refresh = () => {
      frame = undefined;
      const previous = selection.current;
      const changed = previous.query !== query;
      const hits: Hit[] = [];
      if (query) for (const body of el.querySelectorAll<HTMLElement>('[data-transcript-find-body]')) {
        if (body.closest('[hidden],[aria-hidden="true"],[inert]')) continue;
        let matches = cache.get(body);
        if (!matches) {
          matches = findBodyRanges(body, rx);
          cache.set(body, matches);
        }
        hits.push(...matches.slice(0, maximumMatches - hits.length));
        if (hits.length >= maximumMatches) break;
      }
      const retained = changed || !previous.key ? -1 : hits.findIndex(hit => hit.key === previous.key);
      const index = retained >= 0 ? retained : changed ? 0 : Math.min(previous.index, Math.max(0, hits.length - 1));
      hitsRef.current = hits;
      selection.current = { query, key: hits[index]?.key, index };
      paint(hits, index, changed || !previous.key);
    };
    refresh();
    if (!query) return;
    const observer = new MutationObserver(changes => {
      // A small streamed delta must not re-index the entire conversation.
      for (const { target } of changes) {
        const changed = target instanceof Element ? target : target.parentElement;
        const body = changed?.closest<HTMLElement>('[data-transcript-find-body]');
        if (body) cache.delete(body);
        else changed?.querySelectorAll<HTMLElement>('[data-transcript-find-body]').forEach(node => cache.delete(node));
      }
      if (frame === undefined) frame = requestAnimationFrame(refresh);
    });
    observer.observe(el, { childList: true, subtree: true, characterData: true,
      attributes: true, attributeFilter: ['hidden', 'aria-hidden', 'inert', 'data-rich-staging', 'class', 'style'] });
    return () => {
      observer.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [query, scroller, highlights]);

  const step = (delta: number) => {
    const hits = hitsRef.current;
    if (!hits.length) return;
    const index = (selection.current.index + delta + hits.length) % hits.length;
    selection.current = { query, index, key: hits[index].key };
    paint(hits, index, true);
  };
  const close = () => { restore(); onClose(); };
  const displayCount = result.count
    ? `${result.index + 1}/${result.count}${result.count === maximumMatches ? '+' : ''}`
    : query ? '0件' : '—';
  const phone = typeof document !== 'undefined' && document.documentElement.dataset.deviceClass === 'mobile-touch';
  const navigation = (phone ? [1, -1] : [-1, 1]).map(direction =>
    <button key={direction} type="button" aria-label={direction > 0 ? '次の一致' : '前の一致'}
      disabled={!result.count} onClick={() => step(direction)}>
      <ChevronIcon size={15} dir={direction > 0 ? 'down' : 'up'} />
    </button>);

  return <div className="transcript-find" role="search" aria-label="このチャット内を検索"
    onKeyDown={event => {
      if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
      if (event.key === 'Enter' && event.target === input.current) {
        event.preventDefault();
        step(event.shiftKey ? -1 : 1);
      }
    }}>
    <SearchIcon size={16} />
    <input ref={input} type="text" inputMode="search" enterKeyHint="search"
      aria-label="チャット内の検索語" placeholder={phone ? 'チャット内を検索' : '表示中のメッセージを検索'}
      maxLength={160} autoComplete="off" value={draft}
      onCompositionStart={() => { composing.current = true; }}
      onCompositionEnd={event => {
        composing.current = false;
        setQuery(event.currentTarget.value.trim());
      }}
      onChange={event => {
        setDraft(event.target.value);
        // Like native find, show matches as Japanese composition changes;
        // this never navigates or sends an Enter pressed to confirm IME.
        setQuery(event.target.value.trim());
      }} />
    {draft && <button type="button" aria-label="検索語を消去" onClick={() => {
      setDraft(''); setQuery(''); restore(); input.current?.focus({ preventScroll: true });
    }}><CloseIcon size={13} /></button>}
    <span className="transcript-find-count" role="status" aria-label={query ? '表示中のメッセージの一致件数' : undefined}>{displayCount}</span>
    {navigation}
    <button type="button" aria-label="チャット内検索を閉じる" onClick={close}><CloseIcon size={17} /></button>
  </div>;
}
