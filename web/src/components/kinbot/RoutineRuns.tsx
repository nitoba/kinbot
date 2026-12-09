// The editor's History tab: what the gateway has seen of the routine's runs (`GET /api/routine-history`), newest
// first, each one a way into the conversation it ran in.
import { BellOffIcon, CalendarXIcon, CircleCheckIcon, CopyIcon, SkipForwardIcon, TriangleAlertIcon } from "../../icons";
import { useEffect, useState } from "react";
import { STATE_LABEL, STATE_NOTE } from "../../lib/kinbot/routineHealth";
import { pastText } from "../../lib/kinbot/routines";
import { routineHistory, type RoutineHistoryRow } from "../../lib/routines";
import type { ScheduledTask } from "../../lib/types";
import { spendLine } from "../../lib/kinbot/spend";
import { useSpend, useWatchSpend } from "../../lib/kinbot/spendStore";
import { ShimmerText } from "./Shimmer";

const TRIGGER: Record<RoutineHistoryRow["trigger"], string> = {
  scheduled: "On schedule",
  manual: "Run now",
  webhook: "Webhook",
  unknown: "",
};

type Loaded = Awaited<ReturnType<typeof routineHistory>>;

/** The line a run says about itself: its state, in one of the five ways (or still running), with what that means. */
function RunState({ row }: { row: RoutineHistoryRow }) {
  const state = row.state;
  if (!state) return <span className="block text-[13px] capitalize">{row.status.replaceAll("_", " ")}</span>;
  const note = STATE_NOTE[state];
  const tone =
    state === "failed"
      ? "text-danger-text"
      : state === "missed"
        ? "text-warn-text"
        : state === "ok"
          ? "text-success-text"
          : "text-muted";
  const Icon = {
    ok: CircleCheckIcon,
    quiet: BellOffIcon,
    failed: TriangleAlertIcon,
    missed: CalendarXIcon,
    duplicated: CopyIcon,
    running: CircleCheckIcon,
    skipped: SkipForwardIcon,
  }[state];
  return (
    // A run that ended with "(pass)" is quiet: nothing to report, so no notice and no unread dot.
    <span className={state === "quiet" ? "kin-quiet-run block" : "block"}>
      <span className="flex items-center gap-1.5 text-[13px]">
        <Icon size={13} aria-hidden="true" className={`shrink-0 ${tone}`} />
        {state === "running" ? <ShimmerText>{STATE_LABEL[state]}</ShimmerText> : STATE_LABEL[state]}
      </span>
      {note && <span className="block pl-[19px] text-[12px] text-muted">{note}</span>}
    </span>
  );
}

export function RoutineRuns({
  task,
  now,
  zone,
  onOpen,
}: {
  task: ScheduledTask;
  now: number;
  zone: string;
  onOpen: (threadId: string) => void;
}) {
  const [revision, refresh] = useState(0);
  useWatchSpend();
  const runSpend = useSpend((s) => s.view?.runs[task.id]);
  const spendLoaded = useSpend((s) => s.view !== null);
  // What was read, and for which version of the routine: anything older is still loading.
  const key = [task.id, task.lastRunAt, task.lastRunStatus, task.runCount, revision].join("|");
  const [read, setRead] = useState<{ key: string; result?: Loaded; error?: string }>({ key: "" });
  useEffect(() => {
    const controller = new AbortController();
    routineHistory(task.id, controller.signal)
      .then((result) => setRead({ key, result }))
      .catch((cause: unknown) => {
        if (!controller.signal.aborted)
          setRead({ key, error: cause instanceof Error ? cause.message : "Couldn't read history" });
      });
    return () => controller.abort();
  }, [key, task.id]);
  const { result, error } = read.key === key ? read : { result: undefined, error: undefined };

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center">
        <h3 className="flex-1 text-[12.5px] font-medium text-muted">
          {task.runCount ? `${task.runCount} run${task.runCount === 1 ? "" : "s"}` : "No runs yet"}
        </h3>
        <button
          type="button"
          onClick={() => refresh((n) => n + 1)}
          className="min-h-8 px-1 text-[12.5px] text-muted hover:text-fg"
        >
          Refresh
        </button>
      </div>
      {error ? (
        <p role="status" className="text-[13px] text-muted">
          {error}
        </p>
      ) : !result ? (
        <p role="status" className="text-[13px] text-muted">
          Loading…
        </p>
      ) : (
        <>
          {!result.observing && (
            <p role="status" className="text-[12.5px] text-muted">
              History is unavailable. Try again.
            </p>
          )}
          {!result.rows.length && <p className="text-[13px] text-muted">No history yet.</p>}
          <ul className="flex flex-col">
            {result.rows.map((row) => (
              <li
                key={row.id}
                data-run={row.id}
                data-state={row.state ?? undefined}
                className="flex items-center gap-3 border-b border-line py-2.5 last:border-0"
              >
                <span className="min-w-0 flex-1">
                  <RunState row={row} />
                  <span className="block text-[12px] text-muted">
                    {pastText(row.at, now, zone)}
                    {TRIGGER[row.trigger] ? ` · ${TRIGGER[row.trigger]}` : ""}
                  </span>
                  {/* Tokens and estimated cost of this run; a run T3 has not reported usage for yet says so. */}
                  {row.source === "execution" && spendLoaded && (
                    <span data-run-cost={row.runId ?? undefined} className="tabular block text-[12px] text-muted">
                      {row.runId && runSpend?.[row.runId] ? spendLine(runSpend[row.runId]!) : "No usage reported yet"}
                    </span>
                  )}
                </span>
                {row.threadId && row.runId && (
                  <button
                    type="button"
                    onClick={() => onOpen(row.threadId as string)}
                    className="min-h-8 shrink-0 text-[12.5px] text-fg underline-offset-2 hover:underline"
                  >
                    Open the run
                  </button>
                )}
              </li>
            ))}
          </ul>
          {result.incomplete && <p className="text-[12px] text-muted">Some history may be missing.</p>}
        </>
      )}
    </div>
  );
}
