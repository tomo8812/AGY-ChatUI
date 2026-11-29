import React, { useMemo, useState } from 'react';
import type { RichBlockRecord, RichNode } from '../../../../shared/rich-schema';
import type { ArtifactRecord } from '../../types';
import { workspaceApi, notifyEditRequestsChanged, type WorkspaceTarget } from '../../api/workspace';
import { newRequestId } from '../../utils/requestId';
import { RichRenderer } from './RichRenderer';
import type { RichActionHost } from './RichActionRunner';

interface SelectableRichTarget {
  id: string;
  label: string;
  payload: Parameters<typeof workspaceApi.inspectRichTarget>[2];
}

function collectRichTargets(doc: RichBlockRecord['document']): SelectableRichTarget[] {
  const out: SelectableRichTarget[] = [
    { id: 'block', label: `ブロック全体 (${doc.title || '無題'})`, payload: { kind: 'rich_block' } },
  ];
  const visit = (node: RichNode, inRepeat: boolean) => {
    const hasRepeat = Boolean(node.repeat);
    if (hasRepeat && node.id) {
      out.push({
        id: `repeat:${node.id}:0`,
        label: `繰り返し項目: ${node.id} (#1)`,
        payload: { kind: 'rich_repeat_item', repeatNodeId: node.id, itemIndex: 0 },
      });
    } else if (!inRepeat && node.id) {
      out.push({
        id: `node:${node.id}`,
        label: `要素: ${node.id} (${node.type})`,
        payload: { kind: 'rich_node', nodeId: node.id },
      });
      if (node.type === 'chart') {
        for (const s of node.series) {
          out.push({
            id: `chart:${node.id}:${s.key}`,
            label: `グラフ系列: ${s.key}`,
            payload: { kind: 'rich_chart_series', chartNodeId: node.id, seriesKey: s.key },
          });
        }
      } else if (node.type === 'data_table') {
        const firstCol = node.columns[0];
        if (firstCol) {
          out.push({
            id: `table:${node.id}:0:${firstCol.key}`,
            label: `表セル: 行1・${firstCol.label || firstCol.key}`,
            payload: { kind: 'rich_table_cell', tableNodeId: node.id, row: 0, col: firstCol.key },
          });
        }
      }
    }
    const nextInRepeat = inRepeat || hasRepeat;
    if ('children' in node && Array.isArray(node.children)) {
      for (const child of node.children) visit(child, nextInRepeat);
    }
    if (node.type === 'tabs') {
      for (const item of node.items) {
        for (const child of item.content) visit(child, nextInRepeat);
      }
    }
  };
  visit(doc.root, false);
  return out.slice(0, 80);
}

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
  const [pinOpen, setPinOpen] = useState(false);
  const [selectedTargetKey, setSelectedTargetKey] = useState('block');
  const [resolvedTarget, setResolvedTarget] = useState<WorkspaceTarget | null>(null);
  const [instruction, setInstruction] = useState('');
  const [pinBusy, setPinBusy] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);
  const [pinSuccess, setPinSuccess] = useState<string | null>(null);

  const targets = useMemo(
    () => (block.document?.schemaVersion === 1 ? collectRichTargets(block.document) : []),
    [block.document]
  );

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
      startEditRequest: (nodeId?: string) => {
        setExpanded(true);
        setPinOpen(true);
        if (nodeId) {
          const match = targets.find((t) => t.id === `node:${nodeId}` || t.id.startsWith(`repeat:${nodeId}:`));
          if (match) setSelectedTargetKey(match.id);
        }
      },
    }),
    [block.id, onOpenArtifact, onSaveAsArtifact, onSendChatMessage, targets]
  );

  const inspectSelected = async (key: string) => {
    const chosen = targets.find((t) => t.id === key) ?? targets[0];
    if (!chosen) return;
    setPinBusy(true);
    setPinError(null);
    setPinSuccess(null);
    try {
      const theme = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
      const { target } = await workspaceApi.inspectRichTarget(chatId, block.id, {
        ...chosen.payload,
        theme,
      });
      setResolvedTarget(target);
    } catch (e) {
      setResolvedTarget(null);
      setPinError(e instanceof Error ? e.message : '対象情報を取得できませんでした。');
    } finally {
      setPinBusy(false);
    }
  };

  const submitRichEditRequest = async () => {
    if (!instruction.trim() || pinBusy) return;
    setPinBusy(true);
    setPinError(null);
    setPinSuccess(null);
    try {
      let target = resolvedTarget;
      if (!target) {
        const chosen = targets.find((t) => t.id === selectedTargetKey) ?? targets[0];
        if (!chosen) throw new Error('対象を選択してください。');
        const theme = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
        const res = await workspaceApi.inspectRichTarget(chatId, block.id, {
          ...chosen.payload,
          theme,
        });
        target = res.target;
      }
      const { request } = await workspaceApi.createRichRequest(chatId, block.id, target, instruction.trim());
      await workspaceApi.sendRequests(chatId, [request.id], newRequestId());
      notifyEditRequestsChanged(chatId);
      setInstruction('');
      setResolvedTarget(null);
      setPinSuccess('編集依頼を送信しました。');
    } catch (e) {
      setPinError(e instanceof Error ? e.message : '編集依頼を送信できませんでした。');
    } finally {
      setPinBusy(false);
    }
  };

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
        <div className="rich-block-card-actions">
          {variant === 'past_reference' && (
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              aria-expanded={expanded}
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? '折りたたむ' : 'プレビューを開く'}
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            aria-expanded={pinOpen}
            onClick={() => {
              const next = !pinOpen;
              setPinOpen(next);
              if (next) {
                setExpanded(true);
                void inspectSelected(selectedTargetKey);
              }
            }}
          >
            AI編集依頼
          </button>
        </div>
      </div>

      {pinOpen && (
        <div className="rich-block-pin-panel" role="region" aria-label="対象指定の編集依頼">
          <div className="rich-block-pin-row">
            <label className="muted-xs" htmlFor={`rich-target-${block.id}`}>
              対象
            </label>
            <select
              id={`rich-target-${block.id}`}
              className="workspace-command-input"
              value={selectedTargetKey}
              disabled={pinBusy}
              onChange={(e) => {
                setSelectedTargetKey(e.target.value);
                void inspectSelected(e.target.value);
              }}
            >
              {targets.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>
          {resolvedTarget && <div className="muted-xs">選択中: {resolvedTarget.label}</div>}
          <div className="rich-block-pin-row">
            <input
              type="text"
              className="workspace-command-input"
              placeholder="この部分への編集指示を入力…"
              value={instruction}
              disabled={pinBusy}
              onChange={(e) => setInstruction(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void submitRichEditRequest();
                }
              }}
            />
            <button
              type="button"
              className="btn btn-primary btn-xs"
              disabled={pinBusy || !instruction.trim()}
              onClick={() => void submitRichEditRequest()}
            >
              依頼を送信
            </button>
          </div>
          {pinError && (
            <div className="error-box" role="alert">
              {pinError}
            </div>
          )}
          {pinSuccess && (
            <div className="success-box" role="status">
              {pinSuccess}
            </div>
          )}
        </div>
      )}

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
