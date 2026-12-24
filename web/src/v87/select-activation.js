import { useRef } from "react";

// The SDK selects on pointerup so a mouse can open, drag and release on an
// option. On touch/pen this removes the menu before the browser dispatches
// its compatibility mouse events, which can then hit a field underneath.
// Let the *same* option consume the native click before changing its value.
export function useSelectActivation(activate) {
  const waitingForClick = useRef(false);
  if (!activate) return {};
  return {
    onPointerDown: () => { waitingForClick.current = false; },
    onPointerCancel: () => { waitingForClick.current = false; },
    onPointerUp: event => {
      waitingForClick.current = event.pointerType === "touch" || event.pointerType === "pen";
      if (!waitingForClick.current) activate();
    },
    onClick: event => {
      // WebKit can report a touch-generated click as a mouse event.
      // An assistive click may instead arrive without any pointer events.
      if (waitingForClick.current || event.detail === 0) {
        waitingForClick.current = false;
        activate();
      }
    },
  };
}
