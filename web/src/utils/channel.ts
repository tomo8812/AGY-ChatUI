/** The dev build is served both standalone and under the authenticated paired mount. */
export const mountedBeta = import.meta.env.VITE_BETA_MOUNTED === '1';

export function channelStorageKey(key: string): string {
  return mountedBeta ? `agy-beta:${key}` : key;
}

/** Only application-owned root-relative API paths are rewritten, once. */
export function channelApiPath(url: string): string {
  return mountedBeta && url.startsWith('/api/') ? `/beta${url}` : url;
}
