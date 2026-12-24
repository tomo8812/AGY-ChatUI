import React from 'react';
import {cardPresentation} from './card-style.mjs';
export function AnswerCard({children,...props}){
 const p=cardPresentation(props);
 return <section className={'openui-intelligent-card openui-intelligent-card--variant-'+(p.soft?'soft':'outline')} data-oi-card="" data-card-soft={p.soft?'':undefined} data-card-auto={p.auto?'':undefined} data-card-shadow={p.shadow?'':undefined} data-theme={p.theme} style={p.style}>{children}</section>;
}
