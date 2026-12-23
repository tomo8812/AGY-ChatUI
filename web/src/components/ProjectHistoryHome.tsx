import React, { useState } from 'react';
import type { ChatRecord, ProjectRecord } from '../types';
import { ChatNavbar, ShellButton } from './mobile/MobileShell';
import { ChevronIcon, FolderIcon } from './Icons';

// An explicit destination, not the project settings dialog and not a blank chat.
export function ProjectHistoryHome({ project, chats, returnChat, onBack, onChat, onSettings, onNew, onFile }: {
  project: ProjectRecord; chats: ChatRecord[]; returnChat: boolean;
  onBack: () => void; onChat: (id:string) => void; onSettings: () => void; onNew: () => void;
  onFile: (id:string) => Promise<void>;
}) {
  const [section,setSection]=useState<'chats'|'files'>('chats');
  const [error,setError]=useState('');
  const members=chats.filter(c=>c.userId===project.userId&&c.projectId===project.id);
  return <section className="project-history-home" data-project-hub="" aria-label={project.name}>
    <ChatNavbar left={<ShellButton type="button" className="circle-icon-btn" aria-label={returnChat?'元のチャットに戻る':'新規チャットに戻る'} onClick={onBack}><ChevronIcon dir="left" size={20}/></ShellButton>}
      center={<h2 className="project-home-title"><FolderIcon size={18}/> {project.name}</h2>}
      right={<details className="project-home-actions"><summary aria-label="プロジェクトの操作">…</summary>
        <div><ShellButton type="button" onClick={onNew}>新規チャット</ShellButton>
        <ShellButton type="button" onClick={e=>{e.currentTarget.closest('details')?.removeAttribute('open');onSettings()}}>プロジェクト設定</ShellButton></div>
      </details>}/>
    <nav aria-label="プロジェクトの表示"><ShellButton type="button" aria-pressed={section==='chats'} onClick={()=>setSection('chats')}>チャット</ShellButton>
      <ShellButton type="button" aria-pressed={section==='files'} onClick={()=>setSection('files')}>情報源</ShellButton></nav>
    <div className="project-home-content">
      {error && <p role="alert">{error}</p>}
      {section==='chats'?<div className="project-chat-list">{members.length?members.map(chat=>
        <ShellButton type="button" className="chat-item" key={chat.id} onClick={()=>onChat(chat.id)}>
          <span className="truncate">{chat.title}</span>{chat.latestUserPrompt && <small className="truncate">{chat.latestUserPrompt}</small>}
        </ShellButton>):<p>チャットはありません</p>}</div>:
        <ul>{project.files.length?project.files.map(file=><li key={file.id}>
          {file.artifactId?<ShellButton type="button" onClick={()=>{setError('');void onFile(file.artifactId!).catch(()=>setError('資料を開けませんでした。'))}}>{file.filename}</ShellButton>:file.filename}
        </li>):<li>資料はありません</li>}</ul>}
    </div>
  </section>;
}
