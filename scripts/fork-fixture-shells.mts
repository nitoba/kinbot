// fork: thread shells as the real T3 sends them, so the fixture can't hide what the app must read elsewhere.
// - `latestVisibleMessage` is null on every shell: a chat's last words live only in its transcript, which the gateway's
//   `/api/thread-previews` reads. A seeded last message moves into the transcript.
// - A chat with no message has no message times either.
// - `updatedAt` moves on its own (metadata writes, the gateway's restart touches): in the scenarios that list chats it
//   reads as the fixture's start, never as the time of the last message.
import type { FixtureItem, FixtureThread } from "./fixture-scenarios.mts";

const MESSAGE = /^(user|assistant)_message$/;

export function mirrorRealShells({
  threads,
  items,
  touchedAt,
}: {
  threads: FixtureThread[];
  items: Map<string, FixtureItem[]>;
  /** When T3 last touched every bot's thread, whatever the messages say; undefined keeps the seeded `updatedAt`. */
  touchedAt?: string;
}) {
  for (const thread of threads) {
    const transcript = items.get(thread.id) ?? [];
    const last = thread.latestVisibleMessage;
    if (
      last &&
      !transcript.some((item) => item.id === last.id || item.messageId === last.id || item.text === last.text)
    ) {
      const ordinal = Math.max(0, ...transcript.map((item) => item.ordinal)) + 1;
      transcript.push({
        id: last.id,
        threadId: thread.id,
        ordinal,
        type: last.role === "user" ? "user_message" : "assistant_message",
        status: "completed",
        runId: null,
        title: null,
        parentItemId: null,
        startedAt: last.updatedAt,
        completedAt: last.updatedAt,
        updatedAt: last.updatedAt,
        text: last.text,
      });
      items.set(thread.id, transcript);
    }
    thread.latestVisibleMessage = null;
    if (thread.tags?.includes("kinbot:chat") && !transcript.some((item) => MESSAGE.test(item.type))) {
      thread.latestUserMessageAt = null;
      thread.latestRunCompletedAt = null;
    }
    if (touchedAt) thread.updatedAt = touchedAt;
  }
}
