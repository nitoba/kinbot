// fork: the one place the store's idea of "a routine's quiet pass" (a run that ended with "(pass)") reaches the fork's
// screens. The unread dot, the bot's status and All chats all ask this, so a quiet routine never marks a chat unread
// anywhere. It reads the same two records `botStatus` does (the runs the notifier saw, and the gateway's previews).
import { useCallback } from "react";
import { quietRoutinePass, useApp } from "../../store";
import type { QuietPass } from "./chatStatus";

export function useQuietPass(): QuietPass {
  const quietRuns = useApp((state) => state.quietRuns);
  const previews = useApp((state) => state.previews);
  return useCallback((thread) => quietRoutinePass(thread, { quietRuns, previews }), [quietRuns, previews]);
}
