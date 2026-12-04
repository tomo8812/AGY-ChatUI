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
  if (a && b && (a.paths.length > b.paths.length || (a.paths.length === b.paths.length && a.hasOtherFailures))) {
    artifactSyncWarnings = a;
  }
  return artifactSyncWarnings === selected.artifactSyncWarnings ? selected : { ...selected, artifactSyncWarnings };
}
