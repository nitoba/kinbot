// (#75) "Read new replies aloud". While a chat is open and the setting is on, a bot reply that finishes is read by
// the same Listen engine a tap uses. Replies already there when the chat opened are history and are never read. A run may
// write several messages: they queue (the newest three) and play one after another, a reply with nothing to say aloud
// (an image, a file) is skipped, and a reply that fails (no voice, the voice never started) doesn't stop the ones behind
// it. A tap on Listen takes over and the queue is dropped. Leaving the chat stops what this started and what a tap on one
// of this chat's replies started.
import { speakableText } from "../voiceChat";
import type { Listen } from "./listen";

export type SpokenEntry = { kind: string; id: string; text?: string; streaming?: boolean };

export function createReadAloud(engine: Listen) {
  let seen: Set<string> | null = null;
  /** Every entry of this chat, so Listen on one of them is this chat's to stop when it is left. */
  const mine = new Set<string>();
  let queue: { id: string; text: string; label: string | null; bot: string | null }[] = [];
  const pump = () => {
    // A failed reply is over: the next one goes on (it replaces the failed pill, which has told its story).
    const { phase } = engine.getSnapshot();
    if (phase !== "idle" && phase !== "failed") return;
    const next = queue.shift();
    if (next) void engine.play({ ...next, auto: true });
  };
  const unwatch = engine.subscribe(() => {
    const state = engine.getSnapshot();
    // Someone tapped Listen on a reply: that is what they want to hear now, not what was waiting.
    if ((state.phase === "loading" || state.phase === "playing") && !state.auto) queue = [];
    pump();
  });
  return {
    /**
     * The chat's entries as they are now. `label` is whose reply it is ("Atlas"). `live` is false while the chat holds a
     * saved copy: the entries are noted as this chat's, and nothing is decided about what is new.
     */
    feed(
      entries: readonly SpokenEntry[],
      {
        enabled,
        label,
        bot = null,
        live = true,
      }: { enabled: boolean; label: string | null; bot?: string | null; live?: boolean },
    ) {
      for (const entry of entries) mine.add(entry.id);
      if (!live) return;
      const bots = entries.filter((entry) => entry.kind === "bot");
      if (!seen) {
        seen = new Set(bots.filter((entry) => !entry.streaming).map((entry) => entry.id));
        return;
      }
      for (const entry of bots) {
        if (entry.streaming || seen.has(entry.id)) continue;
        seen.add(entry.id);
        if (enabled && entry.text && speakableText(entry.text).trim())
          queue.push({ id: entry.id, text: entry.text, label, bot });
      }
      queue = queue.slice(-3);
      if (!enabled) queue = [];
      pump();
    },
    /** Leaving the chat: nothing waiting, and what this chat started stops. */
    dispose() {
      unwatch();
      queue = [];
      const state = engine.getSnapshot();
      if (state.phase !== "idle" && (state.auto || (state.id !== null && mine.has(state.id)))) engine.stop();
    },
  };
}
