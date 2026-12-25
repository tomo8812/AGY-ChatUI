// All modal entry points identify their existing content surface (or title).
// A dialog's own autofocus still delegates to its first control in Chromium.
// Set autofocus on the real, non-tabbable surface before the native open step
// so an editable field never receives a transient focus/keyboard event.
export function showAppModal(dialog: HTMLDialogElement, target = dialog.querySelector<HTMLElement>('[data-dialog-surface]')) {
  if (!target) throw new Error('Missing dialog focus surface');
  // Native dialogs remember the previously focused control and restore it on
  // close. Release it before opening; no control should be selected on return.
  releaseOwnedFocus(dialog.ownerDocument);
  target.autofocus = true;
  try { dialog.showModal(); }
  finally { target.autofocus = false; }
}

export function focusDialogSurface(from: HTMLElement | null) {
  from?.closest('dialog')?.querySelector<HTMLElement>('[data-dialog-surface]')?.focus({preventScroll:true});
}

/** A dismissed region releases its own remaining focus, never an outside field. */
export function releaseOwnedFocus(root: Element | Document | null) {
  if (!root) return;
  const active = (root instanceof Document ? root : root.ownerDocument).activeElement;
  if (root.contains(active) && (active instanceof HTMLElement || active instanceof SVGElement)) active.blur();
}
