import {describe,it,expect} from 'vitest';
import {nativeScalarCost} from '../../web/src/components/openui/nativeScalarCost';
import type {NativeCost,NativeCostContext} from '../../web/src/components/openui/nativeCostTypes';
// The scalar transfer takes the pinned AST discriminant and already-proven
// argument bounds. No renderer, filesystem or network is used in these tests.
type Node=Parameters<typeof nativeScalarCost>[0];
const n=(v:number):NativeCost=>({kind:'number',chars:32,literal:v,min:v,max:v});
const s=(v:string):NativeCost=>({kind:'string',chars:v.length,literal:v});
function call(name:string, values:NativeCost[],fn=true,onCharge?:(steps:number,chars:number)=>void){
 const args=values.map((_,i)=>({k:'Num' as const,v:i}));
 const ctx:NativeCostContext={walk:node=>values[(node as {v:number}).v],
  charge:(steps,chars=0)=>{if(steps>100000||chars>4096)throw Error('limit');onCharge?.(steps,chars)},reject:()=>{throw Error('reject')},limit:()=>{throw Error('limit')},
  join:xs=>xs.reduce((a,b)=>a.chars>=b.chars?a:b)};
 return nativeScalarCost({k:'Comp',name,args,...(fn?{fn:true}:{})} as Node,ctx);
}
describe('native scalar cost: pinned builtin vs library ABI',()=>{
 it('keeps registered function kinds distinct and rejects incorrect shapes',()=>{
  expect(call('Ceil',[n(1)],false)?.kind).toBe('number');expect(call('Ceil',[n(1)])).toBeUndefined();
  expect(call('Pow',[n(2),n(10)])?.kind).toBe('number');expect(call('Pow',[n(2),n(10)],false)).toBeUndefined();
  expect(()=>call('Round',[{kind:'other',chars:8,items:[n(1)]}],false)).toThrow('reject');
  expect(call('toString',[],true)).toBeUndefined();
 });
 it('bounds text growth including padding, case mapping and repeated replacement',()=>{
  expect(call('Pad',[s('7'),n(5e6)])?.chars).toBe(1000);expect(call('Upper',[s('ß')])?.chars).toBe(2);
  expect(()=>call('Lower',[{kind:'string',chars:4096}])).toThrow('reject');
  expect(call('Replace',[s('aaaa'),s('aa'),s('BBB')])?.chars).toBe(6);
  expect(()=>call('Replace',[s('a'.repeat(4096)),s('a'),s('bbb')])).toThrow('limit');
 });
 it('charges locale formats and does not infer arbitrary dynamic clamp bounds',()=>{
  expect(call('Format',[n(Number.MAX_VALUE),s('currency'),n(10),s('JPY')])!.chars).toBeGreaterThan(415);
  expect(call('Format',[n(1234),s('currency'),n(2),s('JPY')])?.chars).toBeLessThan(48);
  expect(call('Format',[{kind:'number',chars:32}])?.chars).toBe(512);
  expect(call('Clamp',[n(9),n(1),n(4)])?.max).toBe(4);
  expect(call('Clamp',[n(9),{kind:'number',chars:32},n(4)])?.max).toBeUndefined();
  let steps=0;call('Pow',[n(123),n(4)],true,k=>{steps+=k});expect(steps).toBe(1);
  let textSteps=0;call('Trim',[{kind:'string',chars:1024}],true,k=>{textSteps+=k});expect(textSteps).toBeGreaterThanOrEqual(1024);
  expect(call('Today',[])?.chars).toBe(10);expect(call('MixColor',[s('#000'),s('#fff'),n(.5)])?.chars).toBe(7);
 });
});
