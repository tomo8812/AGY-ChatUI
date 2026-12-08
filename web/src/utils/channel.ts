/** The dev shell can run standalone or be mounted behind the stable admin gate. */
export const mountedBeta = import.meta.env.VITE_BETA_MOUNTED === '1';
export const sharedBetaBackend = mountedBeta && import.meta.env.VITE_BETA_SHARED_BACKEND === '1';
export const isolatedBetaBackend = mountedBeta && !sharedBetaBackend;

/** Share tab drafts, unresolved receipts, WS identity and OAuth with the same backend. */
export function channelStorageKey(key: string): string {
  return isolatedBetaBackend ? `agy-beta:${key}` : key;
}

/** Reload guards are UI-specific even when both views use the same server build. */
export function reloadStorageKey(key: string): string {
  return sharedBetaBackend ? `agy-shared-beta-ui:${key}` : channelStorageKey(key);
}

/** Only the legacy isolated runtime has its own API, files and WebSocket endpoint. */
export function channelApiPath(url: string): string {
  return isolatedBetaBackend && url.startsWith('/api/') ? `/beta${url}` : url;
}

export function stableUiPath(chatId: string | null): string {
  return sharedBetaBackend && chatId ? `/?chatId=${encodeURIComponent(chatId)}` : '/';
}
