import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { RichDocumentV1 } from '../../../../shared/rich-schema';
import type { ArtifactRecord } from '../../types';
import { validateRichDocument } from './RichExprEvaluator';
import { useRichTheme } from './useRichTheme';
import { RichRenderer } from './RichRenderer';
import type { RichActionHost } from './RichActionRunner';

const noArtifacts: readonly ArtifactRecord[] = [];

export interface RichInlineBlockProps {
  document: RichDocumentV1;
  chartRevisions?: readonly RichDocumentV1[];
  progressiveChart?: 'preview' | 'committed';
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
 * Groups interactive surfaces visually without wrapping prose or adding a fixed header
 * to each declaration, while still enforcing full schema, expression,
 * authorization, and resource-limit validation via `validateRichDocument`.
 */
export const RichInlineBlock: React.FC<RichInlineBlockProps> = React.memo(
  ({
    document,
    chartRevisions,
    progressiveChart,
    userId,
    chatId,
    artifacts = noArtifacts,
    onOpenArtifact,
    onSaveAsArtifact,
    onSendChatMessage,
  }) => {
    const documentArtifacts = progressiveChart ? noArtifacts : artifacts;
    const authorizedArtifactIds = useMemo(
      () => new Set(documentArtifacts.filter((a) => a.userId === userId && a.chatId === chatId).map((a) => a.id)),
      [documentArtifacts, userId, chatId]
    );

    const theme = useRichTheme();
    const [failedRevisions, setFailedRevisions] = useState<ReadonlySet<string>>(() => new Set());
    const rememberChartError = useCallback((revision: string) => {
      setFailedRevisions(current => current.has(revision) ? current : new Set([...current, revision]));
    }, []);
    const noHostChart = useMemo(() => {
      if (!progressiveChart || document.root.type !== 'chart') return document;
      const chart = document.root;
      // A chart-only prefix has the same outer flow and React nesting as the
      // eventual chart + siblings. Do not remount the plot on the first control.
      return { ...document, root: { id: chart.id === 'progressive-preview' ? 'progressive-root' : 'progressive-preview',
        type: 'stack', direction: 'col', layout: { gap: 'md' }, children: [chart] } } satisfies RichDocumentV1;
    }, [document, progressiveChart]);
    const chosen = useMemo(() => {
      const candidates = chartRevisions ?? [noHostChart];
      for (let index = candidates.length - 1; index >= 0; index--) {
        const candidate = candidates[index];
        if (chartRevisions && failedRevisions.has(theme + ':' + JSON.stringify(candidate))) continue;
        if (validateRichDocument(candidate, { authorizedArtifactIds, theme }).valid) {
          return { document: candidate, stale: index !== candidates.length - 1 };
        }
      }
      return null;
    }, [noHostChart, chartRevisions, authorizedArtifactIds, failedRevisions, theme]);

    // A late bad prefix cannot replace an already validated drawing. Full
    // commit still fails closed rather than enabling provisional controls.
    const presentationKey = JSON.stringify([userId, chatId, theme]);
    const lastPreview = useRef<{ key: string; candidate: NonNullable<typeof chosen> } | null>(null);
    useLayoutEffect(() => {
      if (progressiveChart === 'preview' && chosen) lastPreview.current = { key: presentationKey, candidate: chosen };
    }, [progressiveChart, chosen, presentationKey]);
    const rendered = chosen ?? (progressiveChart === 'preview' && lastPreview.current?.key === presentationKey
      ? lastPreview.current.candidate : null);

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

    if (!rendered) {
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
        {rendered.stale && <div className="rich-inline-fallback" role="note">
          グラフを更新できなかったため、直前の表示を残しています。
        </div>}
        <RichRenderer
          document={rendered.document}
          useInlineChartFrame
          preserveChartInstance={chartRevisions !== undefined}
          progressiveChart={progressiveChart}
          onChartRenderError={rememberChartError}
          userId={userId}
          chatId={chatId}
          artifacts={documentArtifacts}
          actions={progressiveChart ? undefined : actions}
        />
      </div>
    );
  }
);
RichInlineBlock.displayName = 'RichInlineBlock';
