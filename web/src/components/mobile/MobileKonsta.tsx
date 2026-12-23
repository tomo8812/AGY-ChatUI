import { useSyncExternalStore, type PropsWithChildren } from 'react';
import { Root, useMobile } from '../../v87/chat.jsx';

const listeners = new Set<() => void>();
let observer: MutationObserver | undefined;
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!observer) {
    observer = new MutationObserver(() => listeners.forEach((notify) => notify()));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-layout-mode', 'data-theme'],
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
const dark = () => document.documentElement.dataset.theme === 'dark';
const fallback = () => false;

export const useMobileLayout = (): boolean => Boolean(useMobile());
export const useMobileDark = () => useSyncExternalStore(subscribe, dark, fallback);

export function MobileKonstaProvider({ children }: PropsWithChildren) {
  return <Root>{children}</Root>;
}
