import type { ComponentType } from 'react';
import type { ArtifactRecord } from '../../types';
import type { EditOperation, WorkspaceCapabilities, WorkspaceTarget } from '../../api/workspace';

export type WorkspaceMode='view'|'edit'|'pin';
export interface GridAxisOrigin {index:number;insertedBy?:string}
export interface GridDraftLocation {sheetId:string;row:GridAxisOrigin;col:GridAxisOrigin;after?:string}
export interface DraftEntry {key:string;operation:EditOperation;label:string;displayValue?:string;gridLocation?:GridDraftLocation}
export interface WorkspaceDraft {baseRevision:number;entries:DraftEntry[]}
export interface WorkspaceJump {
  selector: WorkspaceTarget['selector'];
  range?: Record<string, unknown>;
  coords?: Record<string, unknown>;
}
export interface WorkspaceModuleProps {
  artifact:ArtifactRecord;
  mode:WorkspaceMode;
  capabilities:WorkspaceCapabilities|null;
  draft:WorkspaceDraft|null;
  editingLocked:boolean;
  onDraft:(baseRevision:number,entry:DraftEntry|null,key:string)=>void;
  target:WorkspaceTarget|null;
  onTarget:(target:WorkspaceTarget|null)=>void;
  jumpTarget?:WorkspaceJump;
  beginTargetSelection:()=>()=>boolean;
  onOpenArtifact?:(artifact:ArtifactRecord)=>void;
  onResolveError?:(message:string)=>void;
  onImageDimensions?:(size:{width:number;height:number})=>void;
  /** Only the ordinary content surface, never its controls, requested a tap toggle. */
  onContentTap?:()=>void;
}
export interface WorkspaceModule {
  Component:ComponentType<WorkspaceModuleProps>;
  editOperations:readonly string[];
  canPin:boolean;
  /** Show the checksum of an opaque file in the shared details panel. */
  showChecksum?:boolean;
  /** Prepare a fresh, ordered operation list without mutating the draft. */
  prepareOperations?:(entries:readonly DraftEntry[])=>EditOperation[];
}
