import React, { Suspense, useState } from 'react';
import type {NativeAnswerHost} from './answerEntry';
import type { ActionEvent } from '@openuidev/react-lang';
import type { MessageRecord } from '../../types';
import { copyTextToClipboard } from '../../utils/clipboard';
import { useRichTheme } from '../shared-ui/useRichTheme';
import { RICH_LIMITS } from '../shared-ui/RichExprEvaluator';
import { readQueryData,type QueryData } from './nativeLocalQuery';
import { nativeProgramBudget } from './nativeProgramBudget';

const Surface = React.memo(React.lazy(async () => ({
  default: (await import('./OpenUiSurface')).OpenUiSurface,
})));

function exceedsSourceBudget(source:string) {
  const limit = RICH_LIMITS.maxJsonBytes;
  return source.length > limit || (source.length > limit/3 && new TextEncoder().encode(source).length > limit);
}

/** Only final assistant-answer Markdown can create this boundary. The engine
 * sees a display-only copy, never the message writer or session callbacks. */
export function NativeOpenUiAnswer({source,status,host}: {source:string;host?:NativeAnswerHost;status?:MessageRecord['status']}) {
  const mode = useRichTheme();
  const [pending,setPending]=useState<{source:string;scope:string;kind:'link'|'copy'|'notice';value:string}|null>(null);
  const inFlight=React.useRef(false);
  // Native action plans may await a local mutation before returning an event.
  // A callback captured by an old source/status/account/chat must not send.
  const actionLifetime=React.useMemo(()=>({source,status,scope:host?.scope}),[source,status,host?.scope]);
  const currentActionLifetime=React.useRef<typeof actionLifetime|null>(null);
  React.useLayoutEffect(()=>{
    currentActionLifetime.current=actionLifetime;
    return ()=>{currentActionLifetime.current=null;};
  },[actionLifetime]);
  const stageAction=React.useCallback((event:ActionEvent)=>{
    if(currentActionLifetime.current!==actionLifetime||status!=='completed'||!host)return;
    const stage=(kind:'link'|'copy'|'notice',value:string)=>setPending({source,scope:host.scope,kind,value});
    if(event.type==='continue_conversation'){
      const text=event.humanFriendlyMessage;
      if(typeof text!=='string'||!text.trim()||text.length>RICH_LIMITS.maxExprLength){
        stage('notice','送信できる本文がありません。');return;
      }
      // A Button/IconButton/Pressable activation has already expressed the
      // user's intent to send to this chat. The renderer cannot call the host
      // during a render; form validation and the completed/scope guards remain.
      if(inFlight.current)return;
      inFlight.current=true;
      setPending(null);
      void (async()=>{
        try{await host.send(text);}
        catch{if(currentActionLifetime.current===actionLifetime)stage('notice','送信できませんでした。');}
        finally{inFlight.current=false;}
      })();
    } else if(event.type==='CopyToClipboard'){
      const text=event.params.text;
      if(typeof text==='string'&&text.length<=RICH_LIMITS.maxExprLength)stage('copy',text);
      else stage('notice','この内容はコピーできません。');
    } else if(event.type==='open_url'){
      const raw=event.params.url;
      try {
        if(typeof raw!=='string'||raw.length>2048)throw Error();
        const url=new URL(raw);
        if((url.protocol!=='https:'&&url.protocol!=='http:')||url.username||url.password)throw Error();
        stage('link',url.href);
      } catch {stage('notice','このリンクは開けません。');}
    } else {stage('notice','この操作には対応していません。');}
  },[source,status,host,actionLifetime]);
  const active=status==='completed'&&pending&&pending.source===source&&pending.scope===host?.scope?pending:null;
  const [recording,setRecording]=useState<{scope?:string;source:string;data:QueryData;revision:number}|null>(null);
  const [error,setError]=useState('');
  const epoch=React.useRef(0);
  React.useEffect(()=>{epoch.current++;setRecording(null);setError('');return ()=>{epoch.current++;};},[host?.scope,source]);
  const local=recording?.scope===host?.scope&&recording?.source===source?recording:null;
  const tooLarge = exceedsSourceBudget(source);
  const budget = React.useMemo(() => tooLarge ? {ok:false as const,reason:'UI の表示サイズ上限を超えています。'} : nativeProgramBudget(source,status==='streaming',status==='completed'?{snapshot:{},queryData:local?.data}:undefined), [source,tooLarge,status,local]);
  // Only retain a previously committed *display* prefix of this exact stream.
  // Never promote it to a final answer or expose controls after a failed check.
  const prior=React.useRef<{scope?:string;prefix:string}|null>(null);
  const admitted=budget.ok?(budget.source??source):null;
  const old=prior.current;
  const retaining=!tooLarge&&status==='streaming'&&admitted===null&&old!==null
    &&old.scope===host?.scope&&source.startsWith(old.prefix);
  const displaySource=admitted??(retaining?old.prefix:null);
  React.useLayoutEffect(()=>{
    if(status!=='streaming'||tooLarge)prior.current=null;
    else if(admitted)prior.current={scope:host?.scope,prefix:admitted};
    else if(!retaining)prior.current=null;
  },[admitted,host?.scope,status,retaining,tooLarge]);
  const mutations=budget.ok?budget.mutationNames??[]:[];
  const names=budget.ok?[...new Set([...(budget.queryNames??[]),...mutations])]:[];
  const openData=async(file:File|undefined)=>{
    const ticket=++epoch.current;if(!file)return;
    try{
      if(file.size>RICH_LIMITS.maxJsonBytes)throw Error('データのサイズ上限を超えています。');
      const data=readQueryData(await file.text(),names);
      const admission=nativeProgramBudget(source,false,{snapshot:{},queryData:data});
      if(!admission.ok)throw Error(admission.reason);
      if(epoch.current===ticket){setRecording({scope:host?.scope,source,data,revision:ticket});setError('');}
    }catch(e){if(epoch.current===ticket)setError(e instanceof SyntaxError?'有効な JSON ではありません。':e instanceof Error?e.message:'読み込めませんでした。');}
  };
  return <section data-native-openui="" aria-label="インタラクティブ UI">
    {displaySource===null ? <p role="status">{budget.ok?'UI を読み込み中…':budget.reason}</p> :
      <div inert={status!=='completed'}>
        <Suspense fallback={<span role="status">UI を読み込み中…</span>}>
          <Surface guardNativeState={status==='completed'} queryData={local?.data} key={status==='completed'?source+':'+(local?.revision??0):'stream'} response={displaySource} isStreaming={status==='streaming'} mode={mode} onAction={stageAction} resolveImage={status==='completed'?host?.resolveImage:undefined} />
        </Suspense>
      </div>}
    {status==='completed'&&names.length>0&&<details className="agy-openui-local-data">
      <summary>{local?'ローカルの応答データを使用中':'データ未接続（回答内の初期値を表示）'}</summary>
      <p>この回答が参照するデータ: {names.join('、')}。ファイルは端末上でのみ読み込み、送信・保存しません。</p>
      {mutations.length>0&&<p>操作 {mutations.join('、')} は外部に接続していません。応答を読み込んだ場合、ボタンで記録済みの結果だけを再生します。外部のデータは変更しません。</p>}
      <p>ツール名・引数・結果を記録した JSON を選択してください。引数が変わる操作には、それに一致する応答が必要です。</p>
      <code>{JSON.stringify({responses:[{tool:names[0],arguments:{},result:{}}]})}</code>
      <label>ローカルの応答 JSON <input type="file" accept=".json,application/json" onChange={e=>{const f=e.currentTarget.files?.[0];e.currentTarget.value='';void openData(f);}}/></label>
      {local&&<button type="button" onClick={()=>{epoch.current++;setRecording(null);setError('');}}>データを外す</button>}
      {error&&<p role="alert">{error}</p>}
    </details>}
    {active&&<div role="group" aria-label="操作の確認">
      {active.kind==='link'?<>
        <p>このリンクを開きますか？</p>
        <a href={active.value} target="_blank" rel="noopener noreferrer" onClick={()=>setPending(null)}>{active.value}</a>
      </>:active.kind==='copy'?<>
        <p>この本文をクリップボードにコピーしますか？</p><pre>{active.value}</pre>
        <button type="button" onClick={async()=>{
          setPending(null);
          const ok=await copyTextToClipboard(active.value);
          setPending({source:active.source,scope:active.scope,kind:'notice',value:ok?'コピーしました。':'コピーできませんでした。'});
        }}>この本文をコピー</button>
      </>:<p role="status">{active.value}</p>}
      <button type="button" onClick={()=>setPending(null)}>{active.kind==='notice'?'閉じる':'キャンセル'}</button>
    </div>}
  </section>;
}
