// CSS hover can remain true after a touch releases, including when a popup
// appeared beneath the finger. Track the input modality once, independently
// of viewport layout and the saved/keyboard selection state.
import { isMouseHoverMovement } from '../../../shared/pointer-hover';
export { isMouseHoverMovement };

export function installPointerHoverState(doc: Document = document) {
  const root = doc.documentElement;
  const hover = doc.defaultView?.matchMedia('(hover: hover) and (pointer: fine)');
  let usedPointer = false;
  const set = (enabled: boolean, input: string) => {
    const value = String(enabled);
    if (root.dataset.pointerHover !== value) root.dataset.pointerHover = value;
    if (root.dataset.pointerModality !== input) root.dataset.pointerModality = input;
  };
  set(Boolean(hover?.matches), hover?.matches ? "mouse" : "touch");
  hover?.addEventListener('change', () => { if (!usedPointer) set(hover.matches, hover.matches ? "mouse" : "touch"); });
  doc.addEventListener('pointerdown', event => {
    if (!event.isPrimary) return;
    usedPointer = true;
    set(event.pointerType === 'mouse', event.pointerType === 'mouse' ? 'mouse' : 'touch');
  }, { capture: true, passive: true });
  doc.addEventListener('keydown', event => {
    if (!['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) {
      usedPointer = true;
      // Keyboard navigation disables hover but does not change which
      // physical pointer owned the layout (e.g. an iPhone with a keyboard).
      set(false, root.dataset.pointerModality ?? 'touch');
    }
  }, { capture: true });
  doc.addEventListener('pointermove', event => {
    if (isMouseHoverMovement(event)) {
      usedPointer = true;
      set(true, "mouse");
    }
  }, { capture: true, passive: true });
}
