import React, { useCallback, useMemo, useState } from 'react';
import type { RichDocumentV1 } from '../../../../shared/rich-schema';
import type { ArtifactRecord } from '../../types';
import { validateRichDocument } from './RichExprEvaluator';
import { useRichTheme } from './useRichTheme';
import { V1DocumentSurface } from './V1DocumentSurface';
import type { RichActionHost } from './RichActionRunner';

export interface RichInlineBlockProps {
  document: RichDocumentV1;
  chartRevisions?: readonly RichDocumentV1[];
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
    chartRevisions,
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

    const theme = useRichTheme();
    const [failedRevisions, setFailedRevisions] = useState<ReadonlySet<string>>(() => new Set());
    const rememberChartError = useCallback((revision: string) => {
      setFailedRevisions(current => current.has(revision) ? current : new Set([...current, revision]));
    }, []);
    const chosen = useMemo(() => {
      const candidates = chartRevisions ?? [document];
      for (let index = candidates.length - 1; index >= 0; index--) {
        const candidate = candidates[index];
        if (chartRevisions && failedRevisions.has(theme + ':' + JSON.stringify(candidate))) continue;
        if (validateRichDocument(candidate, { authorizedArtifactIds, theme }).valid) {
          return { document: candidate, stale: index !== candidates.length - 1 };
        }
      }
      return null;
    }, [document, chartRevisions, authorizedArtifactIds, failedRevisions, theme]);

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

    if (!chosen) {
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
        {chosen.stale && <div className="rich-inline-fallback" role="note">
          グラフを更新できなかったため、直前の表示を残しています。
        </div>}
        <V1DocumentSurface
          document={chosen.document}
          preserveChartInstance={chartRevisions !== undefined}
          onChartRenderError={rememberChartError}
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
