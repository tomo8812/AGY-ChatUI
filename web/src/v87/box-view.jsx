import React from 'react';
import {boxPresentation} from './box-style.mjs';
export function AnswerBox({children,...props}){
 const p=boxPresentation(props);
 return <div className="openui-intelligent-box" data-oi-box="" data-box-axis={p.row?'row':'col'} data-box-align={props.align} data-box-auto={p.auto?'':undefined} data-box-width={p.hasWidth?'':undefined} data-box-scroll={p.scroll?'':undefined} style={p.style}>{children}</div>;
}
