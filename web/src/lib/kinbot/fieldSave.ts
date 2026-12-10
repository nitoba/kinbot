// What a Settings field shows while it saves ("Settings · shared states" in docs/design): Saving…, then ✓ Saved, or
// "Couldn't save" with Try again. The state is per field, so feedback sits next to the control that changed and never in
// a page-wide bar. The writes themselves go through the store's settings queue, which keeps them in the order they were made.

import { t } from "../i18n.ts";

export type FieldState = { kind: "idle" } | { kind: "saving" } | { kind: "saved" } | { kind: "error"; message: string };

export const IDLE: FieldState = { kind: "idle" };

/** How long ✓ Saved stays beside the control. */
export const SAVED_MS = 2_500;

export function failureText(error: unknown): string {
  const text = error instanceof Error ? error.message.trim() : "";
  return text || t("field.noAnswer");
}

/**
 * Runs a field's writes one after the other of their starts: the state follows the newest write, so an older one that
 * finishes late never turns a newer "Saving…" into "Saved". `retry` repeats the newest write with the value it had.
 */
export function fieldSaver(onState: (state: FieldState) => void, savedMs = SAVED_MS) {
  let newest = 0;
  let last: (() => Promise<unknown>) | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = async (write: () => Promise<unknown>): Promise<boolean> => {
    const mine = ++newest;
    last = write;
    clearTimeout(timer);
    onState({ kind: "saving" });
    try {
      await write();
    } catch (error) {
      if (mine === newest) onState({ kind: "error", message: failureText(error) });
      return false;
    }
    if (mine === newest) {
      onState({ kind: "saved" });
      timer = setTimeout(() => mine === newest && onState(IDLE), savedMs);
    }
    return true;
  };
  return {
    run,
    retry: () => (last ? run(last) : Promise.resolve(false)),
    dispose: () => clearTimeout(timer),
  };
}
