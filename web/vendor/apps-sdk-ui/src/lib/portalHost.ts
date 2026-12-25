import { createContext } from "react"

// A viewer can supply its live top-layer host. Elsewhere Radix uses body.
export const PortalHost = createContext<HTMLElement | null>(null)
