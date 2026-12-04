import type { MessageRecord } from '../types';

function newerNativeMessage(current: MessageRecord, incoming: MessageRecord): MessageRecord {
  if (current.updatedAt !== incoming.updatedAt) {
    return current.updatedAt > incoming.updatedAt ? current : incoming;
  }
  const currentIsTerminal = current.status !== 'queued' && current.status !== 'streaming';
  const incomingIsTerminal = incoming.status !== 'queued' && incoming.status !== 'streaming';
  if (currentIsTerminal && !incomingIsTerminal) return current;
  if (!currentIsTerminal && incomingIsTerminal) return incoming;
  const currentTextLength = current.contentText.length + current.thoughtsText.length;
  const incomingTextLength = incoming.contentText.length + incoming.thoughtsText.length;
  if (
    currentTextLength > incomingTextLength ||
    (current.activity?.length ?? 0) > (incoming.activity?.length ?? 0) ||
    (current.status === 'streaming' && incoming.status === 'queued')
  ) {
    return current;
  }
  return incoming;
}

// Artifact warnings only accrue for a message. Preserve them when a snapshot request
// started before the warning, without letting it override newer native content/status.
export function newerMessage(current: MessageRecord, incoming: MessageRecord): MessageRecord {
  const selected = newerNativeMessage(current, incoming);
  const a = current.artifactSyncWarnings;
  const b = incoming.artifactSyncWarnings;
  let artifactSyncWarnings = b ?? a;
  if (a && b) {
    const paths = [...new Set([...a.paths, ...b.paths])];
    const unattributedPaths = [...new Set([...(a.unattributedPaths ?? []), ...(b.unattributedPaths ?? [])])];
    const hasOtherFailures = a.hasOtherFailures || b.hasOtherFailures || paths.length > 12;
    const hasOtherUnattributed = Boolean(a.hasOtherUnattributed || b.hasOtherUnattributed || unattributedPaths.length > 12);
    const boundedPaths = paths.slice(0, 12);
    const boundedUnattributed = unattributedPaths.slice(0, 12);
    const includesAll = (warnings: typeof a) =>
      warnings.hasOtherFailures === hasOtherFailures &&
      Boolean(warnings.hasOtherUnattributed) === hasOtherUnattributed &&
      warnings.paths.length === boundedPaths.length && boundedPaths.every((path) => warnings.paths.includes(path)) &&
      (warnings.unattributedPaths?.length ?? 0) === boundedUnattributed.length &&
      boundedUnattributed.every((path) => warnings.unattributedPaths?.includes(path));
    artifactSyncWarnings = selected.artifactSyncWarnings && includesAll(selected.artifactSyncWarnings)
      ? selected.artifactSyncWarnings
      : includesAll(b) ? b : includesAll(a) ? a : {
          paths: boundedPaths, hasOtherFailures,
          ...(boundedUnattributed.length > 0 ? { unattributedPaths: boundedUnattributed } : {}),
          ...(hasOtherUnattributed ? { hasOtherUnattributed: true } : {}),
        };
  }
  return artifactSyncWarnings === selected.artifactSyncWarnings ? selected : { ...selected, artifactSyncWarnings };
}
