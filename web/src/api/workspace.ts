import { channelApiPath } from '../utils/channel';
import type { ArtifactRecord } from '../types';
import { buildArtifactContentUrl } from '../utils/viewerCache';
import { apiFetch, ApiError, getCsrfToken } from './client';

// safe_image and the slide preview schema accept at most 8,000,000 Base64 characters.
export const MAX_WORKSPACE_IMAGE_BYTES=8_000_000/4*3;

export type WorkspaceFormat='pptx'|'pdf'|'docx'|'xlsx'|'csv'|'markdown'|'code'|'image'|'svg'|'html'|'diff'|'mermaid'|'media'|'binary';
export interface WorkspaceOperationCapability {operation:string;availability:'supported'|'partial'|'disabled_by_resource_tier'|'unsupported_by_format';scope:'mcp_and_ui'|'mcp_only'|'ui_view_only';notes?:string;remediation?:string}
export interface WorkspaceCapabilities {format:WorkspaceFormat;directEditUiSupported:boolean;targetPinSupported:boolean;operations:WorkspaceOperationCapability[]}
export interface WorkspaceTableCellEdit {row:number;column:number;text:string}
export type EditOperation={op:string;[key:string]:unknown};
export interface RevisionResponse {artifactId:string;revision:number;sha256:string}
export interface WorkspaceTarget {selector:{kind:string;[key:string]:unknown};baseRevision:number;label:string;selectedContentSnapshot?:string;surroundingContext?:string;range?:Record<string,unknown>;contentCoords?:Record<string,unknown>}
export interface EditRequestRecord {id:string;artifactId:string|null;instruction:string;status:string;selector:WorkspaceTarget['selector'];baseRevision:number;appliedRevision:number|null;selectedContentSnapshot:string}
export interface EditRequestLocation {
  request: EditRequestRecord;
  targetRevision: number;
  reResolution: {status:string;resolvedRange?:Record<string,unknown>;resolvedCoords?:Record<string,unknown>};
}
const editRequestListeners = new Set<(chatId: string) => void>();
export function notifyEditRequestsChanged(chatId: string): void {
  for (const listener of editRequestListeners) listener(chatId);
}
export function subscribeEditRequests(listener: (chatId: string) => void): () => void {
  editRequestListeners.add(listener);
  return () => { editRequestListeners.delete(listener); };
}
function requestTarget(target: WorkspaceTarget) {
  return {
    selector: { ...target.selector, baseRevision: target.baseRevision },
    range: target.range, contentCoords: target.contentCoords,
    selectedContentSnapshot: target.selectedContentSnapshot, surroundingContext: target.surroundingContext,
  };
}
const path=(id:string,suffix:string)=>channelApiPath('/api/files/'+encodeURIComponent(id)+'/'+suffix);
export interface WorkspaceRevision {
  revision: number;
  sha256: string;
  dependencyManifestHash: string | null;
  sizeBytes: number;
  blobAvailable: boolean;
  previewable: boolean;
  restorable: boolean;
  actorKind: 'user' | 'ai' | 'system';
  operationSummary: string;
  diffPatch: string | null;
  createdAt: number;
}

const BUSY_RETRY_DELAYS_MS = [200, 400, 700, 1100, 1500, 2000];

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function withBusyRetry<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      const retryable =
        err instanceof ApiError &&
        err.status === 503 &&
        err.code !== 'SANDBOX_REQUIRED' &&
        err.code !== 'UNSUPPORTED_CROSS_FS_STORAGE';
      if (!retryable || attempt >= BUSY_RETRY_DELAYS_MS.length || signal?.aborted) {
        throw err;
      }
      await sleepAbortable(BUSY_RETRY_DELAYS_MS[attempt], signal);
    }
  }
}

async function readErrorCode(res: Response): Promise<string | null> {
  try {
    const ct = res.headers.get('content-type') ?? '';
    if (!ct.includes('application/json')) return null;
    const data = (await res.json()) as { error?: unknown; code?: unknown };
    if (typeof data?.error === 'string' && data.error.trim().length > 0) return data.error;
    return typeof data?.code === 'string' && data.code.trim().length > 0 ? data.code : null;
  } catch {
    return null;
  }
}

