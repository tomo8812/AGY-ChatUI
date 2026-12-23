import React, {Fragment, useLayoutEffect, useRef, type ReactNode} from 'react';

/** Use the host font, actual script and line height, not the nominal font
 * size or a fixed component-specific padding. Range provides the same text
 * bounds as a plain response line; the probe never enters accessible text. */
function AnswerLine({children,sample}:{children:ReactNode;sample:string}){
  const ref=useRef<HTMLSpanElement>(null);
  useLayoutEffect(()=>{
    const node=ref.current;if(!node)return;
    const doc=node.ownerDocument,win=doc.defaultView;if(!win)return;
    const parts=node.querySelectorAll<HTMLElement>(':scope > [data-agy-line-box] > [data-agy-inline-run=flow]');
    // Keep document blocks in normal flow. When this slot contains an actual
    // inline-level root, it uses precisely the same frame as an authored atom.
    for(const part of parts){delete part.dataset.agyNativeInline;const el=part.firstElementChild;
      if(el && win.getComputedStyle(el).display.startsWith('inline'))part.dataset.agyNativeInline='';}
    function measure(){
      if(!node||!win)return;
      const probe=doc.createElement('span');
      probe.style.cssText='position:absolute;display:inline-block;visibility:hidden;pointer-events:none;white-space:pre;font:inherit;line-height:inherit;user-select:none;padding:0;border:0;margin:0';
      probe.setAttribute('aria-hidden','true');probe.textContent=sample||(node.matches(':lang(ja),:lang(zh)')?'字':'M');
      node.appendChild(probe);const rng=doc.createRange();rng.selectNodeContents(probe);
      const half=Math.max(0,(probe.getBoundingClientRect().height-rng.getBoundingClientRect().height)/2);
      probe.remove();
      const value=half+'px';if(node.style.getPropertyValue('--agy-line-half-leading')!==value)node.style.setProperty('--agy-line-half-leading',value);
    }
    measure(); // Also refresh after font loading or viewport/type scale changes.
    const observer=new ResizeObserver(measure);observer.observe(node);
    doc.fonts?.addEventListener('loadingdone',measure);
    return ()=>{observer.disconnect();doc.fonts?.removeEventListener('loadingdone',measure)};
  },[sample,children]);
  return <span ref={ref} data-agy-line-metrics=""><span data-agy-line-box="">{children}</span></span>;
}

/** Keep the browser's inline line breaking. A text run can span multiple
 * lines; only an embedded component is atomic. No element-name/size matrix. */
export function renderAnswerRuns<T>(
  parts:readonly T[], isItem:(part:T)=>boolean, render:(part:T,i:number)=>ReactNode,
  active=parts.some(isItem), preserveDisplay=false,
):ReactNode {
  const mixed=active;
  const runs=parts.map((part,i)=>{
    const child=render(part,i);
    if(!mixed)return <Fragment key={i}>{child}</Fragment>;
    return <span key={i} data-agy-inline-run={isItem(part)?(preserveDisplay?'flow':'item'):'text'}>{child}</span>;
  });
  // The metric carrier captures the host's real line height; only its
  // inner line-formatting box suppresses the otherwise invisible baseline
  // strut. No fixed offset or text metrics for a particular widget.
  return mixed?<AnswerLine sample={parts.filter(x=>typeof x==='string').slice(0,3).map(x=>String(x).slice(0,24)).join('').replace(/\s+/g,'').slice(0,48)}>{runs}</AnswerLine>:runs;
}
