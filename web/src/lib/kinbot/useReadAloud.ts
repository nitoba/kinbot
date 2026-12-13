// (#75) What a chat does with voice as its replies arrive: remembers the words of the last few (so dictation in the
// composer keeps them as the bot spelled them) and, with "Read new replies aloud" on, reads each new finished reply.
// `live` is false until the chat holds its own, current copy of the conversation: what was there before is history.
// Leaving the chat stops what was reading it (read aloud, or a tap on Listen under one of its replies).
import { useEffect, useRef } from "react";
import { createReadAloud, type SpokenEntry } from "./readAloud";
import { listen } from "./listen";
import { rememberReplies } from "./replyContext";
import { useVoicePrefs } from "./voicePrefs";

export function useReadAloud({
  threadId,
  entries,
  label,
  bot = null,
  live,
}: {
  threadId: string | null;
  entries: readonly SpokenEntry[];
  label: string;
  /** (#304) Whose replies, for the bot's own voice. */
  bot?: string | null;
  live: boolean;
}) {
  const { readAloud } = useVoicePrefs();
  const controller = useRef<ReturnType<typeof createReadAloud> | null>(null);
  useEffect(() => {
    const next = createReadAloud(listen());
    controller.current = next;
    return () => {
      next.dispose();
      controller.current = null;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a chat of its own starts a reader of its own: what was there is history
  }, [threadId]);
  useEffect(() => {
    if (!threadId) return;
    rememberReplies(
      threadId,
      entries.filter((entry) => entry.kind === "bot" && entry.text).map((entry) => entry.text as string),
    );
    controller.current?.feed(entries, { enabled: readAloud, label, bot, live });
  }, [threadId, entries, readAloud, label, bot, live]);
}
