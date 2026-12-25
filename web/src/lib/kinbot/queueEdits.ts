// What a person is writing over a message in line (section 54). It is kept apart from the line: the message may leave it, taken by the
// bot or out from another device, and then the words go to the composer instead of vanishing.
import { useEffect } from "react";
import { create } from "zustand";
import type { Bot } from "../types.ts";
import { toast } from "../../store";
import { chatDraft } from "../chatDrafts";
import { t } from "../i18n";
import { tookText } from "./queueT3";

type Edit = { threadId: string; messageId: string; was: string; draft: string };
export const useQueueEdits = create<{ edits: Record<string, Edit> }>(() => ({ edits: {} }));
export const keepEdit = (runId: string, edit: Edit | null) =>
  useQueueEdits.setState(({ edits }) => {
    const { [runId]: _before, ...rest } = edits;
    return { edits: edit ? { ...rest, [runId]: edit } : rest };
  });

/** What a message that left the line says now, as T3 has it; null when T3 can't tell. */
export type Took = (threadId: string, runId: string, messageId: string) => Promise<string | null>;
/** Edits whose message left, while T3 is asked what it took along. */
const asking = new Set<string>();

/**
 * The message is no longer in line. A "Save" whose answer was lost, or is still to come, may have gone with it: only the text the
 * message has now tells. The same words are never put in the composer as if they hadn't gone, and with no answer nothing is claimed.
 */
async function settle(bot: Pick<Bot, "slug" | "mainThreadId">, runId: string, took: Took) {
  if (asking.has(runId)) return;
  asking.add(runId);
  const { threadId, messageId, was } = useQueueEdits.getState().edits[runId]!;
  const text = await took(threadId, runId, messageId).catch(() => null);
  asking.delete(runId);
  const words = useQueueEdits.getState().edits[runId]?.draft.trim(); // none: its "Save" was answered meanwhile
  keepEdit(runId, null);
  if (!words || words === was.trim() || words === text?.trim()) return; // nothing was changed, or it went
  const composer = chatDraft(bot, threadId);
  const before = composer.getSnapshot().text.trim();
  composer.setText(before ? `${before}\n\n${words}` : words);
  toast(t(text === null ? "queue.draftUnsure" : "queue.draftOut"));
}

/** `line`: the ids of the runs in line now, with commas between them; null while that isn't known. */
export function useEditsOut(
  bot: Pick<Bot, "slug" | "mainThreadId">,
  threadId: string,
  line: string | null,
  took: Took = tookText,
) {
  const edits = useQueueEdits((state) => state.edits);
  useEffect(() => {
    if (line === null) return;
    const there = new Set(line.split(","));
    for (const [runId, edit] of Object.entries(edits))
      if (edit.threadId === threadId && !there.has(runId)) void settle(bot, runId, took);
  }, [bot, threadId, line, edits, took]);
}
