// Admits the remaining pinned intelligent-ui sequence functions, using their
// real shapes/work in lists.ts, text.ts and helpers.same(), not a model name.
import type {ASTNode} from '@openuidev/lang-core';
import type {NativeCost as C,NativeCostContext as Ctx} from './nativeCostTypes';

const MAX=10_000; // intelligent-ui/functions/helpers.ts MAX_ITEMS
const nil: C={kind:'other',chars:4,literal:null,missing:true};
const list=(items:readonly C[],minItems?:number):C=>({kind:'other',items,minItems,chars:items.reduce((n,x)=>n+x.chars,0)});
function members(src:C,c:Ctx):readonly C[]{if(!src.items||src.missing)return c.reject();if(src.items.length>MAX)return c.limit();return src.items;}
function sameWork(v:C,c:Ctx):number{
  // Pinned equality checks array members / own object keys recursively. An
  // abstract 'other' with no proven shape might hide an arbitrary subtree.
  c.charge(1);
  if(v.items)return 1+v.items.reduce((n,x)=>n+sameWork(x,c),0);
  if(v.fields){let n=1;for(const [key,val] of v.fields)n+=key.length+sameWork(val,c);return n;}
  if(v.kind==='other'&&v.literal!==null)return c.reject();
  return 1+v.chars;
}
export function nativeSequenceCost(n:Extract<ASTNode,{k:'Comp'}>,c:Ctx):C|undefined{
  if(!n.fn||!['Chunk','Flatten','IndexOf','Pick','Reverse','Shuffle','Split','Unique'].includes(n.name))return undefined;
  const [lo,hi]=(n.name==='Split'?[1,2]:n.name==='IndexOf'||n.name==='Chunk'?[2,2]:[1,1]);
  if(n.args.length<lo||n.args.length>hi)return c.reject();
  const src=c.walk(n.args[0]);
  // Required input may still be absent before upstream store initialization.
  // callFunction then returns null without invoking the function. Prove its
  // work for the *present* alternative and retain null in the output shape.
  if(src.missing&&(src.items||src.kind==='string')){
    const present={...src,missing:false};
    const result=sequence(n,c,present);
    if(!result)return undefined;
    const out:C={...result,missing:true};
    delete out.literal;delete out.domain;
    if(out.items)out.minItems=0;
    if(out.kind==='number'){if(out.min!==undefined)out.min=Math.min(0,out.min);if(out.max!==undefined)out.max=Math.max(0,out.max);}
    if(out.kind==='string')out.chars=Math.max(4,out.chars);
    return out;
  }
  return sequence(n,c,src);
}
function sequence(n:Extract<ASTNode,{k:'Comp'}>,c:Ctx,src:C):C|undefined{
  if(n.name==='Split'){
    const sep:C=n.args[1]?c.walk(n.args[1]):{kind:'string',chars:1,literal:','};
    if(src.kind!=='string'||src.missing||sep.kind!=='string'||sep.missing)return c.reject();
    c.charge(1+src.chars*(sep.chars+1),src.chars);
    if(typeof src.literal==='string'&&typeof sep.literal==='string'){
      const ss=src.literal.split(sep.literal).map(v=>v.trim()).filter(v=>v!=='');
      if(ss.length>MAX)return c.limit();
      c.charge(ss.length);return list(ss.map(v=>({kind:'string',chars:v.length,literal:v})),ss.length);
    }
    // Each retained fragment is nonempty. All fragments together cannot be
    // longer than the input. The individual bound is needed by indexed reads.
    const max=typeof sep.literal==='string'&&sep.literal.length>0?Math.min(src.chars,1+Math.floor(src.chars/(1+sep.literal.length))):src.chars;
    if(max>MAX)return c.limit();c.charge(max);
    return {kind:'other',chars:src.chars,items:Array<C>(max).fill({kind:'string',chars:sep.literal===''?1:src.chars})};
  }
  const xs=members(src,c);c.charge(1+xs.length);
  const fixed=src.minItems===xs.length;
  switch(n.name){
    case 'Reverse':return list([...xs].reverse(),fixed?xs.length:undefined);
    case 'Shuffle':{
      if(!xs.length)return list([],0);
      // A random permutation preserves total cardinality, not each position.
      // Do not give indexed reads an exact-position proof.
      return list(xs);
    }
    case 'Pick':return xs.length?c.join((src.minItems??0)>0?xs:[...xs,nil]):nil;
    case 'IndexOf':{
      const needle=c.walk(n.args[1]);const t=sameWork(needle,c);
      for(const x of xs)c.charge(t+sameWork(x,c));
      return {kind:'number',chars:32,min:-1,max:xs.length-1};
    }
    case 'Unique':{
      let objects=0,structure=0;for(const x of xs){
        if(x.items||x.fields){objects++;structure+=sameWork(x,c);}
        else if(x.kind==='other'&&x.literal!==null)return c.reject();
        else c.charge(1+x.chars); // primitives are hashed by String(item)
      }
      c.charge(objects*structure*2);
      // Order is preserved but an input position may have disappeared.
      return list(xs);
    }
    case 'Flatten':{
      let len=0;let allFixed=fixed;for(const x of xs){
        if(x.items){if(x.missing)return c.reject();len+=x.items.length;allFixed=allFixed&&x.minItems===x.items.length;}
        else if(x.kind==='other'&&x.literal!==null&&!x.fields)return c.reject();else len++;
        if(len>MAX)return c.limit();
      }
      c.charge(len);const out:C[]=[];
      for(const x of xs){if(x.items)for(const item of x.items)out.push(item);else out.push(x);}
      return list(out,allFixed?out.length:undefined);
    }
    case 'Chunk':{
      const size=c.walk(n.args[1]);const mn=size.min??size.literal,mx=size.max??size.literal;
      if(size.kind!=='number'||size.missing||typeof mn!=='number'||typeof mx!=='number'||!Number.isFinite(mn)||!Number.isFinite(mx)||mn<1||mx<mn)return c.reject();
      const small=Math.trunc(mn),large=Math.trunc(mx),count=Math.ceil(xs.length/small);
      if(!xs.length)return list([],0);
      if(small===large&&fixed){
        c.charge(count+xs.length);const out:C[]=[];for(let i=0;i<xs.length;i+=small){const group=xs.slice(i,i+small);out.push(list(group,group.length));}
        return list(out,count);
      }
      // Filtered bounds are not position-preserving. For a dynamic valid
      // width any source member may be present, bounded by the input length.
      const width=Math.min(xs.length,large);c.charge(count*width+count);
      const group=list(Array<C>(width).fill(c.join(xs)));return list(Array<C>(count).fill(group));
    }
  }
}
