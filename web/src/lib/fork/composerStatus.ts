// fork: the line above the composer's input (frame 01 · Conversation): what the bot is doing about this conversation,
// in words, with the number of messages waiting in line. Pure: the component reads the thread and the queue.
export type ComposerStatusInput = {
  botName: string;
  /** The conversation has a request waiting on the user: "approval" or "question". */
  asking: "approval" | "question" | null;
  working: boolean;
  /** Messages queued behind the active run. */
  queued: number;
  /** Messages kept on this device because T3 can't be reached; null while it can. */
  offlineQueued?: number | null;
  /** The bot's latest call is in T3's browser: the line says so (#119). */
  browsing?: boolean;
};

export type ComposerStatus = { text: string; tone: "waiting" | "working" | "offline"; stop: boolean };

export const inLine = (count: number) => `${count} ${count === 1 ? "message" : "messages"} waiting in line`;

/** Null when the bot is not busy with this conversation: nothing to say, no line. */
export function composerStatus({
  botName,
  asking,
  working,
  queued,
  offlineQueued = null,
  browsing = false,
}: ComposerStatusInput): ComposerStatus | null {
  if (offlineQueued !== null && offlineQueued > 0) {
    return {
      text: `Offline · ${offlineQueued} ${offlineQueued === 1 ? "message" : "messages"} queued`,
      tone: "offline",
      stop: false,
    };
  }
  if (asking) {
    const what = asking === "approval" ? "your approval" : "your answer";
    return { text: `${botName} is waiting for ${what} above`, tone: "waiting", stop: true };
  }
  if (!working && queued === 0) return null;
  if (browsing && queued === 0) return { text: `${botName} is using the browser`, tone: "working", stop: true };
  return { text: `${botName} is working${queued > 0 ? ` · ${inLine(queued)}` : ""}`, tone: "working", stop: true };
}
