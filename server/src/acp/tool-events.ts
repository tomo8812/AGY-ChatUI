import type { SessionUpdate, ToolCall } from '@agentclientprotocol/sdk';
import { diffLines } from 'diff';
import type { MessageActivity, SubagentActivityItem, ToolCallItem } from '../types.js';

export type ChildActivity = {
  state?: ToolCallItem['subagentState'];
  stopReason?: string | null;
};

export function projectChildActivity(previous: ChildActivity | undefined, snapshot?: ChildActivity | null): ChildActivity {
  // An omitted snapshot preserves activity. Null clears it, including the stop reason.
  const current = snapshot === undefined ? previous : snapshot;
  return { state: current?.state, stopReason: current?.stopReason };
}

type ToolEvent = Extract<SessionUpdate, { sessionUpdate: 'tool_call' | 'tool_call_update' }>;

export function classifySubagentToolCall(tool: Pick<ToolCall, 'name' | 'rawInput'>) {
  if (tool.name !== 'invoke_subagent') return { isSubagent: false } as const;

  const input = tool.rawInput as { Subagents?: unknown } | undefined;
  const specs = Array.isArray(input?.Subagents) ? input.Subagents : [input];
  const roles = specs.map((spec: unknown) => {
    if (!spec || typeof spec !== 'object') return '';
    const { Role, TypeName } = spec as Record<string, unknown>;
    return (typeof Role === 'string' && Role.trim()) || (typeof TypeName === 'string' && TypeName.trim()) || '';
  }).filter(Boolean);
  return {
    isSubagent: true,
    subagentLabel: roles.length ? `サブエージェント (${roles.join(', ')})` : 'サブエージェント',
  } as const;
}

function summarizeToolDiff(content: ToolCall['content'] | null): ToolCallItem['diffStats'] {
  const diffs = content?.filter((item) => item.type === 'diff');
  if (!diffs?.length) return undefined;

  const stats = { added: 0, removed: 0 };
  for (const diff of diffs) {
    const lines = diffLines(diff.oldText ?? '', diff.newText, { timeout: 25 });
    if (!lines) return undefined;
    for (const line of lines) {
      if (line.added) stats.added += line.count;
      if (line.removed) stats.removed += line.count;
    }
  }
  return stats;
}

// Content is a replacement when supplied. An omitted field retains the prior snapshot.
export function projectToolEvent(update: ToolEvent, prior?: ToolCallItem, contentText?: string): ToolCallItem {
  const name = update.name ?? prior?.name;
  const title = update.title ?? prior?.title ?? name ?? 'ツール実行';
  const rawInput = update.rawInput === undefined ? prior?.rawInput : update.rawInput;
  const tool: ToolCallItem = {
    ...prior,
    toolCallId: update.toolCallId,
    title,
    name,
    kind: update.kind ?? prior?.kind,
    status: update.status ?? prior?.status ?? 'unknown',
    rawInput,
    rawOutput: update.rawOutput === undefined ? prior?.rawOutput : update.rawOutput,
    locations: update.locations?.map(({ path, line }) => ({ path, line })) ?? prior?.locations,
  };
  const launch = classifySubagentToolCall(tool);
  if (launch.isSubagent) {
    tool.isSubagent = true;
    tool.subagentLabel = launch.subagentLabel;
  } else if (!tool.subagentSessionId) {
    delete tool.isSubagent;
    delete tool.subagentLabel;
  }
  if (update.content != null) {
    tool.contentText = contentText;
    tool.diffStats = summarizeToolDiff(update.content);
  }
  return tool;
}

