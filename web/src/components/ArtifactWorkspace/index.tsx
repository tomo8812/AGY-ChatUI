import type { ComposerModelConfig } from '../EffortBar';
import React from 'react';
import type { ArtifactRecord, ProjectFileRecord, ProjectRecord } from '../../types';
import { WorkspaceShell } from './WorkspaceShell';
import { workspaceModuleFor } from './modules/registry';
import type { WorkspaceMode } from './types';

export { workspaceModuleFor } from './modules/registry';

export interface ArtifactWorkspaceProps {
  artifact: ArtifactRecord;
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

export function ArtifactWorkspace(props: ArtifactWorkspaceProps) {
  const module = workspaceModuleFor(props.artifact);
  return <WorkspaceShell {...props} module={module} />;
}
