import { it,expect } from 'vitest';
import { createRequire } from 'node:module';
import { createNativeStoreBoundary } from '../../web/src/components/openui/nativeStoreBoundary';
import { nativeProgramBudget as check } from '../../web/src/components/openui/nativeProgramBudget';
const req=createRequire(new URL('../../web/package.json',import.meta.url));
type UpstreamStore=Parameters<ReturnType<typeof createNativeStoreBoundary>['decorate']>[0];
const {createStore}=req('@openuidev/lang-core') as {createStore:()=>UpstreamStore};
const program='root = Col([Text("項目: " + @Count($items)), Button("追加", @Set($items, @Append($items, "B")))])\n$items = ["A"]';
it('keeps the callback before writes, and never changes or emits a blocked update',()=>{
  let denied=0,events=0;const guard=createNativeStoreBoundary(program,()=>{denied++;});
  const original=createStore(),store=guard.decorate(original);store.subscribe(()=>events++);
  expect(check(program,false,{snapshot:{}}).ok).toBe(true);
  expect(check(program).ok).toBe(false);
  store.initialize({$items:['A']},{});store.set('$items',['A','B']);
  expect(original.getSnapshot()).toEqual({$items:['A','B']});expect(events).toBe(2);
  store.set('$items',['x'.repeat(4097)]);
  expect(denied).toBe(1);expect(guard.blocked()).toBe(true);expect(events).toBe(2);
  store.set('$items',['C']);expect(original.getSnapshot()).toEqual({$items:['A','B']});expect(events).toBe(2);
});
it('rejects invalid initialization, undeclared keys and type changes before commit',()=>{
  for(const value of [{'$items':5},{'$unexpected':true},{'$items':Array(10001).fill(1)}]){
    const original=createStore(),guard=createNativeStoreBoundary(program,()=>{});guard.decorate(original).initialize(value,{});
    expect(guard.blocked()).toBe(true);expect(original.getSnapshot()).toEqual({});
  }
  const original=createStore(),guard=createNativeStoreBoundary(program,()=>{});guard.decorate(original).initialize({$items:['A']},{$items:['unrequested']});
  expect(guard.blocked()).toBe(true);expect(original.getSnapshot()).toEqual({});
});
it('uses the actual proposed state when charging dependent loops, not the seed state',()=>{
  const p='root = Col([Grid(@Each($nums, "n", Text(n + ""))), Button("追加", @Set($nums, @Append($nums, 1)))])\n$nums = [1]';
  const original=createStore();const guard=createNativeStoreBoundary(p,()=>{});const store=guard.decorate(original);
  store.initialize({$nums:[1]},{});expect(guard.blocked()).toBe(false);
  store.set('$nums',[1,1]);expect(original.get('$nums')).toEqual([1,1]);
  store.set('$nums',Array(10001).fill(1));expect(guard.blocked()).toBe(true);expect(original.get('$nums')).toEqual([1,1]);
});
