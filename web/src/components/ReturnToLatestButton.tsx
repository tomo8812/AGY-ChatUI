import { useLayoutEffect, useRef } from 'react';
import { ArrowDownIcon } from './Icons';

// A rendered chart owns pointer inspection over the whole plot, even when
// none of its SVG marks expose a button role. Reserve its figure as one
// blocker so the relocated arrow cannot cover the title or active readout.
const CHART_HIT = 'svg[data-message-gesture-owner="chart"]';
// A pending chart still has readable ink, but its blank reserved plot is
// not interactive. Block only the visible caption until the figure mounts.
const PENDING_CHART_CAPTION = '.rich-pending-chart-title';
const TRANSCRIPT_BLOCKERS = `button,a[href],summary,input:not([type=hidden]),select,textarea,label,iframe,[contenteditable]:not([contenteditable=false]),[role=button]:not([data-rich-chart-mark]),[role=slider],[role=switch],[role=checkbox],[role=radio],[role=tab],${CHART_HIT},${PENDING_CHART_CAPTION}`;

type Placement = { side: -1 | 0 | 1; up: number };
const PLACEMENTS: Placement[] = [
  {side:0, up:0}, {side:0, up:52}, {side:1, up:0}, {side:-1, up:0},
  {side:1, up:52}, {side:-1, up:52}, {side:0, up:104},
  {side:1, up:104}, {side:-1, up:104}, {side:0, up:156},
];
const MAIN_ABOVE_DOCK_LIMIT = 156;
const MAX_ABOVE_DOCK = 448;

export function ReturnToLatestButton({ onClick }: { onClick: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const button = ref.current;
    const dock = button?.closest<HTMLElement>('.composer-dock');
    const scroller = dock?.closest('.chat-view')?.querySelector<HTMLElement>('.messages-scroll');
    if (!button || !dock || !scroller) return;
    const document = button.ownerDocument;
    const root = document.documentElement;
    const pane = dock.closest<HTMLElement>('main.main-pane');
    let lastSafe: Placement | undefined;
    let controls: Map<Element | null, Element[]> | null = null;
    const collectControls = () => {
      const groups = new Map<Element | null, Element[]>();
      for (const hit of scroller.querySelectorAll(TRANSCRIPT_BLOCKERS)) {
        const control = hit.matches(CHART_HIT) ? hit.closest('figure.rich-chart') ?? hit : hit;
        const row = control.closest('.msg-row');
        const group = groups.get(row) ?? [];
        group.push(control);
        groups.set(row,group);
      }
      return groups;
    };
    const update = () => {
      if (root.dataset.layoutMode !== 'mobile' || root.dataset.deviceClass !== 'mobile-touch') {
        button.removeAttribute('data-jump-placement');
        return;
      }
      // A drawer can temporarily make the whole transcript inert while a
      // streamed control arrives. Do not choose a slot with those controls
      // excluded; recheck against their actual positions when input returns.
      if (pane?.inert) return;
      const outer = dock.getBoundingClientRect();
      const visible = scroller.getBoundingClientRect();
      const width = button.offsetWidth;
      const height = button.offsetHeight;
      const shift = Math.max(0, outer.width / 2 - width / 2 - 12);
      const x = outer.x + (outer.width - width) / 2;
      const y = outer.y - height - 1;
      const bandBottom = Math.min(visible.bottom, y + height + 2);
      const blockersInBand = (depth: number) => {
        const bandTop = Math.max(visible.top, y - depth - 2);
        const blockers: DOMRect[] = [];
        for (const [row, candidates] of (controls ??= collectControls())) {
          if (row) {
            const box = row.getBoundingClientRect();
            if (box.bottom < bandTop - 44 || box.top > bandBottom + 44) continue;
          }
          for (const control of candidates) {
            const box = control.getBoundingClientRect();
            if (!box.width || !box.height || box.bottom < bandTop || box.top > bandBottom ||
              control.closest('[inert],[hidden],[aria-hidden=true]') || getComputedStyle(control).visibility !== 'visible') continue;
            blockers.push(box);
          }
        }
        return blockers;
      };
      const initialDepth = Math.max(MAIN_ABOVE_DOCK_LIMIT, lastSafe?.up ?? 0);
      let blocking = blockersInBand(initialDepth);
      const safe = (placement: Placement) => {
        const left = x + placement.side * shift;
        const top = y - placement.up;
        if (top < visible.top + 2 || top + height > visible.bottom + 1) return false;
        // Reject even a narrow intersection, not just a sampled center point.
        return !blocking.some(box=>left < box.right+1 && left+width+1 > box.left &&
          top < box.bottom+1 && top+height+1 > box.top);
      };
      // Once relocated, do not chase the center during an ongoing scroll.
      // Keep the existing safe slot until it conflicts or the control exits.
      let placement = lastSafe && safe(lastSafe) ? lastSafe : PLACEMENTS.find(safe);
      // A tall, full-width interactive block can occupy the entire low band.
      // Look for the nearest clear row above it instead of hiding a control
      // that the reader may already be reaching for. Never cover the block.
      if (!placement) {
        const availableAbove = Math.min(MAX_ABOVE_DOCK, y - visible.top - 2);
        if (availableAbove > initialDepth) blocking = blockersInBand(availableAbove);
        for (let up = MAIN_ABOVE_DOCK_LIMIT + 16; up <= availableAbove && !placement; up += 16) {
          // Above a tall widget, prefer the right margin to leave the
          // middle of the paragraph unobstructed.
          for (const side of [1, 0, -1] as const) {
            const candidate = { side, up };
            if (safe(candidate)) { placement = candidate; break; }
          }
        }
      }
      if (!placement) {
        if (document.activeElement===button) scroller.focus({preventScroll:true});
        button.dataset.jumpPlacement = 'no-clearance';
        return;
      }
      lastSafe = placement;
      button.dataset.jumpPlacement = placement.side === 0 && placement.up === 0 ? 'center' : 'clearance';
      button.style.setProperty('--jump-safe-x', `${placement.side * shift}px`);
      button.style.setProperty('--jump-safe-y', `${-placement.up}px`);
    };
    update();
    scroller.addEventListener('scroll', update, {passive:true});
    const observer = new ResizeObserver(update);
    observer.observe(dock);
    observer.observe(scroller);
    const rail = scroller.querySelector('.messages-rail');
    if (rail) observer.observe(rail);
    const mutations = new MutationObserver(()=>{controls=null;update();});
    if (rail) mutations.observe(rail, { childList:true, subtree:true });
    if (pane) mutations.observe(pane, { attributes: true, attributeFilter: ['inert'] });
    return () => {
      scroller.removeEventListener('scroll',update);
      observer.disconnect();
      mutations.disconnect();
    };
  }, []);

  return <button type="button" ref={ref} className="composer-jump-latest" aria-label="最新へ" onClick={onClick}>
    <span className="composer-jump-disc"><ArrowDownIcon /></span>
  </button>;
}
