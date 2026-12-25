import * as V87ChatKit from '../../v87/chat.jsx';
import { SettingsField } from '../mobile/SettingsChrome';
import { ComposerToolbar, ShellButton } from '../mobile/MobileShell';
import { ComposerSurface, ComposerTextArea, ComposerSendButton } from '../ComposerSurface';
import { EffortBar, useComposerPicker, type ComposerModelConfig } from '../EffortBar';
import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import type { ArtifactRecord } from '../../types';
import type { EditRequestRecord,WorkspaceTarget } from '../../api/workspace';
import { newRequestId } from '../../utils/requestId';
import { subscribeEditRequests, workspaceApi } from '../../api/workspace';

export function EditRequestPanel({artifact,onGeneral,target,onClear,onJump,onCompare,onWorkChange,positionControl,modelConfig}:{
  onGeneral:(text:string)=>boolean;artifact:ArtifactRecord;target:WorkspaceTarget|null;onClear:()=>void;
  onJump?:(request:EditRequestRecord)=>void;onCompare:(request:EditRequestRecord)=>void;
  onWorkChange:(work:{dirty:boolean;busy:boolean})=>void;
  positionControl?: React.ReactNode;
  modelConfig?: ComposerModelConfig;
}){
  const [instruction,setInstruction]=useState('');
  const [requests,setRequests]=useState<EditRequestRecord[]>([]);
  const [busy,setBusy]=useState(false);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState<string|null>(null);
  const [refresh,setRefresh]=useState(0);
  const [editing,setEditing]=useState<string|null>(null);
  const [editedInstruction,setEditedInstruction]=useState('');
  const dirty = Boolean(instruction.trim() ||
    editing && editedInstruction !== requests.find((request) => request.id === editing)?.instruction);
  useLayoutEffect(()=>{onWorkChange({dirty,busy})},[dirty,busy,onWorkChange]);
  useLayoutEffect(()=>()=>onWorkChange({dirty:false,busy:false}),[onWorkChange]);
  const alive=useRef(false),mutation=useRef(false);
  const sendAttempt=useRef<{ids:string;messageId:string}|null>(null);
  const listController=useRef<AbortController|null>(null);
  const latestTarget=useRef(target);latestTarget.current=target;
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;listController.current?.abort()}},[]);
  useEffect(()=>{
    const c=new AbortController();listController.current=c;setLoading(true);
    if(artifact.chatId)void workspaceApi.listRequests(artifact.chatId,artifact.id,c.signal).then(r=>{if(!c.signal.aborted)setRequests(r.requests)},()=>{if(!c.signal.aborted)setError('編集依頼を取得できませんでした。')}).finally(()=>{if(!c.signal.aborted)setLoading(false)});
    else setLoading(false);
    return()=>c.abort();
  },[artifact.chatId,artifact.id,artifact.revision,refresh]);
  useEffect(()=>subscribeEditRequests(chatId=>{
    if(chatId===artifact.chatId)setRefresh(value=>value+1);
  }),[artifact.chatId]);
  async function mutate(run:()=>Promise<void>){
    if(!artifact.chatId||mutation.current||loading)return;
    mutation.current=true;setBusy(true);setError(null);listController.current?.abort();
    try{await run();if(alive.current)setRefresh(v=>v+1)}
    catch(e){if(alive.current)setError(e instanceof Error?e.message:'編集依頼を更新できませんでした。')}
    finally{mutation.current=false;if(alive.current)setBusy(false)}
  }
  const create=()=>{
    if(!artifact.chatId||!target||!instruction.trim()||target.baseRevision!==artifact.revision)return;
    const selected=target,chatId=artifact.chatId;
    void mutate(async()=>{
      const res=await workspaceApi.createRequest(chatId,artifact.id,selected,instruction.trim());
      if(!alive.current)return;
      setRequests(prev=>[...prev,res.request]);setInstruction('');
      if(latestTarget.current===selected)onClear();
    });
  };
  const update=(id:string)=>{
    if(!artifact.chatId||!editedInstruction.trim())return;
    const chatId=artifact.chatId;
    void mutate(async()=>{
      const res=await workspaceApi.updateRequest(chatId,id,editedInstruction.trim());
      if(!alive.current)return;
      setRequests(prev=>prev.map(req=>req.id===id?res.request:req));setEditing(null);
    });
  };
  const remove=(id:string)=>{
    if(!artifact.chatId)return;
    const chatId=artifact.chatId;
    void mutate(async()=>{await workspaceApi.deleteRequest(chatId,id);if(alive.current){setRequests(prev=>prev.filter(req=>req.id!==id));if(editing===id)setEditing(null)}});
  };
  const reconfirm=(id:string)=>{
    if(!artifact.chatId||!target||target.baseRevision!==artifact.revision)return;
    const selected=target,chatId=artifact.chatId;
    void mutate(async()=>{
      const {request}=await workspaceApi.reconfirmRequest(chatId,id,selected);
      if(!alive.current)return;
      setRequests(prev=>prev.map(req=>req.id===id?request:req));
      if(latestTarget.current===selected)onClear();
    });
  };
  const resolve=(id:string)=>{
    if(!artifact.chatId||!window.confirm('変更内容を確認済みにしますか？'))return;
    const chatId=artifact.chatId;
    void mutate(async()=>{const result=await workspaceApi.resolveRequest(chatId,id);if(alive.current)setRequests(prev=>prev.map(req=>req.id===id?result.request:req))});
  };
  const drafts=requests.filter(request=>request.status==='draft');
  const reorder=(id:string,offset:number)=>{
    if(!artifact.chatId)return;
    const orderedIds=drafts.map(request=>request.id);
    const index=orderedIds.indexOf(id),swap=index+offset;
    if(index<0||swap<0||swap>=orderedIds.length)return;
    [orderedIds[index],orderedIds[swap]]=[orderedIds[swap],orderedIds[index]];
    const chatId=artifact.chatId;
    void mutate(async()=>{await workspaceApi.reorderRequests(chatId,orderedIds)});
  };
  const send=()=>{
    const chatId=artifact.chatId;
    if(!chatId||drafts.length===0||modelConfig?.pending)return;
    const requestIds=drafts.map(request=>request.id);
    const ids=JSON.stringify(requestIds);
    void mutate(async()=>{
      if(sendAttempt.current?.ids!==ids)sendAttempt.current={ids,messageId:newRequestId()};
      const result=await workspaceApi.sendRequests(chatId,requestIds,sendAttempt.current.messageId);
      if(alive.current)setRequests(prev=>prev.map(request=>result.requests.find(sent=>sent.id===request.id)??request));
      sendAttempt.current=null;
    });
  };
  const disabled=busy||loading;
  const modelPending=modelConfig?.pending??false;
  const pickerAvailable=Boolean(modelConfig&&(modelConfig.options.length||modelConfig.modelOptions.length));
  const {open:pickerOpen,setOpen:setPickerOpen}=useComposerPicker(modelConfig?.chatId??artifact.id,pickerAvailable);
  return <div className="workspace-edit-requests">
    {target&&<div className="workspace-selection">{target.label}<button type="button" disabled={busy} onClick={onClear}>解除</button></div>}
    {positionControl&&<div className="workspace-position-control">{positionControl}</div>}
    {target&&target.baseRevision!==artifact.revision?<p className="warn-banner">対象を選び直してください。</p>:
      <ComposerSurface onSubmit={event=>{
        event.preventDefault();
        if(busy||modelPending||!!target&&loading||!instruction.trim())return;
        if(target)create();
        else if(!onGeneral(instruction.trim()))setError('チャットの入力欄を開いてください。');
      }}>
        <ComposerTextArea aria-label="依頼内容" placeholder="変更を依頼する" rows={1} maxLength={10000}
          value={instruction} readOnly={busy} onChange={e=>setInstruction(e.target.value)}/>
        <ComposerToolbar>
          <div className="composer-toolbar-left">
            {modelConfig&&<EffortBar key={modelConfig.chatId} loading={modelConfig.loading}
              options={modelConfig.options} value={modelConfig.value} modelOptions={modelConfig.modelOptions}
              selectedModelId={modelConfig.selectedModelId} optionsModelId={modelConfig.optionsModelId}
              modelIsSavedOnly={modelConfig.modelIsSavedOnly} effortIsSavedOnly={modelConfig.effortIsSavedOnly}
              disabled={busy||modelConfig.disabled} scopeLabel={undefined} open={pickerOpen} onOpenChange={setPickerOpen}
              changeError={modelConfig.changeError} onChange={modelConfig.onChange} onChangeModel={modelConfig.onChangeModel}/>}
          </div>
          <div className="composer-toolbar-right"><ComposerSendButton
            disabled={busy||modelPending||!!target&&loading||!instruction.trim()}
            aria-label={target?'依頼を追加':'下書きへ'} title={target?'依頼を追加':'下書きへ'}/></div>
        </ComposerToolbar>
      </ComposerSurface>}

    {error&&<div className="error-box" role="alert">{error}<ShellButton mobileVariant="secondary" mobileSize="small" type="button" className="btn btn-secondary btn-xs" disabled={busy} onClick={()=>{setError(null);setRefresh(v=>v+1)}}>再読込</ShellButton></div>}
    {loading&&<p className="muted-xs">読み込み中…</p>}
    {drafts.length>0&&<ShellButton mobileVariant="primary" mobileSize="small" type="button" className="btn btn-primary btn-sm" disabled={disabled||modelPending||editing!==null} onClick={send}>編集依頼を一括送信</ShellButton>}
    {requests.map(req=><div className="workspace-request-item" key={req.id}>
      {editing===req.id?<><SettingsField heading={<>依頼の修正</>}><V87ChatKit.Writing data-model-composer-input="" rows={3} maxLength={10000} value={editedInstruction} readOnly={busy} onChange={e=>setEditedInstruction(e.target.value)}/></SettingsField><div className="workspace-request-actions"><ShellButton mobileVariant="secondary" mobileSize="small" type="button" className="btn btn-secondary btn-xs" disabled={disabled||!editedInstruction.trim()} onClick={()=>update(req.id)}>修正を保存</ShellButton><ShellButton mobileSize="small" type="button" className="btn btn-ghost btn-xs" disabled={busy} onClick={()=>setEditing(null)}>取消</ShellButton></div></>:<div>{req.instruction}</div>}
      <small>{req.status==='draft'?'未送信':req.status==='applied_unverified'?'確認待ち':req.status==='resolved'?'確認済み':req.status==='sent'?'送信済み':'再確認が必要'} · v{req.baseRevision}{req.appliedRevision!==null&&<> → v{req.appliedRevision}</>}</small>
      {req.selectedContentSnapshot&&<details className="workspace-request-target"><summary>対象の内容</summary><pre>{req.selectedContentSnapshot}</pre></details>}
      <div className="workspace-request-actions">
        {onJump&&<ShellButton mobileVariant="secondary" mobileSize="small" type="button" className="btn btn-secondary btn-xs" disabled={disabled} onClick={()=>onJump(req)}>対象へ移動</ShellButton>}
        {req.appliedRevision!==null&&<ShellButton mobileVariant="secondary" mobileSize="small" type="button" className="btn btn-secondary btn-xs" disabled={disabled} onClick={()=>onCompare(req)}>変更前後を比較</ShellButton>}
        {req.status==='draft'&&editing!==req.id&&<><ShellButton mobileSize="small" type="button" className="btn btn-ghost btn-xs" disabled={disabled} onClick={()=>{setEditing(req.id);setEditedInstruction(req.instruction)}}>指示を修正</ShellButton><ShellButton mobileSize="small" type="button" className="btn btn-ghost btn-xs" disabled={disabled||drafts[0]?.id===req.id} onClick={()=>reorder(req.id,-1)}>上へ</ShellButton><ShellButton mobileSize="small" type="button" className="btn btn-ghost btn-xs" disabled={disabled||drafts.at(-1)?.id===req.id} onClick={()=>reorder(req.id,1)}>下へ</ShellButton><ShellButton mobileSize="small" type="button" className="btn btn-ghost btn-xs" disabled={disabled} onClick={()=>remove(req.id)}>削除</ShellButton></>}
        {(req.status==='needs_review'||req.status==='stale')&&target?.baseRevision===artifact.revision&&target&&
          <ShellButton mobileVariant="secondary" mobileSize="small" type="button" className="btn btn-secondary btn-xs" disabled={disabled} onClick={()=>reconfirm(req.id)}>選択した対象で再確認</ShellButton>}
        {req.status==='applied_unverified'&&<ShellButton mobileVariant="secondary" mobileSize="small" type="button" className="btn btn-secondary btn-xs" disabled={disabled} onClick={()=>resolve(req.id)}>変更を確認</ShellButton>}
      </div>
    </div>)}
  </div>;
}
