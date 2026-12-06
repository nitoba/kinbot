// fork: the numbers beside the sidebar's navigation, from the stores the pages themselves read: the chats the All chats
// page lists (open ones), the routines the Routines page lists (the ones a bot owns), the work the board shows running.
// The hooks hold nothing and fetch nothing: a page that has not loaded says nothing instead of "0".
import { useMemo } from "react";
import { routineOwner } from "../../lib/routineAlerts";
import { allChatRows } from "../../lib/fork/allChats";
import { columnOf } from "../../lib/fork/workBoard";
import { useApp } from "../../store";
import { useWorkRows } from "../useWorkOverview";
import { useNow } from "./useNeedsYou";

/** Open chats of every visible bot: its main conversation and its chats, archived ones apart. */
export function useChatCount() {
  const bots = useApp((state) => state.bots);
  const threads = useApp((state) => state.threads);
  return useMemo(() => {
    const visible = Object.values(bots).filter((bot) => !bot.hidden && bot.projectId);
    return allChatRows(visible, threads).filter((row) => !row.archived).length;
  }, [bots, threads]);
}

/** Routines a bot owns: what the Routines page lists. */
export function useRoutineCount() {
  const tasks = useApp((state) => state.tasks);
  const bots = useApp((state) => state.bots);
  const records = useApp((state) => state.routineAlerts);
  return useMemo(() => {
    const roster = Object.values(bots);
    return tasks.filter((task) => routineOwner(task, roster, records).kind === "bot").length;
  }, [tasks, bots, records]);
}

/** Work running now: the Work board's Working column, by the board's own rule (a bot chat is the user's conversation,
 * not work, and is on its bot's row instead). */
export function useWorkingCount() {
  const now = useNow();
  return useWorkRows().filter((row) => columnOf(row, now) === "working").length;
}
