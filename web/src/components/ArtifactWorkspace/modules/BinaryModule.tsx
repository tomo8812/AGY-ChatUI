import { WorkspaceCard } from '../WorkspaceChrome';
import { FileIcon } from '../../Icons';

export function BinaryModule() {
  return (
    <WorkspaceCard className="workspace-binary-card">
      <div className="workspace-binary-icon">
        <FileIcon size={36} />
      </div>
      <p className="muted-sm">このファイル形式はプレビューや直接編集に対応していません。上部のダウンロードから確認してください。</p>
    </WorkspaceCard>
  );
}
