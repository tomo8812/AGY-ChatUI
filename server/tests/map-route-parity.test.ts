import { describe, expect, it } from 'vitest';
import { createRouteStore, validRouteKey } from '../../web/src/v87/route-profiles.mjs';

describe('v87 map routing', () => {
  it('only makes an explicit valid lookup and preserves the returned route geometry', async () => {
    const key = '139.7,35.7;139.8,35.8';
    const calls: Array<{url: string; options: RequestInit}> = [];
    const store = createRouteStore([], { fetcher: async (url: string, options: RequestInit) => {
      calls.push({url, options});
      return {ok: true, json: async () => ({code: 'Ok', routes: [{
        geometry: {type: 'LineString', coordinates: [[139.7,35.7],[139.75,35.72],[139.8,35.8]]},
        distance: 1500, duration: 900,
      }]})};
    }});
    expect(validRouteKey(key)).toBe(true);
    expect(validRouteKey([{lat: 35.7, lng: 139.7}])).toBe(false);
    expect(store.current(`foot|${key}`).points).toBeUndefined();
    expect(calls).toHaveLength(0);
    await store.load('foot', key);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toContain('/routed-foot/route/v1/driving/');
    expect(calls[0]!.options.credentials).toBe('omit');
    expect(calls[0]!.options.redirect).toBe('error');
    expect(store.current(`foot|${key}`).points).toEqual([[35.7,139.7],[35.72,139.75],[35.8,139.8]]);
    await store.load('foot', key);
    await store.load('foot', '1,2');
    await store.load('train', key);
    expect(calls).toHaveLength(1);
  });
});
