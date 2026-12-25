// What a person is writing over a message in line (section 54). It is kept apart from the line: the message may leave it, taken by the
// bot or out from another device, and then the words go to the composer instead of vanishing.
import { useEffect } from "react";
import { create } from "zustand";
import type { Bot } from "../types.ts";
import { toast } from "../../store";
import { chatDraft } from "../chatDrafts";
import { t } from "../i18n";

type Edit = { threadId: string; was: string; draft: string };
export const useQueueEdits = create<{ edits: Record<string, Edit> }>(() => ({ edits: {} }));
export const keepEdit = (runId: string, edit: Edit | null) =>
  useQueueEdits.setState(({ edits }) => {
    const { [runId]: _before, ...rest } = edits;
    return { edits: edit ? { ...rest, [runId]: edit } : rest };
  });

/** `line`: the ids of the runs in line now, with commas between them; null while that isn't known. */
export function useEditsOut(bot: Pick<Bot, "slug" | "mainThreadId">, threadId: string, line: string | null) {
  const edits = useQueueEdits((state) => state.edits);
  useEffect(() => {
    if (line === null) return;
    const there = new Set(line.split(","));
    for (const [runId, edit] of Object.entries(edits)) {
      if (edit.threadId !== threadId || there.has(runId)) continue;
      keepEdit(runId, null);
      const words = edit.draft.trim();
      if (!words || words === edit.was.trim()) continue;
      const composer = chatDraft(bot, threadId);
      const before = composer.getSnapshot().text.trim();
      composer.setText(before ? `${before}\n\n${words}` : words);
      toast(t("queue.draftOut"));
    }
  }, [bot, threadId, line, edits]);
}
