// fork: the Routines page's data, read from the same places the Work board and the Needs you page read: the Work
// overview's rows, T3's tasks and the gateway's observed runs. `lib/fork/routines.ts` turns them into views. Every time
// on the page is on the T3 server's clock, the one fixed-time routines run on, so a schedule, its next run and the
// editor's preview agree; the page names that zone when it reads differently from the person's own.
import { useEffect, useMemo } from "react";
import { routineOwner } from "../../lib/routineAlerts";
import { displayTimezone } from "../../lib/routines";
import { routineViews, runThreadOf, stampIn, zoneText } from "../../lib/fork/routines";
import { refreshRoutineAlerts, refreshRoutineRuns, useApp } from "../../store";
import { useWorkRows } from "../useWorkOverview";
import { useNow } from "./useNeedsYou";

export function useRoutines() {
  const tasks = useApp((s) => s.tasks);
  const loaded = useApp((s) => s.tasksLoaded);
  const bots = useApp((s) => s.bots);
  const records = useApp((s) => s.routineAlerts);
  const runs = useApp((s) => s.routineRuns);
  const stale = useApp((s) => s.routineRunsStale);
  const threads = useApp((s) => s.threads);
  const own = displayTimezone(useApp((s) => s.settings?.timezone ?? ""));
  const server = useApp((s) => s.tasksTimeZone);
  // A server that doesn't say its zone (an older T3) leaves the person's own.
  const zone = server && displayTimezone(server) === server ? server : own;
  const rows = useWorkRows();
  const now = useNow();

  // Another device may have linked a routine or changed its alerts; the gateway holds the runs it has seen.
  useEffect(() => void refreshRoutineAlerts(), []);
  // Re-asked when a task appears or ran again: the gateway answers from the runs it has seen.
  const known = tasks.map((task) => `${task.id}\u0000${task.lastRunAt ?? ""}`).join("\n");
  useEffect(() => {
    if (known) void refreshRoutineRuns(known.split("\n").map((entry) => entry.split("\u0000")[0]));
  }, [known]);

  const roster = useMemo(() => Object.values(bots), [bots]);
  const runThreads = useMemo(() => {
    const found: Record<string, string> = {};
    for (const task of tasks) {
      const owner = routineOwner(task, roster, records);
      if (owner.kind !== "bot") continue;
      const threadId = runThreadOf({
        task,
        bot: owner.bot,
        run: runs[task.id],
        stale: stale[task.id] === true,
        latestRunId: (id) => threads[id]?.latestRunId,
      });
      if (threadId) found[task.id] = threadId;
    }
    return found;
  }, [tasks, roster, records, runs, stale, threads]);

  // Named only when its clock reads differently from the person's: two names for one clock are no news.
  const zoneNote = stampIn(now, zone) === stampIn(now, own) ? null : zoneText(zone, now);

  return useMemo(
    () => ({
      ...routineViews({ tasks, bots: roster, records, rows, runThreads, now, zone }),
      now,
      zone,
      zoneNote,
      loaded,
    }),
    [tasks, roster, records, rows, runThreads, now, zone, zoneNote, loaded],
  );
}
