import React from 'react';
import {Popover} from '@openai/apps-sdk-ui/components/Popover';
import {AnswerTable} from '../text-table-divider';
import {createStructureKit} from '../../components/openui/batch/structure/kit';
// Component bounds, collision handling, focus restoration and Escape remain
// with the host's existing SDK (including its scoped portal).
function StructurePopup({trigger,children,side,align,disabled,initialOpen}){
 // Declarative "open" in a model response is a presentation instruction,
 // not a request to interrupt whatever the reader is doing (including typing).
 const [entry,setEntry]=React.useState(initialOpen&&!disabled?'passive':null);
 React.useEffect(()=>{setEntry(initialOpen&&!disabled?'passive':null)},[initialOpen,disabled]);
 return <Popover open={!disabled&&entry!==null} onOpenChange={next=>setEntry(next?'user':null)}><Popover.Trigger><button disabled={disabled} data-agy-batch="structure" data-d-inline="" data-d-component="popover-trigger" className="dil-pop-trigger" type="button">{trigger}</button></Popover.Trigger>
 <Popover.Content aria-label="詳細" side={side} align={align} avoidCollisions passive={entry==='passive'}>
   <div style={{padding:14,maxWidth:'min(340px,85vw)'}} data-d-component="popover-content"
     onFocusCapture={()=>{if(entry==='passive')setEntry('user')}}>{children}</div>
 </Popover.Content></Popover>;
}
export function makeBatchStructure(host){return createStructureKit({...host,TableFrame:AnswerTable,Popup:StructurePopup})}
