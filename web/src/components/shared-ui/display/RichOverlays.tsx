import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import './rich-overlays.css';

const interactive = 'button,input,select,textarea,label,a[href],summary,[contenteditable=true],[tabindex]:not([data-measured-scroll-fit]),[role=button],[role=tab]';

export function originatesInControl(target: EventTarget | null, boundary: Element): boolean {
  if (!(target instanceof Element)) return false;
  const control = target.closest(interactive);
  return control !== null && control !== boundary && boundary.contains(control);
}

const edgeInset = 8;
const clips = (overflow: string) => /^(auto|scroll|hidden|clip|overlay)$/.test(overflow);
const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max));

function useOverlayPlacement(
  open: boolean,
  rootRef: RefObject<HTMLDivElement | null>,
  panelRef: RefObject<HTMLDivElement | null>,
  onAnchorLost: () => void,
  layoutOnly = false,
) {
  useLayoutEffect(() => {
    const root = rootRef.current;
    const panel = panelRef.current;
    const win = root?.ownerDocument.defaultView;
    if (!open || !root || !panel || !win) return;
    const viewport = win.visualViewport;
    const clippingParents: { node: HTMLElement; x: boolean; y: boolean }[] = [];
    for (let node = root.parentElement; node && node !== root.ownerDocument.documentElement; node = node.parentElement) {
      const style = win.getComputedStyle(node);
      const x = clips(style.overflowX), y = clips(style.overflowY);
      if (x || y) clippingParents.push({ node, x, y });
    }

    let frame = 0;
    const place = () => {
      const anchor = root.getBoundingClientRect();
      let left = viewport?.offsetLeft ?? 0;
      let top = viewport?.offsetTop ?? 0;
      let right = left + (viewport?.width ?? win.innerWidth);
      let bottom = top + (viewport?.height ?? win.innerHeight);
      // Keep the panel in the answer's scrollport, not behind the composer or
      // its enclosing horizontally scrolling widgets.
      for (const { node, x, y } of clippingParents) {
        const rect = node.getBoundingClientRect();
        if (x) {
          const start = rect.left + node.clientLeft;
          left = Math.max(left, start);
          right = Math.min(right, start + node.clientWidth);
        }
        if (y) {
          const start = rect.top + node.clientTop;
          top = Math.max(top, start);
          bottom = Math.min(bottom, start + node.clientHeight);
        }
      }
      // Use the unpadded bounds: a partly visible trigger is still anchored.
      // A fully clipped trigger must not strand an open panel by the viewport edge.
      if (right <= left || bottom <= top || anchor.width === 0 || anchor.height === 0 ||
          anchor.right <= left || anchor.left >= right || anchor.bottom <= top || anchor.top >= bottom) {
        onAnchorLost();
        return;
      }
      left += edgeInset; right -= edgeInset;
      top += edgeInset; bottom -= edgeInset;
      panel.style.setProperty('--rich-overlay-max-width', `${Math.max(0, right - left)}px`);
      // Match the desktop entrance CSS. Its cosmetic scale must not move
      // placement; other layouts and the tooltip keep their current geometry.
      const layout = root.ownerDocument.documentElement.dataset;
      const measureLayoutBox = layoutOnly && layout.layoutMode === 'desktop' &&
        layout.deviceClass === 'desktop' && win.matchMedia('(pointer: fine) and (prefers-reduced-motion: no-preference) and (forced-colors: none)').matches;
      const width = measureLayoutBox ? panel.offsetWidth : panel.getBoundingClientRect().width;
      const preferredLeft = win.getComputedStyle(root).direction === 'rtl' ? anchor.right - width : anchor.left;
      const x = clamp(preferredLeft, left, right - width);
      const belowStart = clamp(anchor.bottom, top, bottom);
      const aboveEnd = clamp(anchor.top, top, bottom);
      const below = Math.max(0, bottom - belowStart);
      const above = Math.max(0, aboveEnd - top);
      const naturalHeight = panel.scrollHeight + panel.offsetHeight - panel.clientHeight;
      const opensBelow = naturalHeight <= below || below >= above;
      panel.style.setProperty('--rich-overlay-max-height', `${opensBelow ? below : above}px`);
      const height = measureLayoutBox ? panel.offsetHeight : panel.getBoundingClientRect().height;
      const y = opensBelow ? belowStart : aboveEnd - height;
      panel.style.setProperty('--rich-overlay-left', `${x - anchor.left}px`);
      panel.style.setProperty('--rich-overlay-top', `${y - anchor.top}px`);
    };
    const schedule = () => {
      if (frame) return;
      frame = win.requestAnimationFrame(() => {
        frame = 0;
        place();
      });
    };

    place();
    win.addEventListener('resize', schedule);
    // Element scroll events don't bubble; capture also sees nested chat scrollers.
    win.addEventListener('scroll', schedule, { capture: true, passive: true });
    viewport?.addEventListener('resize', schedule);
    viewport?.addEventListener('scroll', schedule);
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(schedule);
    for (const node of [root, panel, ...clippingParents.map(parent => parent.node)]) observer?.observe(node);
    return () => {
      win.cancelAnimationFrame(frame);
      win.removeEventListener('resize', schedule);
      win.removeEventListener('scroll', schedule, true);
      viewport?.removeEventListener('resize', schedule);
      viewport?.removeEventListener('scroll', schedule);
      observer?.disconnect();
    };
  }, [open, rootRef, panelRef, onAnchorLost, layoutOnly]);
}

export interface RichPopoverTrigger {
  ref: React.Ref<HTMLButtonElement>;
  expanded: boolean;
  controls: string;
  toggle: () => void;
}

export const RichPopoverMemoryContext = React.createContext<Map<string, string | boolean> | null>(null);

