import {queryCost,mutationCost,type QueryData} from './nativeLocalQuery';
import { parseExpression, split, tokenize, type ASTNode } from '@openuidev/lang-core';
import type { NativeCost as Cost, NativeCostContext } from './nativeCostTypes';
import { nativeCollectionCost } from './nativeCollectionCost';
import { nativeFieldRuleCost, rulesIndex } from './nativeFieldRuleCost';
import { nativeScalarCost } from './nativeScalarCost';
import { RICH_LIMITS as L } from '../shared-ui/RichExprEvaluator';

type Decision = {ok:true;source?:string;queryNames?:string[];mutationNames?:string[]}|{ok:false;reason:string};
const FORM = 'この形式の処理量を事前に確認できません。';
const LIMIT = 'この UI は表示時の処理量の上限を超えています。';
class Rejected extends Error {}
function reject(reason=FORM):never {throw new Rejected(reason);}
const trustedName=(s:string)=>/^\$?[a-z][A-Za-z0-9_]*$/.test(s)&&!(s.replace(/^\$/,'') in Object.prototype);
// These are finite, locally drawn primitives. Extending a library is not
// automatic permission for its functions, controls, scripts or external I/O.
const display=new Set('Col Row Box Grid Card Carousel Popover Divider Spacer Title Text Caption Label Bold Italic Underline Strikethrough Badge Link List ListItem Quote Icon Button IconButton Pressable Form Code Math Celebration Image SearchImage Map MapMarker Markdown Table Chart Flashcard Svg G Circle Ellipse Rect Line Path Polyline Polygon SvgText GridItem Flow FlowItem TableSection TableRow TableCell Blockquote PopoverTrigger PopoverContent CarouselItem Radio SVG CodeBlock WritingBlock'.split(' '));
type Kind='number'|'string'|'boolean'|'other';
const scalar=(kind:Kind,chars=32):Cost=>({kind,chars});
const bytes=new TextEncoder();
const hasText=(s:string)=>s.trim().length>0;

// Match lang-core 1.1.1's stripComments (// and # outside either quote).
// Mask instead of deleting so a committed stream prefix still slices the
// original bytes/code units. Fences use a separate upstream preprocessing
// stage; explicit code-fence handling belongs to the Markdown entry, not here.
function maskComments(raw:string):string{
  if(!raw.includes('//')&&!raw.includes('#'))return raw;
  let quote='',last=0;const segments:string[]=[];
  for(let i=0;i<raw.length;i++){
    const c=raw[i];
    if(quote){if(c==='\\'&&i+1<raw.length&&raw[i+1]!=='\n')i++;else if(c===quote)quote='';continue;}
    if(c==='"'||c==="'"){quote=c;continue;}
    if(c!=='#'&&!(c==='/'&&raw[i+1]==='/'))continue;
    const newline=raw.indexOf('\n',i),end=newline<0?raw.length:newline;
    segments.push(raw.slice(last,i),' '.repeat(end-i));last=end;i=end-1;
  }
  return segments.length?segments.join('')+raw.slice(last):raw;
}

