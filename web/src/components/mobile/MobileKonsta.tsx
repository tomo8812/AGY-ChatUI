import { useSyncExternalStore, type PropsWithChildren } from 'react';
import { KonstaProvider } from 'konsta/react';
import '../openui/mobile/konsta-ios.generated.css';

// Layout and appearance are already resolved by AGY (including desktop zoom).
// One observer serves all responsive controls, including portals to document.body.
const listeners = new Set<() => void>();
let observer: MutationObserver | undefined;
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!observer) {
    observer = new MutationObserver(() => listeners.forEach(notify => notify()));
    observer.observe(document.documentElement, {
      attributes: true, attributeFilter: ['data-layout-mode', 'data-theme'],
    });
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      observer?.disconnect();
      observer = undefined;
    }
  };
}
const mobile = () => document.documentElement.dataset.layoutMode === 'mobile';
const dark = () => document.documentElement.dataset.theme === 'dark';
const fallback = () => false;
export const useMobileLayout = () => useSyncExternalStore(subscribe, mobile, fallback);
export const useMobileDark = () => useSyncExternalStore(subscribe, dark, fallback);

export function MobileKonstaProvider({ children }: PropsWithChildren) {
  // A React context, not a conditional DOM wrapper: resizing cannot reset a draft.
  return <KonstaProvider theme="ios" dark={useMobileDark()}>{children}</KonstaProvider>;
}
