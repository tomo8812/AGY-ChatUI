import { useLayoutEffect, type RefObject } from 'react';

const tabStops = 'button:not(:disabled), a[href], input:not(:disabled):not([type=hidden]), select:not(:disabled), textarea:not(:disabled), [tabindex]';
const mobileOpener = '[data-settings-focus-return="mobile"]';

function canTabTo(el: HTMLElement) {
  return el.tabIndex >= 0 && !el.closest('[inert],[hidden]') &&
    el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
}

/** Keep an open iPhone drawer usable with a hardware keyboard without moving
 * the transcript or intercepting any native dialog that opens above it. */
export function useMobileDrawerFocus(open: boolean, ref: RefObject<HTMLElement | null>, close: () => void) {
  useLayoutEffect(() => {
    if (!open) return;
    const drawer = ref.current;
    const conversation = drawer?.parentElement?.querySelector<HTMLElement>('main.main-pane');
    if (!drawer || !conversation) return;
    const owner = drawer.ownerDocument;
    const hasTopDialog = () => owner.querySelector('dialog[open]') !== null;
    const savedInert = conversation.inert;
    conversation.inert = true;
    const drawerClose = drawer.querySelector<HTMLButtonElement>('[data-mobile-drawer-close]');
    if (!hasTopDialog()) drawerClose?.focus({ preventScroll: true });

    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || hasTopDialog()) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
        return;
      }
      if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return;
      const available = Array.from(drawer.querySelectorAll<HTMLElement>(tabStops)).filter(canTabTo);
      if (available.length === 0) return;
      const focused = owner.activeElement;
      const first = available[0], last = available[available.length - 1];
      if (!drawer.contains(focused) || (!event.shiftKey && focused === last) || (event.shiftKey && focused === first)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus({ preventScroll: true });
      }
    };
    owner.addEventListener('keydown', onKey);
    return () => {
      owner.removeEventListener('keydown', onKey);
      if (!savedInert) conversation.inert = false;
      const opener = conversation.querySelector<HTMLElement>(mobileOpener);
      if (opener?.isConnected && opener.getClientRects().length > 0 && !hasTopDialog() &&
          !conversation.inert && (!owner.activeElement || owner.activeElement === owner.body || drawer.contains(owner.activeElement))) {
        opener.focus({ preventScroll: true });
      }
    };
  }, [open, ref, close]);
}
