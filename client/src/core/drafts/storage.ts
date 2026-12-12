/**
 * The two Web Storage areas the drafts use, behind a small interface so tests
 * can give two simulated tabs one `localStorage` and a `sessionStorage` each.
 * Every method may throw (quota, a blocked profile, private mode); callers
 * decide what a failure means, because "best effort" is not the same answer
 * for a write the user is relying on and for a read that can fall back.
 */

export interface DraftStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
  keys(): string[];
}

function wrap(area: () => Storage): DraftStorage {
  return {
    get: (key) => area().getItem(key),
    set: (key, value) => area().setItem(key, value),
    remove: (key) => area().removeItem(key),
    keys: () => {
      const storage = area();
      const keys: string[] = [];
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (key !== null) keys.push(key);
      }
      return keys;
    },
  };
}

// Reading the property itself throws a SecurityError when storage is blocked,
// so it is read at call time, inside the caller's try.
export const browserLocalStorage = (): DraftStorage => wrap(() => window.localStorage);
export const browserSessionStorage = (): DraftStorage => wrap(() => window.sessionStorage);

/** An in-memory area, for tests. */
export function memoryStorage(initial: Record<string, string> = {}): DraftStorage & {
  data: Map<string, string>;
  failWrites: Error | null;
} {
  const data = new Map(Object.entries(initial));
  const area = {
    data,
    failWrites: null as Error | null,
    get: (key: string) => data.get(key) ?? null,
    set: (key: string, value: string) => {
      if (area.failWrites) throw area.failWrites;
      data.set(key, value);
    },
    remove: (key: string) => {
      if (area.failWrites) throw area.failWrites;
      data.delete(key);
    },
    keys: () => [...data.keys()],
  };
  return area;
}

/** The reason `storageErrorReason` gives for a full quota. */
export const STORAGE_FULL = 'browser storage is full';

/** The browser refused a write because its storage for this site is full. */
export function isStorageFull(error: unknown): boolean {
  return (
    error instanceof DOMException && (error.name === 'QuotaExceededError' || error.code === 22)
  );
}

/**
 * The room writing `raw` under `key` needs beyond what is stored there now: a
 * write replaces the old value, so only the growth counts (Codex on #141).
 * At least 1, so a round of making room always frees something.
 */
export function roomNeeded(local: DraftStorage, key: string, raw: string): number {
  let stored = 0;
  try {
    const old = local.get(key);
    if (old !== null) stored = key.length + old.length;
  } catch {
    // Unreadable: count the whole value.
  }
  return Math.max(1, key.length + raw.length - stored);
}

/** A short, loggable reason for a storage failure, never the stored value. */
export function storageErrorReason(error: unknown): string {
  if (error instanceof DOMException) {
    if (isStorageFull(error)) return STORAGE_FULL;
    if (error.name === 'SecurityError') return 'browser storage is blocked';
    return error.name;
  }
  return error instanceof Error ? error.message : 'storage unavailable';
}
