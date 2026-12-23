import {describe,expect,it} from 'vitest';
import {nativeProgramBudget} from '../../web/src/components/openui/nativeProgramBudget';
const rule=(name:string,args:string,state:string,extra='')=>'root = Form(['+name+'('+args+')])\n$v = '+state+extra;
const admitted=(p:string,s:Record<string,unknown>={})=>nativeProgramBudget(p,false,{snapshot:s}).ok;
describe('pinned field rules in native answer admission',()=>{
  for(const [name,args,state] of [
    ['Input','$v,"name",null,null','""'],['TextArea','$v,"name",null,4','""'],
    ['Checkbox','$v,"done",true','false'],['DatePicker','$v,"date",null,null','""'],
    ['Select','$v,["A","B"],"choice","Choose"','"A"'],['RadioGroup','$v,["A","B"],"choice","cards"','"A"'],
  ])it(name+' accepts its documented trailing arguments',()=>{
    expect(admitted(rule(name,args+',{required:true}',state))).toBe(true);
    expect(admitted(rule(name,args+',{required:true},true',state))).toBe(name==='Input'||name==='TextArea'||name==='Checkbox'||name==='DatePicker'||name==='Select');
    expect(admitted(rule(name,args+',{required:true},true,false',state))).toBe(name==='DatePicker');
    expect(admitted(rule(name,args+',{unregistered:true}',state))).toBe(false);
  });
  it('accepts only a literal boolean or null after the Select validation rules',()=>{
    const mk=(tail:string,extra='')=>rule('Select','$v,["A","B"],"choice","Choose",{required:true}'+tail,'"A"',extra);
    for(const tail of ['',',true',',false',',null'])expect(admitted(mk(tail))).toBe(true);
    for(const tail of [',"true"',',1',',[]',',{disabled:true}',',true,null'])expect(admitted(mk(tail))).toBe(false);
    expect(admitted(mk(',$locked','\n$locked = true'))).toBe(false);
    expect(admitted(rule('Select','$v,["A","B"],"choice","Choose",true','"A"'))).toBe(false);
  });
  it('admits only an optional boolean Input disabled value without changing other field contracts',()=>{
    const mk=(disabled:string,extra='')=>rule('Input','$v,"name","text",null,{required:true}'+disabled,'"abc"',extra);
    for(const v of ['',',true',',false',',null'])expect(admitted(mk(v))).toBe(true);
    expect(admitted(mk(',$locked','\n$locked = true'),{'$locked':false})).toBe(true);
    for(const v of [',"true"',',1',',[]',',{flag:true}',',true,false'])expect(admitted(mk(v))).toBe(false);
    expect(admitted(mk(',$locked','\n$locked = "true"'))).toBe(false);
  });
  it('checks known scalar validator types and bounded pattern work',()=>{
    const mk=(rules:string)=>rule('Input','$v,"name","text",null,'+rules,'"abc"');
    for(const r of ['{email:true,url:false,numeric:false,min:0,max:200,minLength:1,maxLength:60}',
      '{pattern:"^[A-Z0-9]+$"}','{pattern:"^ABC[0-9]{3}$"}','{pattern:"text"}'])expect(admitted(mk(r))).toBe(true);
    for(const r of ['{required:"true"}','{minLength:"2"}','{pattern:42}','{pattern:"[A-Z"}','{pattern:"(ab|cd)"}'])expect(admitted(mk(r))).toBe(false);
    expect(admitted(mk('{pattern:$v}'))).toBe(false);
    expect(admitted(mk('{email:true}'),{'$v':'x'.repeat(4096)})).toBe(false);
  });
});
