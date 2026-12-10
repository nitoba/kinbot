// A record whose values are looked up when they are read, not when the file loads: a locale chosen after the page
// started (Settings → Language) is spoken by the next read, which a constant built at import time would not.
import { t } from "../i18n.ts";
import type { MessageKey } from "../../../../shared/i18n/index.mts";

export function labels<K extends string>(keys: readonly K[], keyOf: (key: K) => MessageKey): Record<K, string> {
  const out = {} as Record<K, string>;
  for (const key of keys) Object.defineProperty(out, key, { enumerable: true, get: () => t(keyOf(key)) });
  return out;
}
