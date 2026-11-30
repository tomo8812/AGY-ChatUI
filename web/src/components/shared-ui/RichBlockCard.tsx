import React, { useMemo, useState } from 'react';
import type { RichBlockRecord } from '../../../../shared/rich-schema';
import type { ArtifactRecord } from '../../types';
import { RichRenderer } from './RichRenderer';
import type { RichActionHost } from './RichActionRunner';

export interface RichBlockCardProps {
  block: RichBlockRecord;
  userId: string;
  chatId: string;
  artifacts?: readonly ArtifactRecord[];
  variant?: 'inline' | 'past_reference';
  onOpenArtifact?: (artifactId: string) => void;
  onSaveAsArtifact?: (args: {
    blockId: string;
    format: string;
    filename?: string;
    content?: string;
  }) => Promise<void> | void;
  onSendChatMessage?: (text: string) => Promise<void> | void;
}

export const RichBlockCard: React.FC<RichBlockCardProps> = ({
  block,
  userId,
  chatId,
  artifacts = [],
  variant = 'inline',
  onOpenArtifact,
  onSaveAsArtifact,
  onSendChatMessage,
}) => {
  const [expanded, setExpanded] = useState(variant === 'inline');

  const actions = useMemo<
    Omit<RichActionHost, 'authorizeArtifact' | 'openUrl'> & { openUrl?: (url: string) => void }
  >(
    () => ({
      openArtifact: onOpenArtifact,
      saveToArtifact: onSaveAsArtifact
        ? async ({ format, filename, content }: { format: string; filename?: string; content?: string }) => {
            await onSaveAsArtifact({ blockId: block.id, format, filename, content });
          }
        : undefined,
      sendChatMessage: onSendChatMessage,
    }),
    [block.id, onOpenArtifact, onSaveAsArtifact, onSendChatMessage]
  );

  if (!block.document || block.document.schemaVersion !== 1) {
    return (
      <div className="rich-block-card rich-block-fallback" data-rich-block-id={block.id}>
        <div className="rich-block-card-header">
          <span className="rich-block-card-title">{block.title || 'インタラクティブ表示'}</span>
        </div>
        <p className="muted-sm">このバージョンの表示形式には対応していません。</p>
      </div>
    );
  }

  const cardTitle =
    typeof block.document.title === 'string' && block.document.title.trim()
      ? block.document.title
      : block.title || 'インタラクティブ表示';

  return (
    <div
      className={`rich-block-card${variant === 'past_reference' ? ' rich-block-past-ref' : ''}`}
      data-rich-block-id={block.id}
      data-rich-variant={variant}
    >
      <div className="rich-block-card-header">
        <span className="rich-block-card-title">
          {variant === 'past_reference' && <span className="rich-past-badge">過去のブロック参照</span>}
          {cardTitle}
        </span>
        {variant === 'past_reference' && (
          <div className="rich-block-card-actions">
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              aria-expanded={expanded}
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? '折りたたむ' : 'プレビューを開く'}
            </button>
          </div>
        )}
      </div>

      {expanded && (
        <div className="rich-block-card-body">
          <RichRenderer
            document={block.document}
            userId={userId}
            chatId={chatId}
            artifacts={artifacts}
            actions={actions}
            uiStateSnapshot={block.uiStateSnapshot}
          />
        </div>
      )}
    </div>
  );
};
