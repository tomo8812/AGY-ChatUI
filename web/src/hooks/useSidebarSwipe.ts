import { useEffect } from 'react';

const OS_EDGE = 24;
const OPEN_EDGE = 96;
const MIN_DISTANCE = 64;
const HORIZONTAL_RATIO = 1.6;
const INTENT_SLOP = 12;
const MAX_DURATION_MS = 650;

const controls = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="slider"], a, button';
const embedded = '[data-native-openui], [data-rich-inline], .agy-openui-surface, pre, canvas, video, svg, iframe, .md-table-scroll, .composer-box';

function hasBlockingOverlay() {
  return Array.from(document.querySelectorAll('dialog[open], [role="dialog"]'))
    .some(element => element.getClientRects().length > 0);
}

function horizontalScroller(target: Element, boundary: Element) {
  for (let node: Element | null = target; node && node !== boundary; node = node.parentElement) {
    if (node.scrollWidth > node.clientWidth + 1 && /auto|scroll|overlay/.test(getComputedStyle(node).overflowX)) return true;
  }
  return false;
}

/** Mobile-only one-finger directional swipe. Never intercept a pan while the
 * finger is moving; the established browser, row and widget gestures stay in
 * control. Only a completed, deliberate drawer gesture cancels its click. */
export function useSidebarSwipe(mobile: boolean, open: boolean, scope: string, onOpen: () => void, onClose: () => void) {
  useEffect(() => {
    if (!mobile) return;
    let gesture: { id: number; x: number; y: number; time: number; target: Element } | null = null;
    const clear = () => { gesture = null; };
    const unavailable = () => (window.visualViewport?.scale ?? 1) !== 1
      || document.activeElement?.matches('input, textarea, select, [contenteditable]:not([contenteditable="false"])')
      || document.getSelection()?.isCollapsed === false || hasBlockingOverlay();

    const start = (event: TouchEvent) => {
      clear();
      if (event.touches.length !== 1 || unavailable() || !(event.target instanceof Element)) return;
      const touch = event.touches[0], target = event.target;
      // Preserve Safari back/forward navigation on the extreme screen edge.
      if (touch.clientX < OS_EDGE || touch.clientX > window.innerWidth - OS_EDGE) return;
      const boundary = target.closest(open ? '.sidebar.open, .sidebar-backdrop' : '.main-pane');
      if (!boundary) return;
      if (!open && touch.clientX > OPEN_EDGE) return;
      if (target.closest(embedded) || horizontalScroller(target, boundary)) return;
      const control = target.closest(controls);
      // A history row already cancels its own long-press/click on pan.
      // Other controls, including the drawer's buttons, are tap-only here.
      if (control && !(open && control.closest('.mobile-sidebar-row'))) return;
      gesture = { id: touch.identifier, x: touch.clientX, y: touch.clientY, time: performance.now(), target };
    };
    const move = (event: TouchEvent) => {
      if (!gesture) return;
      if (event.touches.length !== 1 || event.touches[0].identifier !== gesture.id) return clear();
      const point = event.touches[0];
      const dx = point.clientX - gesture.x, dy = point.clientY - gesture.y;
      if (Math.abs(dy) > INTENT_SLOP && Math.abs(dx) < Math.abs(dy) * HORIZONTAL_RATIO) clear();
    };
    const end = (event: TouchEvent) => {
      const current = gesture;
      clear();
      if (!current || event.touches.length !== 0 || unavailable() || !current.target.isConnected
          || performance.now() - current.time > MAX_DURATION_MS) return;
      const point = Array.from(event.changedTouches).find(touch => touch.identifier === current.id);
      if (!point) return;
      const dx = point.clientX - current.x, dy = point.clientY - current.y;
      const direction = open ? -dx : dx;
      if (direction < MIN_DISTANCE || direction < Math.abs(dy) * HORIZONTAL_RATIO) return;
      if (event.cancelable) event.preventDefault();
      if (open) onClose(); else onOpen();
    };

    document.addEventListener('touchstart', start, { capture: true, passive: true });
    document.addEventListener('touchmove', move, { capture: true, passive: true });
    document.addEventListener('touchend', end, { capture: true, passive: false });
    document.addEventListener('touchcancel', clear, true);
    document.addEventListener('scroll', clear, true);
    document.addEventListener('visibilitychange', clear);
    window.addEventListener('blur', clear);
    return () => {
      document.removeEventListener('touchstart', start, true);
      document.removeEventListener('touchmove', move, true);
      document.removeEventListener('touchend', end, true);
      document.removeEventListener('touchcancel', clear, true);
      document.removeEventListener('scroll', clear, true);
      document.removeEventListener('visibilitychange', clear);
      window.removeEventListener('blur', clear);
    };
  }, [mobile, open, scope, onOpen, onClose]);
}
