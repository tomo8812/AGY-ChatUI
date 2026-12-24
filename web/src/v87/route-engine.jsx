import {useCallback, useState, useSyncExternalStore} from 'react';
import {createRouteStore, validRouteKey, isTravelMode} from './route-profiles.mjs';
export {TRAVEL_MODES} from './route-profiles.mjs';
const routes = createRouteStore([]);
export function useTravelRoute(key) {
  const [mode, setMode] = useState('foot');
  const available = validRouteKey(key), id = available ? `${mode}|${key}` : '';
  const selectMode = useCallback(value => { if (isTravelMode(value)) setMode(value); }, []);
  const subscribe = useCallback(cb => routes.subscribe(id, cb), [id]);
  const current = useCallback(() => routes.current(id), [id]);
  const snapshot = useSyncExternalStore(subscribe, current, current);
  const load = useCallback(() => routes.load(mode, key), [mode, key]);
  return {...snapshot, mode, selectMode, available, load};
}
