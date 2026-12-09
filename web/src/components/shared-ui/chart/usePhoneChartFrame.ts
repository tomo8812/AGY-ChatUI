import { useSyncExternalStore } from 'react';

const portrait = '(orientation: portrait)';
const forced = '(forced-colors: active)';
const off = () => false;
const noop = () => () => {};
const subscribers = new Set<() => void>();
let teardown: (() => void) | undefined;

function read() {
  const { layoutMode, deviceClass } = document.documentElement.dataset;
  return layoutMode === 'mobile' && deviceClass === 'mobile-touch' &&
    window.matchMedia(portrait).matches && !window.matchMedia(forced).matches;
}

function subscribe(callback: () => void) {
  subscribers.add(callback);
  if (!teardown) {
    const change = () => subscribers.forEach(notify => notify());
    const observer = new MutationObserver(change);
    observer.observe(document.documentElement, {
      attributes: true, attributeFilter: ['data-layout-mode', 'data-device-class'],
    });
    const queries = [window.matchMedia(portrait), window.matchMedia(forced)];
    for (const query of queries) query.addEventListener('change', change);
    teardown = () => {
      observer.disconnect();
      for (const query of queries) query.removeEventListener('change', change);
    };
  }
  return () => {
    subscribers.delete(callback);
    if (!subscribers.size) {
      teardown?.();
      teardown = undefined;
    }
  };
}

export function usePhoneChartFrame(eligible: boolean): boolean {
  return useSyncExternalStore(eligible ? subscribe : noop, eligible ? read : off, off);
}
