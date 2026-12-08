import { channelStorageKey } from './channel';
import type { AttachmentRef } from '../types';

export interface PendingPrompt {
  chatId: string;
  clientMessageId: string;
  text: string;
  attachments: AttachmentRef[];
  recoveryEventId?: string;
  chatUnavailable?: boolean;
  retryFailureMessage?: string;
}

export class SendOutcomeUnknownError extends Error {
  constructor() {
    super('送信結果を確認できません。同じ依頼として再試行できます。');
    this.name = 'SendOutcomeUnknownError';
  }
}

const storageKey = (ownerId: string) => channelStorageKey(`agy-chat:unconfirmed-prompts:${ownerId}`);

export function readPendingPrompts(ownerId: string): PendingPrompt[] {
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(storageKey(ownerId)) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is PendingPrompt =>
      entry != null && typeof entry.chatId === 'string' && typeof entry.clientMessageId === 'string' &&
      typeof entry.text === 'string' && Array.isArray(entry.attachments) &&
      entry.attachments.every((file: Partial<AttachmentRef> | null) =>
        file != null && typeof file.artifactId === 'string' && typeof file.filename === 'string'));
  } catch {
    return [];
  }
}

export function savePendingPrompts(ownerId: string, entries: PendingPrompt[]): boolean {
  try {
    if (entries.length) sessionStorage.setItem(storageKey(ownerId), JSON.stringify(entries));
    else sessionStorage.removeItem(storageKey(ownerId));
    return true;
  } catch {
    return false;
  }
}
