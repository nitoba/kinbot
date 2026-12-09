// What the browser stored while the app was still called Threebot moves to the Kinbot names, once, before anything reads it.
// A value already under the new name is never overwritten; the old name is dropped either way. The thread cache (IndexedDB)
// is only a cache: the old one is deleted and the new one fills again.

/** Browser storage key → the key it had before the rename. */
export const LEGACY_KEYS: Record<string, string> = {
  "kinbot.outbox.v1": "threebot.outbox.v1", // messages written and not yet sent: the one that matters
  "kinbot.rooms.seen": "threebot.rooms.seen",
  "kinbot.share.recent": "threebot.share.recent",
  "kinbot.profile-picker-on-startup": "threebot.profile-picker-on-startup",
  "kinbot:favorite-models": "threebot:favorite-models",
};

/** The IndexedDB names the thread cache had (`threebot.view`, and `threebot.view:<base>` under a path). */
export const legacyDatabaseName = (current: string) => current.replace(/^kinbot\.view/, "threebot.view");

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function migrateLegacyStorage(store: Store | undefined = safeStorage(), databaseNames: string[] = []): void {
  if (store) {
    for (const [next, old] of Object.entries(LEGACY_KEYS)) {
      try {
        const value = store.getItem(old);
        if (value === null) continue;
        if (store.getItem(next) === null) store.setItem(next, value);
        store.removeItem(old);
      } catch {
        /* private mode, a full disk: the value stays under its old name */
      }
    }
  }
  for (const name of databaseNames) {
    try {
      globalThis.indexedDB?.deleteDatabase(name);
    } catch {
      /* nothing to delete */
    }
  }
}

function safeStorage(): Store | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}
