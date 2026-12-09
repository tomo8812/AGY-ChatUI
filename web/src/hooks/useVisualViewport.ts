import { useEffect } from 'react';

const KEYBOARD_HEIGHT_THRESHOLD = 120;
const VIEWPORT_SETTLED_PX = 3;
const NON_TEXT_INPUTS = new Set([
  'button', 'checkbox', 'color', 'date', 'datetime-local', 'file', 'hidden',
  'image', 'month', 'radio', 'range', 'reset', 'submit', 'time', 'week',
]);

function textInput(element: EventTarget | null): HTMLElement | null {
  if (!(element instanceof HTMLElement)) return null;
  if (element instanceof HTMLTextAreaElement) return element.readOnly ? null : element;
  if (element instanceof HTMLInputElement) {
    return !element.readOnly && !NON_TEXT_INPUTS.has(element.type) ? element : null;
  }
  return element.isContentEditable ? element : null;
}

function focusedTextInput(): HTMLElement | null {
  return textInput(document.activeElement);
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
  const bottom = Math.min(rail.bottom, viewportTop + viewportHeight) - 8;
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
    let trackingTextViewport = false;
    let inlineKeyboardOwner: HTMLElement | null = null;
    let previous: { height: number; top: number; contraction: number; pinned: boolean; keyboardOpen: boolean; focused: HTMLElement | null } | undefined;

    const apply = () => {
      frame = undefined;
      const layoutHeight = window.innerHeight;
      const height = Math.round(viewport?.height || layoutHeight);
      const top = Math.max(0, Math.round(viewport?.offsetTop ?? 0));
      const zoomed = Boolean(viewport && viewport.scale > 1.02);
      const focused = focusedTextInput();
      const mobile = root.dataset.deviceClass === 'mobile-touch';

      // Rotation/resizing to a different width invalidates the old normal height.
      if (window.innerWidth !== layoutWidth) {
        layoutWidth = window.innerWidth;
        normalHeight = layoutHeight;
        keyboardWasOpen = false;
        trackingTextViewport = false;
      }
      const heightDrop = Math.max(layoutHeight, normalHeight) - height;
      const visualOnlyChange = layoutHeight - height > VIEWPORT_SETTLED_PX || top > VIEWPORT_SETTLED_PX;
      const stillMoving = heightDrop > VIEWPORT_SETTLED_PX || top > VIEWPORT_SETTLED_PX;
      const keyboardOpen = mobile && !zoomed && (
        keyboardWasOpen ? stillMoving : Boolean(focused) && heightDrop > KEYBOARD_HEIGHT_THRESHOLD
      );
      keyboardWasOpen = keyboardOpen;
      // Keep the confirmed inline owner through focusout while its keyboard
      // is still dismissing. Put the marker on that exact node: removing the
      // answer from this rail retires its presentation even without focusout.
      const candidate = keyboardOpen ? focused ?? inlineKeyboardOwner : null;
      const nextInlineOwner = candidate?.isConnected && inlineAnswerScrollHost(candidate) ? candidate : null;
      if (nextInlineOwner !== inlineKeyboardOwner) {
        inlineKeyboardOwner?.removeAttribute('data-inline-answer-keyboard');
        inlineKeyboardOwner = nextInlineOwner;
        inlineKeyboardOwner?.setAttribute('data-inline-answer-keyboard', 'true');
      }

      // Once the OS keyboard has been detected, keep following until the
      // visual viewport actually settles, including the final (<120px) frames.
      // During opening the viewport can already be panned before detection.
      // A quick dismissal can blur the field before the IME ever crosses
      // the detection threshold. Keep following the already-observed
      // opening movement through its reversal, without claiming IME is open.
      // For the unconfirmed phase, require a difference between visual and
      // layout geometry. The browser toolbar can resize both together.
      trackingTextViewport = mobile && !zoomed && visualOnlyChange &&
        Boolean(focused || trackingTextViewport);
      const useVisualRect = Boolean(focused || keyboardOpen || trackingTextViewport || zoomed);
      const effectiveHeight = useVisualRect ? height : layoutHeight;
      const effectiveTop = useVisualRect ? top : 0;
      const pinned = mobile && !zoomed && stillMoving &&
        Boolean(focused || keyboardOpen || trackingTextViewport);
      const contraction = pinned ? Math.max(0, heightDrop) : 0;
      if (!focused && !keyboardOpen && !trackingTextViewport && !zoomed) normalHeight = layoutHeight;

      if (previous?.height !== effectiveHeight) root.style.setProperty('--app-vh', `${effectiveHeight}px`);
      if (previous?.top !== effectiveTop) root.style.setProperty('--app-vv-top', `${effectiveTop}px`);
      if (previous?.contraction !== contraction) root.style.setProperty('--app-vv-contraction', `${contraction}px`);
      if (previous?.pinned !== pinned) {
        if (pinned) root.dataset.viewportPinned = 'true';
        else delete root.dataset.viewportPinned;
      }
      if (previous?.keyboardOpen !== keyboardOpen) {
        if (keyboardOpen) root.dataset.keyboardOpen = 'true';
        else delete root.dataset.keyboardOpen;
      }
      // Recheck the active inline field after a tap and on keyboard/viewport
      // updates; a later shrink can hide a field that was visible at focus.
      if (mobile && !zoomed && focused && (
        previous?.focused !== focused || previous?.height !== effectiveHeight || previous?.top !== effectiveTop
      )) revealInlineAnswerInput(focused, effectiveTop, effectiveHeight);

      // Keep an editable modal field reachable without changing auth scrolling.
      if (keyboardOpen && focused?.closest('.modal-card') &&
          (previous?.height !== effectiveHeight || previous?.keyboardOpen !== keyboardOpen)) {
        focused.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
      previous = { height: effectiveHeight, top: effectiveTop, contraction, pinned, keyboardOpen, focused };
    };
    const schedule = () => {
      if (frame === undefined) frame = window.requestAnimationFrame(apply);
    };
    // Capture a text-owned change before processing a coalesced frame. A
    // resize followed by blur in the same frame otherwise loses the only
    // signal that this partial viewport belonged to the opening keyboard.
    const rememberTextViewport = (input: HTMLElement | null) => {
      if (!input || !viewport || window.innerWidth !== layoutWidth ||
          root.dataset.deviceClass !== 'mobile-touch' || viewport.scale > 1.02) return;
      const contraction = window.innerHeight - Math.round(viewport.height);
      if (contraction > VIEWPORT_SETTLED_PX || viewport.offsetTop > VIEWPORT_SETTLED_PX) {
        trackingTextViewport = true;
      }
    };
    const onViewportChange = () => {
      rememberTextViewport(focusedTextInput());
      schedule();
    };
    const onTextBlur = (event: FocusEvent) => {
      rememberTextViewport(textInput(event.target));
      schedule();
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
      if (!focusedTextInput()) {
        keyboardWasOpen = false;
        trackingTextViewport = false;
      }
      onResume();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted && !focusedTextInput()) {
        keyboardWasOpen = false;
        trackingTextViewport = false;
      }
      onResume();
    };

    apply();
    viewport?.addEventListener('resize', onViewportChange);
    viewport?.addEventListener('scroll', onViewportChange);
    window.addEventListener('resize', schedule);
    window.addEventListener('focusin', schedule);
    window.addEventListener('focusout', onTextBlur);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('focus', onResume);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      if (resumeTimer !== undefined) window.clearTimeout(resumeTimer);
      viewport?.removeEventListener('resize', onViewportChange);
      viewport?.removeEventListener('scroll', onViewportChange);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('focusin', schedule);
      window.removeEventListener('focusout', onTextBlur);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('focus', onResume);
      document.removeEventListener('visibilitychange', onVisibility);
      root.style.removeProperty('--app-vh');
      root.style.removeProperty('--app-vv-top');
      root.style.removeProperty('--app-vv-contraction');
      delete root.dataset.viewportPinned;
      delete root.dataset.keyboardOpen;
      inlineKeyboardOwner?.removeAttribute('data-inline-answer-keyboard');
    };
  }, []);
}
