import React, { useMemo } from 'react';
import type { RichDocumentV1 } from '../../../../shared/rich-schema';
import type { ArtifactRecord } from '../../types';
import { validateRichDocument } from './RichExprEvaluator';
import { RichRenderer } from './RichRenderer';
import type { RichActionHost } from './RichActionRunner';

export interface RichInlineBlockProps {
  document: RichDocumentV1;
  userId: string;
  chatId: string;
  artifacts?: readonly ArtifactRecord[];
  onOpenArtifact?: (artifactId: string) => void;
  onSaveAsArtifact?: (args: {
    format: string;
    filename: string;
    content: string;
  }) => Promise<void> | void;
  onSendChatMessage?: (text: string) => Promise<void> | void;
}

/**
 * Validates and renders a declarative interactive UI document inline within assistant prose.
 *
 * Intentionally avoids wrapping every UI in a fixed card border/header so components blend
 * naturally with surrounding Markdown, while still enforcing full schema, expression,
 * authorization, and resource-limit validation via `validateRichDocument`.
 */
export const RichInlineBlock: React.FC<RichInlineBlockProps> = React.memo(
  ({
    document,
    userId,
    chatId,
    artifacts = [],
    onOpenArtifact,
    onSaveAsArtifact,
    onSendChatMessage,
  }) => {
    const authorizedArtifactIds = useMemo(
      () => new Set(artifacts.filter((a) => a.userId === userId && a.chatId === chatId).map((a) => a.id)),
      [artifacts, userId, chatId]
    );

    const validation = useMemo(
      () => validateRichDocument(document, { authorizedArtifactIds }),
      [document, authorizedArtifactIds]
    );

    const actions = useMemo<Omit<RichActionHost, 'authorizeArtifact'>>(
      () => ({
        openArtifact: onOpenArtifact,
        saveArtifact: onSaveAsArtifact
          ? async (filename, format, content) => {
              await onSaveAsArtifact({ format, filename, content });
            }
          : undefined,
        submitToChat: onSendChatMessage,
      }),
      [onOpenArtifact, onSaveAsArtifact, onSendChatMessage]
    );

    if (!validation.valid) {
      return (
        <div className="rich-inline-fallback" role="note" data-rich-fallback="validation">
          <span className="rich-inline-fallback-label">
            このインタラクティブUIは表示できませんでした。
          </span>
        </div>
      );
    }

    return (
      <div className="rich-inline-block" data-rich-inline="true">
        <RichRenderer
          document={document}
          userId={userId}
          chatId={chatId}
          artifacts={artifacts}
          actions={actions}
        />
      </div>
    );
  }
);
RichInlineBlock.displayName = 'RichInlineBlock';
