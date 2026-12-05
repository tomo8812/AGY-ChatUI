import { useSyncExternalStore } from 'react';

const readTheme = () => typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark'
  ? 'dark' as const : 'light' as const;
const readInitialTheme = () => 'light' as const;

function subscribeTheme(callback: () => void): () => void {
  const observer = new MutationObserver(callback);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return () => observer.disconnect();
}

export function useRichTheme() {
  return useSyncExternalStore(subscribeTheme, readTheme, readInitialTheme);
}
