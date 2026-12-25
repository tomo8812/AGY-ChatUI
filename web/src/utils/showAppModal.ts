// All modal entry points identify their existing content surface (or title).
// A dialog's own autofocus still delegates to its first control in Chromium.
// Set autofocus on the real, non-tabbable surface before the native open step
// so an editable field never receives a transient focus/keyboard event.
export function showAppModal(dialog: HTMLDialogElement, target = dialog.querySelector<HTMLElement>('[data-dialog-surface]')) {
  if (!target) throw new Error('Missing dialog focus surface');
  target.autofocus = true;
  try { dialog.showModal(); }
  finally { target.autofocus = false; }
}

export function focusDialogSurface(from: HTMLElement | null) {
  from?.closest('dialog')?.querySelector<HTMLElement>('[data-dialog-surface]')?.focus({preventScroll:true});
}
