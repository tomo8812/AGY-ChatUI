import {useId,useLayoutEffect,useRef,type RefObject} from 'react';
import {createPortal} from 'react-dom';
import {AnimatePresence} from 'motion/react';
import {Button} from '@openai/apps-sdk-ui/components/Button';
import {ChevronRightMd} from '@openai/apps-sdk-ui/components/Icon';
import {Badge} from '@openai/apps-sdk-ui/components/Badge';
import {PopupDialog,DraggablePopupSheet} from '../../v87/popup-sheet';
import {List,ListItem} from '../openui/batch/structure/List';
import '../openui/batch/structure/structure.css';
import {ShellButton} from '../mobile/MobileShell';
import {WorkspaceLink} from './WorkspaceChrome';
import {buildArtifactContentUrl} from '../../utils/viewerCache';
import type {WorkspaceRevision} from '../../api/workspace';
import type {ArtifactRecord} from '../../types';

export function historicalArtifact(artifact:ArtifactRecord,version:WorkspaceRevision):ArtifactRecord {
  const {revision,sha256,sizeBytes,dependencyManifestHash}=version;
  return {...artifact,revision,sha256,sizeBytes,dependencyManifestHash};
}

interface Props {
  open:boolean;
  trigger:RefObject<HTMLButtonElement|null>;
  artifact:ArtifactRecord;
  revisions:WorkspaceRevision[]|null;
  selectedRevision:number|null;
  busy:boolean;
  error:string|null;
  notice:string|null;
  canPreviewHistory:boolean;
  textHistoryPreview:boolean;
  previewVersion:WorkspaceRevision|null;
  previewText:{revision:number;text:string;error?:boolean}|null;
  diffRevision:number|null;
  onSelect:(revision:number)=>void;
  onPreview:(version:WorkspaceRevision)=>void;
  onDiff:(version:WorkspaceRevision)=>void;
  onRestore:(version:WorkspaceRevision)=>void;
  onRestoreBundle:(version:WorkspaceRevision)=>void;
  onClose:()=>void;
}
const actorLabel={user:'ユーザー',ai:'AI',system:'システム'} as const;

