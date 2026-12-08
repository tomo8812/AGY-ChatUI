import { channelStorageKey } from './channel';
import type { AttachmentRef } from '../types';

export interface ComposerDraft {
  text: string;
  attachments: AttachmentRef[];
  recoveryEventId?: string;
  projectId?: string;
  requiresManualRestore?: boolean;
}

export interface RecoveredComposerDraft extends ComposerDraft {
  chatId: string;
  token: number;
}

const storageKey = (ownerId: string) => channelStorageKey(`agy-chat:acknowledged-recovery:${ownerId}`);

function readAcknowledgements(ownerId: string): Set<string> {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(storageKey(ownerId)) ?? '[]');
    if (Array.isArray(value)) return new Set(value.filter((id): id is string => typeof id === 'string'));
  } catch {
    // Storage may be unavailable; the App's in-memory set still applies.
  }
  return new Set();
}

export function wasRecoveryAcknowledged(ownerId: string, eventId: string): boolean {
  return readAcknowledgements(ownerId).has(eventId);
}

export function persistRecoveryAcknowledgement(ownerId: string, eventId: string): void {
  try {
    const acknowledged = readAcknowledgements(ownerId);
    if (acknowledged.has(eventId)) return;
    acknowledged.add(eventId);
    sessionStorage.setItem(storageKey(ownerId), JSON.stringify([...acknowledged]));
  } catch {
    // Never make a successful native submission look failed due to browser storage.
  }
}
