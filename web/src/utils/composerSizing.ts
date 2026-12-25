export const MODEL_COMPOSER_VIEWPORT_EVENT = 'agy:model-composer-viewport';
const unzoomedViewportHeights = new WeakMap<HTMLTextAreaElement, number>();

/** Size the composer to its text; keep the pre-pinch layout when only the visual viewport changes. */
export function bindComposerSizing(el: HTMLTextAreaElement): () => void {
  const win = el.ownerDocument.defaultView;
  if (!win) return () => {};

  const viewport = win.visualViewport;
  const unzoomed = () => !viewport || viewport.scale === 1;
  let active = true;
  let width = el.clientWidth;
  const fit = () => {
    if (!active) return;
    if (unzoomed()) {
      const ownedHeight = parseFloat(el.ownerDocument.documentElement.style.getPropertyValue('--model-composer-vh'));
      unzoomedViewportHeights.set(el, ownedHeight || viewport?.height || win.innerHeight);
    }
    const viewportHeight = unzoomedViewportHeights.get(el) ?? win.innerHeight;
    const maxHeight = Math.min(180, Math.max(68, Math.floor(viewportHeight * 0.22)));
    // Measure without a scrollbar taking away wrapping space.
    const previousScroll = el.scrollTop;
    el.style.overflowY = 'hidden';
    el.style.height = '0px';
    el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`;
    const overflow = el.value.length > 0 && el.scrollHeight > el.clientHeight;
    el.style.overflowY = overflow ? 'auto' : 'hidden';
    el.scrollTop = overflow ? previousScroll : 0;
  };

  const onResize = () => { if (unzoomed()) fit(); };
  // Width also changes when the desktop sidebar opens/closes, outside window resize.
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
    const nextWidth = el.clientWidth;
    if (nextWidth === width || !unzoomed()) return;
    width = nextWidth;
    fit();
  }) : undefined;
  fit();
  observer?.observe(el);
  win.addEventListener('resize', onResize);
  viewport?.addEventListener('resize', onResize);
  win.addEventListener(MODEL_COMPOSER_VIEWPORT_EVENT, onResize);
  return () => {
    active = false;
    observer?.disconnect();
    win.removeEventListener('resize', onResize);
    viewport?.removeEventListener('resize', onResize);
    win.removeEventListener(MODEL_COMPOSER_VIEWPORT_EVENT, onResize);
  };
}
