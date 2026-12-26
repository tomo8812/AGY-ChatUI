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
const idle = Object.freeze({state:'idle', label:'経路未確認'});
const loading = Object.freeze({state:'loading', label:'経路を検索中…'});
const failed = Object.freeze({state:'error', label:'経路を取得できませんでした'});
const unavailable = Object.freeze({state:''});

// Consumers own demand, not fetches. The visible maps share one FIFO, one
// request at a time and a bounded result cache; changing mode releases demand.
export function createRouteStore({fetcher = (...args) => fetch(...args), now = Date.now} = {}) {
  const entries = new Map(), listeners = new Map(), consumers = new Map(), queue = new Map();
  let active, timer, nextStart = 0;
  const current = id => id ? entries.get(id)?.value ?? idle : unavailable;
  function publish(id, value, retryable = false) {
    entries.delete(id);
    if (value !== idle) entries.set(id, {value, at:now(), retryable});
    for (const cb of listeners.get(id) || []) cb();
    // Never evict a result with visible consumers.
    trim();
  }
  function trim() {
    for (const key of entries.keys()) {
      if (entries.size <= 24) break;
      if (!consumers.has(key)) {
        entries.delete(key);
        for (const cb of listeners.get(key) || []) cb();
      }
    }
  }
  function schedule() {
    if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
    if (active || !queue.size) return;
    // Waiting retries cannot block unrelated ready jobs. The global rate
    // limit still applies to every request, including retry attempts.
    const earliest = Math.min(...Array.from(queue.values(), job => job.readyAt));
    timer = setTimeout(start, Math.min(2147483647, Math.max(0, Math.max(nextStart, earliest) - now())));
  }
  async function start() {
    timer = undefined;
    if (active || !queue.size) return;
    if (now() < nextStart) { schedule(); return; }
    const ready = Array.from(queue).find(([,job]) => job.readyAt <= now());
    if (!ready) { schedule(); return; }
    const [id, {mode, key, attempt}] = ready;
    queue.delete(id);
    const controller = new AbortController();
    const task = {id, controller, cancelled:false, timedOut:false};
    active = task;
    nextStart = now() + 1100;
    publish(id, loading);
    const timeout = setTimeout(() => { task.timedOut = true; controller.abort(); }, 10000);
    let retryable = true; // transport/network failure before receiving a response
    try {
      const res = await fetcher(routeURL(mode,key), {credentials:'omit', redirect:'error', referrerPolicy:'origin', signal:controller.signal});
      if (!res.ok) {
        retryable = res.status === 408 || res.status === 425 || res.status === 429 || res.status >= 500;
        if (res.status === 429 || res.status === 503 && res.headers?.has?.('retry-after')) {
          const after = res.headers?.get('retry-after');
          const retryAt = after && /^\d+$/.test(after) ? now() + Number(after) * 1000 : Date.parse(after || '');
          nextStart = Math.max(nextStart, Number.isFinite(retryAt) ? retryAt : now() + 60000);
        }
        throw Error('Route search failed');
      }
      retryable = false; // syntactically invalid payloads or NoRoute are not transient
      const data = await res.json();
      if (controller.signal.aborted || data?.code !== 'Ok') throw Error('No route');
      if (!task.cancelled && consumers.has(id)) publish(id, decodeRoute(mode, data.routes?.[0]));
    } catch {
      if (!task.cancelled && consumers.has(id) && !queue.has(id)) {
        const transient = retryable || task.timedOut;
        // A still-visible map may recover automatically, but only twice
        // after its first transient failure. Respect shared Retry-After.
        if (transient && attempt < 2) {
          const delay = attempt === 0 ? 3000 : 15000;
          queue.set(id, {mode,key,attempt:attempt+1,readyAt:now()+delay});
        }
        publish(id, failed, transient);
      }
    } finally {
      clearTimeout(timeout);
      active = undefined;
      schedule();
    }
  }
  return {
    current,
    subscribe(id, cb) {
      if (!id) return () => {};
      if (!listeners.has(id)) listeners.set(id,new Set());
      const callbacks = listeners.get(id);
      callbacks.add(cb);
      return () => { callbacks.delete(cb); if (!callbacks.size) listeners.delete(id); trim(); };
    },
    acquire(mode, key) {
      if (!isTravelMode(mode) || !validRouteKey(key)) return () => {};
      const id = mode + '|' + key;
      consumers.set(id, (consumers.get(id) || 0) + 1);
      const snapshot = current(id);
      const recorded = entries.get(id);
      if (!queue.has(id) && (snapshot === idle || snapshot === failed && recorded?.retryable && now() - recorded.at >= 30000)) {
        queue.set(id,{mode,key,attempt:0,readyAt:now()});
        publish(id, loading);
        schedule();
      }
      return () => {
        const left = (consumers.get(id) || 0) - 1;
        if (left > 0) { consumers.set(id,left); return; }
        consumers.delete(id);
        const queued = queue.delete(id);
        if (active?.id === id) {
          active.cancelled = true;
          active.controller.abort();
        }
        if (current(id) === loading || queued && current(id) === failed) publish(id,idle);
        trim();
        schedule();
      };
    },
  };
}
