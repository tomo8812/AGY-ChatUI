// Approval prompts and live activity use the same ACP field.
export function splitToolInput(rawInput) {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) return {args: rawInput};
  const {toolSummary, ...args} = rawInput;
  const summary = typeof toolSummary === 'string' && toolSummary.trim();
  return summary ? {summary, args: Object.keys(args).length ? args : undefined} : {args: rawInput};
}

export function toolIsActive(tool) {
  return tool.status === 'pending' || tool.status === 'in_progress' ||
    tool.subagentState === 'running' || tool.subagentState === 'requires_action';
}

export function currentActivity(blocks, status, hasAnswer) {
  if (status !== 'streaming') return;
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i];
    if (block.kind !== 'tools') continue;
    const tool = block.tools.findLast(toolIsActive);
    if (tool) return splitToolInput(tool.rawInput).summary || tool.title?.trim() || tool.name?.trim() || 'ツール実行中';
  }
  if (!hasAnswer) return '考えています';
}

export function historyLabel({status, createdAt, updatedAt, activity}) {
  if (status === 'cancelled') return '停止しました';
  if (status === 'error') return 'エラーで終了しました';
  // Earlier records have no per-entry timestamp.
  const last = activity?.findLast(entry => entry.kind !== 'answer_end');
  const end = last?.kind === 'content' ? last.startedAt ?? updatedAt : updatedAt;
  const seconds = Math.round((end - createdAt) / 1000);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.max(1, seconds) + 's 考えました' : '作業の履歴';
}