export const workspaceApi={
  async text(artifact:ArtifactRecord,signal?:AbortSignal):Promise<string>{
    const res=await fetch(buildArtifactContentUrl(artifact),{signal,credentials:'include'});
    if(!res.ok)throw new ApiError(res.status,'TEXT_READ_FAILED','ファイル内容を読み込めませんでした。');
    return res.text();
  },
  capabilities:(id:string,signal?:AbortSignal)=>apiFetch<WorkspaceCapabilities>(path(id,'capabilities'),{signal}),
  structure:<T extends object>(id:string,signal?:AbortSignal)=>withBusyRetry(()=>apiFetch<T&RevisionResponse>(path(id,'structure'),{signal}),signal),
  range:<T extends object>(id:string,query:Record<string,string|number|boolean>,signal?:AbortSignal)=>withBusyRetry(()=>apiFetch<T&RevisionResponse>(path(id,'range')+'?'+new URLSearchParams(Object.entries(query).map(([k,v])=>[k,String(v)])),{signal}),signal),
  xlsxDraftRange:<T extends object>(artifact:ArtifactRecord,body:{sheetName:string;rangeA1:string;operations:EditOperation[]},signal:AbortSignal)=>
    withBusyRetry(()=>apiFetch<T&RevisionResponse>(path(artifact.id,'xlsx-draft-range'),{method:'POST',signal,body:{...body,expectedRevision:artifact.revision}}),signal),
  async csvCell(artifact:ArtifactRecord,row:number,col:number,signal:AbortSignal):Promise<string>{
    const query=new URLSearchParams({gridCell:'true',startRow:String(row),endRow:String(row),startCol:String(col),endCol:String(col)});
    const res=await fetch(path(artifact.id,'range')+'?'+query,{signal,credentials:'include'});
    if(!res.ok)throw new ApiError(res.status,'CELL_READ_FAILED','セルを読み込めませんでした。');
    if(Number(res.headers.get('X-Artifact-Revision'))!==artifact.revision||res.headers.get('X-Artifact-Sha256')!==artifact.sha256)throw new ApiError(409,'ARTIFACT_CHANGED','ファイルが更新されました。');
    // Response.text strips a leading BOM, which can be literal cell content.
    return new TextDecoder('utf-8',{ignoreBOM:true}).decode(await res.arrayBuffer());
  },
  render(artifact:ArtifactRecord,query:Record<string,string|number>,signal?:AbortSignal):Promise<Blob>{
    return withBusyRetry(async()=>{
      const res=await fetch(path(artifact.id,'render')+'?'+new URLSearchParams(Object.entries(query).map(([k,v])=>[k,String(v)])),{signal,credentials:'include'});
      if(!res.ok)throw new ApiError(res.status,(await readErrorCode(res))??'RENDER_FAILED','描画できませんでした。');
      if(Number(res.headers.get('X-Artifact-Revision'))!==artifact.revision||res.headers.get('X-Artifact-Sha256')!==artifact.sha256)throw new ApiError(409,'ARTIFACT_CHANGED','ファイルが更新されました。');
      if(!res.headers.get('content-type')?.includes('image/png'))throw new Error('画像形式が無効です。');
      return res.blob();
    },signal);
  },
  renderDraftSprite(artifact:ArtifactRecord,query:{pageIndex:number;shapeId:number;cropSprite?:boolean;text?:string;boundsPt?:[number,number,number,number];style?:{bold?:boolean;italic?:boolean;fontSizePt?:number;fontColor?:string;fill?:string};cells?:WorkspaceTableCellEdit[]},signal?:AbortSignal):Promise<Blob>{
    return withBusyRetry(async()=>{
      const res=await fetch(path(artifact.id,'render-draft-sprite'),{method:'POST',credentials:'include',signal,
        headers:{'Content-Type':'application/json','x-csrf-token':getCsrfToken()},
        body:JSON.stringify({...query,expectedRevision:artifact.revision})});
      if(!res.ok)throw new ApiError(res.status,(await readErrorCode(res))??'DRAFT_RENDER_FAILED','変更後の描画に失敗しました。');
      if(Number(res.headers.get('X-Artifact-Revision'))!==artifact.revision||res.headers.get('X-Artifact-Sha256')!==artifact.sha256||
        !res.headers.get('content-type')?.includes('image/png'))throw new ApiError(409,'ARTIFACT_CHANGED','ファイルが更新されました。');
      return res.blob();
    },signal);
  },
  renderDraftSlide(artifact:ArtifactRecord,query:{pageIndex:number;operations:EditOperation[];variant?:'background'|'sprite';draftShapeKey?:string},signal?:AbortSignal):Promise<Blob>{
    return withBusyRetry(async()=>{
      const res=await fetch(path(artifact.id,'render-draft-slide'),{method:'POST',credentials:'include',signal,
        headers:{'Content-Type':'application/json','x-csrf-token':getCsrfToken()},
        body:JSON.stringify({...query,expectedRevision:artifact.revision})});
      if(!res.ok)throw new ApiError(res.status,(await readErrorCode(res))??'DRAFT_RENDER_FAILED','変更後の描画に失敗しました。');
      if(Number(res.headers.get('X-Artifact-Revision'))!==artifact.revision||res.headers.get('X-Artifact-Sha256')!==artifact.sha256||
         !res.headers.get('content-type')?.includes('image/png'))throw new ApiError(409,'ARTIFACT_CHANGED','ファイルが更新されました。');
      return res.blob();
    },signal);
  },
  edit(id:string,expectedRevision:number,operations:EditOperation[],idempotencyKey:string){
    const source=operations.length===1&&operations[0].op==='replace_source'&&typeof operations[0].content==='string'
      ? operations[0].content : undefined;
    if(source!==undefined){
      const query=new URLSearchParams({expectedRevision:String(expectedRevision),idempotencyKey});
      return apiFetch<{artifact:ArtifactRecord;noOp:boolean;summary:string}>(path(id,'edit-source')+'?'+query,{method:'POST',textBody:source});
    }
    return apiFetch<{artifact:ArtifactRecord;noOp:boolean;summary:string}>(path(id,'edit'),{method:'POST',body:{expectedRevision,operations,idempotencyKey}});
  },
  listRequests:(chatId:string,artifactId:string,signal?:AbortSignal)=>apiFetch<{requests:EditRequestRecord[]}>('/api/chats/'+encodeURIComponent(chatId)+'/edit-requests?'+new URLSearchParams({artifactId}),{signal}),
  requestLocation:(chatId:string,id:string)=>apiFetch<EditRequestLocation>(
    '/api/chats/'+encodeURIComponent(chatId)+'/edit-requests/'+encodeURIComponent(id)),
  resolveTarget:(id:string,target:WorkspaceTarget,signal?:AbortSignal)=>apiFetch<{
    targetRevision:number;
    resolution:{status:'resolved'|'needs_review'|'stale';reason?:string;resolvedRange?:Record<string,unknown>;resolvedCoords?:Record<string,unknown>};
  }>(path(id,'resolve-target'),{
    method:'POST',
    signal,
    body:{selector:{...target.selector,baseRevision:target.baseRevision},baseRevision:target.baseRevision,snippetHint:target.selectedContentSnapshot},
  }),
  createRequest:(chatId:string,artifactId:string,target:WorkspaceTarget,instruction:string)=>apiFetch<{request:EditRequestRecord}>('/api/chats/'+encodeURIComponent(chatId)+'/edit-requests',{method:'POST',body:{
    targetKind:'artifact',artifactId,...requestTarget(target),instruction,
  }}),
  sendRequests:(chatId:string,requestIds:string[],clientMessageId:string)=>apiFetch<{batchId:string;requests:EditRequestRecord[]}>(
    '/api/chats/'+encodeURIComponent(chatId)+'/edit-requests/send-batch',{method:'POST',body:{requestIds,clientMessageId}}),
  reorderRequests:(chatId:string,orderedIds:string[])=>apiFetch<{requests:EditRequestRecord[]}>('/api/chats/'+encodeURIComponent(chatId)+'/edit-requests/reorder',{method:'POST',body:{orderedIds}}),
  updateRequest:(chatId:string,id:string,instruction:string)=>apiFetch<{request:EditRequestRecord}>('/api/chats/'+encodeURIComponent(chatId)+'/edit-requests/'+encodeURIComponent(id),{method:'PATCH',body:{instruction}}),
  reconfirmRequest:(chatId:string,id:string,target:WorkspaceTarget)=>{
    const {selector,...details}=requestTarget(target);
    return apiFetch<{request:EditRequestRecord}>('/api/chats/'+encodeURIComponent(chatId)+'/edit-requests/'+encodeURIComponent(id)+'/reconfirm',{
      method:'POST',body:{...details,newBaseRevision:target.baseRevision,newSelector:selector},
    });
  },
  resolveRequest:(chatId:string,id:string)=>apiFetch<{request:EditRequestRecord}>('/api/chats/'+encodeURIComponent(chatId)+'/edit-requests/'+encodeURIComponent(id)+'/resolve',{method:'POST',body:{}}),
  deleteRequest:(chatId:string,id:string)=>apiFetch<{ok:boolean}>('/api/chats/'+encodeURIComponent(chatId)+'/edit-requests/'+encodeURIComponent(id),{method:'DELETE'}),
  history:(id:string,signal?:AbortSignal)=>apiFetch<{revisions:WorkspaceRevision[];undoState?:{undoable:boolean;redoable:boolean;undoTargetRevision:number|null;redoTargetRevision:number|null;reason?:string}}>(path(id,'history'),{signal}),
  restore:(id:string,targetRevision:number,idempotencyKey:string)=>apiFetch<{artifact:ArtifactRecord}>(
    path(id,'restore'),{method:'POST',body:{targetRevision,idempotencyKey}},
  ),
  restoreBundle:(id:string,targetRevision:number,sharedPolicy:'overwrite_shared'|'skip_shared'='overwrite_shared')=>apiFetch<{batch:{id:string;status:string;parentArtifactId:string;items?:Array<{artifactId:string;status:string;error?:string}>}}>(
    path(id,'restore-bundle'),{method:'POST',body:{targetRevision,sharedPolicy}},
  ),
  undo:(id:string,idempotencyKey:string)=>apiFetch<{artifact:ArtifactRecord;undoneRevision?:number;summary?:string}>(
    path(id,'undo'),{method:'POST',body:{idempotencyKey}},
  ),
  redo:(id:string,idempotencyKey:string)=>apiFetch<{artifact:ArtifactRecord;redoneRevision?:number;summary?:string}>(
    path(id,'redo'),{method:'POST',body:{idempotencyKey}},
  ),
  reflectToProject:(id:string,expectedProjectRevision?:number,idempotencyKey?:string)=>apiFetch<{projectArtifact:ArtifactRecord;workingCopy:ArtifactRecord}>(
    path(id,'reflect-to-project'),{method:'POST',body:{...(expectedProjectRevision!==undefined?{expectedProjectRevision}:{}),...(idempotencyKey?{idempotencyKey}:{})}},
  ),
  saveAs:(id:string,payload:{filename:string;baseRevision?:number;operations?:EditOperation[];idempotencyKey?:string})=>apiFetch<{artifact:ArtifactRecord}>(
    path(id,'save-as'),{method:'POST',body:payload},
  ),
  exportArtifact:(id:string,targetFormat:string,idempotencyKey:string)=>apiFetch<{artifact:ArtifactRecord}>(
    path(id,'export'),{method:'POST',body:{targetFormat,idempotencyKey}},
  ),
  verify:(id:string)=>apiFetch<{ok:boolean;revision?:number;checks?:Array<{id:string;status:string;evidence:string}>;issues:Array<{severity:string;message:string}>}>(path(id,'verify'),{method:'POST',body:{}}),
};
export function supportsOperation(cap:WorkspaceCapabilities|null,op:string):boolean {
  if(!cap?.directEditUiSupported)return false;
  const capability=cap.operations.find(item=>item.operation===op);
  return Boolean(capability&&capability.scope==='mcp_and_ui'&&(capability.availability==='supported'||capability.availability==='partial'));
}
