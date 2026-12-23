import { expect, it } from 'vitest';
import { classifySubagentToolCall, projectChildActivity, projectChildUpdate, projectToolEvent, resolveChildRow } from '../src/acp/tool-events.js';
import { toHostWorkspacePath } from '../src/acp/client-manager.js';
import { buildSessionInstructions } from '../src/acp/session-instructions.js';

it('uses the append capability that Antigravity actually advertises', () => {
  expect(buildSessionInstructions({
    sessionCapabilities: { close: {} },
    _meta: { antigravity: { systemPrompt: { append: true } } },
  }, 'Reply ACP_OK.')).toEqual({
    _meta: { antigravity: { systemPrompt: { append: 'Reply ACP_OK.' } } },
  });
});

it('uses the role of a native single invoke_subagent tool call', () => {
  expect(classifySubagentToolCall({
    name: 'invoke_subagent',
    rawInput: { Prompt: 'Reply CHILD_OK.', Role: 'Probe', TypeName: 'self' },
  })).toEqual({
    isSubagent: true,
    subagentLabel: 'サブエージェント (Probe)',
  });
});

it('keeps displaying roles from multi-agent launch arguments', () => {
  expect(classifySubagentToolCall({
    name: 'invoke_subagent',
    rawInput: { Subagents: [{ Role: 'First' }, { TypeName: 'research' }] },
  }).subagentLabel).toBe('サブエージェント (First, research)');
});

it('does not interpret role-shaped arguments from other tools as an invocation', () => {
  expect(classifySubagentToolCall({
    name: 'another_tool',
    rawInput: { Role: 'Probe', TypeName: 'self' },
  })).toEqual({ isSubagent: false });
});

it.runIf(process.platform === 'win32')('maps the two Windows paths emitted before and after a tool call', () => {
  const workspace = 'C:\\work\\chat';
  expect(toHostWorkspacePath(workspace, workspace, 'C:\\work\\chat\\probe.txt')).toBe('C:\\work\\chat\\probe.txt');
  expect(toHostWorkspacePath(workspace, workspace, '/C:/work/chat/probe.txt')).toBe('C:/work/chat/probe.txt');
  expect(toHostWorkspacePath(workspace, workspace, 'file:///C:/work/chat/probe%20%231.txt'))
    .toBe('C:\\work\\chat\\probe #1.txt');
});

it('keeps ACP sandbox paths in the sandbox namespace while resolving workspace-relative hints', () => {
  expect(toHostWorkspacePath('/srv/chat', '/workspace', '/workspace/sub/probe.txt')).toBe('sub/probe.txt');
  expect(toHostWorkspacePath('/srv/chat', '/workspace', '/C:/outside/probe.txt')).toBe('/C:/outside/probe.txt');
});

it('uses only the programmatic name for launch classification', () => {
  for (const name of [undefined, 'generate_image', 'read_file']) {
    const tool = projectToolEvent({
      sessionUpdate: 'tool_call', toolCallId: 'a', name, title: 'invoke_subagent',
      rawInput: { Subagents: [{ Role: 'Probe' }] },
    });
    expect(tool.isSubagent).toBeUndefined();
  }
});

it('keeps native tool completion independent from child activity and content patches', () => {
  const start = projectToolEvent({
    sessionUpdate: 'tool_call', toolCallId: 'a', name: 'invoke_subagent', title: 'Run invoke_subagent',
    status: 'in_progress', rawInput: { Role: 'Probe' },
  });
  const done = projectToolEvent({
    sessionUpdate: 'tool_call_update', toolCallId: 'a', status: 'completed', name: null,
  }, { ...start, subagentState: 'running', contentText: 'previous' });
  expect(done).toMatchObject({
    name: 'invoke_subagent', status: 'completed', rawInput: { Role: 'Probe' },
    subagentState: 'running', contentText: 'previous',
  });
  const cleared = projectToolEvent({ sessionUpdate: 'tool_call_update', toolCallId: 'a', content: [] }, done);
  expect(cleared.status).toBe('completed');
  expect(cleared.contentText).toBeUndefined();
  expect(projectToolEvent({ sessionUpdate: 'tool_call_update', toolCallId: 'b' }).status).toBe('unknown');
});

it('distinguishes omitted, cleared and replaced child state snapshots', () => {
  const previous = { state: 'idle', stopReason: 'cancelled' } as const;
  expect(projectChildActivity(previous)).toEqual(previous);
  expect(projectChildActivity(previous, null)).toEqual({});
  expect(projectChildActivity(previous, { state: 'running' })).toEqual({ state: 'running' });
});

it('preserves parallel launches until an explicit ID binds a standalone child', () => {
  const turn = {
    toolCalls: ['first', 'second', 'subagent:child'].map(toolCallId => ({
      toolCallId, title: 'Run invoke_subagent', status: 'completed',
    })),
    activity: ['first', 'second', 'subagent:child'].map(toolCallId => ({ kind: 'tool' as const, toolCallId })),
  };
  expect(resolveChildRow(turn, 'child')).toBe('subagent:child');
  expect(turn.toolCalls).toHaveLength(3);
  expect(resolveChildRow(turn, 'child', 'subagent:child', 'second')).toBe('second');
  expect(turn.activity.map(item => item.toolCallId)).toEqual(['first', 'second']);
  expect(resolveChildRow(turn, 'child', 'second', 'first')).toBe('second');
  expect(turn.toolCalls.map(item => item.toolCallId)).toEqual(['first', 'second']);
});

it('keeps a second child of the same launch independent', () => {
  const tool = { toolCallId: 'launch', title: 'Run', status: 'completed', subagentSessionId: 'one' };
  const turn = { activity: [], toolCalls: [tool] };
  expect(resolveChildRow(turn, 'two', undefined, 'launch')).toBe('subagent:two');
  expect(turn.toolCalls).toEqual([tool]);
});

it('keeps child output on late binding without inventing a launch status or leaving stale state', () => {
  const launch = projectToolEvent({
    sessionUpdate: 'tool_call', toolCallId: 'call', title: 'Run invoke_subagent',
    name: 'invoke_subagent', status: 'completed',
  });
  const turn = { toolCalls: [launch], activity: [], subagents: new Map() };
  const child = { subSessionId: 'child' };
  projectChildUpdate(turn, { ...child, title: 'Probe', activity: { state: 'running' } });
  projectChildUpdate(turn, { ...child, contentDelta: 'OK' });
  expect(turn.toolCalls[1]).toMatchObject({ status: 'unknown', subagentState: 'running' });
  projectChildUpdate(turn, { ...child, toolCallId: 'call', activity: null });
  expect(turn.toolCalls).toHaveLength(1);
  expect(turn.toolCalls[0]).toMatchObject({ status: 'completed', subagentContentText: 'OK' });
  expect(turn.toolCalls[0].subagentState).toBeUndefined();
});
