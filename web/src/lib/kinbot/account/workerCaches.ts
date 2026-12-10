// What the service worker keeps that is about a person: the bots' pictures its notifications show (`bot-icons-*`), a
// share waiting to be sent (`bot-share-target`) and the session's key (`bot-page-key`). The shell's own caches are the app's code and stay. When someone signs
// out, or a session ends and the device is forgotten, these go too, so the next person at this browser sees none of it.
import { KEY_CACHE } from "../../pageKey.ts";
import { SHARE_CACHE } from "../../shareTarget.ts";

const ICONS_PREFIX = "bot-icons-";

export const isPersonalCache = (key: string) =>
  key.startsWith(ICONS_PREFIX) || key === SHARE_CACHE || key === KEY_CACHE;

export async function forgetWorkerCaches(
  storage: Pick<CacheStorage, "keys" | "delete"> | undefined = globalThis.caches,
) {
  if (!storage) return;
  try {
    for (const key of await storage.keys()) if (isPersonalCache(key)) await storage.delete(key);
  } catch {
    /* a browser without the Cache API (or in a private window) has nothing to forget */
  }
}
