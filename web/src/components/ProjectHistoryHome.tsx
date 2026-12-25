import { showAppModal } from '../utils/showAppModal';
import React, { useLayoutEffect, useRef, useState } from 'react';
import type { ChatRecord, ProjectRecord } from '../types';
import { api } from '../api/client';
import { Context, Group, HistoryRow, Row, Tabs, useProjectPromptPreviews } from '../v87/chat.jsx';
import { ChatNavbar, ShellButton, ScreenBackButton } from './mobile/MobileShell';
import { FolderIcon, PencilIcon, PlusIcon, ShieldIcon, TrashIcon } from './Icons';
import { deleteProjectWithConfirmation } from './projectDeletion';

// Use the same anchored top-layer context and rows as the v87 project menu.
// The trigger's geometry is preserved on desktop and mobile, including safe areas.
function ProjectActions({anchor, onClose, onEdit, onDelete, onNew}: {
  anchor: HTMLButtonElement;
  onClose: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onNew: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    showAppModal(dialog);
    return () => { if (dialog.open) dialog.close(); };
  }, []);
  const choose = (action: () => void) => { ref.current?.close(); onClose(); action(); };
  return <dialog ref={ref} className="mobile-row-action-dialog" aria-label="プロジェクトの操作"
    onCancel={event=>{event.preventDefault();event.stopPropagation();choose(()=>anchor.focus({preventScroll:true}));}}
    onClick={event=>{if(event.target===event.currentTarget) choose(()=>anchor.focus({preventScroll:true}));}}>
    <Context data-dialog-surface="" tabIndex={-1} target={anchor} className="mobile-row-menu project-actions-popover">
      <Group>
        <Row title="新規チャット" media={<PlusIcon size={18}/>} contentClassName="project-source-action"
          linkProps={{type:'button',onClick:()=>choose(onNew)}}/>
        <Row title="プロジェクトを編集する" media={<PencilIcon size={18}/>} contentClassName="project-source-action"
          linkProps={{type:'button',onClick:()=>choose(onEdit)}}/>
        <Row title="プロジェクトを削除する" media={<TrashIcon size={18}/>} className="mobile-row-delete" contentClassName="project-source-action"
          linkProps={{type:'button',onClick:()=>choose(onDelete)}}/>
      </Group>
    </Context>
  </dialog>;
}

// An explicit destination, not the project settings dialog and not a blank chat.
export function ProjectHistoryHome({ project, chats, returnChat, onBack, onChat, onSettings, onNew, onFile, onDeleted }: {
  project: ProjectRecord; chats: ChatRecord[]; returnChat: boolean;
  onBack: () => void; onChat: (id:string) => void; onSettings: () => void; onNew: () => void;
  onFile: (id:string) => Promise<void>;
  onDeleted: () => void;
}) {
  const [section,setSection]=useState<'chats'|'files'>('chats');
  const [error,setError]=useState('');
  const [actionsAnchor, setActionsAnchor] = useState<HTMLButtonElement|null>(null);
  const [deleting, setDeleting] = useState(false);
  async function removeProject() {
    setError('');
    try {
      if (await deleteProjectWithConfirmation(project,()=>setDeleting(true))) onDeleted();
    } catch {
      setError('プロジェクトの削除に失敗しました。');
    } finally {
      setDeleting(false);
    }
  }

  const promptPreview = useProjectPromptPreviews(section === 'chats' ? project : null, chats, api.listChats);
  const members=chats.filter(c=>c.userId===project.userId&&c.projectId===project.id);
  return <section className="project-history-home" data-project-hub="" aria-label={project.name}>
    <ChatNavbar left={<ScreenBackButton className="circle-icon-btn project-back-trigger" label={returnChat?'元のチャットに戻る':'新規チャットに戻る'} onClick={onBack} iconSize={20}/>}
      center={<h2 className="project-home-title"><FolderIcon size={18}/> {project.name}</h2>}
      right={<ShellButton type="button" className="project-round-control" aria-label="プロジェクトの操作"
        aria-haspopup="dialog" aria-expanded={!!actionsAnchor} disabled={deleting}
        onClick={event=>setActionsAnchor(event.currentTarget)}>
        <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
          <circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/>
        </svg>
      </ShellButton>}/>
    {actionsAnchor && <ProjectActions anchor={actionsAnchor} onClose={()=>setActionsAnchor(null)}
      onEdit={onSettings} onDelete={()=>void removeProject()} onNew={onNew}/>}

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
