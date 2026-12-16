import { useCallback, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { reloadStorageKey } from '../utils/channel';

export const webAccentChoices = [
  { id: 'neutral', label: '既定' },
  { id: 'green', label: 'グリーン' },
  { id: 'blue', label: 'ブルー' },
  { id: 'orange', label: 'オレンジ' },
  { id: 'pink', label: 'ピンク' },
  { id: 'violet', label: 'バイオレット' },
  { id: 'cyan', label: 'シアン' },
] as const;
export type WebAccent = typeof webAccentChoices[number]['id'];

const changeEvent = 'agy:web-accent-change';
const defaultAccent = (): WebAccent => 'neutral';

function isWebAccent(value: unknown): value is WebAccent {
  return webAccentChoices.some(option => option.id === value);
}

function readAccent(key: string | null): WebAccent {
  try {
    const stored = key ? window.localStorage.getItem(key) : null;
    return isWebAccent(stored) ? stored : defaultAccent();
  } catch {
    return defaultAccent();
  }
}

export function useWebAccent(ownerId: string | undefined) {
  // UI preferences should not bleed from stable into a mounted preview UI,
  // even when that preview uses the same authenticated backend.
  const key = ownerId ? reloadStorageKey('agy:web-accent:' + encodeURIComponent(ownerId)) : null;
  const currentKey = useRef(key);
  useLayoutEffect(() => {
    currentKey.current = key;
    return () => { currentKey.current = null; };
  }, [key]);

  const snapshot = useCallback(() => readAccent(key), [key]);
  const subscribe = useCallback((notify: () => void) => {
    if (!key) return () => {};
    const storage = (event: StorageEvent) => { if (event.key === key || event.key === null) notify(); };
    const local = (event: Event) => { if ((event as CustomEvent<string>).detail === key) notify(); };
    window.addEventListener('storage', storage);
    window.addEventListener(changeEvent, local);
    return () => {
      window.removeEventListener('storage', storage);
      window.removeEventListener(changeEvent, local);
    };
  }, [key]);
  const selected = useSyncExternalStore(subscribe, snapshot, defaultAccent);

  // Layout-scoped rules consume this only in desktop Web. A user or channel
  // switch must replace the effective preset before this shell paints.
  useLayoutEffect(() => {
    const { dataset } = document.documentElement;
    if (key && selected !== 'neutral') dataset.webAccent = selected;
    else delete dataset.webAccent;
    return () => { delete dataset.webAccent; };
  }, [key, selected]);

  const save = useCallback((accent: WebAccent): boolean => {
    if (!key || currentKey.current !== key || !isWebAccent(accent)) return false;
    try {
      if (accent === 'neutral') window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, accent);
    } catch {
      return false;
    }
    window.dispatchEvent(new CustomEvent(changeEvent, { detail: key }));
    return true;
  }, [key]);

  return { selected, save };
}
