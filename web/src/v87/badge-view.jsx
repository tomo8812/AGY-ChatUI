import React,{useMemo} from 'react';
import {normalizeBadge,badgeSizes,badgePaint,cssInsets,cssMaxWidth} from './badge-style.mjs';
export const inspectBadge=el=>el?.matches?.('.oi-badge')?{text:el.textContent,rect:el.getBoundingClientRect().toJSON(),font:getComputedStyle(el).font,theme:el.closest('[data-theme]')?.dataset.theme}:undefined;
function flatten(node,style,out,valid){
  if(node==null)return;
  if(Array.isArray(node)){node.forEach(x=>flatten(x,style,out,valid));return;}
  if(typeof node==='string'||Number.isFinite(node)){const text=String(node);if(text)out.push({type:style.code?'code':'text',...style,text});return;}
  // Explicit safe rich-content adapter; never interpret arbitrary React types as executable components.
  if(node.type==='icon'||node.type==='element'&&node.typeName==='Icon'){const props=node.type==='element'?node.props:node; if(typeof props?.name==='string'&&valid(props.name)){out.push({type:'icon',name:props.name,color:typeof props.color==='string'&&CSS.supports('color',props.color)?props.color:undefined});}return;}
  if(!React.isValidElement(node)&&(node.type==='text'||node.type==='code'||node.type==='bold'||node.type==='italic')){flatten(node.text??node.children,{...style,code:node.type==='code'||style.code,strong:node.type==='bold'||style.strong,italic:node.type==='italic'||style.italic},out,valid);return;}
  if(!React.isValidElement(node))return;
  let next={...style};if(node.type==='code'){next.code=true;next.className=node.props.className;}if(node.type==='strong'||node.type==='b')next.strong=true;if(node.type==='em'||node.type==='i')next.italic=true;
  flatten(node.props.children,next,out,valid);
}
const allowed=name=>typeof name==='string'&&name.trim()!=='';
const fontProps=n=>({fontWeight:n.strong?700:undefined,fontStyle:n.italic?'italic':undefined});
function runElement(n,i,Icon,sz){if(n.type==='icon')return <span key={i} className="oi-badge-icon" style={n.color?{color:n.color}:undefined}><Icon name={n.name} size={sz}/></span>;
  if(!n.strong&&!n.italic&&n.type!=='code')return <React.Fragment key={i}>{n.text}</React.Fragment>;
  const Tag=n.type==='code'?'code':'span';return <Tag key={i} className={n.className} style={fontProps(n)}>{n.text}</Tag>;
}
export function AnswerBadge({Icon,text,icon,parseInline,validIcon=allowed,content,id,label,onHover,size,variant,pill,weight,padding,maxWidth,color}){
  const n=normalizeBadge({text,id,label,onHover,size,variant,pill,weight,padding,maxWidth,color});
  const nodes=useMemo(()=>{const a=[];if(typeof icon==='string'&&validIcon(icon))a.push({type:'icon',name:icon});flatten(content??(parseInline?parseInline(n.rawText):n.rawText),{},a,validIcon);return a;},[content,parseInline,n.rawText,icon,validIcon]);
  const tone=n.color[0]==='semantic'?n.color[1]:'secondary', sz=badgeSizes[n.size].icon;
  const name=n.label??(content?nodes.map(x=>x.type==='icon'?x.name:x.text).join(''):n.rawText||icon||'');
  return <span className="oi-badge" id={n.id} role="img" aria-label={String(name)} data-color={tone} data-size={n.size} data-pill={n.pill?'':undefined} data-variant={n.variant} data-d-component="badge" data-d-weight={({400:'normal',500:'medium',600:'semibold',700:'bold'})[n.weight]} data-d-hoverable={n.onHover?'':undefined} data-badge-size={n.size} data-badge-variant={n.variant} data-badge-kind={n.color[0]} data-badge-color={n.color[0]==='direct'?undefined:n.color[1]} onPointerEnter={e=>e.pointerType!=='touch'&&n.onHover?.(true,e)} onPointerLeave={e=>e.pointerType!=='touch'&&n.onHover?.(false,e)} style={{...badgePaint(n),...cssInsets(padding),maxWidth:cssMaxWidth(maxWidth),fontWeight:n.weight}}>
   {nodes.map((run,i)=>runElement(run,i,Icon,sz))}
  </span>;
}
