import {expect,it} from 'vitest';
import {readFileSync} from 'node:fs';
import {createRendererStore} from '../../web/vendor/openui-react-lang/src/hooks/useOpenUIState';
import {agyStoreBoundaryRevision} from '../../web/vendor/openui-react-lang/src/index';
import {createNativeStoreBoundary,storeGuardKey} from '../../web/src/components/openui/nativeStoreBoundary';

it('uses the source renderer store seam and preserves the exact native guard',()=>{
  expect(agyStoreBoundaryRevision).toBe(1);
  const code=readFileSync(new URL('../../web/vendor/openui-react-lang/src/hooks/useOpenUIState.ts',import.meta.url),'utf8');
  expect(code.match(/createStore\(\)/g)).toHaveLength(1);
  expect(code).toContain('useMemo<Store>(() => createRendererStore(library), [])');
  let called=0;
  const program='root = Text("ok")';
  const guard=createNativeStoreBoundary(program,()=>called++);
  const library=Object.create(null);
  Object.defineProperty(library,storeGuardKey,{value:guard.decorate});
  const store=createRendererStore(library);
  store.initialize({},{$unexpected:'bad'});
  expect(guard.blocked()).toBe(true);
  expect(store.getSnapshot()).toEqual({});
  expect(called).toBe(1);
  const unguarded=createRendererStore({});
  unguarded.initialize({},{$allowed:1});
  expect(unguarded.getSnapshot()).toEqual({$allowed:1});
});
