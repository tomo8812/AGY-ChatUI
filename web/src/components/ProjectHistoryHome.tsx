import React, { useState } from 'react';
import type { ChatRecord, ProjectRecord } from '../types';
import { api } from '../api/client';
import { HistoryRow, Tabs, useProjectPromptPreviews } from '../v87/chat.jsx';
import { ChatNavbar, ShellButton } from './mobile/MobileShell';
import { ChevronIcon, FolderIcon, ShieldIcon } from './Icons';

// An explicit destination, not the project settings dialog and not a blank chat.
export function ProjectHistoryHome({ project, chats, returnChat, onBack, onChat, onSettings, onNew, onFile }: {
  project: ProjectRecord; chats: ChatRecord[]; returnChat: boolean;
  onBack: () => void; onChat: (id:string) => void; onSettings: () => void; onNew: () => void;
  onFile: (id:string) => Promise<void>;
}) {
  const [section,setSection]=useState<'chats'|'files'>('chats');
  const [error,setError]=useState('');
  const promptPreview = useProjectPromptPreviews(section === 'chats' ? project : null, chats, api.listChats);
  const members=chats.filter(c=>c.userId===project.userId&&c.projectId===project.id);
  return <section className="project-history-home" data-project-hub="" aria-label={project.name}>
    <ChatNavbar left={<ShellButton type="button" className="circle-icon-btn project-back-trigger" aria-label={returnChat?'元のチャットに戻る':'新規チャットに戻る'} onClick={onBack}><ChevronIcon dir="left" size={20}/></ShellButton>}
      center={<h2 className="project-home-title"><FolderIcon size={18}/> {project.name}</h2>}
      right={<details className="project-home-actions"><summary aria-label="プロジェクトの操作">…</summary>
        <div><ShellButton type="button" onClick={onNew}>新規チャット</ShellButton>
        <ShellButton type="button" onClick={e=>{e.currentTarget.closest('details')?.removeAttribute('open');onSettings()}}>プロジェクト設定</ShellButton></div>
      </details>}/>
    <Tabs className="project-hub-tabs" role="tablist" aria-label="プロジェクト内容">
      <button type="button" role="tab" aria-selected={section==='chats'} onClick={()=>setSection('chats')}>チャット</button>
      <button type="button" role="tab" aria-selected={section==='files'} onClick={()=>setSection('files')}>情報源</button>
    </Tabs>
    <div className="project-home-content" role="tabpanel" aria-label={section==='chats'?'チャット':'情報源'}>
      {error && <p role="alert">{error}</p>}
      {section==='chats'?<div className="project-chat-list chat-group">{members.length?members.map(chat=>
        <HistoryRow
          key={chat.id}
          title={chat.title}
          subtitle={promptPreview(chat)}
          className="chat-item"
          contentClassName="chat-item-main"
          media={
            chat.activeRun?.status === 'running' || chat.activeRun?.status === 'queued'
              ? <span className="pulse-dot" title="実行中" />
              : chat.activeRun?.status === 'awaiting_permission'
                ? <ShieldIcon size={13} className="warn-icon" />
                : undefined
          }
          linkProps={{ type: 'button', onClick: () => onChat(chat.id) }}
        />):<p>チャットはありません</p>}</div>:
        <ul>{project.files.length?project.files.map(file=><li key={file.id}>
          {file.artifactId?<ShellButton type="button" onClick={()=>{setError('');void onFile(file.artifactId!).catch(()=>setError('資料を開けませんでした。'))}}>{file.filename}</ShellButton>:file.filename}
        </li>):<li>資料はありません</li>}</ul>}
    </div>
  </section>;
}
