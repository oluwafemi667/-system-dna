export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface StoreStatus {
  /** False when browser storage is unavailable or refused a write. The store still works in memory. */
  persisted: boolean;
  /** True when stored data existed but could not be read, and was ignored. */
  corrupt: boolean;
}

export interface Store<T> {
  get(): T;
  getServerSnapshot(): T;
  set(next: T): void;
  subscribe(listener: () => void): () => void;
  status(): StoreStatus;
  /** Re-read storage, for example after another tab changed it. */
  reload(): void;
}

/** The browser's localStorage, or null where reading it throws (private windows, blocked site data). */
export function browserStorage(): StorageLike | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/**
 * A tiny external store backed by browser storage, shaped for useSyncExternalStore. Every storage
 * access is guarded: the app has to work with storage blocked, and has to say so when it does.
 */
export function createStore<T>(opts: {
  key: string;
  fallback: T;
  /** Return the typed value, or null if the stored data is not valid. */
  parse: (raw: unknown) => T | null;
  /** The JSON shape to write. Defaults to the value itself. */
  serialize?: (value: T) => unknown;
  storage?: () => StorageLike | null;
}): Store<T> {
  const storage = opts.storage ?? browserStorage;
  const listeners = new Set<() => void>();
  let value: T = opts.fallback;
  let loaded = false;
  let status: StoreStatus = { persisted: true, corrupt: false };

  const load = (): void => {
    loaded = true;
    const s = storage();
    if (!s) {
      status = { persisted: false, corrupt: false };
      return;
    }
    try {
      const raw = s.getItem(opts.key);
      if (raw === null) {
        status = { persisted: true, corrupt: false };
        return;
      }
      const parsed = opts.parse(JSON.parse(raw));
      if (parsed === null) {
        value = opts.fallback;
        status = { persisted: true, corrupt: true };
      } else {
        value = parsed;
        status = { persisted: true, corrupt: false };
      }
    } catch {
      value = opts.fallback;
      status = { persisted: true, corrupt: true };
    }
  };
  const emit = (): void => listeners.forEach((l) => l());

  return {
    get() {
      if (!loaded) load();
      return value;
    },
    getServerSnapshot: () => opts.fallback,
    set(next) {
      if (!loaded) load();
      value = next;
      const s = storage();
      try {
        if (!s) throw new Error("no storage");
        s.setItem(opts.key, JSON.stringify(opts.serialize ? opts.serialize(next) : next));
        status = { persisted: true, corrupt: false };
      } catch {
        status = { persisted: false, corrupt: status.corrupt };
      }
      emit();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    status: () => status,
    reload() {
      load();
      emit();
    },
  };
}
