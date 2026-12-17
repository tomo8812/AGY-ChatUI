import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acceptBinding } from './cdp-adapter.mjs';
const page='https://artifact.invalid/.agy-verify-shell';
const room='https://artifact.invalid/fixture.html';
const base={
  root:'top',top:page,
  parents:new Map([['child','top'],['nested','child']]),
  contexts:new Map([[1,{name:'agy-cdp-probe-observer',isDefault:false,frame:'child'}],[2,{name:'',isDefault:true,frame:'child'}],[3,{name:'agy-cdp-probe-observer',isDefault:false,frame:'nested'}]]),
  urls:new Map([['child',room]])
};
const event=(overrides={})=>({name:'__agyCdpProbeWire',executionContextId:1,payload:JSON.stringify(['fixture-token','ready']),...overrides});
test('one trusted observer, verified target and direct child only',()=>{
 assert.deepEqual(acceptBinding(event(),base,room),['fixture-token','ready']);
 for(const executionContextId of [2,3,4])assert.equal(acceptBinding(event({executionContextId}),base,room),null);
 assert.equal(acceptBinding(event(),{...base,top:'https://example.invalid'},room),null);
 assert.equal(acceptBinding(event(),{...base,urls:new Map()},room),null);
});
test('safe bounded type protocol, no unexpected binding',()=>{
 assert.equal(acceptBinding(event({name:'unused'}),base,room),null);
 assert.equal(acceptBinding(event({payload:'[null]'}),base,room),null);
 assert.equal(acceptBinding(event({payload:JSON.stringify(['fixture-token','ready','x'.repeat(5000)])}),base,room),null);
 assert.equal(acceptBinding(event({payload:JSON.stringify(['fixture-token','other'])}),base,room),null);
});
