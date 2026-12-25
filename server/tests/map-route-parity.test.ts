import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRouteStore, validRouteKey } from '../../web/src/v87/route-profiles.mjs';

const key = '139.7,35.7;139.8,35.8';
const geometry = { type:'LineString', coordinates:[[139.7,35.7],[139.75,35.72],[139.8,35.8]] };
const response = () => ({ok:true, json:async()=>({code:'Ok',routes:[{geometry,distance:1500,duration:900}]})});
describe('automatic map routing', () => {
  afterEach(()=>vi.useRealTimers());
  it('coalesces visible demand, uses only validated modes/coordinates and caches real geometry', async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn(async (_url:string, _options:RequestInit) => response());
    const store = createRouteStore({fetcher});
    expect(validRouteKey([{lat:35.7,lng:139.7}])).toBe(false);
    store.acquire('foot','1,2');
    store.acquire('train',key);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).not.toHaveBeenCalled();
    const a=store.acquire('foot',key), b=store.acquire('foot',key);
    a();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0]).toContain('/routed-foot/route/v1/driving/');
    expect(fetcher.mock.calls[0][1]).toMatchObject({credentials:'omit',redirect:'error'});
    expect(store.current('foot|'+key).points).toEqual([[35.7,139.7],[35.72,139.75],[35.8,139.8]]);
    b();
    store.acquire('foot',key);
    await vi.advanceTimersByTimeAsync(2000);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('cancels stale lookups, drops queued modes and spaces starts without user clicks', async () => {
    vi.useFakeTimers();
    let finish!:()=>void;
    const fetcher=vi.fn(async (_url:string,_options:RequestInit)=>{
      if (!finish) await new Promise<void>(res=>{finish=res;});
      return response();
    });
    const store=createRouteStore({fetcher});
    const release=store.acquire('foot',key);
    await vi.advanceTimersByTimeAsync(0);
    const skip=store.acquire('bike',key);skip();
    store.acquire('car',key); release();
    expect(fetcher.mock.calls[0][1].signal!.aborted).toBe(true);
    finish();
    await vi.advanceTimersByTimeAsync(1099);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(store.current('foot|'+key).points).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[1][0]).toContain('/routed-car/');
    expect(store.current('car|'+key).points).toHaveLength(3);
  });
  it('honors throttling and never invents a line on error',async()=>{
    vi.useFakeTimers();
    const fetcher=vi.fn().mockResolvedValueOnce({ok:false,status:429,headers:new Headers({'retry-after':'3'})}).mockResolvedValue(response());
    const store=createRouteStore({fetcher});
    store.acquire('foot',key);store.acquire('bike',key);
    await vi.advanceTimersByTimeAsync(2999);
    expect(store.current('foot|'+key).state).toBe('error');
    expect(store.current('foot|'+key).points).toBeUndefined();
    expect(fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
