import {nativeQueryCost} from './nativeQueryCost';
import type { ASTNode } from '@openuidev/lang-core';
import type { NativeCost, NativeCostContext } from './nativeCostTypes';

// These are upper bounds, never estimates of the actual value. No operation
// receives a list with unproved size and no nested equality is charged as a
// constant-time operation. Upstream list-returning functions cap at 10,000.
const MAX_ITEMS = 10_000;
const scalar=(kind:NativeCost['kind'],chars=32):NativeCost=>({kind,chars});
const primitive=(x:NativeCost)=>x.kind==='number'||x.kind==='string'||x.kind==='boolean';
function list(x:NativeCost,ctx:NativeCostContext):readonly NativeCost[] {
  if(!x.items) return ctx.reject();
  if(x.items.length>MAX_ITEMS) return ctx.limit();
  return x.items;
}
function chargeItems(xs:readonly NativeCost[],ctx:NativeCostContext, multiplier=1):void {
  // Pinned list functions clone/validate the top-level array, not recursively
  // clone nested values. Traversing/producing their shapes is charged by walk.
  ctx.charge(Math.max(1,xs.length*multiplier));
}

function array(xs:readonly NativeCost[]):NativeCost {return {kind:'other',chars:xs.reduce((n,x)=>n+x.chars,0),items:xs};}
// Upstream read() traverses literal dot-paths. Permit only known own fields;
// missing or prototype-derived properties are not a proven value.
function fieldOf(item:NativeCost,path:string,ctx:NativeCostContext):NativeCost {
  if(path==='')return item;
  let cur=item;for(const key of path.split('.')){
    if(!key||key in Object.prototype||key==='prototype'||!cur.fields?.has(key))return ctx.reject();
    cur=cur.fields.get(key)!;if(cur.missing)return ctx.reject();
  }return cur;
}
function valuesOf(xs:readonly NativeCost[],field:string,ctx:NativeCostContext):NativeCost[] {
  // Resolving a dot path costs work for every row. Charge before mapping or
  // traversing; rejects expensive expressions before they allocate an array.
  ctx.charge(Math.max(1,xs.length*(field.length+1)));
  return xs.map(x=>fieldOf(x,field,ctx));
}
function fieldPath(cost:NativeCost,ctx:NativeCostContext):string {
  if(typeof cost.literal!=='string'||cost.missing)return ctx.reject();
  return cost.literal;
}
function number(x:NativeCost|undefined,ctx:NativeCostContext):NativeCost {
  if(!x||x.kind!=='number') return ctx.reject();return x;
}
function bounds(x:NativeCost,ctx:NativeCostContext):[number,number] {
  if(typeof x.literal==='number'&&Number.isFinite(x.literal))return [x.literal,x.literal];
  if(typeof x.min==='number'&&typeof x.max==='number'&&Number.isFinite(x.min)&&Number.isFinite(x.max)&&x.min<=x.max)return [x.min,x.max];
  return ctx.reject();
}

/** Recognized only for the pinned OpenUI function contracts. `undefined`
 * means the caller must apply a different rule, not allow the call. */
