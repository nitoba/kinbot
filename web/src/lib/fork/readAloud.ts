// fork (#75): "Read new replies aloud". While a chat is open and the setting is on, a bot reply that finishes is read by
// the same Listen engine a tap uses. Replies already there when the chat opened are history and are never read. A run may
// write several messages: they queue (the newest three) and play one after another; a tap on Listen takes over and the
// queue is dropped. Leaving the chat stops what this started.
import type { Listen } from "./listen";

export type SpokenEntry = { kind: string; id: string; text?: string; streaming?: boolean };

export function createReadAloud(engine: Listen) {
  let seen: Set<string> | null = null;
  let queue: { id: string; text: string; label: string | null }[] = [];
  const pump = () => {
    if (engine.getSnapshot().phase !== "idle") return;
    const next = queue.shift();
    if (next) void engine.play({ ...next, auto: true });
  };
  const unwatch = engine.subscribe(() => {
    const state = engine.getSnapshot();
    // Someone tapped Listen on a reply: that is what they want to hear now, not what was waiting.
    if (state.phase !== "idle" && !state.auto) queue = [];
    pump();
  });
  return {
    /** The chat's entries as they are now. `label` is whose reply it is ("Atlas"). */
    feed(entries: readonly SpokenEntry[], { enabled, label }: { enabled: boolean; label: string | null }) {
      const bots = entries.filter((entry) => entry.kind === "bot");
      if (!seen) {
        seen = new Set(bots.filter((entry) => !entry.streaming).map((entry) => entry.id));
        return;
      }
      for (const entry of bots) {
        if (entry.streaming || seen.has(entry.id)) continue;
        seen.add(entry.id);
        if (enabled && entry.text?.trim()) queue.push({ id: entry.id, text: entry.text, label });
      }
      queue = queue.slice(-3);
      if (!enabled) queue = [];
      pump();
    },
    /** Leaving the chat: nothing waiting, and what this started stops. */
    dispose() {
      unwatch();
      queue = [];
      const state = engine.getSnapshot();
      if (state.auto && state.phase !== "idle") engine.stop();
    },
  };
}
