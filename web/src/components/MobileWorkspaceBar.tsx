import { ProjectBadge } from './ProjectBadge';
import { CatalogSearch, catalogMatch } from './CatalogSearch';
import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import type { ProjectRecord } from '../types';
import { FolderIcon, PlusIcon, PlugIcon, SettingsIcon, SparklesIcon } from './Icons';

type Props = {
  atHome: boolean;
  hubOpen: boolean;
  projectOpen: boolean;
  onProjectChange: (open: boolean) => void;
  onHubChange: (open: boolean) => void;
  projects: readonly ProjectRecord[];
  onNewChat: () => void;
  onNewProjectChat: (projectId: string) => void;
  onEditProject: (project: ProjectRecord) => void;
  onNewProject: () => void;
  onOpenSettings: () => void;
  onOpenSkills: () => void;
  onOpenMcp?: () => void;
};

export function MobileWorkspaceBar({
  atHome, hubOpen, onHubChange, projectOpen, onProjectChange, projects, onNewChat, onNewProjectChat, onEditProject, onNewProject, onOpenSettings, onOpenSkills, onOpenMcp,
}: Props) {
  const [projectQuery, setProjectQuery] = useState('');
  const matchingProjects = projectOpen
    ? projects.filter(project => catalogMatch(projectQuery, project.name, project.description))
    : [];
  const closeButton = useRef<HTMLButtonElement>(null);
  const projectButton = useRef<HTMLButtonElement>(null);
  const hubButton = useRef<HTMLButtonElement>(null);
  const hubHeading = useRef<HTMLHeadingElement>(null);
  const chatFocus = useRef<HTMLElement | null>(null);
  const restoreChatFocus = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const projectStage = useRef<HTMLDivElement>(null);
  const projectMotion = useRef<Animation | null>(null);
  const projectClosing = useRef(false);
  const projectName = useId();
  const projectId = useId();
  const hubName = useId();
  const hubId = useId();

  useLayoutEffect(() => {
    const el = dialog.current;
    if (!projectOpen) {
      setProjectQuery('');
      return;
    }
    if (!el) return;
    // A native modal left behind by a pointer/layout change makes the desktop inert.
    const root = document.documentElement;
    const observer = new MutationObserver(() => {
      if (root.dataset.layoutMode !== 'mobile' || root.dataset.deviceClass !== 'mobile-touch') {
        onProjectChange(false);
      }
    });
    observer.observe(root, { attributes: true, attributeFilter: ['data-layout-mode', 'data-device-class'] });
    el.showModal();
    closeButton.current?.focus({ preventScroll: true });
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (!preference.matches && projectStage.current?.animate) {
      const animation = projectStage.current.animate(
        [{ transform: 'translateX(100%)' }, { transform: 'translateX(0)' }],
        { duration: 150, easing: 'cubic-bezier(.2, .7, .2, 1)' },
      );
      projectMotion.current = animation;
    }
    const applyPreference = () => {
      if (preference.matches && projectMotion.current?.playState === 'running') {
        projectMotion.current.finish();
      }
    };
    preference.addEventListener('change', applyPreference);
    return () => {
      observer.disconnect();
      preference.removeEventListener('change', applyPreference);
      const motion = projectMotion.current;
      projectMotion.current = null;
      motion?.cancel();
      projectClosing.current = false;
      if (el.open) el.close();
    };
  }, [projectOpen, onProjectChange]);

  useLayoutEffect(() => {
    if (hubOpen) {
      hubHeading.current?.focus({ preventScroll: true });
      return;
    }
    const prior = chatFocus.current;
    chatFocus.current = null;
    if (!restoreChatFocus.current) return;
    restoreChatFocus.current = false;
    const visible = prior?.isConnected && prior.getClientRects().length &&
      getComputedStyle(prior).visibility === 'visible' && !prior.closest('[inert]');
    (visible ? prior : hubButton.current)?.focus({ preventScroll: true });
  }, [hubOpen]);

  const closeProject = () => {
    dialog.current?.close();
    onProjectChange(false);
    projectButton.current?.focus({ preventScroll: true });
  };
  const backFromProject = () => {
    if (projectClosing.current) return;
    const stage = projectStage.current;
    if (!stage?.animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      closeProject();
      return;
    }
    // Escape can interrupt the entrance; reverse from the rendered position.
    const from = getComputedStyle(stage).transform;
    projectClosing.current = true;
    projectMotion.current?.cancel();
    const animation = stage.animate(
      [{ transform: from }, { transform: 'translateX(100%)' }],
      { duration: 200, easing: 'cubic-bezier(.4, 0, .6, 1)', fill: 'forwards' },
    );
    projectMotion.current = animation;
    animation.onfinish = () => {
      if (projectMotion.current === animation) closeProject();
    };
  };
  const chooseProject = (action: () => void) => {
    if (projectClosing.current) return;
    closeProject();
    action();
  };
  const showProjectEditor = (event: React.MouseEvent<HTMLButtonElement>, action: () => void) => {
    if (projectClosing.current) return;
    // Stack the editor above this native modal. Closing it restores the
    // exact row/plus button and leaves the user's list filter intact.
    event.currentTarget.focus({ preventScroll: true });
    action();
  };
  const rememberChatFocus = () => {
    const focus = document.activeElement;
    chatFocus.current = focus instanceof HTMLElement && focus.closest('.content-stage, .chat-shell-header') ? focus : null;
  };
  const returnToChat = () => {
    restoreChatFocus.current = true;
    onHubChange(false);
  };
  const handleEscape = (event: React.KeyboardEvent) => {
    if (!hubOpen || event.defaultPrevented || event.key !== 'Escape') return;
    event.preventDefault();
    returnToChat();
  };

  return (
    <>
      <nav className="ios-workspace-bar" aria-label="モバイルナビゲーション" onKeyDown={handleEscape}>
        <button type="button" className="ios-workspace-action ios-workspace-tab"
          aria-label="ホーム" aria-current={!hubOpen ? (atHome ? 'page' : 'location') : undefined}
          onClick={() => { if (hubOpen) returnToChat(); else if (!atHome) onNewChat(); }}>
          <svg aria-hidden="true" focusable="false" width="19" height="19" viewBox="0 0 24 24" fill={hubOpen ? 'none' : 'currentColor'}
            stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="m3.6 10.6 8.4-7 8.4 7v8.2a1.6 1.6 0 0 1-1.6 1.6h-4.1v-6.3H9.3v6.3H5.2a1.6 1.6 0 0 1-1.6-1.6Z" />
          </svg>
        </button>
        <button ref={projectButton} type="button" className="ios-workspace-action ios-workspace-tab"
          aria-label="プロジェクトを開く" aria-haspopup="dialog"
          aria-expanded={projectOpen} aria-controls={projectOpen ? projectId : undefined}
          onClick={() => onProjectChange(true)}>
          <FolderIcon size={20} />
        </button>
        <button ref={hubButton} type="button" className="ios-workspace-action ios-workspace-tab"
          aria-label="その他の操作" aria-current={hubOpen ? 'page' : undefined} aria-controls={hubOpen ? hubId : undefined}
          onPointerDown={() => { if (!hubOpen) rememberChatFocus(); }}
          onPointerCancel={() => { if (!hubOpen) chatFocus.current = null; }}
          onClick={event => {
            if (hubOpen) return;
            // A keyboard activation does not own a previous pointer gesture.
            if (event.detail === 0) chatFocus.current = null;
            onHubChange(true);
          }}>
          <svg aria-hidden="true" focusable="false" width="19" height="19" viewBox="0 0 24 24"
            fill={hubOpen ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={hubOpen ? 1.4 : 1.8}>
            {[5.8, 18.2].flatMap(y => [5.8, 18.2].map(x =>
              <circle key={`${x}-${y}`} cx={x} cy={y} r={hubOpen ? 4.9 : 3.6} />
            ))}
          </svg>
        </button>
      </nav>
      {hubOpen && (
        <section id={hubId} className="ios-workspace-hub" aria-labelledby={hubName} onKeyDown={handleEscape}>
          <div className="ios-workspace-hub-inner">
            <header className="ios-workspace-hub-heading">
              <button type="button" className="ios-workspace-action ios-workspace-hub-back"
                aria-label="チャットに戻る" onClick={returnToChat}>
                <svg aria-hidden="true" focusable="false" width="22" height="22" viewBox="0 0 24 24"
                  fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m14 6-6 6 6 6" />
                </svg>
              </button>
              <h1 ref={hubHeading} id={hubName} tabIndex={-1}>ツール</h1>
            </header>
            <ul className="ios-workspace-hub-list">
              <li><HubRow icon={<SettingsIcon size={25} />} tone="settings" label="設定" onClick={onOpenSettings} /></li>
              <li><HubRow icon={<SparklesIcon size={25} />} tone="skills" label="スキル" onClick={onOpenSkills} /></li>
              {onOpenMcp && <li><HubRow icon={<PlugIcon size={26} />} tone="mcp" label="MCP管理" onClick={onOpenMcp} /></li>}
            </ul>
          </div>
        </section>
      )}
      {projectOpen && (
        <dialog ref={dialog} id={projectId} className="ios-workspace-sheet" aria-labelledby={projectName}
          onCancel={event => { event.preventDefault(); backFromProject(); }}>
          <div ref={projectStage} className="ios-workspace-sheet-stage">
            <div className="ios-workspace-sheet-card">
              <header className="ios-workspace-nested-head">
                <button ref={closeButton} className="ios-workspace-action" aria-label="プロジェクトを閉じる" type="button" onClick={backFromProject}>
                  <svg aria-hidden="true" focusable="false" width="22" height="22" viewBox="0 0 24 24"
                    fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="m14 6-6 6 6 6" />
                  </svg>
                </button>
                <h2 id={projectName}>プロジェクト</h2>
                <button className="ios-workspace-action" aria-label="新しいプロジェクト" type="button" onClick={event => showProjectEditor(event, onNewProject)}>
                  <PlusIcon size={19} />
                </button>
              </header>
              {projects.length === 0 ? <div className="ios-workspace-project-empty">
                <span className="ios-workspace-project-icon"><FolderIcon size={18} aria-hidden="true"/></span>
                <strong>プロジェクトはまだありません</strong>
                <span>チャット、資料、共有指示をひとつにまとめられます。</span>
                <button type="button" className="btn btn-primary" onClick={event => showProjectEditor(event, onNewProject)}>プロジェクトを作成</button>
              </div> : matchingProjects.length === 0
                ? <p className="ios-workspace-project-empty" role="status">一致するプロジェクトはありません</p>
                : <ul className="ios-workspace-projects">
                  {matchingProjects.map(project => (
                    <li key={project.id}>
                      <button type="button" className="ios-workspace-project-main"
                        aria-label={project.name + 'で新規チャット'} onClick={() => chooseProject(() => {
                          if (hubOpen) onHubChange(false);
                          onNewProjectChat(project.id);
                        })}>
                        <ProjectBadge className="ios-workspace-project-icon" appearance={project.appearance} size={23}/>
                        <span className="ios-workspace-project-text">{project.name}</span>
                      </button>
                      <button type="button" className="ios-workspace-action"
                        aria-label={project.name + 'を編集'} onClick={event => showProjectEditor(event, () => onEditProject(project))}>
                        <SettingsIcon size={17} />
                      </button>
                    </li>
                  ))}
                </ul>}
              <CatalogSearch label="プロジェクトを検索" value={projectQuery} onChange={setProjectQuery} />
            </div>
          </div>
        </dialog>
      )}
    </>
  );
}

function HubRow({ icon, tone, label, onClick }: {
  icon: React.ReactNode;
  tone: 'settings' | 'skills' | 'mcp';
  label: string;
  onClick: () => void;
}) {
  return (
    <button type="button" className="ios-workspace-hub-row" data-tone={tone} onClick={event => {
      // WebKit may leave focus on the page heading after a touch; native
      // settings/skills dialogs should return to this exact opener.
      event.currentTarget.focus({ preventScroll: true });
      onClick();
    }}>
      <span className="ios-workspace-hub-label">{label}</span>
      <span className="ios-workspace-hub-icon" aria-hidden="true">{icon}</span>
    </button>
  );
}
