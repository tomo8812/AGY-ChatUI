import React, {useLayoutEffect,useRef,useState} from "react";

// The public Table still accepts columns and a cell matrix. Its existing parser
// formats numbers, computes numeric-column alignment and resolves child nodes.
export function AnswerTable({columns=[],rows=[],numericColumns=[],children,columnSizing="auto",dividers=true}){
  const root=useRef(null),port=useRef(null),surface=useRef(null);
  const [edges,setEdges]=useState([false,false]);
  useLayoutEffect(()=>{
    const v=port.current,t=surface.current;if(!v||!t)return;
    const wrapper=root.current, parent=wrapper.parentElement;
    // Resolve the host thread from its own scroll pane and content rail.
    // The reference capture's 1559 and 768 px are outcomes, not breakpoints.
    const thread=wrapper.closest(".messages-scroll");
    const local=wrapper.closest(".openui-intelligent-card,.openui-intelligent-box,.openui-intelligent-row,.openui-intelligent-grid,.openui-intelligent-carousel,.agy-table-viewport");
    function layout(){
      if(!thread||local||!parent||!parent.clientWidth)return;
      const box=parent.getBoundingClientRect(),cs=getComputedStyle(parent);
      const pl=parseFloat(cs.paddingLeft)||0,pr=parseFloat(cs.paddingRight)||0;
      const start=box.left+parent.clientLeft+pl,inner=parent.clientWidth-pl-pr;
      const outer=thread.getBoundingClientRect().left+thread.clientLeft;
      const gutter=Math.max(0,Math.min(start-outer,outer+thread.clientWidth-start-inner));
      wrapper.style.setProperty("--agy-thread-room",(inner+2*gutter)+"px");
      wrapper.style.setProperty("--agy-thread-width",inner+"px");
    }
    const update=()=>{
      layout();
      const vr=v.getBoundingClientRect(),tr=t.getBoundingClientRect();
      const next=[tr.left<vr.left-1,tr.right>vr.right+1];
      setEdges(old=>old[0]===next[0]&&old[1]===next[1]?old:next);
    };
    update();
    const ro=new ResizeObserver(update);ro.observe(v);ro.observe(t);if(thread&&!local&&parent){ro.observe(parent);ro.observe(thread)}
    v.addEventListener("scroll",update,{passive:true});
    return ()=>{ro.disconnect();v.removeEventListener("scroll",update)};
  },[]);
  return <div ref={root} className="openui-table-container agy-reference-table" data-d-component="table" data-d-column-sizing={columnSizing}>
    <div ref={port} className="agy-table-viewport" data-d-table-viewport="true">
      <table ref={surface} className="openui-table" data-d-dividers={dividers?"":undefined} data-d-column-sizing={columnSizing}>
        {children??<><thead data-d-component="table-section"><tr data-d-component="table-row">{columns.map((v,i)=><th key={i} scope="col" data-d-component="table-cell" data-d-valign="start" style={{textAlign:numericColumns[i]?"right":"start"}}>{v}</th>)}</tr></thead>
        <tbody data-d-component="table-section">{rows.map((r,j)=><tr key={j} data-d-component="table-row">{columns.map((_,i)=><td key={i} data-d-component="table-cell" data-d-valign="start" style={{textAlign:numericColumns[i]?"right":"start"}}>{r[i]}</td>)}</tr>)}</tbody></>}
      </table>
    </div>
    <div aria-hidden="true" className="agy-table-edges" data-d-overflow-left={edges[0]?"":undefined} data-d-overflow-right={edges[1]?"":undefined}/>
  </div>;
}

// Compatibility export: direct consumers and OpenUI now use the same rule.
export {BatchDivider as AnswerDivider} from './batch/layout.jsx';