// A conservative admission proof, not a second renderer. No interpreter,
// materializer or UI code runs until the pinned parser's *unexpanded* AST
// and every reference use have been charged. Unknown work is not executed.
export function nativeProgramBudget(source:string,isStreaming=false,guard?:{snapshot:Readonly<Record<string,unknown>>;queryData?:QueryData}):Decision {
  try{
    // Bound the lexer's own allocation before creating tokens.
    if(source.length>L.maxAstSteps || bytes.encode(source).length>L.maxAstSteps)reject(LIMIT);
    const checked=maskComments(source);
    if(checked!==source&&/^[ \t]*```/m.test(source))reject();
    let quote='',escaped=false,lineStart=0,lastEnd=0,depth=0,sourceChars=0,declared=0,maxLiteral=32;
    const opens:string[]=[];const statements=new Map<string,ASTNode>();
    // Subset: one unambiguous declaration per balanced source span. The
    // engine strips line comments before lexing; never admit nested fences.
    function readLine(line:string){
      if(!hasText(line))return;
      if(line.length>L.maxArrayPoints)reject(LIMIT);
      const m=/^\s*(\$?[a-z][A-Za-z0-9_]*)[ \t]*=(?!=)([\s\S]*)$/.exec(line);
      if(!m||!trustedName(m[1])||!hasText(m[2])||statements.has(m[1]))reject();
      const tokens=tokenize(line);declared+=tokens.length;
      for(const t of tokens)if(typeof t.v==='string')maxLiteral=Math.max(maxLiteral,t.v.length);
      // Bounds recursive descent even when a unary/infix chain has no brackets.
      // The pinned lexer places operators after its identifiers (19..34).
      // Flat data rows do not consume recursive parser depth.
      if(declared>L.maxArrayPoints||tokens.filter(t=>t.t>=19&&t.t<=34).length>L.maxTreeDepth*8)reject(LIMIT);
      const ss=split(tokens);if(ss.length!==1||ss[0].id!==m[1]||!ss[0].tokens.length)reject();
      statements.set(m[1],parseExpression(ss[0].tokens));
    }
    for(let i=0;i<=source.length;i++){
      // Once the component name is unambiguous, let lang-core parse its
      // unfinished arguments. Charge that exact prefix before rendering it.
      // Keep partial identifiers, state and dangling escapes off the surface.
      if(isStreaming&&i===source.length&&lineStart<source.length){
        const end=escaped?i-1:i;
        const tail=checked.slice(lineStart,end);
        if(/^\s*[a-z]\w*[ \t]*=\s*[A-Z]\w*\s*\(/.test(tail)){
          readLine(tail);
          lastEnd=end;
        }
        break;
      }
      if(i===source.length||source[i]==='\n'){
        if(quote||escaped)reject();
        if(depth){if(i===source.length)reject();continue;}
        const next=checked.slice(lineStart,i);if(!next.trim()&&i===source.length)break;
        readLine(next);lastEnd=i===source.length?i:i+1;lineStart=i+1;continue;
      }
      const c=checked[i];
      if(quote){if(escaped)escaped=false;else if(c==='\\')escaped=true;else if(c===quote)quote='';continue;}
      if(c==='"'||c==="'"){quote=c;continue;}
      if(!/[\w$@\s+,.:?=!<>[\](){}*/%&|\-]/.test(c))reject();
      if('([{'.includes(c)){opens.push(c);if(++depth>L.maxTreeDepth)reject(LIMIT);}
      if(')]}'.includes(c)){if(opens.pop()!=='([{'.charAt(')]}'.indexOf(c)))reject();depth--;}
    }
    if(!statements.has('root'))reject();
    const queryNodes=new Set([...statements.values()].filter(n=>n.k==='Comp'&&n.name==='Query'&&!n.fn)),queryNames=new Set<string>();
    const mutationNodes=new Set([...statements.entries()].filter(([k,n])=>k!=='root'&&!k.startsWith('$')&&n.k==='Comp'&&n.name==='Mutation'&&!n.fn).map(([,n])=>n)),mutationNames=new Set<string>();
    const active=new Set<string>(),reached=new Set<string>();
    const freeStringFields=new Set<string>();
    const writers=new Map<string, Extract<ASTNode,{k:'Comp'}>[]>();let staticNodes=0;
    // BoundedField in the host catalog rejects (without truncating) text
    // edits above maxExprLength before they reach the upstream store.

    for(const stmt of statements.values()){
      const pending:unknown[]=[stmt];
      while(pending.length){
        const value=pending.pop();
        if(!value||typeof value!=='object')continue;
        const n=value as ASTNode;if(typeof n.k==='string'&&++staticNodes>L.maxStaticNodes)reject(LIMIT);
        if(n.k==='Comp'){
          const pos=n.name==='Map'?2:0;
          if(['Set','Input','TextArea','SegmentedControl','Select','RadioGroup','Radio','DatePicker','Slider','Timer','Checkbox','Map'].includes(n.name)){
            const target=n.args[pos];if(target?.k==='StateRef')writers.set(target.n,[...writers.get(target.n)??[],n]);
          }
        }
        if(n.k==='Comp'&&(n.name==='TextArea'||n.name==='Input'&&!(n.args[2]?.k==='Str'&&n.args[2].v==='number'))){
          const target=n.args[0];if(target?.k==='StateRef')freeStringFields.add(target.n);
        }
        pending.push(...Object.values(value));
      }
    }
    // The pinned Input(number) writes only finite numbers or null when
    // cleared. Admit a null-initial binding only for that field contract,
    // and only with a boundary checking each subsequent write.
    const nullableNumbers=new Set<string>();
    if(guard)for(const [key,stmt] of statements){
      const ws=writers.get(key);
      if(stmt.k==='Null'&&ws?.length&&ws.every(w=>w.name==='Input'&&w.args[2]?.k==='Str'&&w.args[2].v==='number'))nullableNumbers.add(key);
    }
    const nullableNumber:Cost={...scalar('number'),min:0,max:0,missing:true};
    const stateStringLimit=(key:string)=>freeStringFields.has(key)?L.maxExprLength:maxLiteral;
    let stateBytes=0;
    for(const [key,v] of statements)if(key.startsWith('$')){
      // JSON escaping takes at most six bytes per UTF-16 unit.
      stateBytes+=key.length+8+(v.k==='Str'?6*stateStringLimit(key):32);
      if(stateBytes>L.maxStateBytes)reject(LIMIT);
    }
    // Aggregate runtime work includes repeated use, whereas live state bytes,
    // lexical depth and mounted view depth have their own, unchanged caps.
    const runtimeSteps=guard?4_000_000:L.maxAstSteps;
    const transientChars=guard?16*1024*1024:L.maxStateBytes/2;
    const expressionDepth=guard?64:L.maxTreeDepth;
    let scope=new Map<string,Cost>();let visits=0,expandedNodes=0;
    let viewDepth=0,peakExpr=0,peakView=0,proofSteps=0;
    const cache=new Map<string,{value:Cost;visits:number;chars:number;nodes:number;exprDepth:number;viewDepth:number}>();
    const charge:NativeCostContext['charge']=(steps,chars=0)=>{
      if(!Number.isSafeInteger(steps)||steps<0||!Number.isSafeInteger(chars)||chars<0)reject(LIMIT);
      visits+=steps;sourceChars+=chars;if(visits>runtimeSteps||sourceChars>transientChars)reject(LIMIT);
    };
    const chargeShape=(value:Cost)=>{
      const stack=[value];
      while(stack.length){
        const v=stack.pop()!;charge(1,v.kind==='string'?v.chars:0);
        if(v.items)for(const child of v.items)stack.push(child);
        if(v.fields)for(const child of v.fields.values())stack.push(child);
      }
    };
    const join:NativeCostContext['join']=(xs)=>{
      if(!xs.length)return {...scalar('other',4),literal:null};
      charge(xs.length);const first=xs[0];
      // A mixed result cannot be assumed numeric/string by its consumer.
      const present=xs.filter(x=>x.literal!==null);
      if(present.length&&present.length<xs.length)return missing(join(present));
      if(xs.some(x=>x.kind!==first.kind))return scalar('other');
      const result:Cost={kind:first.kind,chars:Math.max(...xs.map(x=>x.chars))};
      if(xs.every(x=>!x.missing&&(x.domain||typeof x.literal==='string'||typeof x.literal==='number'))){
        const domain=new Set<string|number>();
        for(const x of xs){const vals=x.domain??[x.literal as string|number];charge(vals.length);for(const v of vals)domain.add(v);}
        result.domain=[...domain];
      }
      if(first.literal!==undefined&&xs.every(x=>x.literal===first.literal))result.literal=first.literal;
      if(first.kind==='number'&&xs.every(x=>x.min!==undefined&&x.max!==undefined)){
        result.min=Math.min(...xs.map(x=>x.min!));result.max=Math.max(...xs.map(x=>x.max!));
      }
      if(xs.every(x=>x.fields)){
        const names=[...first.fields!.keys()];const f=new Map<string,Cost>();
        for(const key of names)if(xs.every(x=>x.fields!.has(key)))f.set(key,join(xs.map(x=>x.fields!.get(key)!)));
        result.fields=f;
      }
      if(xs.every(x=>x.items)){
        const max=Math.max(...xs.map(x=>x.items!.length)),sum=xs.reduce((n,x)=>n+x.items!.length,0);
        charge(max+sum);const possibilities=xs.flatMap(x=>Array.from(x.items!));
        result.items=max?Array<Cost>(max).fill(join(possibilities)):[];
      }
      return xs.some(v=>v.missing)?missing(result):result;
    };
    const live=new Map<string,Cost>();
    if(guard){
      if(isStreaming)reject();
      let valueBytes=0;const seen=new Set<object>();
      const shape=(v:unknown,depth:number):Cost=>{
        charge(1);if(depth>L.maxTreeDepth)reject(LIMIT);
        valueBytes+=8;if(valueBytes>L.maxStateBytes)reject(LIMIT);
        if(v==null)return {...scalar('other',4),literal:null,missing:true};
        if(typeof v==='number'){if(!Number.isFinite(v))reject();return {...scalar('number'),min:v,max:v,literal:v};}
        if(typeof v==='boolean')return {...scalar('boolean',5),literal:v};
        if(typeof v==='string'){
          if(v.length>L.maxExprLength)reject(LIMIT);valueBytes+=v.length*6;if(valueBytes>L.maxStateBytes)reject(LIMIT);
          return {...scalar('string',v.length),literal:v};
        }
        if(typeof v!=='object'||seen.has(v))reject();seen.add(v);
        if(Array.isArray(v)){if(v.length>L.maxExpandedNodes)reject(LIMIT);const items=v.map(x=>shape(x,depth+1));seen.delete(v);return {...scalar('other'),items,minItems:items.length};}
        const proto=Object.getPrototypeOf(v);if(proto!==null&&proto!==Object.prototype)reject();
        const fields=new Map<string,Cost>();
        for(const key in v)if(Object.hasOwn(v,key)){
          if(key in Object.prototype||key==='prototype')reject();
          valueBytes+=6*key.length;if(valueBytes>L.maxStateBytes)reject(LIMIT);
          fields.set(key,shape((v as Record<string,unknown>)[key],depth+1));
        }
        seen.delete(v);return {...scalar('other'),fields};
      };
      for(const [key,value] of Object.entries(guard.snapshot)){
        const full=shape(value,0);
        // react-lang's unwrapFieldValue reads an object's 'value' property.
        if(key.startsWith('$')){
          const d=statements.get(key);if(!d)reject();
          if(d.k==='Arr'&&!full.items||d.k==='Obj'&&!full.fields||d.k==='Str'&&full.kind!=='string'||
             d.k==='Bool'&&full.kind!=='boolean'||(d.k==='Num'||d.k==='UnaryOp')&&full.kind!=='number'&&full.literal!==null)reject();
          const unwrapped=full.fields?.get('value')??full;
          if(nullableNumbers.has(key)&&unwrapped.kind!=='number'&&unwrapped.literal!==null)reject();
          live.set(key,nullableNumbers.has(key)&&unwrapped.literal===null?nullableNumber:unwrapped);
        }
      }
    }
    const missing=(v:Cost):Cost=>{
      const copy={...v,missing:true};
      delete copy.literal;
      if(typeof v.literal==='string'||typeof v.literal==='number')copy.domain=[v.literal];
      if(copy.kind==='number'){if(copy.min!==undefined)copy.min=Math.min(copy.min,0);if(copy.max!==undefined)copy.max=Math.max(copy.max,0);}
      if(copy.kind==='string')copy.chars=Math.max(copy.chars,4);
      if(copy.items)copy.minItems=0;
      return copy;
    };
    const getStateKind=(name:string):Kind=>{
      if(nullableNumbers.has(name))return 'number';
      const s=statements.get(name);if(s?.k==='UnaryOp'&&s.op==='-'&&s.operand.k==='Num')return 'number';switch(s?.k){case 'Num':return 'number';case 'Str':return 'string';case 'Bool':return 'boolean';default:return 'other';}
    };
    function evalCost(n:ASTNode,level:number):Cost{
      if(++proofSteps>L.maxAstSteps||++visits>runtimeSteps||level>expressionDepth)reject(LIMIT);
      peakExpr=Math.max(peakExpr,level);
      if(n.k==='Comp'&&!n.fn&&(display.has(n.name)||['Slider','Timer','Checkbox','DatePicker','Input','TextArea','SegmentedControl','RadioGroup','Select'].includes(n.name))){
        if(++viewDepth>L.maxTreeDepth)reject(LIMIT);peakView=Math.max(peakView,viewDepth);
        try{return evaluate(n,level);}finally{viewDepth--;}
      }
      return evaluate(n,level);
    }
    function evaluate(n:ASTNode,level:number):Cost{
      const walk=(child:ASTNode)=>evalCost(child,level+1);
      switch(n.k){
        case 'Num':if(!Number.isFinite(n.v))reject();return {...scalar('number'),literal:n.v,min:n.v,max:n.v};
        case 'Bool':return {...scalar('boolean',5),literal:n.v};
        case 'Null':return {...scalar('other',4),literal:null};
        case 'Str':{
          sourceChars+=n.v.length;if(n.v.length>L.maxExprLength||sourceChars>transientChars)reject(LIMIT);
          return {...scalar('string',n.v.length),literal:n.v};
        }
        case 'StateRef':{
          const k=getStateKind(n.n);const initial=statements.get(n.n);if(!initial)reject();
          if(guard){
            const measured=live.get(n.n);if(measured){chargeShape(measured);return measured;}
            if(nullableNumbers.has(n.n))return nullableNumber;
            // Before the first initialization effect the store is empty.
            // Include null/zero as well as the declared initial value.
            if(active.has(n.n))reject();active.add(n.n);const start=walk(initial);active.delete(n.n);
            return missing(start.fields?.get('value')??start);
          }
          const changes=writers.get(n.n)??[];
          if(!changes.length){
            if(active.has(n.n))reject();active.add(n.n);const known=walk(initial);active.delete(n.n);return known;
          }
          if(k==='other')reject();
          if(k==='number'&&initial.k==='Num'){
            let lo=initial.v,hi=lo;
            for(const w of changes){
              if(w.name==='Slider'&&w.args[1]?.k==='Num'&&w.args[2]?.k==='Num'){lo=Math.min(lo,w.args[1].v,w.args[2].v);hi=Math.max(hi,w.args[1].v,w.args[2].v);}
              else if(w.name==='Set'&&w.args[1]?.k==='Num'){lo=Math.min(lo,w.args[1].v);hi=Math.max(hi,w.args[1].v);}
              else if(w.name==='Set'&&w.args[1]?.k==='Comp'&&w.args[1].fn&&w.args[1].name==='Clamp'&&w.args[1].args[1]?.k==='Num'&&w.args[1].args[2]?.k==='Num'){const a=w.args[1].args[1].v,b=w.args[1].args[2].v;lo=Math.min(lo,a,b);hi=Math.max(hi,a,b);}
              else {return scalar('number');}
            }
            return {...scalar('number'),min:lo,max:hi};
          }
          const size=k==='string'?stateStringLimit(n.n):32;
          if(k==='string'){sourceChars+=size;if(sourceChars>transientChars)reject(LIMIT);}
          return scalar(k,size);
        }
        case 'Ref':{
          if(!trustedName(n.n))reject();const item=scope.get(n.n);if(item){chargeShape(item);return item;}
          if(active.has(n.n))reject();
          const target=statements.get(n.n);if(!target){if(isStreaming)return scalar('other');reject();}
          // Named declarations in the pinned materializer resolve in their own
          // scope, not the referencing Each's scope. Share the abstract proof,
          // never the runtime result (Random/Now must still run normally).
          reached.add(n.n);
          const hit=cache.get(n.n);
          if(hit){
            const d=level+1+hit.exprDepth,h=viewDepth+hit.viewDepth;
            if(d>expressionDepth||h>L.maxTreeDepth)reject(LIMIT);
            peakExpr=Math.max(peakExpr,d);peakView=Math.max(peakView,h);
            charge(hit.visits,hit.chars);expandedNodes+=hit.nodes;if(expandedNodes>L.maxExpandedNodes)reject(LIMIT);
            return hit.value;
          }
          active.add(n.n);
          const oldScope=scope,oldExpr=peakExpr,oldView=peakView;
          const v0=visits,c0=sourceChars,n0=expandedNodes;scope=new Map();peakExpr=level+1;peakView=viewDepth;
          const value=walk(target);
          cache.set(n.n,{value,visits:visits-v0,chars:sourceChars-c0,nodes:expandedNodes-n0,exprDepth:peakExpr-level-1,viewDepth:peakView-viewDepth});
          peakExpr=Math.max(oldExpr,peakExpr);peakView=Math.max(oldView,peakView);scope=oldScope;
          active.delete(n.n);return value;
        }
        case 'Arr':return {...scalar('other'),items:n.els.map(walk),minItems:n.els.length};
        case 'Obj':{
          const fields=new Map<string,Cost>();
          for(const [key,v] of n.entries){if(!key||key in Object.prototype||key==='prototype'||fields.has(key))reject();fields.set(key,walk(v));}
          return {...scalar('other'),fields};
        }
        case 'Member':{
          if(n.field in Object.prototype||n.field==='prototype')reject();const v=walk(n.obj);
          if(v.fields){const member=v.fields.get(n.field);if(member)return v.missing?missing(member):member;reject();}
          if(v.items){
            if(n.field==='length')return {...scalar('number'),min:v.minItems??0,max:v.items.length,literal:v.minItems===v.items.length?v.items.length:undefined};
            const items=v.items.map(x=>{const member=x.fields?.get(n.field);if(!member)reject();chargeShape(member);return x.missing?missing(member):member;});
            return {...scalar('other'),items};
          }
          reject();
        }
        case 'Index':{
          const v=walk(n.obj),key=walk(n.index);
          if(v.fields&&typeof key.literal==='string'){const member=v.fields.get(key.literal);if(member)return v.missing?missing(member):member;}
          // Position is meaningful only for the expression's own fixed array;
          // a Filter or other bound can be empty or reorder its members.
          if(v.items&&key.kind==='number'){
            if(typeof key.literal==='number'&&Number.isInteger(key.literal)&&key.literal>=0&&key.literal<(v.minItems??0))return v.items[key.literal];
            // Out-of-range indexing returns null (constant size). For proof of
            // arithmetic that may coerce it to zero, include zero in the range.
            return missing(join(v.items));
          }reject();
        }
        case 'UnaryOp':{const v=walk(n.operand);if(n.op==='!')return scalar('boolean',5);if(n.op==='-'&&v.kind==='number')return {...scalar('number'),min:v.max===undefined?undefined:-v.max,max:v.min===undefined?undefined:-v.min,literal:typeof v.literal==='number'?-v.literal:undefined};reject();}
        case 'BinOp':{
          const a=walk(n.left),b=walk(n.right);
          if(n.op==='||'||n.op==='&&')return join([a,b]);
          if((n.op==='=='||n.op==='!=')&&(a.literal===null||b.literal===null))return scalar('boolean',5);
          if(a.kind==='other'||b.kind==='other')reject();
          if(['==','!=','<','>','<=','>='].includes(n.op)){
            const x=a.literal,y=b.literal;
            if(x!==undefined&&y!==undefined&&!a.missing&&!b.missing&&typeof x===typeof y&&(n.op==='=='||n.op==='!='))return {...scalar('boolean',5),literal:n.op==='=='?x===y:x!==y};
            return scalar('boolean',5);
          }
          if(n.op==='+'&&(a.kind==='string'||b.kind==='string')){
            const size=a.chars+b.chars;sourceChars+=size;if(sourceChars>transientChars)reject(LIMIT);return scalar('string',size);
          }
          if(a.kind==='number'&&b.kind==='number'&&['+','-','*','/','%'].includes(n.op)){
            const r=scalar('number');
            if(n.op==='%'&&typeof a.literal==='number'&&typeof b.literal==='number'){
              const v=b.literal===0?0:a.literal%b.literal;return {...r,min:v,max:v,literal:v};
            }
            if(a.min!==undefined&&a.max!==undefined&&b.min!==undefined&&b.max!==undefined&&n.op!=='%'&&!(n.op==='/'&&b.min<=0&&b.max>=0)){
              const bounds=[a.min,a.max].flatMap(x=>[b.min!,b.max!].map(y=>n.op==='+'?x+y:n.op==='-'?x-y:n.op==='*'?x*y:x/y));
              if(bounds.every(Number.isFinite)){r.min=Math.min(...bounds);r.max=Math.max(...bounds);if(r.min===r.max)r.literal=r.min;}
            }return r;
          }
          reject();
        }
        case 'Ternary':{const c=walk(n.cond),a=walk(n.then),b=walk(n.else);return c.literal!==undefined&&!c.missing?(c.literal?a:b):join([a,b]);}
        case 'Comp':{
          const args=n.args;
          if(!n.fn&&(n.name==='HtmlView'||n.name==='YouTube')){
            // Use the registered semantic HTML / consent-gated video view
            // for bounded string expressions, exactly as for literal props.
            const max=n.name==='YouTube'?2:3;
            if(!args.length||args.length>max)reject();
            const values=args.map((arg,i)=>{
              if(i===0&&n.name==='HtmlView'&&arg.k==='Str'){
                const size=arg.v.length;if(size>L.maxArrayPoints)reject(LIMIT);
                charge(size,size);return {...scalar('string',size),literal:arg.v};
              }
              return walk(arg);
            });
            if(values[0].kind!=='string'||values[0].chars>(n.name==='HtmlView'?L.maxArrayPoints:L.maxExprLength))reject();
            const title=values[n.name==='YouTube'?1:2];
            if(title&&title.literal!==null&&(title.kind!=='string'||title.chars>L.maxExprLength))reject();
            if(n.name==='HtmlView'&&values[1]&&values[1].literal!==null&&values[1].kind!=='number')reject();
            if(++expandedNodes>L.maxExpandedNodes)reject(LIMIT);return scalar('other');
          }
          if(n.name==='Query'&&!n.fn&&queryNodes.has(n))return queryCost(n,{walk,charge,join,reject:()=>reject(),limit:()=>reject(LIMIT)},guard?.queryData,queryNames);
          if(n.name==='Mutation'&&!n.fn&&mutationNodes.has(n))return mutationCost(n,{walk,charge,join,reject:()=>reject(),limit:()=>reject(LIMIT)},guard?.queryData,mutationNames);
          if(n.name==='Run'&&!n.fn&&args.length===1&&args[0].k==='Ref'){
            const declaration=statements.get(args[0].n);
            if(!declaration||!mutationNodes.has(declaration)&&!queryNodes.has(declaration))reject();
            walk(args[0]);return scalar('other');
          }
          if(n.name==='Query'||n.name==='Mutation'||n.name==='Run')reject('この UI は外部データの取得または変更を必要とします。');
          const ctx:NativeCostContext={walk,charge,join,reject:()=>reject(),limit:()=>reject(LIMIT)};
          const transfer=nativeCollectionCost(n,ctx)??nativeScalarCost(n,ctx);
          if(transfer)return transfer;
          if(n.fn&&n.name==='CopyToClipboard'){
            if(args.length!==1)reject();const v=walk(args[0]);
            if(v.kind!=='string'||v.chars>L.maxExprLength)reject();return scalar('other');
          }
          // Register cost rules for generic operations, not individual demos.
          // Lists may only be produced by a bounded literal or a proved
          // operation. Each charges its body for every possible input item.
          if(n.name==='Each'){
            const [src,key,body]=args;
            if(args.length!==3||key.k!=='Str'||!trustedName(key.v)||key.v.startsWith('$')||statements.has(key.v))reject();
            const source=walk(src),seq=source.items;if(!seq||!seq.length&&!guard)reject();
            const items:Cost[]=[],outer=scope.get(key.v);
            // Measure an iterator-independent template once, but charge the
            // full runtime multiplicity. This shares no random or live values.
            const pending:unknown[]=[body];let depends=false;
            while(pending.length){const n=pending.pop();if(!n||typeof n!=='object')continue;
              if((n as ASTNode).k==='Ref'&&(n as {n?:string}).n===key.v){depends=true;break;}
              pending.push(...Object.values(n));
            }
            if(seq.length&&!depends){
              const v0=visits,c0=sourceChars,n0=expandedNodes;
              const v=walk(body),extra=seq.length-1;charge(extra*(visits-v0),extra*(sourceChars-c0));expandedNodes+=extra*(expandedNodes-n0);
              if(expandedNodes>L.maxExpandedNodes)reject(LIMIT);
              for(let i=0;i<seq.length;i++)items.push(v);
            }else for(const it of seq){scope.set(key.v,it);items.push(walk(body));}
            if(outer)scope.set(key.v,outer);else scope.delete(key.v);return {...scalar('other'),items,minItems:source.minItems};
          }
          if(n.fn)reject();
          if(n.name==='Reset'){
            if(args.some(x=>x.k!=='StateRef'||!statements.has(x.n)||!guard&&getStateKind(x.n)==='other'))reject();
            visits+=args.length||statements.size;if(visits>runtimeSteps)reject(LIMIT);
            return scalar('other');
          }
          if(n.name==='ToAssistant'||n.name==='OpenUrl'){
            // The renderer only returns events. Whether a host handles one is
            // a separate capability and still requires its consent boundary.
            if(!args.length||args.length>(n.name==='OpenUrl'?1:2))reject();
            const message=walk(args[0]);
            if(message.kind!=='string'||message.chars>(n.name==='OpenUrl'?2048:L.maxExprLength))reject();
            if(args[1])walk(args[1]);return scalar('other');
          }
          if(n.name==='Set'){
            const [dest,value]=args;if(args.length!==2||dest.k!=='StateRef')reject();
            const type=getStateKind(dest.n),output=walk(value),decl=statements.get(dest.n);
            if(guard&&type==='other'&&decl?.k==='Arr'){if(!output.items)reject();return scalar('other');}
            if(guard&&type==='other'&&decl?.k==='Obj'){if(!output.fields)reject();return scalar('other');}
            if(type==='other'||output.kind!==type)reject();
            // Never permit a state string to grow across user operations.
            if(type==='string'&&(guard?output.chars>L.maxExprLength:value.k!=='Str'))reject();return scalar('other');
          }
          if(n.name==='Action'){
            const steps=args[0];if(args.length!==1||steps.k!=='Arr'||!steps.els.every(x=>x.k==='Comp'&&['Set','Reset','ToAssistant','OpenUrl','CopyToClipboard','Run'].includes(x.name)))reject();
            if(steps.els.filter(x=>x.k==='Comp'&&x.name==='ToAssistant').length>1)reject();
            walk(steps);return scalar('other');
          }
          const bind=(v:ASTNode|undefined,kind:Kind)=>{if(!v||v.k!=='StateRef'||getStateKind(v.n)!==kind)reject();};
          if(n.name==='Radio'){
            bind(args[0],'string');
            if(args.length<2||args.length>4||args[1]?.k!=='Str'||args[2]&&!['Str','Null'].includes(args[2].k)||args[3]&&!['Bool','Null'].includes(args[3].k))reject();
          }
          if(n.name==='Form'&&(args.length>3||args[1]&&args[1].k!=='Null'&&(args[1].k!=='Str'||!['col','row'].includes(args[1].v))||args[2]&&!['Num','Str','Null'].includes(args[2].k)))reject();
          if(n.name==='RadioGroup'&&args[5]&&args[5].k!=='Null'&&(args[5].k!=='Str'||!['col','row'].includes(args[5].v)))reject();
          for(const ix of n.name==='Button'?[8,9]:n.name==='Select'?[5]:n.name==='SegmentedControl'?[3]:n.name==='RadioGroup'?[6]:[]){if(args[ix]&&!['Bool','Null'].includes(args[ix].k))reject();}
          if(n.name==='Button'&&args.length>10)reject();
          if(['SegmentedControl','Select','RadioGroup'].includes(n.name)){
            const [dest,opts]=args;bind(dest,'string');
            if(args.length>(n.name==='SegmentedControl'?4:n.name==='RadioGroup'?7:6)||!opts||opts.k!=='Arr'||!opts.els.every(x=>
              x.k==='Str'||(x.k==='Obj'&&x.entries.every(([k,v])=>(n.name==='Select'||n.name==='RadioGroup')&&k==='disabled'?v.k==='Bool':v.k==='Str')&&x.entries.some(([k])=>k==='value'))))reject();
          }else if(n.name==='Slider'){bind(args[0],'number');if(args.length>8)reject();}
          else if(n.name==='Timer'){bind(args[0],'number');}
          else if(n.name==='Checkbox'){bind(args[0],'boolean');if(args.length>5)reject();}
          else if(n.name==='DatePicker'){bind(args[0],'string');if(args.length>7)reject();}
          else if(n.name==='Input'){
            if(args.length>6||args[2]&&args[2].k!=='Null'&&!(args[2].k==='Str'&&['text','number','email','url','password','search'].includes(args[2].v)))reject();
            bind(args[0],args[2]?.k==='Str'&&args[2].v==='number'?'number':'string');
          }else if(n.name==='TextArea'){bind(args[0],'string');if(args.length>6)reject();}
          else if(!display.has(n.name))reject();
          if(n.name==='Map'&&args[2]&&args[2].k!=='Null')bind(args[2],'string');
          if(n.name==='MapMarker'&&args[0]?.k!=='Str'&&!guard)reject();
          const values=args.map(walk);
          if(n.name==='Input'&&args[5]&&args[5].k!=='Null'&&values[5].kind!=='boolean')reject();
          const ri=rulesIndex.get(n.name);
          if(ri!==undefined&&values.length>ri){
            // Branch-joined records keep only common keys. Validate the immutable
            // rule keys themselves so no runtime-only validator can slip through.
            const node=args[ri];
            if(node.k!=='Null'&&(node.k!=='Obj'||node.entries.some(([k,v])=>k==='pattern'&&v.k!=='Str')))reject();
            // Streaming answers are inert; they register rules but cannot validate
            // a user action. The completed store checks every actual field value.
            nativeFieldRuleCost(values[ri],isStreaming?scalar('string',0):values[0],charge,()=>reject());
          }
          // TextArea's optional final argument must be boolean when present.
          if(n.name==='TextArea'&&args[5]&&args[5].k!=='Null'&&values[5]?.kind!=='boolean')reject();
          if(++expandedNodes>L.maxExpandedNodes)reject(LIMIT);
          if(n.name==='Checkbox'&&args[4]&&args[4].k!=='Null'&&values[4]?.kind!=='boolean')reject();
          if(n.name==='CodeBlock'||n.name==='WritingBlock'){
            if(values[0]?.kind!=='string')reject();
            // Numbered code mounts a row and two spans per line. Literal source
            // gives the exact number of lines; dynamic strings use a safe bound.
            if(n.name==='CodeBlock'&&args[3]&&args[3].k!=='Null'&&!(args[3].k==='Bool'&&!args[3].v)){
              const lines=args[0].k==='Str'?args[0].v.split('\n').length:values[0].chars+1;
              expandedNodes+=3*lines;charge(3*lines);
            }
          }
          if(n.name==='MapMarker'&&(values[0]?.kind!=='string'||values[0].chars>L.maxExprLength))reject();
          if(n.name==='Slider'&&args[7]&&args[7].k!=='Null'&&values[7]?.kind!=='boolean')reject();
          if(n.name==='Math'){
            if(values[0]?.kind!=='string'||values[0].chars>L.maxExprLength)reject();
            // Pinned upstream Math uses KaTeX's default cap of 1000 macro
            // expansions and trust:false. Its stylesheet is bundled locally.
            charge(1000+values[0].chars);
          }
          if(n.name==='DatePicker'&&[5,6].some(i=>args[i]&&args[i].k!=='Null'&&values[i]?.kind!=='boolean'))reject();
          // The upstream table visits cells; nested cell content has already
          // been charged. A chart builds one value for each row/series pair.
          if(n.name==='Table'){
            const cols=values[0]?.items,rows=values[1]?.items;if(!cols||!rows)reject();
            expandedNodes+=cols.length*rows.length;charge(cols.length*rows.length);
          }else if(n.name==='TableCell'){
            let cells=1;
            for(const j of [4,5]){
              if(!args[j]||args[j].k==='Null')continue;
              const v=values[j];if(v?.kind!=='number'||v.max===undefined||!Number.isFinite(v.max))reject();
              cells*=Math.max(1,Math.floor(v.max!));
            }
            expandedNodes+=cells-1;charge(cells);
          }else if(n.name==='Chart'){
            const rows=values[1]?.items;if(!rows||rows.some(x=>!x.fields))reject();
            const colCount=values[3]?.items?.length??Math.max(0,...rows.map(x=>x.fields!.size));
            expandedNodes+=rows.length*(colCount+1);charge(rows.length*(colCount+1));
          }else if(n.name==='Map'){
            const markers=values[0]?.items;if(!markers)reject();
            const count=markers.reduce((sum,m)=>sum+(m.items?.length??1),0);charge(count*count);
          }
          if(expandedNodes>L.maxExpandedNodes)reject(LIMIT);return scalar('other');
        }
        default:reject();
      }
    }
    // Pinned buildResult materializes the entry root; extractStatements
    // separately materializes state defaults. Value declarations consumed
    // through a reference have already been charged on every use; treating
    // each one as an additional root would invent execution that never occurs.
    // Still check orphaned statements once (also rejects dormant external I/O).
    const check=(key:string,stmt:ASTNode)=>{reached.add(key);active.add(key);evalCost(stmt,0);active.delete(key);};
    check('root',statements.get('root')!);
    for(const [key,stmt] of statements)if(key.startsWith('$')){
      if(getStateKind(key)==='other'&&(!['Arr','Obj'].includes(stmt.k)||(!guard&&writers.has(key))))reject();
      check(key,stmt);
    }
    for(const [key,stmt] of statements)if(!reached.has(key))check(key,stmt);
    return {ok:true,...(lastEnd<source.length?{source:source.slice(0,lastEnd)}:{}),...(queryNames.size?{queryNames:[...queryNames]}:{}),...(mutationNames.size?{mutationNames:[...mutationNames]}:{})};
  }catch(e){return {ok:false,reason:e instanceof Rejected?e.message:FORM};}
}
