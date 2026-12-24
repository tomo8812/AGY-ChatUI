import { useRef, type PointerEventHandler, type MouseEventHandler } from "react"

type ActivationHandlers = {
  onPointerDown?: PointerEventHandler
  onPointerCancel?: PointerEventHandler
  onPointerUp?: PointerEventHandler
  onClick?: MouseEventHandler
}

// Mouse open-drag-release remains native. Touch and pen consume the same
// option's compatibility click before closing, avoiding click-through.
export function useSelectActivation(activate?: () => void): ActivationHandlers {
  const waitingForClick = useRef(false)
  if (!activate) return {}
  return {
    onPointerDown: () => { waitingForClick.current = false },
    onPointerCancel: () => { waitingForClick.current = false },
    onPointerUp: (event) => {
      waitingForClick.current = event.pointerType === "touch" || event.pointerType === "pen"
      if (!waitingForClick.current) activate()
    },
    onClick: (event) => {
      if (waitingForClick.current || event.detail === 0) {
        waitingForClick.current = false
        activate()
      }
    },
  }
}
