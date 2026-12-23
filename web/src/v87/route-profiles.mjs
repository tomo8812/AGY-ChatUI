// FOSSGIS selects the OSM routing graph via the service prefix, not the v1
// profile argument. The three endpoints are on the existing routing host.
export const TRAVEL_MODES = Object.freeze({
  foot: Object.freeze({label: '徒歩'}),
  bike: Object.freeze({label: '自転車'}),
  car: Object.freeze({label: '自動車'}),
});
export const isTravelMode = mode => Object.hasOwn(TRAVEL_MODES, mode);
const decimal = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i;
export function validRouteKey(key) {
  if (typeof key !== 'string' || !key.includes(';')) return false;
  return key.split(';').every(pair => {
    const p = pair.split(',');
    return p.length === 2 && p.every(s => decimal.test(s)) && Math.abs(+p[0]) <= 180 && Math.abs(+p[1]) <= 90;
  });
}
export function routeURL(mode, key) {
  if (!isTravelMode(mode) || !validRouteKey(key)) throw Error('Invalid mode or coordinates');
  return `https://routing.openstreetmap.de/routed-${mode}/route/v1/driving/${key}?overview=full&geometries=geojson&steps=false`;
}
export function decodeRoute(mode, route) {
  const {geometry, distance, duration} = route || {};
  const line = geometry?.coordinates;
  if (!isTravelMode(mode) || geometry?.type !== 'LineString' || !Array.isArray(line) ||
      line.length < 2 || line.length > 20000 || !line.every(p => Array.isArray(p) && p.length >= 2 &&
        Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90) ||
      !Number.isFinite(distance) || distance < 0 || !Number.isFinite(duration) || duration < 0) throw Error('Invalid route');
  const durationText = Math.max(1, Math.round(duration / 60)) + '分';
  const length = distance < 1000 ? Math.round(distance) + ' m' : (distance / 1000).toFixed(2) + ' km';
  return {state:'', durationText, label:`${TRAVEL_MODES[mode].label} 約${durationText} · ${length}`, points:line.map(([x,y]) => [y,x])};
}
const direct = state => Object.freeze({state, label:'地点間の直線'});
const idle = direct(''), loading = direct('loading'), error = direct('error'), wait = direct('wait');
const unavailable = Object.freeze({state:''});
export function createRouteStore(samples, {fetcher = (...args) => fetch(...args), now = Date.now} = {}) {
  const pinned = new Map(), entries = new Map(), listeners = new Map();
  let pending, nextStart = -Infinity;
  for (const {mode, key, route} of samples) pinned.set(`${mode}|${key}`, decodeRoute(mode, route));
  const current = id => !id ? unavailable : pinned.get(id) || entries.get(id) || idle;
  function publish(id, state) {
    if (current(id) === state) return;
    entries.delete(id);
    entries.set(id, state);
    // Never evict an in-flight entry. Fixtures are separate and always usable offline.
    let dropped;
    if (entries.size > 24) {
      dropped = [...entries.keys()].find(k => k !== pending?.id && k !== id);
      entries.delete(dropped);
    }
    for (const key of [id, dropped]) for (const callback of listeners.get(key) || []) callback();
  }
  return {
    current,
    subscribe(id, cb) {
      if (!id) return () => {};
      if (!listeners.has(id)) listeners.set(id, new Set());
      const set = listeners.get(id);
      set.add(cb);
      return () => { set.delete(cb); if (!set.size) listeners.delete(id); };
    },
    load(mode, key) {
      if (!isTravelMode(mode) || !validRouteKey(key)) return;
      const id = `${mode}|${key}`;
      if (current(id).points) return;
      if (pending?.id === id) return pending.promise;
      if (pending || now() < nextStart) { publish(id, wait); return; }
      nextStart = now() + 1100;
      const task = { id }; pending = task;
      publish(id, loading);
      task.promise = (async () => {
        try {
          const res = await fetcher(routeURL(mode, key), {credentials:'omit', redirect:'error', referrerPolicy:'origin', signal:AbortSignal.timeout(10000)});
          if (!res.ok) throw Error('Route search failed');
          const result = await res.json();
          if (result?.code !== 'Ok') throw Error('No route');
          publish(id, decodeRoute(mode, result.routes?.[0]));
        } catch { publish(id, error); }
        finally { pending = undefined; }
      })();
      return task.promise;
    },
  };
}
