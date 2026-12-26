// A pointer enter/zero-displacement move can be synthesized when an overlay
// opens under a stationary pointer. Only actual mouse motion changes hover.
export function isMouseHoverMovement(event: { pointerType: string; movementX: number; movementY: number }) {
  return event.pointerType === 'mouse' && Boolean(event.movementX || event.movementY);
}
