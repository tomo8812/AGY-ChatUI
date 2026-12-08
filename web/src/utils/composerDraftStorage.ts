import { channelStorageKey } from './channel';
import type { ComposerDraft, RecoveredComposerDraft } from './recoveredDraft';

export const hasComposerDraft = (draft: ComposerDraft): boolean =>
  draft.text.length > 0 || draft.attachments.length > 0;

const prefix = (ownerId: string) => channelStorageKey(`agy-chat:composer-draft:${encodeURIComponent(ownerId)}:`);
const key = (ownerId: string, chatId: string) => prefix(ownerId) + encodeURIComponent(chatId);

function validDraft(value: unknown): value is ComposerDraft {
  const draft = value as ComposerDraft | null;
  return Boolean(draft && typeof draft.text === 'string' && Array.isArray(draft.attachments) &&
    draft.attachments.every((file) => file && typeof file.artifactId === 'string' && typeof file.filename === 'string') &&
    (draft.recoveryEventId === undefined || typeof draft.recoveryEventId === 'string') &&
    (draft.projectId === undefined || typeof draft.projectId === 'string'));
}

function loadRecord(ownerId: string, chatId: string) {
  try {
    const value = JSON.parse(sessionStorage.getItem(key(ownerId, chatId)) ?? 'null');
    const draft = validDraft(value) && hasComposerDraft(value)
      ? { text: value.text, attachments: value.attachments, recoveryEventId: value.recoveryEventId, projectId: value.projectId }
      : undefined;
    const recoveries: RecoveredComposerDraft[] = Array.isArray(value?.recoveries)
      ? value.recoveries.filter((item: unknown) => {
        if (!validDraft(item)) return false;
        const recovery = item as RecoveredComposerDraft;
        return recovery.chatId === chatId && Number.isSafeInteger(recovery.token);
      })
      : [];
    return { draft, recoveries };
  } catch {
    return { draft: undefined, recoveries: [] as RecoveredComposerDraft[] };
  }
}

function composerChatIds(ownerId: string): string[] {
  const ownerPrefix = prefix(ownerId);
  const chatIds: string[] = [];
  try {
    for (let n = 0; n < sessionStorage.length; ++n) {
      const storedKey = sessionStorage.key(n);
      if (storedKey?.startsWith(ownerPrefix)) chatIds.push(decodeURIComponent(storedKey.slice(ownerPrefix.length)));
    }
  } catch {
    // A denied store does not prevent editing in the live composer.
  }
  return chatIds;
}

export function readComposerDraft(ownerId: string, chatId: string): ComposerDraft | undefined {
  return loadRecord(ownerId, chatId).draft;
}

export function readComposerDrafts(ownerId: string): Map<string, ComposerDraft> {
  const drafts = new Map<string, ComposerDraft>();
  for (const id of composerChatIds(ownerId)) {
    const draft = readComposerDraft(ownerId, id);
    if (draft) drafts.set(id, draft);
  }
  return drafts;
}

export function readComposerRecoveries(ownerId: string): Record<string, RecoveredComposerDraft[]> {
  const records: Record<string, RecoveredComposerDraft[]> = Object.create(null);
  for (const id of composerChatIds(ownerId)) {
    const recoveries = loadRecord(ownerId, id).recoveries;
    if (recoveries.length > 0) records[id] = recoveries;
  }
  return records;
}

// Active input and waiting input are one record: switching between them can be
// persisted in one operation rather than deleting one before the other is safe.
export function writeComposerRecord(
  ownerId: string, chatId: string, draft: ComposerDraft | undefined, recoveries: RecoveredComposerDraft[],
): boolean {
  try {
    const storageKey = key(ownerId, chatId);
    const input = draft && hasComposerDraft(draft) ? draft : undefined;
    if (input || recoveries.length) sessionStorage.setItem(storageKey, JSON.stringify({ ...input, recoveries }));
    else sessionStorage.removeItem(storageKey);
    return true;
  } catch {
    return false;
  }
}

export function writeComposerDraft(ownerId: string, chatId: string, draft?: ComposerDraft): boolean {
  return writeComposerRecord(ownerId, chatId, draft, loadRecord(ownerId, chatId).recoveries);
}

export function writeComposerRecoveries(ownerId: string, chatId: string, recoveries: RecoveredComposerDraft[]): boolean {
  return writeComposerRecord(ownerId, chatId, loadRecord(ownerId, chatId).draft, recoveries);
}