export function RichPopover({ trigger, children, memoryOwner }: {
  trigger: ReactNode | ((binding: RichPopoverTrigger) => ReactNode);
  children: ReactNode;
  memoryOwner?: object;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const handle = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  // Remember only transient disclosure/tab values within this specific document
  // and popover. The closed children still unmount, just as they did before.
  const memory = useMemo(() => memoryOwner ? new Map<string, string | boolean>() : null, [memoryOwner]);
  const dismiss = useCallback(() => setOpen(false), []);
  useOverlayPlacement(open, root, panel, dismiss, true);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [open]);
  const toggle = () => {
    // WebKit doesn't focus clicked buttons, and a rich text trigger isn't
    // focusable itself. Keep a consistent starting point for Escape and Tab.
    handle.current?.focus({ preventScroll: true });
    setOpen(value => !value);
  };
  return <div ref={root} className="rich-popover"
    onBlur={event => {
      if (open && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }}
    onKeyDown={event => {
      if (open && event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        handle.current?.focus({ preventScroll: true });
      }
    }}>
    {typeof trigger === 'function' ? trigger({ ref: handle, expanded: open, controls: id, toggle }) :
      <div className="rich-overlay-trigger" onClick={event => {
        if (event.defaultPrevented || originatesInControl(event.target, event.currentTarget)) return;
        event.stopPropagation();
        toggle();
      }}>
        {trigger}
        <button ref={handle} type="button" className="btn btn-ghost btn-xs rich-popover-toggle"
          aria-label={open ? 'ポップオーバーを閉じる' : 'ポップオーバーを開く'} aria-expanded={open} aria-controls={id}
          onClick={toggle}>{open ? '▴' : '▾'}</button>
      </div>}
    <div ref={panel} id={id} className="rich-overlay-panel" role="region" aria-label="ポップオーバー" hidden={!open} tabIndex={-1}
      onClick={event => {
        event.stopPropagation();
        // Clicking non-focusable content must not leave Escape without a target.
        const panel = event.currentTarget;
        if (!root.current?.contains(panel.ownerDocument.activeElement)) panel.focus({ preventScroll: true });
      }}>{open && <RichPopoverMemoryContext.Provider value={root.current?.ownerDocument.documentElement.dataset.deviceClass==='desktop' ? memory : null}>{children}</RichPopoverMemoryContext.Provider>}</div>
  </div>;
}

export function RichTooltip({ trigger, children }: { trigger: ReactNode; children: ReactNode }) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const touchPointer = useRef(false);
  const described = useRef<Element | null>(null);
  const [hover, setHover] = useState(false);
  const [focused, setFocused] = useState(false);
  const [touchOpen, setTouchOpen] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const visible = !dismissed && (hover || focused || touchOpen);
  const dismiss = useCallback(() => {
    setTouchOpen(false);
    setDismissed(true);
  }, []);
  useOverlayPlacement(visible, root, panel, dismiss);

  useEffect(() => {
    if (!visible) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) dismiss();
    };
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) dismiss();
    };
    document.addEventListener('keydown', escape);
    document.addEventListener('pointerdown', outside, true);
    return () => {
      document.removeEventListener('keydown', escape);
      document.removeEventListener('pointerdown', outside, true);
    };
  }, [dismiss, visible]);

  const removeDescription = useCallback(() => {
    const element = described.current;
    if (!element) return;
    const ids = (element.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(token => token && token !== id);
    if (ids.length) element.setAttribute('aria-describedby', ids.join(' '));
    else element.removeAttribute('aria-describedby');
    described.current = null;
  }, [id]);
  useEffect(() => removeDescription, [removeDescription]);

  return <div ref={root} className="rich-tooltip"
    onPointerEnter={event => {
      if (event.pointerType !== 'touch') {
        setHover(true);
        setDismissed(false);
      }
    }}
    onPointerLeave={event => {
      if (event.pointerType !== 'touch') setHover(false);
    }}
    onFocus={event => {
      setFocused(true);
      if (!event.currentTarget.contains(event.relatedTarget)) setDismissed(false);
    }}
    onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) {
        setFocused(false);
        setTouchOpen(false);
      }
    }}
    onKeyDown={event => {
      if (event.key !== 'Escape' || !visible || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      // Older rich replies can contain controls in a tooltip. Keep that
      // content reachable and avoid dropping focus to the page on dismissal.
      if (event.target instanceof Node && panel.current?.contains(event.target)) triggerRef.current?.focus({ preventScroll: true });
      dismiss();
    }}>
    <div ref={triggerRef} className="rich-overlay-trigger" tabIndex={0} aria-describedby={id}
      onPointerDownCapture={event => { touchPointer.current = event.pointerType === 'touch'; }}
      onPointerCancelCapture={() => { touchPointer.current = false; }}
      onClickCapture={event => {
        const wasTouch = touchPointer.current;
        touchPointer.current = false;
        if (!wasTouch || event.detail === 0) return;
        // Do not consume the click: a rich trigger can contain its own controls.
        if (touchOpen && !dismissed) dismiss();
        else {
          setTouchOpen(true);
          setDismissed(false);
        }
      }}
      onFocus={event => {
        removeDescription();
        if (event.target !== event.currentTarget) {
          const previous = event.target.getAttribute('aria-describedby');
          if (!previous?.split(/\s+/).includes(id)) {
            event.target.setAttribute('aria-describedby', previous ? previous + ' ' + id : id);
            described.current = event.target;
          }
        }
      }}
      onBlur={removeDescription}>{trigger}</div>
    <div ref={panel} className="rich-overlay-panel" id={id} role="tooltip" hidden={!visible}
      onClick={event => event.stopPropagation()}>{children}</div>
  </div>;
}