// Only an explicit association may replace a standalone child row. Never move
// an existing native tool or share its row between different child sessions.
export function resolveChildRow(
  turn: { toolCalls: ToolCallItem[]; activity: MessageActivity[] },
  sessionId: string,
  previousId?: string,
  announcedId?: string | null
): string {
  const standaloneId = `subagent:${sessionId}`;
  if (!announcedId || announcedId === previousId) return previousId ?? standaloneId;
  if (previousId && previousId !== standaloneId) return previousId;
  const target = turn.toolCalls.find(tool => tool.toolCallId === announcedId);
  if (target?.subagentSessionId && target.subagentSessionId !== sessionId) return previousId ?? standaloneId;
  if (previousId === standaloneId) {
    turn.toolCalls = turn.toolCalls.filter(tool => tool.toolCallId !== standaloneId);
    const index = turn.activity.findIndex(entry => entry.kind === 'tool' && entry.toolCallId === standaloneId);
    if (index >= 0) {
      if (turn.activity.some(entry => entry.kind === 'tool' && entry.toolCallId === announcedId)) {
        turn.activity.splice(index, 1);
      } else {
        turn.activity[index] = { kind: 'tool', toolCallId: announcedId };
      }
    }
  }
  return announcedId;
}

export interface TrackedSubagentState extends ChildActivity {
  sessionId: string;
  toolCallId: string;
  title: string;
  description?: string;
  thoughtsText: string;
  contentText: string;
  toolCalls: SubagentActivityItem[];
  nativeOriginKnown?: boolean;
}

export interface ChildUpdate {
  subSessionId: string;
  toolCallId?: string | null;
  title?: string | null;
  description?: string | null;
  activity?: ChildActivity | null;
  thoughtsDelta?: string;
  contentDelta?: string;
  childToolCall?: SubagentActivityItem;
  nativeOriginKnown?: boolean;
}

export function projectChildUpdate(
  turn: { subagents: Map<string, TrackedSubagentState>; toolCalls: ToolCallItem[]; activity: MessageActivity[] },
  params: ChildUpdate
): string {
  const existingTrack = turn.subagents.get(params.subSessionId);
  const targetToolCallId = resolveChildRow(turn, params.subSessionId, existingTrack?.toolCallId, params.toolCallId);
  const nextTitle = params.title === undefined
    ? existingTrack?.title ?? 'サブエージェント'
    : params.title?.trim() || 'サブエージェント';
  const nextDesc = params.description === undefined ? existingTrack?.description : params.description ?? undefined;

  const nextThoughts = (existingTrack?.thoughtsText ?? '') + (params.thoughtsDelta ?? '');
  const nextContent = (existingTrack?.contentText ?? '') + (params.contentDelta ?? '');
  const nextChildTools = existingTrack ? [...existingTrack.toolCalls] : [];
  const childTool = params.childToolCall;
  if (childTool) {
    const index = nextChildTools.findIndex(tool => tool.toolCallId === childTool.toolCallId);
    if (index >= 0) nextChildTools[index] = childTool;
    else nextChildTools.push(childTool);
  }

  const tracked: TrackedSubagentState = {
    sessionId: params.subSessionId,
    toolCallId: targetToolCallId,
    title: nextTitle,
    description: nextDesc,
    ...projectChildActivity(existingTrack, params.activity),
    thoughtsText: nextThoughts,
    contentText: nextContent,
    toolCalls: nextChildTools,
    nativeOriginKnown: existingTrack?.nativeOriginKnown || (params.toolCallId === targetToolCallId && params.nativeOriginKnown),
  };
  turn.subagents.set(params.subSessionId, tracked);

  const label = nextDesc ? `${nextTitle} (${nextDesc})` : nextTitle;

  const index = turn.toolCalls.findIndex(tool => tool.toolCallId === targetToolCallId);
  const prior = turn.toolCalls[index];
  const metadataChanged = params.title !== undefined || params.description !== undefined;
  const row: ToolCallItem = {
    ...prior,
    toolCallId: targetToolCallId,
    title: targetToolCallId === `subagent:${params.subSessionId}` ? nextTitle : prior?.title ?? nextTitle,
    status: prior?.status ?? 'unknown',
    isSubagent: true,
    subagentLabel: metadataChanged ? label : prior?.subagentLabel ?? label,
    subagentSessionId: params.subSessionId,
    subagentState: tracked.state,
    subagentStopReason: tracked.stopReason,
    subagentThoughtsText: nextThoughts,
    subagentContentText: nextContent,
    subagentToolCalls: nextChildTools,
  };
  if (index >= 0) turn.toolCalls[index] = row;
  else turn.toolCalls.push(row);
  return targetToolCallId;
}
