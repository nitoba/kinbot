// The Routines page's data, read from the same places the Work board and the Needs you page read: the Work
// overview's rows, T3's tasks and the gateway's observed runs. `lib/kinbot/routines.ts` turns them into views. Every time
// on the page is on the T3 server's clock, the one fixed-time routines run on, so a schedule, its next run and the
// editor's preview agree; the page names that zone when it reads differently from the person's own.
import { useEffect, useMemo } from "react";
import { routineOwner } from "../../lib/routineAlerts";
import { displayTimezone } from "../../lib/routines";
import { routineViews, routineZone, runThreadOf, zoneNote } from "../../lib/kinbot/routines";
import { refreshRoutineHealth, useRoutineHealth, watchRoutineHealth } from "../../lib/kinbot/routineHealthStore";
import { loadRoutineChecks, useRoutineChecks } from "../../lib/kinbot/routineChecks";
import { loadRoutineTriggers, useRoutineTriggers } from "../../lib/kinbot/routineTriggers";
import { loadRoutineAuthors, useRoutineAuthors } from "../../lib/kinbot/routineAuthors";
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
  const zone = routineZone(
    useApp((s) => s.tasksTimeZone),
    own,
  );
  const rows = useWorkRows();
  const now = useNow();
  // The routines whose time passed with nothing run, as the gateway found them (#58)
  const health = useRoutineHealth((s) => s.tasks);
  const missed = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(health).map(([id, entry]) => [
          id,
          entry.missed ? { at: entry.missed, count: entry.missedCount } : null,
        ]),
      ),
    [health],
  );

  // (#296) A run held because its check found nothing new: T3 shows the routine off for that minute, the page shows it on.
  const held = useRoutineChecks((s) => s.held);

  // Another device may have linked a routine or changed its alerts; the gateway holds the runs it has seen.
  useEffect(() => void refreshRoutineAlerts(), []);
  useEffect(() => void loadRoutineChecks(), []);
  // What Kinbot watches to start one: a conversation that goes quiet.
  const triggers = useRoutineTriggers((s) => s.views);
  const triggersRead = useRoutineTriggers((s) => s.read);
  useEffect(() => void loadRoutineTriggers(), []);
  // (custom roles) Whose each routine is: asked again when T3 turned one on or off, as Kinbot does when a person's access changes.
  const authors = useRoutineAuthors((s) => s.authors);
  const switches = tasks.map((task) => `${task.id}\u0000${task.enabled}`).join("\n");
  useEffect(() => {
    if (switches) void loadRoutineAuthors();
  }, [switches]);
  // Re-asked when a task appears or ran again: the gateway answers from the runs it has seen.
  const known = tasks.map((task) => `${task.id}\u0000${task.lastRunAt ?? ""}`).join("\n");
  useEffect(() => {
    if (!known) return;
    const ids = known.split("\n").map((entry) => entry.split("\u0000")[0]);
    void refreshRoutineRuns(ids);
    // The dots follow the same moments: a routine appeared or ran again
    watchRoutineHealth(tasks.filter((task) => !task.environmentId).map((task) => task.id));
    void refreshRoutineHealth();
  }, [known, tasks]);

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

  const note = zoneNote(zone, own, now);

  return useMemo(
    () => ({
      ...routineViews({
        tasks,
        bots: roster,
        records,
        rows,
        runThreads,
        now,
        zone,
        missed,
        held,
        authors,
        triggers,
        triggersRead,
      }),
      now,
      zone,
      zoneNote: note,
      loaded,
    }),
    [tasks, roster, records, rows, runThreads, now, zone, note, loaded, missed, held, authors, triggers, triggersRead],
  );
}