export function WorkspaceHistoryDialog({open,trigger,artifact,revisions,selectedRevision,busy,error,notice,
  canPreviewHistory,textHistoryPreview,previewVersion,previewText,diffRevision,onSelect,onPreview,onDiff,onRestore,onRestoreBundle,onClose}:Props){
  const id=useId(),listRef=useRef<HTMLDivElement>(null);
  const sorted=revisions?[...revisions].sort((a,b)=>b.revision-a.revision):null;
  const selected=sorted?.find(v=>v.revision===selectedRevision)??sorted?.find(v=>v.revision===artifact.revision)??sorted?.[0];
  const current=selected?.revision===artifact.revision;
  useLayoutEffect(()=>{
    const list=listRef.current,button=list?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if(!open||!list||!button)return;
    const reveal=()=>{
      const r=list.getBoundingClientRect(),b=button.getBoundingClientRect();
      if(b.top<r.top||b.height>r.height)list.scrollTop+=b.top-r.top;
      else if(b.bottom>r.bottom)list.scrollTop+=b.bottom-r.bottom;
    };
    reveal();
    const observer=new ResizeObserver(reveal);
    observer.observe(list);observer.observe(button);
    return()=>observer.disconnect();
  },[open,selected?.revision]);
  return createPortal(<AnimatePresence>
    {open&&<PopupDialog key={id} id={id} trigger={trigger} view="history" label="バージョン履歴" scopeLabel={artifact.filename}
      onCancel={onClose} onDismiss={onClose} dismissDisabled={busy} focusSelector=".reasoning-title">
      <DraggablePopupSheet onDismiss={onClose} dismissDisabled={busy} className="workspace-history-sheet" title={
        <Button className="reasoning-title" variant="ghost" color="primary" size="2xl" disabled={busy} aria-label="履歴を閉じる" onClick={onClose}>バージョン履歴<ChevronRightMd aria-hidden/></Button>
      }>
        <div className="workspace-history-content">
          <div ref={listRef} className="workspace-history-list">
            {error&&<div className="error-box" role="alert">{error}</div>}
            {notice&&<div className="success-box" role="status">{notice}</div>}
            {!sorted?(error?null:<p role="status">読み込み中…</p>):sorted.length===0?<p>履歴がありません。</p>:
              <List marker="bullet" connector="solid" gap="8px" aria-label="ファイルのバージョン">
                {sorted.map(version=><ListItem key={version.revision} data-history-revision={version.revision} data-current={version.revision===artifact.revision||undefined}>
                  <button type="button" className="workspace-history-row" aria-pressed={selected?.revision===version.revision}
                    aria-label={'バージョン '+version.revision} disabled={busy} onClick={()=>onSelect(version.revision)}>
                    <span className="workspace-history-row-title"><strong>バージョン {version.revision}</strong>
                      {version.revision===artifact.revision&&<Badge color="success" variant="soft">現在</Badge>}
                    </span>
                    <time dateTime={new Date(version.createdAt).toISOString()}>{new Date(version.createdAt).toLocaleString('ja-JP')}</time>
                    <span className="workspace-history-description">{actorLabel[version.actorKind]}{version.operationSummary?' · '+version.operationSummary:''}</span>
                    {!version.blobAvailable&&<small>スナップショットなし</small>}
                  </button>
                </ListItem>)}
              </List>}
          </div>
          {selected&&<section className="workspace-history-actions" aria-label={'選択中のバージョン '+selected.revision}>
            {diffRevision===selected.revision&&selected.diffPatch&&<pre className="workspace-history-source">{selected.diffPatch}</pre>}
            {previewVersion?.revision===selected.revision&&(previewText?.revision===selected.revision?previewText.error?
              <p role="alert">{previewText.text}</p>:<><pre className="workspace-history-source">{previewText.text}</pre>{selected.sizeBytes>65536&&<small>先頭 64 KiB を表示しています。</small>}</>:
              <p role="status">読み込み中…</p>)}
            <div className="workspace-history-action-row">
              {selected.previewable&&canPreviewHistory&&<WorkspaceLink className="btn btn-secondary btn-sm"
                href={buildArtifactContentUrl(historicalArtifact(artifact,selected),{convertedPdf:true})}
                target="_blank" rel="noopener noreferrer">プレビュー</WorkspaceLink>}
              {selected.previewable&&textHistoryPreview&&<ShellButton type="button" mobileVariant="secondary" mobileSize="small" className="btn btn-secondary btn-sm"
                aria-expanded={previewVersion?.revision===selected.revision} disabled={busy} onClick={()=>onPreview(selected)}>プレビュー</ShellButton>}
              {selected.diffPatch&&<ShellButton type="button" mobileVariant="secondary" mobileSize="small" className="btn btn-secondary btn-sm"
                aria-expanded={diffRevision===selected.revision} disabled={busy} onClick={()=>onDiff(selected)}>差分</ShellButton>}
              {selected.blobAvailable&&<WorkspaceLink className="btn btn-secondary btn-sm"
                href={buildArtifactContentUrl(historicalArtifact(artifact,selected),{download:true})}
                data-agy-download-mime={artifact.mimeType} download={artifact.filename}>ダウンロード</WorkspaceLink>}
              <ShellButton type="button" mobileVariant="primary" mobileSize="small" className="btn btn-primary btn-sm"
                disabled={busy||current||!selected.restorable} onClick={()=>onRestore(selected)}>復元</ShellButton>
              {selected.restorable&&selected.dependencyManifestHash&&!current&&<ShellButton type="button" mobileVariant="secondary" mobileSize="small" className="btn btn-secondary btn-sm"
                disabled={busy} onClick={()=>onRestoreBundle(selected)}>依存ごと復元</ShellButton>}
            </div>
            {!current&&!selected.restorable&&<small>このバージョンは復元できません。</small>}
            {!current&&!selected.previewable&&<small>プレビューは利用できません。</small>}
            {busy&&<p role="status">処理中…</p>}
          </section>}
        </div>
      </DraggablePopupSheet>
    </PopupDialog>}
  </AnimatePresence>,document.body);
}
