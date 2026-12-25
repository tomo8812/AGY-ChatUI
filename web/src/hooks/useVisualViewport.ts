import { useEffect } from 'react';
import { MODEL_COMPOSER_VIEWPORT_EVENT } from '../utils/composerSizing';

const KEYBOARD_HEIGHT_THRESHOLD = 120;
const NON_TEXT_INPUTS = new Set([
  'button', 'checkbox', 'color', 'date', 'datetime-local', 'file', 'hidden',
  'image', 'month', 'radio', 'range', 'reset', 'submit', 'time', 'week',
]);

type KeyboardOwner = 'model' | 'auxiliary';

function deepActiveElement(): Element | null {
  let element = document.activeElement;
  while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
  return element;
}

function focusedTextInput(element = deepActiveElement()): HTMLElement | null {
  if (!(element instanceof HTMLElement)) return null;
  if (element instanceof HTMLTextAreaElement) return element.readOnly || element.disabled ? null : element;
  if (element instanceof HTMLInputElement) {
    return !element.readOnly && !element.disabled && !NON_TEXT_INPUTS.has(element.type) ? element : null;
  }
  return element.isContentEditable ? element : null;
}

function inlineAnswerScrollHost(input: HTMLElement | null): HTMLElement | null {
  if (!input || input.hasAttribute('data-model-composer-input')) return null;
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
    let previousLayoutHeight = window.innerHeight;
    let pendingAuxiliaryLayoutHeight: number | null = null;
    let frame: number | undefined;
    let resumeTimer: number | undefined;
    let keyboardWasOpen = false;
    let owner: KeyboardOwner | null = null;
    let previous: { height: number; top: number; keyboardOpen: boolean; focused: HTMLElement | null;
      owner: KeyboardOwner | null; modelHeight: number; offset: number; visualKeyboardRect: boolean; modelShort: boolean | null; modelLayoutHeight: number | null } | undefined;

    const apply = () => {
      frame = undefined;
      // Pinch changes the visible crop, not the layout. Preserve even an open
      // keyboard geometry until magnification returns to its original scale.
      if (viewport && viewport.scale !== 1) return;
      const layoutHeight = window.innerHeight;
      const height = Math.round(viewport?.height || layoutHeight);
      const top = Math.max(0, Math.round(viewport?.offsetTop ?? 0));
      const active = deepActiveElement();
      const focused = focusedTextInput(active);
      const keyboardField = focused?.inputMode === 'none' ? null : focused;
      const mobile = root.dataset.deviceClass === 'mobile-touch';

      // Rotation/resizing to a different width invalidates the old normal height.
      if (window.innerWidth !== layoutWidth) {
        layoutWidth = window.innerWidth;
        normalHeight = layoutHeight;
        pendingAuxiliaryLayoutHeight = null;
        keyboardWasOpen = false;
        owner = null;
      }
      // A genuine same-width layout resize can publish its visual and
      // layout heights in either order (WebKit). Remember the changed
      // layout until both rectangles agree, rather than locking in a
      // transient visual-only contraction as a keyboard session. A real
      // visual-only keyboard never changes the layout height. The model
      // input's existing keyboard behavior is deliberately unchanged.
      const auxiliaryLayoutOwner = mobile && (keyboardField
        ? !keyboardField.hasAttribute('data-model-composer-input')
        : owner === 'auxiliary' || active instanceof HTMLIFrameElement);
      if (!auxiliaryLayoutOwner) pendingAuxiliaryLayoutHeight = null;
      else if (layoutHeight !== previousLayoutHeight) {
        // A taller real layout is already available to the model dock, even
        // if the visual viewport still reports its old, smaller height. Keep
        // that edge if a keyboard crop arrives before the two heights match.
        normalHeight = Math.max(normalHeight, layoutHeight);
        pendingAuxiliaryLayoutHeight = layoutHeight;
      }
      if (pendingAuxiliaryLayoutHeight === layoutHeight && height === layoutHeight && top === 0) {
        normalHeight = layoutHeight;
        pendingAuxiliaryLayoutHeight = null;
      }
      previousLayoutHeight=layoutHeight;
      const layoutBottom = Math.max(layoutHeight, normalHeight);
      const heightDrop = layoutBottom - height;
      // Only the actual model-writing textarea owns the model dock.
      // Focus inside a sandbox is opaque: classify its host as auxiliary
      // only if the browser reports a real viewport contraction.
      const candidate: KeyboardOwner | null = keyboardField
        ? keyboardField.hasAttribute('data-model-composer-input') ? 'model' : 'auxiliary'
        : active instanceof HTMLIFrameElement && heightDrop > 0 ? 'auxiliary' : null;
      if (!mobile) owner = null;
      else if (candidate) owner = candidate;
      else if (top === 0 && (heightDrop <= 0 || !previous?.visualKeyboardRect && height === layoutHeight)) owner = null;

      const keyboardOpen = mobile && Boolean(keyboardField || owner || keyboardWasOpen)
        && heightDrop > KEYBOARD_HEIGHT_THRESHOLD;
      keyboardWasOpen = keyboardOpen;

      // Keep the owner through the keyboard's closing frames and through
      // focus moving to a button. Auxiliary placement begins on the first
      // measured visual-only contraction, not after the 120px keyboard flag.
      const useVisualRect = Boolean(focused || keyboardOpen || mobile && owner && (heightDrop > 0 || top > 0));
      const effectiveHeight = useVisualRect ? height : layoutHeight;
      const effectiveTop = useVisualRect ? top : 0;
      const visualKeyboardRect = mobile && Boolean(owner) && useVisualRect && (heightDrop > 0 || top > 0);
      const offset = owner === 'auxiliary' && visualKeyboardRect
        ? Math.max(0, layoutBottom - (effectiveTop + effectiveHeight)) : 0;
      const modelLayoutHeight = owner === 'auxiliary' && visualKeyboardRect ? layoutBottom : null;
      const modelHeight = modelLayoutHeight ?? effectiveHeight;
      // Override responsive short-layout only for an auxiliary contraction.
      // Desktop and the normal/model keyboard retain the existing layout mode.
      const modelShort = modelLayoutHeight === null ? null : modelLayoutHeight <= 560 || layoutWidth <= 480;
      if (!keyboardField && !keyboardOpen && !owner) normalHeight = layoutHeight;

      if (previous?.height !== effectiveHeight) root.style.setProperty('--app-vh', `${effectiveHeight}px`);
      if (previous?.top !== effectiveTop) root.style.setProperty('--app-vv-top', `${effectiveTop}px`);
      if (previous?.keyboardOpen !== keyboardOpen) {
        if (keyboardOpen) root.dataset.keyboardOpen = 'true';
        else delete root.dataset.keyboardOpen;
      }
      if (previous?.owner !== owner) {
        if(owner)root.dataset.keyboardOwner = owner;
        else delete root.dataset.keyboardOwner;
      }
      if(previous?.visualKeyboardRect!==visualKeyboardRect){
        if(visualKeyboardRect)root.dataset.visualKeyboardRect='true';
        else delete root.dataset.visualKeyboardRect;
      }
      if(previous?.offset!==offset)root.style.setProperty('--model-composer-offset',`${offset}px`);
      if(previous?.modelShort!==modelShort){
        if(modelShort===null)delete root.dataset.modelComposerShort;
        else root.dataset.modelComposerShort=String(modelShort);
      }
      if(previous?.modelLayoutHeight!==modelLayoutHeight){
        if(modelLayoutHeight===null)root.style.removeProperty('--model-composer-layout-vh');
        else root.style.setProperty('--model-composer-layout-vh',`${modelLayoutHeight}px`);
      }
      if(previous?.modelHeight!==modelHeight){
        root.style.setProperty('--model-composer-vh',`${modelHeight}px`);
        // Measure the actual composer only after the single geometry owner
        // has published its height; direct aux/model focus changes also fit.
        window.dispatchEvent(new Event(MODEL_COMPOSER_VIEWPORT_EVENT));
      }
      // Recheck the active inline field after a tap and on keyboard/viewport
      // updates; a later shrink can hide a field that was visible at focus.
      if (mobile && focused && (
        previous?.focused !== focused || previous?.height !== effectiveHeight || previous?.top !== effectiveTop
      )) revealInlineAnswerInput(focused, effectiveTop, effectiveHeight);

      // Keep an editable modal field reachable without changing auth scrolling.
      if (keyboardOpen && focused?.closest('.modal-card') &&
          (previous?.height !== effectiveHeight || previous?.keyboardOpen !== keyboardOpen || previous?.focused !== focused)) {
        focused.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
      previous = { height: effectiveHeight, top: effectiveTop, keyboardOpen, focused, owner, modelHeight, offset, visualKeyboardRect, modelShort, modelLayoutHeight };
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
      if (!focusedTextInput()) { keyboardWasOpen = false; owner = null; }
      onResume();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted && !focusedTextInput()) { keyboardWasOpen = false; owner = null; }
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
      delete root.dataset.keyboardOwner;
      delete root.dataset.visualKeyboardRect;
      delete root.dataset.modelComposerShort;
      root.style.removeProperty('--model-composer-offset');
      root.style.removeProperty('--model-composer-vh');
      root.style.removeProperty('--model-composer-layout-vh');
    };
  }, []);
}
