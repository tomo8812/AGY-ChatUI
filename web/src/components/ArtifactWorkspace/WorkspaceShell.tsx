import { releaseOwnedFocus } from '../../utils/showAppModal';
import type { ComposerModelConfig } from '../EffortBar';
import * as V87ChatKit from '../../v87/chat.jsx';
import { ShellButton, HeaderIconButton, ScreenNavigationButton } from '../mobile/MobileShell';
import { Button } from '@openai/apps-sdk-ui/components/Button';
import {History,DotsHorizontalMoreMenu} from '@openai/apps-sdk-ui/components/Icon';
import { WorkspaceLink, WorkspaceMenu, WorkspaceCommandField } from './WorkspaceChrome';
import React, { Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ArtifactRecord, ProjectFileRecord, ProjectRecord } from '../../types';
import { api, ApiError } from '../../api/client';
import {
  workspaceApi,
  type EditRequestRecord,
  type WorkspaceCapabilities,
  type WorkspaceRevision,
  type WorkspaceTarget,
} from '../../api/workspace';
import {
  artifactVersionKey,
  buildArtifactContentUrl,
  isStaleArtifactVersion,
  notifyArtifactUpdated,
} from '../../utils/viewerCache';
import { ModalDialog, type ModalDialogHandle } from '../ModalDialog';
import { DownloadIcon } from '../Icons';
import type { DraftEntry, WorkspaceDraft, WorkspaceJump, WorkspaceMode, WorkspaceModule } from './types';
import { newRequestId } from '../../utils/requestId';
import { RequestRevisionComparison } from './RequestRevisionComparison';
import { EditRequestPanel } from './EditRequestPanel';
import {WorkspaceHistoryDialog,historicalArtifact} from './WorkspaceHistoryDialog';
import { ConflictResolverDialog, type ConflictDialogState } from './ConflictResolverDialog';
import { workspaceModuleFor } from './modules/registry';
import { PreviewUnavailableFallback } from '../shared-ui/pin';
import {useMotionVisibility} from '../../hooks/useMotionVisibility';
import './workspace.css';

class WorkspaceErrorBoundary extends React.Component<
  { resetKey: string; filename: string; mimeType: string; downloadUrl: string; children: React.ReactNode },
  { error: Error | null; prevResetKey: string }
> {
  state: { error: Error | null; prevResetKey: string } = { error: null, prevResetKey: this.props.resetKey };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  static getDerivedStateFromProps(
    props: { resetKey: string },
    state: { error: Error | null; prevResetKey: string }
  ) {
    if (props.resetKey !== state.prevResetKey) return { error: null, prevResetKey: props.resetKey };
    return null;
  }
  render() {
    if (this.state.error) {
      return (
        <PreviewUnavailableFallback
          mimeType={this.props.mimeType}
          filename={this.props.filename}
          downloadUrl={this.props.downloadUrl}
          reason={this.state.error.message}
          onRetry={() => this.setState({ error: null })}
        />
      );
    }
    return this.props.children;
  }
}

export interface WorkspaceShellProps {
  artifact: ArtifactRecord;
  module: WorkspaceModule;
  projects?: ProjectRecord[];
  activeChatId?: string | null;
  initialMode?: WorkspaceMode;
  onClose: () => void;
  onUnsavedWorkChange?: (blocked: boolean) => void;
  onGeneralDraft?: (text:string,artifact:ArtifactRecord)=>boolean;
  modelConfig?: ComposerModelConfig;
  onArtifactChanged?: (artifact: ArtifactRecord) => void;
  onOpenArtifact?: (artifact: ArtifactRecord, options?: { initialMode?: WorkspaceMode }) => void;
  onCopiedToProject?: (project: ProjectRecord, file: ProjectFileRecord) => void;
}

const inspectorLabels = {
  details: 'ファイル詳細',
  export: 'エクスポート',
  diff: '差分',
  saveProject: 'プロジェクト資料へ保存',
} as const;

function isEditableElementFocused(): boolean {
  const el = document.activeElement as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  if (el.closest('.cm-editor')) return true;
  return false;
}

export function WorkspaceShell(props: WorkspaceShellProps) {
  return <WorkspaceShellInner key={`${props.artifact.userId}:${props.artifact.id}`} {...props} />;
}

