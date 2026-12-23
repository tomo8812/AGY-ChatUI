import './dev-policy';
import { Component, useCallback, useMemo, useSyncExternalStore, useState, type ReactNode, type MouseEvent, type DragEvent } from 'react';
import { ThemeProvider } from '@openuidev/intelligent-ui-library';
import { Renderer, type Library, type RendererProps, type OpenUIError } from '@openuidev/react-lang';
import { agyOpenUiLibrary, OpenUiImageResolver } from './catalog';
import { IntelligentUiMobile } from './mobile/IntelligentUiMobile';
import { createMobileLibrary } from './mobile/mobileLibrary';
import { agyStoreBoundaryRevision } from '@agy/openui-verified-runtime';
import { createNativeStoreBoundary, storeGuardKey, storeBudgetNotice } from './nativeStoreBoundary';
import type {QueryData} from './nativeLocalQuery';
import './surface.css';

function mobileSnapshot(){return document.documentElement.dataset.layoutMode==='mobile';}
function watchLayout(update:()=>void){
  const observer=new MutationObserver(update);
  observer.observe(document.documentElement,{attributes:true,attributeFilter:['data-layout-mode']});
  return ()=>observer.disconnect();
}

type EngineProps=Pick<RendererProps,'onStateUpdate'|'initialState'|'onAction'|'onError'>;
export interface OpenUiSurfaceProps extends EngineProps {
  guardNativeState?:boolean;
  queryData?:QueryData;
  response:string; isStreaming:boolean; mode?:'light'|'dark';
  /** Only the host chooses an alternate registered library (e.g. legacy adapters). */
  library?:Required<Library>;
  resolveImage?:(resource:string)=>string|undefined;
}

/** URL clicks from upstream Link or text/markdown inline links must obey the
 * same explicit confirmation as AGY; no navigation or loading happens on mount. */
function anchor(event:MouseEvent|DragEvent):HTMLAnchorElement|null {
  const el=event.target; return el instanceof Element?el.closest('a[href]'):null;
}
function activateLink(event:MouseEvent) {
  const link=anchor(event); if(!link)return;
  event.preventDefault(); event.stopPropagation();
  const target=link.getAttribute('href');
  if(!target||target.length>2048)return;
  let url:URL; try { url=new URL(target); } catch { return; }
  if((url.protocol==='https:'||url.protocol==='http:') && !url.username && !url.password && window.confirm('次のリンクを開きますか？\n'+target))
    window.open(url.href,'_blank','noopener,noreferrer');
}
function preventNativeLink(event:MouseEvent|DragEvent){ if(anchor(event)){event.preventDefault();event.stopPropagation();} }

class SurfaceBoundary extends Component<{children:ReactNode;response:string},{failed:boolean}> {
  state={failed:false};
  static getDerivedStateFromError(){return {failed:true};}
  componentDidUpdate(prev:Readonly<{children:ReactNode;response:string}>){
    if(this.state.failed&&this.props.response!==prev.response)this.setState({failed:false});
  }
  render(){return this.state.failed?<p role="status">この UI を表示できませんでした。</p>:this.props.children;}
}
function SurfaceContent({response,isStreaming,mode='light',library=agyOpenUiLibrary,resolveImage,onAction,onStateUpdate,initialState,onError,guardNativeState=false,queryData}:OpenUiSurfaceProps){
  const mobile=useSyncExternalStore(watchLayout,mobileSnapshot,()=>false);
  const responsiveCatalog=createMobileLibrary(library);
  const [storeStopped,setStoreStopped]=useState(false);
  const stateGuard=useMemo(()=>guardNativeState?createNativeStoreBoundary(response,()=>setStoreStopped(true),queryData):null,[guardNativeState,response,queryData]);
  const catalog=useMemo(()=>{
    if(!stateGuard)return responsiveCatalog;
    const host=Object.create(responsiveCatalog) as typeof responsiveCatalog;
    Object.defineProperty(host,storeGuardKey,{value:stateGuard.decorate});
    return host;
  },[responsiveCatalog,stateGuard]);
  const [diagnostic,setDiagnostic]=useState('');
  const report=useCallback((errors:OpenUIError[])=>{
    onError?.(errors);
    setDiagnostic([...new Set(errors.filter(e=>e.severity!=='warning').map(e=>e.code))].join(', '));
  },[onError]);
  if(guardNativeState&&(agyStoreBoundaryRevision!==1||initialState!==undefined))return <p role="status">状態の検証機構を利用できません。</p>;
  if(storeStopped)return <p role="status">{storeBudgetNotice}</p>;
  return <div className="agy-openui-surface" data-openui-streaming={isStreaming} data-openui-mode={mode}
    onClickCapture={activateLink} onAuxClickCapture={preventNativeLink} onContextMenuCapture={preventNativeLink} onDragStartCapture={preventNativeLink}>
    <OpenUiImageResolver.Provider value={resolveImage}>
      <IntelligentUiMobile dark={mode==='dark'} mobile={mobile}><ThemeProvider mode={mode}>
        <Renderer response={response} library={catalog} isStreaming={isStreaming} publishObservability={false}
          toolProvider={!isStreaming&&guardNativeState?queryData?.provider??null:null} onError={report} onAction={stateGuard?(event)=>{if(!stateGuard.blocked())onAction?.(event);}:onAction} onStateUpdate={onStateUpdate} initialState={initialState}/>
      </ThemeProvider></IntelligentUiMobile>
    </OpenUiImageResolver.Provider>
    {!isStreaming&&diagnostic&&<details className="agy-openui-diagnostic"><summary>この UI の診断</summary>{diagnostic}</details>}
  </div>;
}
export function OpenUiSurface(props:OpenUiSurfaceProps){
  return <SurfaceBoundary response={props.response}><SurfaceContent {...props}/></SurfaceBoundary>;
}
