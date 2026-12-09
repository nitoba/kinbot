// The editor's History tab ("30 · Routines"): what the gateway has seen of the routine's runs
// (`GET /api/routine-history`), newest first, as a timeline: each run's result, its time and what it cost, and a way into the
// conversation it ran in. The title of a run is how it ended: T3 doesn't keep a one-line summary of what it said.
import { BellOffIcon, CalendarXIcon, CheckIcon, ChevronRightIcon, CopyIcon, SkipForwardIcon, XIcon } from "../../icons";
import { useEffect, useState } from "react";
import { t } from "../../lib/i18n";
import { STATE_LABEL, STATE_NOTE } from "../../lib/kinbot/routineHealth";
import { pastText } from "../../lib/kinbot/routines";
import { routineHistory, type RoutineHistoryRow } from "../../lib/routines";
import type { ScheduledTask } from "../../lib/types";
import { spendLine } from "../../lib/kinbot/spend";
import { useSpend, useWatchSpend } from "../../lib/kinbot/spendStore";
import { RoutineHealth } from "./RoutineHealth";
import { ShimmerText } from "./Shimmer";

const trigger = (kind: RoutineHistoryRow["trigger"]) =>
  kind === "scheduled"
    ? t("routines.trigger.scheduled")
    : kind === "manual"
      ? t("routines.trigger.manual")
      : kind === "webhook"
        ? t("routines.trigger.webhook")
        : "";

type Loaded = Awaited<ReturnType<typeof routineHistory>>;

const ICON = {
  ok: CheckIcon,
  quiet: BellOffIcon,
  failed: XIcon,
  missed: CalendarXIcon,
  duplicated: CopyIcon,
  running: CheckIcon,
  skipped: SkipForwardIcon,
} as const;

/** The line a run says about itself: its state, in one of the five ways (or still running), with what that means. */
function RunState({ row }: { row: RoutineHistoryRow }) {
  const state = row.state;
  if (!state) return <span className="block text-[13.5px] capitalize">{row.status.replaceAll("_", " ")}</span>;
  const note = STATE_NOTE[state];
  return (
    // A run that ended with "(pass)" is quiet: nothing to report, so no notice and no unread dot.
    <span className={state === "quiet" ? "kin-quiet-run block" : "block"}>
      <span className="block text-[14px] font-medium">
        {state === "running" ? <ShimmerText>{STATE_LABEL[state]}</ShimmerText> : STATE_LABEL[state]}
      </span>
      {note && <span className="block text-[12.5px] text-muted">{note}</span>}
    </span>
  );
}

export function RoutineRuns({
  task,
  ran,
  now,
  zone,
  onOpen,
}: {
  task: ScheduledTask;
  /** "Ran 42 times · last today 7:30 AM". */
  ran: string;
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
          setRead({ key, error: cause instanceof Error ? cause.message : t("routines.history.error") });
      });
    return () => controller.abort();
  }, [key, task.id]);
  const { result, error } = read.key === key ? read : { result: undefined, error: undefined };

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="text-[13.5px] font-medium">
            {task.runCount ? t("routines.history.count", { count: task.runCount }) : t("routines.history.none")}
          </h3>
          <p className="text-[12px] text-muted">{ran}</p>
        </div>
        <RoutineHealth taskId={task.id} title={task.title} now={now} zone={zone} className="shrink-0" />
        <button
          type="button"
          onClick={() => refresh((n) => n + 1)}
          className="min-h-8 px-1 text-[12.5px] text-muted hover:text-fg"
        >
          {t("routines.history.refresh")}
        </button>
      </div>
      {error ? (
        <p role="status" className="text-[13px] text-muted">
          {error}
        </p>
      ) : !result ? (
        <p role="status" className="text-[13px] text-muted">
          {t("routines.history.loading")}
        </p>
      ) : (
        <>
          {!result.observing && (
            <p role="status" className="text-[12.5px] text-muted">
              {t("routines.history.unavailable")}
            </p>
          )}
          {!result.rows.length && <p className="text-[13px] text-muted">{t("routines.history.empty")}</p>}
          <ol className="run-timeline">
            {result.rows.map((row) => {
              const Icon = row.state ? ICON[row.state] : CheckIcon;
              return (
                <li key={row.id} data-run={row.id} data-state={row.state ?? undefined} className="run-row">
                  <span aria-hidden="true" className="run-row-icon">
                    <Icon size={14} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <RunState row={row} />
                    <span className="block text-[12.5px] text-muted">
                      {pastText(row.at, now, zone)}
                      {trigger(row.trigger) ? ` · ${trigger(row.trigger)}` : ""}
                    </span>
                    {/* Tokens and estimated cost of this run; a run T3 has not reported usage for yet says so. */}
                    {row.source === "execution" && spendLoaded && (
                      <span data-run-cost={row.runId ?? undefined} className="tabular block text-[12px] text-muted">
                        {row.runId && runSpend?.[row.runId]
                          ? spendLine(runSpend[row.runId]!)
                          : t("routines.history.noUsage")}
                      </span>
                    )}
                  </span>
                  {row.threadId && row.runId && (
                    <button type="button" onClick={() => onOpen(row.threadId as string)} className="run-row-open">
                      <span className="sr-only">{t("routines.openRun")}</span>
                      <ChevronRightIcon size={16} aria-hidden="true" />
                    </button>
                  )}
                </li>
              );
            })}
          </ol>
          {result.incomplete && <p className="text-[12px] text-muted">{t("routines.history.incomplete")}</p>}
        </>
      )}
    </div>
  );
}
