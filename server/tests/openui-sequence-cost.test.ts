import {describe,expect,it} from 'vitest';
import type {ASTNode} from '@openuidev/lang-core';
import type {NativeCost as C,NativeCostContext} from '../../web/src/components/openui/nativeCostTypes';
import {nativeSequenceCost as estimate} from '../../web/src/components/openui/nativeSequenceCost';
const num=(n:number):C=>({kind:'number',chars:32,literal:n,min:n,max:n});
const str=(literal:string):C=>({kind:'string',chars:literal.length,literal});
const arr=(...items:C[]):C=>({kind:'other',chars:32,items,minItems:items.length});
const call=(name:string,...args:C[])=>({k:'Comp',name,fn:true,args:args.map(v=>({k:'Num',v}))} as unknown as Extract<ASTNode,{k:'Comp'}>);
function ctx(limit=1e6):NativeCostContext{return {walk:n=>(n as unknown as {v:C}).v,charge:(n,c=0)=>{if((limit-=n+c)<0)throw Error('limit');},limit:()=>{throw Error('limit');},reject:()=>{throw Error('shape');},join:xs=>xs.length===1?xs[0]:{kind:'other',chars:Math.max(...xs.map(x=>x.chars))}};}
describe('pinned OpenUI sequence estimates',()=>{
  it('splits trim/empty/default separators with the real upstream contract',()=>{expect(estimate(call('Split',str(' x, , y, ')),ctx())?.items?.map(v=>v.literal)).toEqual(['x','y']);expect(estimate(call('Split',str(' a'),str('')),ctx())?.items?.map(v=>v.literal)).toEqual(['a']);expect(estimate(call('Split',{kind:'string',chars:20},str('--')),ctx())?.items).toHaveLength(7);});
  it('preserves exact reverse positions but not shuffled positions',()=>{const a=arr(num(1),num(5));expect(estimate(call('Reverse',a),ctx())?.items?.[0].literal).toBe(5);expect(estimate(call('Shuffle',a),ctx())?.minItems).toBeUndefined();expect(estimate(call('Pick',arr(num(6))),ctx())?.literal).toBe(6);expect(estimate(call('Pick',arr()),ctx())?.literal).toBe(null);});
  it('bounds IndexOf and Unique including a nested comparable record',()=>{const nested:C={kind:'other',chars:32,fields:new Map([['name',str('sample')]])},a=arr(num(1),str('1'),nested);expect(estimate(call('IndexOf',a,nested),ctx())).toMatchObject({min:-1,max:2});expect(estimate(call('Unique',a),ctx())?.items).toHaveLength(3);expect(()=>estimate(call('IndexOf',a,nested),ctx(5))).toThrow('limit');});
  it('flattens one level preserving scalars and fixed positions',()=>{const a=arr(arr(num(1),arr(num(2))),num(3));const out=estimate(call('Flatten',a),ctx());expect(out?.minItems).toBe(3);expect(out?.items?.[1].items?.[0].literal).toBe(2);});
  it('chunks fixed arrays and upper-bounds unknown position/width',()=>{const a=arr(num(1),num(2),num(3));expect(estimate(call('Chunk',a,num(2)),ctx())?.items?.map(v=>v.items?.length)).toEqual([2,1]);expect(estimate(call('Chunk',a,{kind:'number',chars:32,min:1,max:2}),ctx())?.items).toHaveLength(3);expect(()=>estimate(call('Chunk',a,num(0)),ctx())).toThrow('shape');});
  it('declines oversized output and unknown shapes while deferring unknown functions',()=>{const nested=arr(...Array<C>(10000).fill(num(1)));expect(()=>estimate(call('Flatten',arr(nested,nested)),ctx())).toThrow('limit');expect(()=>estimate(call('Unique',arr({kind:'other',chars:32})),ctx())).toThrow('shape');expect(estimate(call('Unregistered',str('x')),ctx())).toBeUndefined();});
});
