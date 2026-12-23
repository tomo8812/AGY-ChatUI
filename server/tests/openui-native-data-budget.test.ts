import {it,expect} from 'vitest';
import {nativeProgramBudget as budget} from '../../web/src/components/openui/nativeProgramBudget';
const admit=(source:string,snapshot:Record<string,unknown>={})=>budget(source,false,{snapshot}).ok;
it('supports generic nested numerical sampling and six statistics without caching random draws',()=>{
  const src='root = Col([Text(@Format(@Stats(samples).stdev)), Button("draw",@Set($data,samples))])\n$data = []\nsamples = @Each(@Range(0,125),"sample",@Avg(@Each(@Range(0,15),"draw",@Random(0,1))))';
  expect(admit(src)).toBe(true);
  expect(admit(src.replace('125','9500'))).toBe(false);
});
it('keeps the expanded view limit independent from an expression reference chain',()=>{
  let p='node0 = Text("x")';for(let i=1;i<17;i++)p+='\nnode'+i+' = Col([node'+(i-1)+',node'+(i-1)+'])';
  expect(admit('root = Col([node16])\n'+p)).toBe(false);
  const deep=Array.from({length:34},(_,i)=>'v'+i+' = Col([v'+(i+1)+'])').join('\n');
  expect(admit('root = Col([v0])\n'+deep+'\nv34 = Text("x")')).toBe(false);
});
it('rechecks state-dependent work on the candidate snapshot',()=>{
  const src='root = Col(@Each(@Range(0,$width),"x",Text(@Format(x))))\n$width = 0';
  expect(admit(src,{$width:0})).toBe(true);
  expect(admit(src,{$width:128})).toBe(true);
  expect(admit(src,{$width:15000})).toBe(false);
});
it('retains live Unicode casing after an edit and handles an empty collection',()=>{
  const src='root = Col([Input($name),Text(@Upper($name)),Text(@Lower($name)),Text(@Capitalize($name))])\n$name = "Straße"';
  expect(admit(src)).toBe(true); expect(admit(src,{$name:'Straße ǰ'})).toBe(true);
  const xs='root = Col(@Each($items,"r",Text(r.title)))\n$items = []';
  expect(admit(xs)).toBe(true);expect(admit(xs,{$items:[{title:'Hello'}]})).toBe(true);
});

it('renders list and text transforms both before store initialization and after a field edit',()=>{
  const split='root = Col([Input($value),Text(@Count(@Split($value)))])\n$value = "a,b"';
  const reverse='root = Text(@Count(@Reverse($values)))\n$values = [1,2]';
  expect(admit(split)).toBe(true);expect(admit(split,{$value:'a,b,c'})).toBe(true);
  expect(admit(reverse)).toBe(true);expect(admit(reverse,{$values:[3,2,1]})).toBe(true);
  expect(admit(reverse,{$values:'wrong type'})).toBe(false);
});
