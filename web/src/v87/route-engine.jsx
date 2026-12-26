import {useCallback, useEffect, useState, useSyncExternalStore} from 'react';
import {createRouteStore, validRouteKey, isTravelMode} from './route-profiles.mjs';
export {TRAVEL_MODES} from './route-profiles.mjs';
const routes = createRouteStore();
export function useTravelRoute(key, container) {
  const [mode, setMode] = useState('foot');
  const available = validRouteKey(key), id = available ? `${mode}|${key}` : '';
  const selectMode = useCallback(value => { if (isTravelMode(value)) setMode(value); }, []);
  const subscribe = useCallback(cb => routes.subscribe(id, cb), [id]);
  const current = useCallback(() => routes.current(id), [id]);
  const snapshot = useSyncExternalStore(subscribe, current, current);
  useEffect(() => {
    if (!available || !container.current) return;
    let release, disposed = false;
    const observer = new IntersectionObserver(([entry]) => {
      if (disposed) return;
      if (entry.isIntersecting && !release) release = routes.acquire(mode,key);
      else if (!entry.isIntersecting && release) { release(); release = undefined; }
    });
    observer.observe(container.current);
    return () => { disposed = true; observer.disconnect(); release?.(); };
  }, [available, mode, key, container]);
  return {...snapshot, mode, selectMode, available};
}
