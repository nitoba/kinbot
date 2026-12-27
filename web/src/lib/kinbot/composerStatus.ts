// The line above the composer's input (frame 01 · Conversation): what the bot is doing about this conversation,
// in words, with the number of messages waiting in line. Pure: the component reads the thread and the queue.
import { t } from "../i18n.ts";

export type ComposerStatusInput = {
  botName: string;
  /** The conversation has a request waiting on the user: "approval" or "question". */
  asking: "approval" | "question" | null;
  working: boolean;
  /** Messages whose turn comes by itself; one T3 holds since a stop or a failure isn't one of them. */
  queued: number;
  /** Messages kept on this device because T3 can't be reached; null while it can. */
  offlineQueued?: number | null;
  /** The bot's latest call is in T3's browser: the line says so (#119). */
  browsing?: boolean;
  /** The answer was cut, and only a task it left behind is still going: the bot isn't at work on it. */
  leftover?: boolean;
};

/** `line`: the end of the text that counts the messages in line, which a phone leaves to the list just above. */
export type ComposerStatus = { text: string; tone: "waiting" | "working" | "offline"; stop: boolean; line?: string };

export const inLine = (count: number) => t("chat.composer.inLine", { count });

/** Null when the bot is not busy with this conversation: nothing to say, no line. */
export function composerStatus({
  botName,
  asking,
  working,
  queued,
  offlineQueued = null,
  browsing = false,
  leftover = false,
}: ComposerStatusInput): ComposerStatus | null {
  if (offlineQueued !== null && offlineQueued > 0) {
    return {
      text: t("chat.composer.offline", { count: offlineQueued }),
      tone: "offline",
      stop: false,
    };
  }
  if (asking) {
    const text = t(asking === "approval" ? "chat.composer.needsApproval" : "chat.composer.needsAnswer", {
      bot: botName,
    });
    return { text, tone: "waiting", stop: true };
  }
  if (leftover && !working && queued === 0) return { text: t("cut.background"), tone: "working", stop: true };
  if (!working && queued === 0) return null;
  if (browsing && queued === 0)
    return { text: t("chat.composer.browsing", { bot: botName }), tone: "working", stop: true };
  const line = queued > 0 ? ` · ${inLine(queued)}` : "";
  return { text: t("chat.working", { bot: botName }) + line, tone: "working", stop: true, ...(line ? { line } : {}) };
}