export function nativeCollectionCost(n:Extract<ASTNode,{k:'Comp'}>,ctx:NativeCostContext):NativeCost|undefined {
  // Built-ins such as @Sum/@First parse without the extension-function flag.
  // Dispatch by names present in the pinned core and library, not by n.fn.
  const arity=(min:number,max=min)=>{if(n.args.length<min||n.args.length>max)ctx.reject();};
  switch(n.name){
    case 'Range': {
      arity(2,3);const a=number(ctx.walk(n.args[0]),ctx),b=number(ctx.walk(n.args[1]),ctx);
      const [amin,amax]=bounds(a,ctx),[bmin,bmax]=bounds(b,ctx);
      const step=n.args[2]?number(ctx.walk(n.args[2]),ctx):{kind:'number',chars:32,literal:1} as NativeCost;
      const [smin,smax]=bounds(step,ctx);
      // A step interval spanning zero has no finite bound on output length.
      if(smin<=0&&smax>=0)return ctx.reject();
      const smallest=Math.min(Math.abs(smin),Math.abs(smax));
      const exact=amin===amax&&bmin===bmax&&smin===smax;
      const distance=Math.max(Math.abs(bmax-amin),Math.abs(bmin-amax));
      const count=exact?Math.max(0,Math.ceil((bmin-amin)/smin)):Math.ceil(distance/smallest)+1;
      if(!Number.isFinite(count)||count>MAX_ITEMS)return ctx.limit();
      ctx.charge(Math.max(1,count),count*32);
      const whole=exact&&Number.isInteger(amin)&&Number.isInteger(smin);
      const items=Array.from({length:count},(_,i):NativeCost=>{
        if(exact){
          const raw=amin+i*smin,v=whole?raw:Number(raw.toPrecision(12));
          if(!Number.isFinite(v))return ctx.reject();
          return {kind:'number',chars:32,literal:v,min:v,max:v};
        }
        // The runtime rounds noninteger ranges to 12 significant digits.
        // Widen the interval so that rounding never makes it narrower.
        const candidates=[amin+i*smin,amin+i*smax,amax+i*smin,amax+i*smax];
        if(!candidates.every(Number.isFinite))return ctx.reject();
        const lo=Math.min(...candidates),hi=Math.max(...candidates);
        const margin=Math.max(Math.abs(lo),Math.abs(hi))*1e-11+1e-12;
        return {kind:'number',chars:32,min:lo-margin,max:hi+margin};
      });
      return {...array(items),minItems:exact?count:0};
    }
    case 'Count': case 'Sum': case 'Avg': case 'Min': case 'Max': case 'First': case 'Last': {
      arity(1);const src=ctx.walk(n.args[0]),xs=list(src,ctx);chargeItems(xs,ctx);
      const min=src.minItems;
      if(min!==undefined&&(!Number.isInteger(min)||min<0||min>xs.length))return ctx.reject();
      if(n.name==='Count')return {kind:'number',chars:32,min:min??0,max:xs.length,literal:min===xs.length?min:undefined};
      if(['Sum','Avg','Min','Max'].includes(n.name)){if(xs.some(x=>x.kind!=='number'))return ctx.reject();return scalar('number');}
      // An upper bound alone cannot guarantee a nonempty sequence. Preserve
      // the possibility of null so later numeric/string uses must prove it.
      if(!xs.length)return {kind:'other',chars:4,literal:null};
      if((min??0)>0)return ctx.join(xs);
      return ctx.join([...xs,{kind:'other',chars:4,literal:null}]);
    }
    case 'Join': {
      arity(1,3);const xs=list(ctx.walk(n.args[0]),ctx);
      const sep=n.args[1]?ctx.walk(n.args[1]):scalar('string',2);
      if(sep.kind!=='string')return ctx.reject();
      const field=n.args[2]?fieldPath(ctx.walk(n.args[2]),ctx):'';
      const values=valuesOf(xs,field,ctx);
      if(values.some(x=>!primitive(x)))return ctx.reject();
      const chars=values.reduce((sum,x)=>sum+x.chars,0)+Math.max(0,xs.length-1)*sep.chars;
      ctx.charge(Math.max(1,xs.length*(field.length+3)),chars);return scalar('string',chars);
    }
    case 'Allocate': {
      arity(2,3);number(ctx.walk(n.args[0]),ctx);const xs=list(ctx.walk(n.args[1]),ctx);
      if(xs.some(x=>x.kind!=='number'))return ctx.reject();if(n.args[2])number(ctx.walk(n.args[2]),ctx);
      // Upstream copies/visits the weights several times and sorts remainders.
      const steps=Math.ceil(xs.length*(8+Math.log2(Math.max(1,xs.length))));
      ctx.charge(Math.max(1,steps),xs.length*32*5);
      return array(xs.map(()=>scalar('number')));
    }
    case 'Find': case 'Filter': {
      arity(n.name==='Find'?3:4);const source=ctx.walk(n.args[0]),xs=list(source,ctx),field=fieldPath(ctx.walk(n.args[1]),ctx);
      if(n.name==='Filter'){
        const op=ctx.walk(n.args[2]);if(typeof op.literal!=='string'||!['==','!=','>','<','>=','<=','contains'].includes(op.literal))return ctx.reject();
      }
      const v=ctx.walk(n.args[n.name==='Find'?2:3]),values=valuesOf(xs,field,ctx);
      if(!primitive(v)||values.some(x=>!primitive(x)))return ctx.reject();
      // An exact list of scalar keys proves the first match and limits the
      // search, including number-vs-string IDs in the upstream same().
      const concrete=(x:NativeCost)=>x.literal!==undefined&&!x.missing;
      if(n.name==='Find'&&source.minItems===xs.length&&concrete(v)&&values.every(concrete)){
        const i=values.findIndex(x=>x.literal===v.literal||
          (typeof x.literal==='number'&&typeof v.literal==='string'||typeof x.literal==='string'&&typeof v.literal==='number')&&String(x.literal)===String(v.literal));
        const count=i<0?xs.length:i+1;
        chargeItems(xs,ctx);ctx.charge(count*(field.length+v.chars+1)+values.slice(0,count).reduce((sum,x)=>sum+x.chars,0));
        return i<0?{kind:'other',chars:4,literal:null,missing:true}:xs[i];
      }
      chargeItems(xs,ctx);ctx.charge(xs.length*(field.length+v.chars+1)+values.reduce((sum,x)=>sum+x.chars,0));
      if(n.name==='Filter')return array(xs); // selection could be empty/reordered
      return xs.length?ctx.join([...xs,{kind:'other',chars:4,literal:null,missing:true}]):{kind:'other',chars:4,literal:null,missing:true};
    }
    case 'Sort': {
      arity(2,3);const xs=list(ctx.walk(n.args[0]),ctx),field=fieldPath(ctx.walk(n.args[1]),ctx);
      if(n.args[2]){const dir=ctx.walk(n.args[2]);if(dir.literal!=='asc'&&dir.literal!=='desc')return ctx.reject();}
      const values=valuesOf(xs,field,ctx);if(values.some(x=>!primitive(x)))return ctx.reject();
      const maxChars=Math.max(1,...values.map(x=>x.chars));
      // Sorting comparator implementations are engine-dependent. Charge the
      // conservative quadratic comparison bound before the upstream sort.
      ctx.charge(Math.max(1,xs.length*xs.length*(maxChars+field.length+1)));chargeItems(xs,ctx);
      return array(xs);
    }
    case 'Update': {
      arity(5);const xs=list(ctx.walk(n.args[0]),ctx),field=fieldPath(ctx.walk(n.args[1]),ctx);
      const match=ctx.walk(n.args[2]),setField=fieldPath(ctx.walk(n.args[3]),ctx),setValue=ctx.walk(n.args[4]);
      if(!setField||setField in Object.prototype||setField==='prototype'||!primitive(match))return ctx.reject();
      const values=valuesOf(xs,field,ctx);if(values.some(x=>!primitive(x))||xs.some(x=>!x.fields))return ctx.reject();
      const steps=xs.reduce((sum,x)=>sum+(x.fields?.size??1)+field.length+setField.length+match.chars+4,0);
      chargeItems(xs,ctx);ctx.charge(steps+values.reduce((sum,x)=>sum+x.chars,0));
      return array(xs.map(x=>{
        const f=new Map(x.fields);f.set(setField,setValue);
        const changed:NativeCost={kind:'other',chars:x.chars+setValue.chars,fields:f};return ctx.join([x,changed]);
      }));
    }
    case 'Cumulative': {
      arity(2);const source=ctx.walk(n.args[0]),xs=list(source,ctx),field=fieldPath(ctx.walk(n.args[1]),ctx);
      const values=valuesOf(xs,field,ctx);if(values.some(x=>x.kind!=='number'))return ctx.reject();
      // mapField spreads rows, writes a literal field, not a nested path.
      if(field.includes('.'))return ctx.reject();
      const steps=xs.reduce((sum,x)=>sum+(x.fields?.size??1)+field.length+4,0);
      chargeItems(xs,ctx);ctx.charge(steps,xs.length*32);
      return {...array(xs.map(x=>{
        if(!field)return scalar('number');
        if(!x.fields)return ctx.reject();const fields=new Map(x.fields);fields.set(field,scalar('number'));
        return {kind:'other',chars:x.chars+32,fields};
      })),minItems:source.minItems};
    }
    case 'Stats':{
      arity(1);const src=ctx.walk(n.args[0]),xs=list(src,ctx);
      if(xs.some(x=>x.kind!=='number'))return ctx.reject();
      // The pinned function filters, copies, numerically sorts, then reduces
      // twice. Include every comparison, including for an unordered sample.
      ctx.charge(1+xs.length*(xs.length+5),32*(xs.length+6));
      const fields=new Map<string,NativeCost>(['min','max','mean','median','stdev'].map(k=>[k,scalar('number')]));
      fields.set('count',{kind:'number',chars:32,min:0,max:xs.length});return {kind:'other',chars:192,fields};
    }
    case 'Histogram': {
      arity(2,4);const xs=list(ctx.walk(n.args[0]),ctx);if(xs.some(x=>x.kind!=='number'))return ctx.reject();
      const bins=number(ctx.walk(n.args[1]),ctx),[lo,hi]=bounds(bins,ctx);
      if(lo<1||hi>500||!Number.isFinite(hi))return ctx.reject();
      if(n.args[2])number(ctx.walk(n.args[2]),ctx);if(n.args[3])number(ctx.walk(n.args[3]),ctx);
      const count=Math.ceil(hi);chargeItems(xs,ctx);ctx.charge(count*4,count*544);
      // Keys may be decimal strings; values count at most xs.length.
      const row:NativeCost={kind:'other',chars:544,fields:new Map([['key',scalar('string',512)],['value',{kind:'number',chars:32,min:0,max:xs.length}]])};
      return array(Array.from({length:count},()=>row));
    }
    case 'Append': case 'Prepend': case 'Concat': {
      arity(2);const xs=list(ctx.walk(n.args[0]),ctx),next=ctx.walk(n.args[1]);
      const tail=n.name==='Concat'?list(next,ctx):[next];
      if(xs.length+tail.length>MAX_ITEMS)return ctx.limit();
      chargeItems(xs,ctx);chargeItems(tail,ctx);
      return array(n.name==='Prepend'?[...tail,...xs]:[...xs,...tail]);
    }
    case 'Take': case 'Slice': {
      arity(2,n.name==='Slice'?3:2);const src=ctx.walk(n.args[0]);number(ctx.walk(n.args[1]),ctx);if(n.args[2])number(ctx.walk(n.args[2]),ctx);
      if(n.name==='Slice'&&src.kind==='string'){ctx.charge(Math.max(1,src.chars),src.chars);return scalar('string',src.chars);}
      const xs=list(src,ctx);chargeItems(xs,ctx);
      // Negative/dynamic indexes can select any item: retain the full bound.
      return array(xs);
    }
    case 'Remove': case 'RemoveAt': case 'Toggle': case 'Includes': {
      arity(n.name==='Remove'?3:2);const src=ctx.walk(n.args[0]);
      if(n.name==='Includes'&&src.kind==='string'){
        const item=ctx.walk(n.args[1]);if(!primitive(item))return ctx.reject();
        ctx.charge(Math.max(1,src.chars*item.chars));return scalar('boolean',5);
      }
      const xs=list(src,ctx), arg=ctx.walk(n.args[n.name==='Remove'?2:1]);
      let compared=xs;
      if(n.name==='Remove'){
        const field=fieldPath(ctx.walk(n.args[1]),ctx),values=valuesOf(xs,field,ctx);if(!primitive(arg)||values.some(x=>!primitive(x)))return ctx.reject();ctx.charge(xs.length*field.length);compared=values;
      } else if(n.name==='RemoveAt') number(arg,ctx);
      else if(!primitive(arg)||xs.some(x=>!primitive(x)))return ctx.reject();
      // Equality may compare every list string with the full candidate.
      // Toggle can compare twice (some then filter). RemoveAt compares indices only.
      const passes=n.name==='Toggle'?2:1;
      chargeItems(xs,ctx,passes);
      if(n.name!=='RemoveAt')ctx.charge((xs.length*arg.chars+compared.reduce((sum,x)=>sum+x.chars,0))*passes);

      if(n.name==='Includes')return scalar('boolean',5);
      if(n.name==='Toggle'){
        if(xs.length+1>MAX_ITEMS)return ctx.limit();ctx.charge(1,arg.chars);return array([...xs,arg]);
      }
      return array(xs);
    }
    default:return nativeQueryCost(n,ctx);
  }
}
