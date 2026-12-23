// Positional signatures, Rules and validator behaviour from the installed
// intelligent-ui-library@0.0.1 and @openuidev/lang-core@1.1.1.
import type { NativeCost } from './nativeCostTypes';
export const rulesIndex=new Map([['Input',4],['TextArea',4],['RadioGroup',4],['Select',4],['DatePicker',4],['Checkbox',3]]);
const flags=new Set(['required','email','url','numeric']);
const bounds=new Set(['min','max','minLength','maxLength']);

// A conservative bound for a useful JS RegExp subset, not a replacement
// regex engine. Only single-code-unit atoms, fixed repetitions and at most
// one variable repetition; no groups, alternatives, assertions or references.
// The actual validator still uses upstream JS RegExp after admission.
function patternWork(pattern:string,chars:number):number {
  let i=0,fixed=0,variable=false;
  const anchored=pattern.startsWith('^'); if(anchored)i++;
  while(i<pattern.length) {
    const c=pattern[i++];
    if(c==='$'&&i===pattern.length)break;
    if(c==='[') {
      const end=pattern.indexOf(']',i);
      if(end===-1)return Infinity;
      const body=pattern.slice(i,end);
      if(!/^\^?(?:[a-zA-Z0-9 _-]|\\[dDsSwW])+$/.test(body))return Infinity;
      i=end+1;
    } else if(c==='\\') {
      if(i>=pattern.length||!/[dDsSwW.\-+?*$^()[\]{}|\\]/.test(pattern[i++]))return Infinity;
    } else if(c==='.') { /* one non-newline UTF-16 unit */ }
    else if('(){}[]?*+|^$'.includes(c))return Infinity;
    const q=pattern[i];
    if(q==='+'||q==='*'||q==='?') {
      if(variable)return Infinity; variable=true; i++;
    } else if(q==='{') {
      const end=pattern.indexOf('}',i+1);if(end===-1)return Infinity;
      const count=pattern.slice(i+1,end);if(!/^\d+$/.test(count))return Infinity;
      const n=Number(count);if(!Number.isSafeInteger(n))return Infinity;
      fixed+=n;i=end+1;
    } else fixed++;
  }
  // Validation and compilation are charged for class size as well. Invalid
  // ranges are not admitted (the upstream silently ignores invalid regexes).
  const attempts=anchored?1:chars+1;
  const work=pattern.length+1+attempts*(fixed+1)*(variable?chars+1:1)*(pattern.includes('[')?pattern.length+1:1);
  if(!Number.isSafeInteger(work))return Infinity;
  return work;
}
export function nativeFieldRuleCost(r:NativeCost,value:NativeCost,
  charge:(steps:number,chars?:number)=>void,reject:()=>never):void {
  if(r.literal===null)return;
  if(!r.fields)return reject();
  const chars=value.kind==='string'?value.chars:32;
  for(const [key,arg] of r.fields){
    if(flags.has(key)){
      if(arg.kind!=='boolean')reject();
      if(arg.literal===false)continue;
      // The pinned email check can revisit suffixes. In completed answers
      // the real candidate string length is measured before every write.
      charge(key==='email'?(chars+1)*(chars+1):chars+1);
    } else if(bounds.has(key)) {
      if(arg.kind!=='number'||arg.missing)reject();charge(chars+1);
    } else if(key==='pattern'&&typeof arg.literal==='string') {
      const steps=patternWork(arg.literal,chars);if(!Number.isFinite(steps))reject();charge(steps);
      try { new RegExp(arg.literal); } catch { reject(); }
    } else reject();
  }
}
