/** Sidebar pinning is local to this browser and never changes chat/project server ordering. */
export type SidebarPinKind = 'chat' | 'project';
type OwnerId = string | null | undefined;

const empty: readonly string[] = Object.freeze([]);
const snapshots = new Map<string, readonly string[]>();
const listeners = new Map<string, Set<() => void>>();

function scope(ownerId: OwnerId, kind: SidebarPinKind): string | null {
  return ownerId && (kind === 'chat' || kind === 'project')
    ? `agy-chat:sidebar-pin:v1:${JSON.stringify(ownerId)}:${kind}:`
    : null;
}

function localStore(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function getPinned(ownerId: OwnerId, kind: SidebarPinKind, id: string): boolean {
  const prefix = scope(ownerId, kind);
  if (!prefix || !id) return false;
  try {
    return localStore()?.getItem(prefix + id) === '1';
  } catch {
    return false;
  }
}

/** Returns the stored state. If storage is not available, it does not pretend to persist. */
export function setPinned(ownerId: OwnerId, kind: SidebarPinKind, id: string, pinned: boolean): boolean {
  const prefix = scope(ownerId, kind);
  const storage = localStore();
  if (!prefix || !id || !storage) return false;
  const key = prefix + id;
  try {
    const existing = storage.getItem(key) === '1';
    if (existing === pinned) return existing;
    if (pinned) storage.setItem(key, '1');
    else storage.removeItem(key);
  } catch {
    return getPinned(ownerId, kind, id);
  }
  // The storage event is delivered on other tabs, but not on the writer tab.
  for (const listen of [...listeners.get(prefix) ?? []]) listen();
  return pinned;
}

export function togglePinned(ownerId: OwnerId, kind: SidebarPinKind, id: string): boolean {
  return setPinned(ownerId, kind, id, !getPinned(ownerId, kind, id));
}

/** Stable snapshot for useSyncExternalStore. List order is supplied by the caller, not storage. */
export function getPinnedIds(ownerId: OwnerId, kind: SidebarPinKind): readonly string[] {
  const prefix = scope(ownerId, kind);
  const storage = localStore();
  if (!prefix || !storage) return empty;
  const ids: string[] = [];
  try {
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key?.startsWith(prefix) && key.length > prefix.length && storage.getItem(key) === '1') {
        ids.push(key.slice(prefix.length));
      }
    }
  } catch {
    return empty;
  }
  if (!ids.length) {
    snapshots.delete(prefix);
    return empty;
  }
  ids.sort();
  const previous = snapshots.get(prefix);
  if (previous?.length === ids.length && previous.every((id, i) => id === ids[i])) return previous;
  const snapshot = Object.freeze(ids);
  snapshots.set(prefix, snapshot);
  return snapshot;
}

export function subscribePinned(ownerId: OwnerId, kind: SidebarPinKind, listen: () => void): () => void {
  const prefix = scope(ownerId, kind);
  if (!prefix || typeof window === 'undefined') return () => {};
  const set = listeners.get(prefix) ?? new Set<() => void>();
  const callback = () => listen();
  set.add(callback);
  listeners.set(prefix, set);
  const handleStorage = (event: StorageEvent) => {
    const storage = localStore();
    if (storage && event.storageArea === storage && (event.key === null || event.key.startsWith(prefix))) callback();
  };
  const win = window;
  win.addEventListener('storage', handleStorage);
  return () => {
    set.delete(callback);
    if (!set.size && listeners.get(prefix) === set) listeners.delete(prefix);
    win.removeEventListener('storage', handleStorage);
  };
}

export function prioritizePinned<T extends { id: string }>(items: readonly T[], ids: Iterable<string>): T[] {
  const pinnedIds = new Set(ids);
  const pinned: T[] = [];
  const other: T[] = [];
  for (const item of items) (pinnedIds.has(item.id) ? pinned : other).push(item);
  return [...pinned, ...other];
}

export function sortPinned<T extends { id: string }>(
  items: readonly T[], ownerId: OwnerId, kind: SidebarPinKind,
): T[] {
  return prioritizePinned(items, getPinnedIds(ownerId, kind));
}
