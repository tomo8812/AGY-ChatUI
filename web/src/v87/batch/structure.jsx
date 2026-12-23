import React from 'react';
import {Popover} from '@openai/apps-sdk-ui/components/Popover';
import {AnswerTable} from '../text-table-divider';
import {createStructureKit} from '../../components/openui/batch/structure/kit';
// Component bounds, collision handling, focus restoration and Escape remain
// with the host's existing SDK (including its scoped portal).
function StructurePopup({trigger,children,side,align,disabled,initialOpen}){
 const [open,setOpen]=React.useState(!!initialOpen&&!disabled);
 React.useEffect(()=>{setOpen(!!initialOpen&&!disabled)},[initialOpen,disabled]);
 return <Popover open={!disabled&&open} onOpenChange={setOpen}><Popover.Trigger><button disabled={disabled} data-agy-batch="structure" data-d-inline="" data-d-component="popover-trigger" className="dil-pop-trigger" type="button">{trigger}</button></Popover.Trigger>
 <Popover.Content aria-label="詳細" side={side} align={align} avoidCollisions><div style={{padding:14,maxWidth:'min(340px,85vw)'}} data-d-component="popover-content">{children}</div></Popover.Content></Popover>;
}
export function makeBatchStructure(host){return createStructureKit({...host,TableFrame:AnswerTable,Popup:StructurePopup})}