function WorkspaceShellInner({
  artifact: incoming,
  module,
  projects = [],
  activeChatId = null,
  initialMode = 'view',
  onClose,
  onUnsavedWorkChange,
  onGeneralDraft,
  modelConfig,
  onArtifactChanged,
  onOpenArtifact,
  onCopiedToProject,
}: WorkspaceShellProps) {
  const [local, setLocal] = useState(incoming);
  const artifact = isStaleArtifactVersion(local, incoming) ? local : incoming;
  const revisionKey = artifactVersionKey(artifact);
  const [mode, setMode] = useState<WorkspaceMode>(initialMode==='pin'?'pin':'view');
  const [caps, setCaps] = useState<WorkspaceCapabilities | null>(null);
  const [capKey, setCapKey] = useState('');
  const capsReady = capKey === revisionKey;
  const [capError, setCapError] = useState<string | null>(null);
  const [draft, setDraft] = useState<WorkspaceDraft | null>(null);
  const [target, setTarget] = useState<WorkspaceTarget | null>(null);
  const [jumpTarget, setJumpTarget] = useState<{ revisionKey: string; target: WorkspaceJump } | null>(null);
  const [comparison, setComparison] = useState<EditRequestRecord | null>(null);
  const viewerDialogRef = useRef<ModalDialogHandle>(null);
  const [requestDockHidden,setRequestDockHidden]=useState(false);
  const canvasPointers=useRef(new Set<number>());
  const canvasTap=useRef<{id:number;x:number;y:number;valid:boolean}|null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const requestDockRef = useRef<HTMLDivElement>(null);
  const statusRef = useRef<HTMLElement>(null);
  const [linkedArtifact, setLinkedArtifact] = useState<ArtifactRecord | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [undoState, setUndoState] = useState<{ undoable: boolean; redoable: boolean } | null>(null);

  const isProjectOriginal = artifact.scopeKind === 'project' || (!artifact.chatId && Boolean(artifact.projectId));
  const isProjectWorkingCopy = Boolean(artifact.chatId && artifact.sourceArtifactId);

  const targetGeneration = useRef(0);
  const pendingModeJump=useRef<{revisionKey:string;target:WorkspaceJump}|null>(null);
  const latestRevisionKey=useRef(revisionKey);latestRevisionKey.current=revisionKey;
  useLayoutEffect(() => {
    targetGeneration.current++;
    setTarget(null);
    const pending=pendingModeJump.current;
    pendingModeJump.current=null;
    setJumpTarget(mode==='pin'&&pending?.revisionKey===revisionKey?pending:null);
    return () => {
      targetGeneration.current++;
    };
  }, [artifact.id, mode]);

  useEffect(() => {
    if (mode !== 'pin' || !target || artifact.revision === undefined || target.baseRevision >= artifact.revision) return;
    const controller = new AbortController();
    const generation = targetGeneration.current;
    const expectedRevision = artifact.revision;
    void workspaceApi
      .resolveTarget(artifact.id, target, controller.signal)
      .then((res) => {
        if (controller.signal.aborted || generation !== targetGeneration.current) return;
        if (res.targetRevision === expectedRevision && res.resolution.status === 'resolved') {
          setTarget((cur) => {
            if (!cur || cur !== target) return cur;
            return {
              ...cur,
              baseRevision: expectedRevision,
              selector: { ...cur.selector, baseRevision: expectedRevision },
              ...(res.resolution.resolvedRange ? { range: res.resolution.resolvedRange } : {}),
              ...(res.resolution.resolvedCoords ? { contentCoords: res.resolution.resolvedCoords } : {}),
            };
          });
        }
        // When needs_review or stale, preserve the old target with its original baseRevision
        // so EditRequestPanel displays the stale selection and requires explicit reconfirmation.
      })
      .catch(() => {
        // Network/abort errors keep the previous target in needs-reconfirmation state.
      });
    return () => controller.abort();
  }, [artifact.id, artifact.revision, mode, target]);

  const clearTarget = () => {
    targetGeneration.current++;
    pendingModeJump.current=null;
    setTarget(null);
    setJumpTarget(null);
  };

  const beginTargetSelection = () => {
    const generation = ++targetGeneration.current;
    pendingModeJump.current=null;
    setTarget(null);
    setJumpTarget(null);
    return () => mode === 'pin' && generation === targetGeneration.current;
  };

  const jumpToRequest = async (request: EditRequestRecord) => {
    if (!artifact.chatId||!canPin) return;
    // A saved request can be opened from the normal viewer too. Resolve
    // first against this exact artifact revision; only a current successful
    // result is allowed to enter pin mode and transfer its location.
    clearTarget();
    const generation=targetGeneration.current;
    const isCurrent=()=>generation===targetGeneration.current&&latestRevisionKey.current===revisionKey;
    try {
      setError(null);
      const result = await workspaceApi.requestLocation(artifact.chatId, request.id);
      if (!isCurrent()) return;
      const { request: anchored, reResolution, targetRevision } = result;
      if (anchored.artifactId !== artifact.id || targetRevision !== artifact.revision || reResolution.status !== 'resolved') {
        throw new Error('対象を特定できませんでした。');
      }
      const jump={revisionKey,target:{
        selector:anchored.selector,
        range:reResolution.resolvedRange,
        coords:reResolution.resolvedCoords,
      }};
      if(mode==='pin')setJumpTarget(jump);
      else{
        pendingModeJump.current=jump;
        setMode('pin');
      }
    } catch (e) {
      if (isCurrent()) setError(e instanceof Error ? e.message : '対象を特定できませんでした。');
    }
  };

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflictDialog, setConflictDialog] = useState<ConflictDialogState | null>(null);
  const [chooseRequestVersion, setChooseRequestVersion] = useState(false);
  const [menu, setMenu] = useState(false);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const overflow = useRef<HTMLDivElement>(null);
  const [inspector, setInspector] = useState<keyof typeof inspectorLabels | null>(null);
  const [retainedInspector,setRetainedInspector]=useState<typeof inspector>(null);
  const inspectorRef=useRef<HTMLElement>(null);
  useLayoutEffect(()=>{if(inspector)setRetainedInspector(inspector)},[inspector]);
  const renderedInspector=inspector??retainedInspector;
  useMotionVisibility(inspectorRef,!!inspector,true,()=>setRetainedInspector(null));
  const [imageDetails,setImageDetails]=useState<{key:string;width:number;height:number}|null>(null);
  const [exported, setExported] = useState<ArtifactRecord | null>(null);
  const [exporting, setExporting] = useState(false);
  const [editRequestWork, setEditRequestWork] = useState({ dirty: false, busy: false });
  const blocksReload = Boolean(draft || busy || exporting || conflictDialog || editRequestWork.dirty || editRequestWork.busy);
  useLayoutEffect(() => {
    onUnsavedWorkChange?.(blocksReload);
  }, [blocksReload, onUnsavedWorkChange]);
  useLayoutEffect(() => () => onUnsavedWorkChange?.(false), [onUnsavedWorkChange]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>(projects[0]?.id ?? '');
  const exportAttempt = useRef<{ signature: string; key: string } | null>(null);

  const exportFormats = capsReady
    ? (caps?.operations ?? [])
        .filter(
          (op) =>
            op.operation.startsWith('export:') &&
            op.scope === 'mcp_and_ui' &&
            (op.availability === 'supported' || op.availability === 'partial')
        )
        .map((op) => op.operation.slice('export:'.length))
    : [];

  const [historyOpen,setHistoryOpen]=useState(false);
  const [historySelectedRevision,setHistorySelectedRevision]=useState<number|null>(null);
  const [historyRevisionKey,setHistoryRevisionKey]=useState('');
  const [history, setHistory] = useState<WorkspaceRevision[] | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyActionError,setHistoryActionError]=useState<string|null>(null);
  const [historyNotice,setHistoryNotice]=useState<string|null>(null);
  const restoreAttempt = useRef<{ signature: string; key: string } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    if (historyOpen) {
      setHistory(null);
      setHistoryError(null);
      setHistoryRevisionKey(revisionKey);
    }
    void workspaceApi.history(artifact.id, controller.signal).then(
      (result) => {
        if (!controller.signal.aborted) {
          if (result.undoState) {
            setUndoState({ undoable: result.undoState.undoable, redoable: result.undoState.redoable });
          } else {
            setUndoState(null);
          }
          if (historyOpen) setHistory(result.revisions);
        }
      },
      (e) => {
        if (!controller.signal.aborted && historyOpen) {
          setHistoryError(e instanceof Error ? e.message : '履歴を読み込めませんでした。');
        }
      }
    );
    return () => controller.abort();
  }, [historyOpen, artifact.id, revisionKey]);

  const canPreviewHistory =
    artifact.previewKind === 'pdf' ||
    artifact.previewKind === 'pptx' ||
    (exportFormats.includes('pdf') && (artifact.previewKind === 'docx' || /\.xlsx$/i.test(artifact.filename)));
  const textHistoryPreview =
    artifact.previewKind === 'markdown' ||
    artifact.previewKind === 'code' ||
    artifact.previewKind === 'html' ||
    artifact.previewKind === 'svg' ||
    artifact.previewKind === 'mermaid' ||
    artifact.previewKind === 'diff' ||
    /\.(csv|tsv)$/i.test(artifact.filename);

  const [diffRevision, setDiffRevision] = useState<number | null>(null);
  const [previewVersion, setPreviewVersion] = useState<WorkspaceRevision | null>(null);
  const [previewText, setPreviewText] = useState<{ revision: number; text: string; error?: boolean } | null>(null);

  useEffect(() => {
    if (!historyOpen || !previewVersion || !textHistoryPreview || historyRevisionKey!==revisionKey) return;
    const controller = new AbortController();
    const url = buildArtifactContentUrl(historicalArtifact(artifact, previewVersion));
    void fetch(url, {
      credentials: 'include',
      headers: previewVersion.sizeBytes > 65536 ? { Range: 'bytes=0-65535' } : undefined,
      signal: controller.signal,
    })
      .then((response) => {
        if (!response.ok || response.headers.get('X-Artifact-Revision') !== String(previewVersion.revision) || response.headers.get('X-Artifact-Sha256') !== previewVersion.sha256) {
          throw new Error('プレビューを読み込めませんでした。');
        }
        return response.text();
      })
      .then(
        (text) => {
          if (!controller.signal.aborted) setPreviewText({ revision: previewVersion.revision, text });
        },
        () => {
          if (!controller.signal.aborted) {
            setPreviewText({ revision: previewVersion.revision, text: 'プレビューを読み込めませんでした。', error: true });
          }
        }
      );
    return () => controller.abort();
  }, [historyOpen, artifact, previewVersion, textHistoryPreview, historyRevisionKey, revisionKey]);

  useLayoutEffect(()=>{
    setPreviewVersion(null);setPreviewText(null);setDiffRevision(null);
  },[revisionKey]);

  const openHistory=()=>{
    setMenu(false);setHistory(null);setHistoryError(null);setHistoryActionError(null);setHistoryNotice(null);
    setHistoryRevisionKey('');setHistorySelectedRevision(artifact.revision??null);
    setPreviewVersion(null);setPreviewText(null);setDiffRevision(null);
    setHistoryOpen(true);
  };
  const closeHistory=()=>{
    if(busyRef.current)return;
    setHistoryOpen(false);setPreviewVersion(null);setPreviewText(null);setDiffRevision(null);setHistoryActionError(null);setHistoryNotice(null);
  };
  const selectHistoryRevision=(version:number)=>{
    if(busyRef.current)return;
    setHistorySelectedRevision(version);setPreviewVersion(null);setPreviewText(null);setDiffRevision(null);
  };
  const pendingAttempt = useRef<{ signature: string; key: string } | null>(null);
  const busyRef = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const currentArtifact = useRef(artifact);
  currentArtifact.current = artifact;

  useEffect(() => {
    if (!isStaleArtifactVersion(local, incoming)) setLocal(incoming);
  }, [incoming]);

  useEffect(() => {
    const controller = new AbortController();
    setCapError(null);
    void workspaceApi.capabilities(artifact.id, controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) {
          setCaps(value);
          setCapKey(revisionKey);
        }
      },
      () => {
        if (!controller.signal.aborted) {
          setCaps(null);
          setCapKey(revisionKey);
          setCapError('編集機能を確認できませんでした。');
        }
      }
    );
    return () => controller.abort();
  }, [artifact.id, artifact.previewKind, revisionKey]);

  const canEdit = false;
  const selectorCapabilities = caps?.operations.filter((item) => item.operation.startsWith('target_pin:')) ?? [];
  const canPin = Boolean(
    artifact.chatId &&
      artifact.revision !== undefined &&
      caps?.targetPinSupported &&
      module.canPin &&
      (!selectorCapabilities.length ||
        selectorCapabilities.some((item) => item.scope === 'mcp_and_ui' && item.availability === 'supported'))
  );
  // General requests use the current chat's draft bridge, not the file's
  // positional-edit capability. Never offer a draft route into another chat.
  const canRequest = canPin || Boolean(onGeneralDraft && artifact.chatId && artifact.chatId === activeChatId);

  const toggleContentChrome=()=>{
    if(mode!=='view'||!canRequest||inspector||historyOpen)return;
    setRequestDockHidden(hidden=>!hidden);
  };

  useMotionVisibility(requestDockRef,canRequest&&!inspector&&!requestDockHidden,false,undefined,undefined,false,'opaque-slide');
  // The old always-present metadata footer is gone. Only real outstanding
  // editing controls can occupy layout at the bottom of the workspace.
  const statusWanted=Boolean(mode==='edit'&&(draft||canEdit&&(undoState?.undoable||undoState?.redoable)));
  const [retainStatus,setRetainStatus]=useState(false);
  useLayoutEffect(()=>{if(statusWanted)setRetainStatus(true)},[statusWanted]);
  useMotionVisibility(statusRef,statusWanted,true,()=>setRetainStatus(false));
  // Reserve only a scroll tail for documents / enlarged media so the last
  // content can be brought above the real composer. This never changes the
  // viewer's viewport, image fit, or the size of its content stage.
  useLayoutEffect(() => {
    const body = bodyRef.current, dock = requestDockRef.current;
    if (!body || !dock || !canRequest) return;
    const measure = () => body.style.setProperty('--workspace-request-cover', `${dock.offsetHeight}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(dock);
    return () => {
      observer.disconnect();
      body.style.removeProperty('--workspace-request-cover');
    };
  }, [canRequest]);
  const changed = Boolean(draft && draft.baseRevision !== artifact.revision);

  const closeOverflow=()=>{releaseOwnedFocus(overflow.current);setMenu(false);};
  const closeInspector=()=>{
    releaseOwnedFocus(inspectorRef.current);
    setInspector(null);
    setPreviewVersion(null);
    setPreviewText(null);
    setDiffRevision(null);
  };
  const beforeViewerClose = () => {
    if (menu) {
      closeOverflow();
      return false;
    }
    if (historyOpen) {closeHistory();return false;}
    if (inspector) {closeInspector();return false;}
    if (busy || editRequestWork.busy) return false;
    return (!draft && !editRequestWork.dirty) || window.confirm('未保存の変更を破棄して閉じますか？');
  };
  const close = () => viewerDialogRef.current?.requestClose();

  const onDraft = useCallback((baseRevision: number, entry: DraftEntry | null, key: string) => {
    if (busyRef.current || baseRevision !== currentArtifact.current.revision) return;
    setDraft((old) => {
      if (old && old.baseRevision !== baseRevision) return old;
      const entries = [...(old?.entries ?? [])];
      const index = entries.findIndex((item) => item.key === key);
      if (index >= 0) {
        if (entry) entries[index] = entry;
        else entries.splice(index, 1);
      } else if (entry) {
        entries.push(entry);
      }
      return entries.length ? { baseRevision, entries } : null;
    });
  }, []);

  const applyUpdatedArtifact = useCallback(
    (next: ArtifactRecord) => {
      if (mounted.current && !isStaleArtifactVersion(currentArtifact.current, next)) {
        setLocal(next);
        onArtifactChanged?.(next);
        notifyArtifactUpdated(next);
      }
    },
    [onArtifactChanged]
  );

  const refresh = async () => {
    const result = await api.getArtifact(artifact.id);
    const next = result.artifact;
    if (next.id !== artifact.id || next.userId !== artifact.userId) throw new Error('ファイルが見つかりません。');
    applyUpdatedArtifact(next);
    return next;
  };

  const openDirectEditConflict = (currentRev: number) => {
    if (!draft) return;
    setConflictDialog({
      kind: 'direct_edit',
      baseRevision: draft.baseRevision,
      currentRevision: currentRev,
      entries: draft.entries,
    });
  };

  const save = async (expectedRevision = draft?.baseRevision, allowCurrentRevisionOverride = false) => {
    if (!draft || !expectedRevision || busyRef.current || !capsReady || !canEdit) return;
    const latestKnownRev = currentArtifact.current.revision;
    if (!allowCurrentRevisionOverride && latestKnownRev !== undefined && expectedRevision !== latestKnownRev) {
      openDirectEditConflict(latestKnownRev);
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setStatusNotice(null);
    const ops = module.prepareOperations?.(draft.entries) ?? draft.entries.map((item) => item.operation);
    const targetRev = expectedRevision;
    const signature = JSON.stringify([targetRev, ops]);
    try {
      if (pendingAttempt.current?.signature !== signature) {
        pendingAttempt.current = { signature, key: newRequestId() };
      }
      const result = await workspaceApi.edit(artifact.id, targetRev, ops, pendingAttempt.current.key);
      if (!mounted.current) return;
      if (result.artifact.id !== artifact.id || result.artifact.userId !== artifact.userId) {
        throw new Error('保存結果を確認できませんでした。');
      }
      applyUpdatedArtifact(result.artifact);
      setDraft(null);
      setConflictDialog(null);
      pendingAttempt.current = null;
      return true;
    } catch (e) {
      if (!mounted.current) return;
      if (e instanceof ApiError && e.status === 409) {
        let latestRev = artifact.revision ?? targetRev;
        try {
          const latest = await refresh();
          latestRev = latest.revision ?? latestRev;
        } catch {
          // keep current rev
        }
        openDirectEditConflict(latestRev);
      } else {
        setError(e instanceof Error ? e.message : '保存できませんでした。');
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const performUndoRedo = useCallback(
    async (action: 'undo' | 'redo') => {
      if (busyRef.current || draft || !canEdit) return;
      busyRef.current = true;
      setBusy(true);
      setError(null);
      setStatusNotice(null);
      try {
        const res =
          action === 'undo'
            ? await workspaceApi.undo(artifact.id, newRequestId())
            : await workspaceApi.redo(artifact.id, newRequestId());
        if (!mounted.current) return;
        applyUpdatedArtifact(res.artifact);
        setStatusNotice(action === 'undo' ? '直前の編集を元に戻しました。' : '編集をやり直しました。');
      } catch (e) {
        if (!mounted.current) return;
        if (e instanceof ApiError && e.status === 409) {
          setError('他の操作や AI の変更を保護するため自動では元に戻せませんでした。バージョン履歴から確認してください。');
        } else {
          setError(e instanceof Error ? e.message : action === 'undo' ? '元に戻せませんでした。' : 'やり直せませんでした。');
        }
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [artifact.id, applyUpdatedArtifact, canEdit, draft]
  );

  // Keyboard shortcuts for actor-specific Undo/Redo when not focused in a text editor
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      if (isEditableElementFocused()) return;
      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) {
        if (canEdit && !draft && Boolean(undoState?.undoable)) {
          e.preventDefault();
          void performUndoRedo('undo');
        }
      } else if ((key === 'z' && e.shiftKey) || (key === 'y' && !e.shiftKey)) {
        if (canEdit && !draft && Boolean(undoState?.redoable)) {
          e.preventDefault();
          void performUndoRedo('redo');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [canEdit, draft, performUndoRedo, undoState?.redoable, undoState?.undoable]);

  const discard = () => {
    if (!draft || window.confirm('未保存の変更を破棄しますか？')) {
      setDraft(null);
      setConflictDialog(null);
      pendingAttempt.current = null;
    }
  };

  const createWorkingCopyForPin = async () => {
    if (!isProjectOriginal || !artifact.projectId || !activeChatId || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const res = await api.createProjectWorkingCopy(artifact.projectId, artifact.id, activeChatId);
      if (!mounted.current) return;
      if (onOpenArtifact) {
        onOpenArtifact(res.artifact, { initialMode: 'pin' });
      } else {
        setLocal(res.artifact);
        setMode('pin');
      }
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : 'チャット作業コピーを作成できませんでした。');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const reflectToProject = async (overrideProjectRevision?: number) => {
    if (!isProjectWorkingCopy || !artifact.sourceArtifactId || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setStatusNotice(null);
    try {
      const expected = overrideProjectRevision ?? artifact.sourceBaseRevision ?? undefined;
      const res = await workspaceApi.reflectToProject(artifact.id, expected, newRequestId());
      if (!mounted.current) return;
      applyUpdatedArtifact(res.workingCopy);
      notifyArtifactUpdated(res.projectArtifact);
      setConflictDialog(null);
      setStatusNotice('プロジェクト資料へ反映しました。');
    } catch (e) {
      if (!mounted.current) return;
      if (e instanceof ApiError && e.status === 409) {
        let latestProjectRevision: number | undefined;
        try {
          const latest = await api.getArtifact(artifact.sourceArtifactId);
          latestProjectRevision = latest.artifact.revision;
        } catch {
          // original may have been deleted
        }
        setConflictDialog({
          kind: 'project_reflect',
          sourceArtifactId: artifact.sourceArtifactId,
          sourceBaseRevision: artifact.sourceBaseRevision ?? null,
          latestProjectRevision,
          message: e.message,
        });
      } else {
        setError(e instanceof Error ? e.message : 'プロジェクト資料へ反映できませんでした。');
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const copyToProject = async (projectId: string, filename?: string) => {
    if (!projectId || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setStatusNotice(null);
    try {
      const res = await api.copyArtifactToProject(artifact.id, projectId, filename);
      if (!mounted.current) return;
      onCopiedToProject?.(res.project, res.file);
      setConflictDialog(null);
      setInspector(null);
      setStatusNotice(`「${res.project.name}」の共有資料へ「${res.file.filename}」として保存しました。`);
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : 'プロジェクト資料へ保存できませんでした。');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const saveDraftAs = async (filename: string) => {
    const trimmed = filename.trim();
    if (!draft || !trimmed || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setStatusNotice(null);
    try {
      const ops = module.prepareOperations?.(draft.entries) ?? draft.entries.map((item) => item.operation);
      const res = await workspaceApi.saveAs(artifact.id, {
        filename: trimmed,
        baseRevision: draft.baseRevision,
        operations: ops,
        idempotencyKey: newRequestId(),
      });
      if (!mounted.current) return;
      notifyArtifactUpdated(res.artifact);
      setConflictDialog(null);
      setStatusNotice(`未保存の変更を別名「${res.artifact.filename}」として保存しました。`);
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : '別名保存できませんでした。');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const restoreVersion = async (revision: WorkspaceRevision) => {
    if (busyRef.current || !revision.restorable || revision.revision === artifact.revision) return;
    const confirmation = 'バージョン ' + revision.revision + ' を新しいバージョンとして復元しますか？';
    if (!window.confirm(confirmation + (draft ? ' 未保存の変更は保持されます。' : ''))) return;
    busyRef.current = true;
    setBusy(true);
    setHistoryActionError(null);
    setHistoryNotice(null);
    const signature = JSON.stringify([revisionKey, revision.revision]);
    try {
      if (restoreAttempt.current?.signature !== signature) {
        restoreAttempt.current = { signature, key: newRequestId() };
      }
      const { artifact: next } = await workspaceApi.restore(artifact.id, revision.revision, restoreAttempt.current.key);
      if (!mounted.current) return;
      if (next.id !== artifact.id || next.userId !== artifact.userId) throw new Error('復元結果を確認できませんでした。');
      applyUpdatedArtifact(next);
      restoreAttempt.current = null;
      setHistorySelectedRevision(next.revision??null);
      setHistoryNotice(next.revision===artifact.revision?'現在と同じ内容のため、変更はありません。':`バージョン ${revision.revision} を復元しました。`);
    } catch (e) {
      if (mounted.current) setHistoryActionError(e instanceof Error ? e.message : '復元できませんでした。');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const restoreBundleVersion = async (revision: WorkspaceRevision) => {
    if (busyRef.current || !revision.restorable || revision.revision === artifact.revision) return;
    if (!window.confirm(`バージョン ${revision.revision} と依存ファイルをまとめて復元しますか？`)) return;
    busyRef.current = true;
    setBusy(true);
    setHistoryActionError(null);
    setHistoryNotice(null);
    try {
      const { batch } = await workspaceApi.restoreBundle(artifact.id, revision.revision, 'overwrite_shared');
      if (!mounted.current) return;
      const next=await refresh();
      setHistorySelectedRevision(next.revision??null);
      if (batch.status === 'failed_partial') {
        setHistoryActionError('一部の依存ファイルの復元に失敗しました。バージョン履歴から状態を確認してください。');
      } else {
        setHistoryNotice(`バージョン ${revision.revision} と依存ファイルを一括復元しました。`);
      }
    } catch (e) {
      if (mounted.current) setHistoryActionError(e instanceof Error ? e.message : '一括復元に失敗しました。');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const exportFile = async (format: string) => {
    if (exporting || !exportFormats.includes(format)) return;
    const signature = JSON.stringify([revisionKey, format]);
    setExporting(true);
    setExported(null);
    setError(null);
    try {
      if (exportAttempt.current?.signature !== signature) {
        exportAttempt.current = { signature, key: newRequestId() };
      }
      const result = await workspaceApi.exportArtifact(artifact.id, format, exportAttempt.current.key);
      if (mounted.current) {
        setExported(result.artifact);
        exportAttempt.current = null;
      }
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : 'エクスポートできませんでした。');
    } finally {
      if (mounted.current) setExporting(false);
    }
  };

  const Module = module.Component;

  return (
    <ModalDialog ref={viewerDialogRef} viewer label={artifact.filename} size="artifact-workspace-modal"
      beforeClose={beforeViewerClose} onClose={onClose}>
      <div className="artifact-workspace" onClickCapture={(event) => {
        if (menu && event.target instanceof Node && !overflow.current?.contains(event.target)) {
          closeOverflow();
        }
      }}>
        <header className="workspace-header">
          <ScreenNavigationButton className="circle-icon-btn workspace-header-control"
            kind={inspector?'back':'close'} label={inspector?'ファイル表示に戻る':'閉じる'} onClick={close}/>
          <h2 className="workspace-filename" title={artifact.filename}>{artifact.filename}</h2>
          <div className="workspace-header-actions">
          {busy&&!historyOpen&&!statusWanted&&<span className="workspace-header-progress" role="status">処理中…</span>}
          <HeaderIconButton className="circle-icon-btn workspace-header-control"
            aria-label="バージョン履歴" title="バージョン履歴" aria-haspopup="dialog" aria-expanded={historyOpen}
            disabled={busy} onClick={openHistory}><History width={20} height={20} aria-hidden/></HeaderIconButton>
          <WorkspaceLink
            className="header-icon-btn circle-icon-btn workspace-header-control"
            title="ダウンロード"
            aria-label="ダウンロード"
            href={buildArtifactContentUrl(artifact, { download: true })}
            data-agy-download-mime={artifact.mimeType} download={artifact.filename}
          >
            <DownloadIcon size={17} />
          </WorkspaceLink>
          <div ref={overflow} className="workspace-overflow">
            <HeaderIconButton
              ref={menuTrigger}
              className="circle-icon-btn workspace-header-control"
              type="button"
              aria-label="その他の操作"
              aria-expanded={menu}
              onClick={() => menu ? closeOverflow() : setMenu(true)}
            >
              <DotsHorizontalMoreMenu width={20} height={20} aria-hidden/>
            </HeaderIconButton>
            {menu && (
              <WorkspaceMenu trigger={menuTrigger}>
          {isProjectOriginal && activeChatId && artifact.projectId && (
            <ShellButton type="button" className="workspace-menu-action" disabled={busy}
              title="チャット作業コピーを作成して AI へ編集依頼" onClick={()=>void createWorkingCopyForPin()}>
              作業コピーで依頼
            </ShellButton>
          )}
                {isProjectWorkingCopy && (
                  <ShellButton
                    type="button"
                    disabled={busy}
                    aria-label="プロジェクト資料へ反映"
                    aria-description={draft ? '保存済みの版のみ反映' : undefined}
                    onClick={() => {
                      closeOverflow();
                      void reflectToProject();
                    }}
                  >
                    <span>プロジェクト資料へ反映</span>
                    {draft && <small className="workspace-menu-note">保存済みの版のみ反映</small>}
                  </ShellButton>
                )}
                {!isProjectOriginal && projects.length > 0 && (
                  <ShellButton
                    type="button"
                    onClick={() => {
                      setSelectedProjectId((cur) => cur || projects[0]?.id || '');
                      setInspector('saveProject');
                      closeOverflow();
                    }}
                  >
                    プロジェクト資料へ保存
                  </ShellButton>
                )}
                <ShellButton
                  type="button"
                  onClick={() => {
                    setInspector('details');
                    closeOverflow();
                  }}
                >
                  ファイル詳細
                </ShellButton>
                {artifact.diffPatch && (
                  <ShellButton
                    type="button"
                    onClick={() => {

                      setInspector('diff');

                      closeOverflow();
                    }}
                  >
                    差分を表示
                  </ShellButton>
                )}
                {exportFormats.length > 0 && (
                  <ShellButton
                    type="button"
                    onClick={() => {

                      setInspector('export');

                      closeOverflow();
                    }}
                  >
                    エクスポート
                  </ShellButton>
                )}

                <ShellButton
                  type="button"
                  onClick={() => {
                    closeOverflow();
                    void refresh().catch((e) => setError(e.message));
                  }}
                >
                  最新を再読込
                </ShellButton>
              </WorkspaceMenu>
            )}
          </div>
          </div>
        </header>

        {capError && <div className="warn-banner">{capError}</div>}
        {!historyOpen && statusNotice && (
          <div className="success-box" role="status">
            <ShellButton mobileSize="small" type="button" className="btn btn-ghost btn-xs" onClick={() => setStatusNotice(null)}>
              閉じる
            </ShellButton>
            {statusNotice}
          </div>
        )}
        {changed && (
          <div className="warn-banner workspace-conflict-banner">
            <span>別の操作で更新されました。v{draft?.baseRevision} からの変更は保持されています。</span>
            <ShellButton mobileVariant="secondary" mobileSize="small"
              type="button"
              className="btn btn-secondary btn-xs"
              onClick={() => openDirectEditConflict(artifact.revision ?? draft?.baseRevision ?? 1)}
            >
              確認
            </ShellButton>
          </div>
        )}
        {!historyOpen && error && (
          <div className="error-box" role="alert">
            <ShellButton mobileSize="small" type="button" className="btn btn-ghost btn-xs" onClick={() => setError(null)}>
              閉じる
            </ShellButton>
            {error}
          </div>
        )}

        <div ref={bodyRef} className="workspace-body">
        <div className="workspace-main">
          <div className="workspace-canvas"
            onPointerDownCapture={event=>{
              const pointers=canvasPointers.current; pointers.add(event.pointerId);
              if(pointers.size>1){if(canvasTap.current)canvasTap.current.valid=false;return}
              canvasTap.current={id:event.pointerId,x:event.clientX,y:event.clientY,valid:event.isPrimary&&event.button===0};
            }}
            onPointerMoveCapture={event=>{
              const tap=canvasTap.current;
              if(tap&&Math.hypot(event.clientX-tap.x,event.clientY-tap.y)>8)tap.valid=false;
            }}
            onPointerUpCapture={event=>{canvasPointers.current.delete(event.pointerId)}}
            onPointerCancelCapture={event=>{canvasPointers.current.delete(event.pointerId);if(canvasTap.current)canvasTap.current.valid=false}}
            onClick={event=>{
              const tap=canvasTap.current;canvasTap.current=null;
              const selection=window.getSelection();
              const selectedHere=!!selection?.toString()&&[selection.anchorNode,selection.focusNode].some(node=>node&&event.currentTarget.contains(node));
              if(!tap?.valid||event.detail===0||selectedHere)return;
              if(event.target instanceof Element&&event.target.closest('button,a,input,textarea,select,label,[role="button"],[contenteditable],.cm-editor,video,audio,.viewer-controls-top,.viewer-controls-bottom,.workspace-toolbar,.pdf-viewer-toolbar'))return;
              toggleContentChrome();
            }}>
            <WorkspaceErrorBoundary
              resetKey={revisionKey}
              mimeType={artifact.mimeType}
              filename={artifact.filename}
              downloadUrl={buildArtifactContentUrl(artifact, { download: true })}
            >
              <Suspense fallback={<p role="status">読み込み中…</p>}>
                <Module
                  artifact={artifact}
                  mode={mode}
                  capabilities={caps}
                  draft={mode === 'pin' ? null : draft}
                  editingLocked={busy || changed || !canEdit || !capsReady}
                  onDraft={onDraft}
                  target={target}
                  onTarget={next=>{setJumpTarget(null);setTarget(next)}}
                  beginTargetSelection={beginTargetSelection}
                  jumpTarget={mode === 'pin' && jumpTarget?.revisionKey === revisionKey ? jumpTarget.target : undefined}
                  onOpenArtifact={(nextArt) => {
                    setError(null);
                    if (onOpenArtifact) onOpenArtifact(nextArt);
                    else setLinkedArtifact(nextArt);
                  }}
                  onResolveError={(msg) => setError(msg)}
                  onImageDimensions={size=>setImageDetails({key:revisionKey,...size})}
                  onContentTap={toggleContentChrome}
                />
              </Suspense>
            </WorkspaceErrorBoundary>
          </div>

          {renderedInspector && (
            <aside ref={inspectorRef} className="workspace-inspector">
                <>
                  <div className="row-between">
                    <strong>{inspectorLabels[renderedInspector]}</strong>
                  </div>

                  {renderedInspector === 'details' ? (
                    <dl>
                      <dt>名前</dt>
                      <dd>{artifact.filename}</dd>
                      <dt>種類</dt>
                      <dd>{module.showChecksum ? artifact.mimeType || 'application/octet-stream' : artifact.mimeType}</dd>
                      <dt>サイズ</dt>
                      <dd>{artifact.sizeBytes.toLocaleString()} B</dd>
                      {module.showChecksum&&artifact.sha256&&<><dt>SHA-256</dt><dd className="workspace-mono-wrap">{artifact.sha256}</dd></>}
                      {imageDetails?.key===revisionKey&&<><dt>解像度</dt><dd>{imageDetails.width} × {imageDetails.height} px</dd></>}
                      <dt>保存先</dt>
                      <dd>{isProjectOriginal?'プロジェクト原本':isProjectWorkingCopy?'チャット内コピー':'チャット内ファイル'}</dd>
                      {isProjectWorkingCopy&&<><dt>原本の基準</dt><dd>{artifact.sourceBaseRevision==null?'不明':'v'+artifact.sourceBaseRevision}</dd></>}
                      <dt>状態</dt>
                      <dd>{busy?'処理中…':draft?'未保存の変更 '+draft.entries.length+' 件':'保存済み'}</dd>
                    </dl>
                  ) : renderedInspector === 'saveProject' ? (
                    <div className="workspace-check">
                      <label className="muted-xs" htmlFor="workspace-save-project-select">
                        保存先プロジェクト
                      </label>
                      <WorkspaceCommandField><V87ChatKit.Choice
                        id="workspace-save-project-select"
                        className="workspace-command-input"
                        value={selectedProjectId}
                        onChange={(e) => setSelectedProjectId(e.target.value)}
                      >
                        {projects.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </V87ChatKit.Choice></WorkspaceCommandField>
                      <ShellButton mobileVariant="primary" mobileSize="small"
                        type="button"
                        className="btn btn-primary btn-xs"
                        disabled={busy || !selectedProjectId}
                        onClick={() => void copyToProject(selectedProjectId)}
                      >
                        共有資料へ保存
                      </ShellButton>
                    </div>
                  ) : renderedInspector === 'diff' ? (
                    <pre className="workspace-history-source">{artifact.diffPatch}</pre>
                  ) : renderedInspector === 'export' ? (
                    <>
                      {draft && <p>保存済みのバージョン {artifact.revision} を変換します。</p>}
                      {exportFormats.map((format) => (
                        <ShellButton mobileVariant="secondary" mobileSize="small"
                          type="button"
                          key={format}
                          className="btn btn-secondary btn-xs"
                          disabled={exporting || busy}
                          onClick={() => void exportFile(format)}
                        >
                          {format.toUpperCase()}
                        </ShellButton>
                      ))}
                      {exporting && <p role="status">変換中…</p>}
                      {exported && (
                        <p>
                          <WorkspaceLink href={buildArtifactContentUrl(exported, { download: true })} data-agy-download-mime={exported.mimeType} download={exported.filename}>
                            {exported.filename} をダウンロード
                          </WorkspaceLink>
                        </p>
                      )}
                    </>
                  ) : null}
                </>
            </aside>
          )}
        </div>

        {canRequest && <div ref={requestDockRef} className="request-dock model-composer-dock">
                <EditRequestPanel
                  positionControl={canPin && <Button type="button" size="md" pill variant="solid"
                    color={mode==='pin'?'primary':'secondary'} aria-pressed={mode==='pin'}
                    onClick={()=>{clearTarget();setMode(mode==='pin'?'view':'pin')}}>{mode==='pin'?'指定を終了':'位置指定'}</Button>}
                  artifact={artifact}
                  modelConfig={artifact.chatId===modelConfig?.chatId?modelConfig:undefined}
                  onGeneral={text=>{
                    if(!onGeneralDraft?.(text,artifact))return false;
                    viewerDialogRef.current?.requestClose(true);
                    return true;
                  }}
                  target={target}
                  onClear={clearTarget}
                  onJump={canPin?(request) => void jumpToRequest(request):undefined}
                  onCompare={setComparison}
                  onWorkChange={setEditRequestWork}
                />
        </div>}
        </div>
        {(statusWanted||retainStatus)&&<footer ref={statusRef} className="workspace-status">
          {(busy||draft)&&<span className="workspace-status-state" data-unsaved={Boolean(draft)||undefined} role="status">
            {busy?'処理中…':'未保存の変更 '+draft!.entries.length+' 件'}
          </span>}
          {canEdit && !draft && Boolean(undoState?.undoable) && (
            <ShellButton mobileSize="small"
              type="button"
              className="btn btn-ghost btn-xs"
              disabled={busy}
              title="直前の自分の編集を元に戻す (Ctrl+Z)"
              onClick={() => void performUndoRedo('undo')}
            >
              元に戻す
            </ShellButton>
          )}
          {canEdit && !draft && Boolean(undoState?.redoable) && (
            <ShellButton mobileSize="small"
              type="button"
              className="btn btn-ghost btn-xs"
              disabled={busy}
              title="やり直す (Ctrl+Shift+Z)"
              onClick={() => void performUndoRedo('redo')}
            >
              やり直す
            </ShellButton>
          )}
          {draft && (
            <>
              <ShellButton mobileSize="small" type="button" className="btn btn-ghost btn-xs" disabled={busy} onClick={discard}>
                破棄
              </ShellButton>
              <ShellButton mobileVariant="primary" mobileSize="small"
                type="button"
                className="btn btn-primary btn-xs"
                disabled={busy || (!changed && (!capsReady || !canEdit))}
                onClick={() =>
                  changed ? openDirectEditConflict(artifact.revision ?? draft.baseRevision) : void save()
                }
              >
                保存
              </ShellButton>
            </>
          )}
        </footer>}

        <WorkspaceHistoryDialog open={historyOpen} artifact={artifact}
          revisions={historyRevisionKey===revisionKey?history:null}
          selectedRevision={historySelectedRevision} busy={busy}
          error={historyError??historyActionError} notice={historyNotice}
          canPreviewHistory={canPreviewHistory} textHistoryPreview={textHistoryPreview}
          previewVersion={previewVersion} previewText={previewText} diffRevision={diffRevision}
          onSelect={selectHistoryRevision}
          onPreview={version=>{setDiffRevision(null);setPreviewText(null);setPreviewVersion(previewVersion?.revision===version.revision?null:version)}}
          onDiff={version=>{setPreviewVersion(null);setPreviewText(null);setDiffRevision(diffRevision===version.revision?null:version.revision)}}
          onRestore={version=>void restoreVersion(version)} onRestoreBundle={version=>void restoreBundleVersion(version)} onClose={closeHistory}/>

        {comparison && (
          <RequestRevisionComparison
            artifact={artifact}
            request={comparison}
            onClose={() => setComparison(null)}
            onOpenVersion={(snap) => (onOpenArtifact ? onOpenArtifact(snap) : setLinkedArtifact(snap))}
          />
        )}

        {chooseRequestVersion && (
          <ModalDialog
            label="依頼するバージョン"
            size="workspace-request-version"
            beforeClose={()=>!busy}
            onClose={()=>setChooseRequestVersion(false)}
          >
            <div>
              <h3>依頼するバージョン</h3>
              <p>保存済みのバージョン {artifact.revision} に依頼する場合も、未保存の変更は保持されます。</p>
              <div className="row-actions">
                <ShellButton mobileVariant="primary"
                  type="button"
                  className="btn btn-primary"
                  disabled={busy || changed || !capsReady || !canEdit}
                  onClick={async () => {
                    if (await save()) {
                      setChooseRequestVersion(false);
                      setTarget(null);
                      setMode('pin');
                    } else {
                      setChooseRequestVersion(false);
                    }
                  }}
                >
                  先に保存して依頼
                </ShellButton>
                <ShellButton mobileVariant="secondary"
                  type="button"
                  className="btn btn-secondary"
                  disabled={busy}
                  onClick={() => {
                    setChooseRequestVersion(false);
                    setError(null);
                    setTarget(null);
                    setMode('pin');
                  }}
                >
                  保存済み版へ依頼
                </ShellButton>
                <ShellButton
                  type="button"
                  className="btn btn-ghost"
                  disabled={busy}
                  onClick={() => setChooseRequestVersion(false)}
                >
                  取消
                </ShellButton>
              </div>
            </div>
          </ModalDialog>
        )}

        {conflictDialog && (
          <ConflictResolverDialog
            conflict={conflictDialog}
            artifact={artifact}
            projects={projects}
            busy={busy}
            onClose={() => setConflictDialog(null)}
            onReloadLatest={() => {
              if (window.confirm('未保存の変更を破棄して最新を読み込みますか？')) {
                setDraft(null);
                setConflictDialog(null);
                void refresh().catch((e) => setError(e instanceof Error ? e.message : '最新を読み込めませんでした。'));
              }
            }}
            onForceApply={
              conflictDialog.kind === 'direct_edit'
                ? (approvedRev) => {
                    if (window.confirm(`バージョン ${approvedRev} へ未保存の変更を明示的に上書き保存しますか？`)) {
                      void save(approvedRev, true);
                    }
                  }
                : conflictDialog.latestProjectRevision !== undefined
                  ? (approvedProjRev) => {
                      if (window.confirm(`最新のプロジェクト原本 (v${approvedProjRev}) を上書きして反映しますか？`)) {
                        void reflectToProject(approvedProjRev);
                      }
                    }
                  : undefined
            }
            onSaveAs={
              conflictDialog.kind === 'direct_edit' ? (filename) => void saveDraftAs(filename) : undefined
            }
            onOpenSourceOriginal={
              conflictDialog.kind === 'project_reflect' && onOpenArtifact
                ? (sourceId) => {
                    void api
                      .getArtifact(sourceId)
                      .then((res) => {
                        setConflictDialog(null);
                        onOpenArtifact(res.artifact);
                      })
                      .catch((e) => setError(e instanceof Error ? e.message : '原本を開けませんでした。'));
                  }
                : undefined
            }
            onSaveToProject={
              conflictDialog.kind === 'project_reflect'
                ? (projectId, filename) => void copyToProject(projectId, filename)
                : undefined
            }
          />
        )}
        {linkedArtifact && (
          <WorkspaceShell
            artifact={linkedArtifact}
            module={workspaceModuleFor(linkedArtifact)}
            projects={projects}
            activeChatId={activeChatId}
            onClose={() => setLinkedArtifact(null)}
            onArtifactChanged={onArtifactChanged}
            onGeneralDraft={onGeneralDraft}
            modelConfig={modelConfig}
            onOpenArtifact={onOpenArtifact}
            onCopiedToProject={onCopiedToProject}
          />
        )}
      </div>
    </ModalDialog>
  );
}
