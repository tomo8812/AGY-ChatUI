import { useEffect } from 'react';

const KEYBOARD_HEIGHT_THRESHOLD = 120;
const NON_TEXT_INPUTS = new Set([
  'button', 'checkbox', 'color', 'date', 'datetime-local', 'file', 'hidden',
  'image', 'month', 'radio', 'range', 'reset', 'submit', 'time', 'week',
]);

function focusedTextInput(): HTMLElement | null {
  const element = document.activeElement;
  if (!(element instanceof HTMLElement)) return null;
  if (element instanceof HTMLTextAreaElement) return element.readOnly ? null : element;
  if (element instanceof HTMLInputElement) {
    return !element.readOnly && !NON_TEXT_INPUTS.has(element.type) ? element : null;
  }
  return element.isContentEditable ? element : null;
}

function inlineAnswerScrollHost(input: HTMLElement | null): HTMLElement | null {
  if (!input?.closest('.rich-document')) return null;
  return input.closest<HTMLElement>('.messages-scroll');
}

/** Automatic chat-tail following must not move an active answer field away. */
export function hasFocusedInlineAnswerInput(scroller: HTMLElement): boolean {
  return inlineAnswerScrollHost(focusedTextInput()) === scroller;
}

function revealInlineAnswerInput(input: HTMLElement, viewportTop: number, viewportHeight: number): void {
  const scroller = inlineAnswerScrollHost(input);
  if (!scroller) return;
  const rail = scroller.getBoundingClientRect();
  const field = input.getBoundingClientRect();
  const top = Math.max(rail.top, viewportTop) + 8;
  const reserved = parseFloat(getComputedStyle(scroller).scrollPaddingBottom) || 0;
  const bottom = Math.min(rail.bottom - reserved, viewportTop + viewportHeight) - 8;
  if (bottom <= top) return;

  // Scroll only the transcript and only enough to reveal the focused control.
  // The composer and the document scroll positions are not adjusted.
  const delta = field.height > bottom - top || field.top < top
    ? field.top - top
    : Math.max(0, field.bottom - bottom);
  if (Math.abs(delta) > 0.5) scroller.scrollTop += delta;
}

/** Anchor the mobile chat to the measured visible rectangle without scrolling the page. */
export function useVisualViewport(): void {
  useEffect(() => {
    const root = document.documentElement;
    const viewport = window.visualViewport;
    let normalHeight = window.innerHeight;
    let layoutWidth = window.innerWidth;
    let frame: number | undefined;
    let resumeTimer: number | undefined;
    let keyboardWasOpen = false;
    let previous: { height: number; top: number; keyboardOpen: boolean; focused: HTMLElement | null } | undefined;

    const apply = () => {
      frame = undefined;
      // Pinch changes the visible crop, not the layout. Preserve even an open
      // keyboard geometry until magnification returns to its original scale.
      if (viewport && viewport.scale !== 1) return;
      const layoutHeight = window.innerHeight;
      const height = Math.round(viewport?.height || layoutHeight);
      const top = Math.max(0, Math.round(viewport?.offsetTop ?? 0));
      const focused = focusedTextInput();
      const mobile = root.dataset.deviceClass === 'mobile-touch';

      // Rotation/resizing to a different width invalidates the old normal height.
      if (window.innerWidth !== layoutWidth) {
        layoutWidth = window.innerWidth;
        normalHeight = layoutHeight;
      }
      const heightDrop = Math.max(layoutHeight, normalHeight) - height;
      const keyboardOpen = mobile && Boolean(focused || keyboardWasOpen)
        && heightDrop > KEYBOARD_HEIGHT_THRESHOLD;
      keyboardWasOpen = keyboardOpen;

      // Focus can move to Send before WebKit finishes animating the keyboard.
      // Keep the last contracted geometry until the visible viewport itself grows.
      const useVisualRect = Boolean(focused || keyboardOpen);
      const effectiveHeight = useVisualRect ? height : layoutHeight;
      const effectiveTop = useVisualRect ? top : 0;
      if (!focused && !keyboardOpen) normalHeight = layoutHeight;

      if (previous?.height !== effectiveHeight) root.style.setProperty('--app-vh', `${effectiveHeight}px`);
      if (previous?.top !== effectiveTop) root.style.setProperty('--app-vv-top', `${effectiveTop}px`);
      if (previous?.keyboardOpen !== keyboardOpen) {
        if (keyboardOpen) root.dataset.keyboardOpen = 'true';
        else delete root.dataset.keyboardOpen;
      }
      // Recheck the active inline field after a tap and on keyboard/viewport
      // updates; a later shrink can hide a field that was visible at focus.
      if (mobile && focused && (
        previous?.focused !== focused || previous?.height !== effectiveHeight || previous?.top !== effectiveTop
      )) revealInlineAnswerInput(focused, effectiveTop, effectiveHeight);

      // Keep an editable modal field reachable without changing auth scrolling.
      if (keyboardOpen && focused?.closest('.modal-card') &&
          (previous?.height !== effectiveHeight || previous?.keyboardOpen !== keyboardOpen)) {
        focused.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
      previous = { height: effectiveHeight, top: effectiveTop, keyboardOpen, focused };
    };
    const schedule = () => {
      if (frame === undefined) frame = window.requestAnimationFrame(apply);
    };
    const onResume = () => {
      if (document.visibilityState === 'hidden') return;
      schedule();
      // Safari/PWA can publish its settled viewport asynchronously after resume.
      if (resumeTimer !== undefined) window.clearTimeout(resumeTimer);
      resumeTimer = window.setTimeout(schedule, 350);
    };
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      // After returning to an unfocused app, ignore stale keyboard metrics
      // from before it was backgrounded, not measurements during an active tap.
      if (!focusedTextInput()) keyboardWasOpen = false;
      onResume();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted && !focusedTextInput()) keyboardWasOpen = false;
      onResume();
    };

    apply();
    viewport?.addEventListener('resize', schedule);
    viewport?.addEventListener('scroll', schedule);
    window.addEventListener('resize', schedule);
    window.addEventListener('focusin', schedule);
    window.addEventListener('focusout', schedule);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('focus', onResume);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      if (resumeTimer !== undefined) window.clearTimeout(resumeTimer);
      viewport?.removeEventListener('resize', schedule);
      viewport?.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('focusin', schedule);
      window.removeEventListener('focusout', schedule);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('focus', onResume);
      document.removeEventListener('visibilitychange', onVisibility);
      root.style.removeProperty('--app-vh');
      root.style.removeProperty('--app-vv-top');
      delete root.dataset.keyboardOpen;
    };
  }, []);
}
