// The editor's History tab ("30 · Routines"): what the gateway has seen of the routine's runs
// (`GET /api/routine-history`), newest first, as a timeline: each run's result, its time and what it cost, and a way into the
// conversation it ran in. The title of a run is how it ended: T3 doesn't keep a one-line summary of what it said.
import {
  BanIcon,
  BellOffIcon,
  CalendarXIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleHelpIcon,
  ClockIcon,
  CopyIcon,
  EllipsisIcon,
  HandIcon,
  PlayIcon,
  SkipForwardIcon,
  XIcon,
  type IconComponent,
} from "../../icons";
import { useEffect, useState } from "react";
import { t } from "../../lib/i18n";
import { labels } from "../../lib/kinbot/labels";
import { STATE_LABEL, STATE_NOTE, type DotState } from "../../lib/kinbot/routineHealth";
import { pastText } from "../../lib/kinbot/routines";
import { routineHistory, type RoutineHistoryRow } from "../../lib/routines";
import type { ScheduledTask } from "../../lib/types";
import { spendLine } from "../../lib/kinbot/spend";
import { useSpend, useWatchSpend } from "../../lib/kinbot/spendStore";
import { BoneList } from "./finish";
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

/** How a run reads: what the gateway says it was, else where its own record says it stands. Only a run that ended well has the check. */
type RunKind = DotState | "waiting" | "queued" | "starting" | "cancelled" | "dispatched" | "unknown";

const OF_STATUS: Partial<Record<string, RunKind>> = {
  waiting: "waiting",
  queued: "queued",
  preparing: "starting",
  starting: "starting",
  cancelled: "cancelled",
  dispatched: "dispatched",
  dispatching: "dispatched",
};

/** A run that goes on is one state to the gateway ("running"); its record says whether it waits for the person or in line. */
export const runKind = (row: Pick<RoutineHistoryRow, "state" | "status">): RunKind =>
  row.state && row.state !== "running" ? row.state : (OF_STATUS[row.status] ?? row.state ?? "unknown");

const ICON: Record<RunKind, IconComponent> = {
  ok: CheckIcon,
  quiet: BellOffIcon,
  failed: XIcon,
  missed: CalendarXIcon,
  duplicated: CopyIcon,
  running: EllipsisIcon,
  skipped: SkipForwardIcon,
  waiting: HandIcon,
  queued: ClockIcon,
  starting: EllipsisIcon,
  cancelled: BanIcon,
  dispatched: PlayIcon,
  unknown: CircleHelpIcon,
};

const KIND_WORDS = labels(
  ["waiting", "queued", "starting", "cancelled", "dispatched", "unknown"] as const,
  (kind) => `routines.history.${kind}`,
);
const wordsOf = (kind: RunKind) =>
  kind in KIND_WORDS ? KIND_WORDS[kind as keyof typeof KIND_WORDS] : STATE_LABEL[kind as DotState];

/** The line a run says about itself: how it stands, with what that means. */
function RunState({ kind }: { kind: RunKind }) {
  const note = STATE_NOTE[kind as DotState];
  return (
    // A run that ended with "(pass)" is quiet: nothing to report, so no notice and no unread dot.
    <span className={kind === "quiet" ? "kin-quiet-run block" : "block"}>
      <span className="block text-[14px] font-medium">
        {kind === "running" || kind === "starting" ? <ShimmerText>{wordsOf(kind)}</ShimmerText> : wordsOf(kind)}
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
          <h3 className="text-[13.5px] font-medium">{task.runCount ? ran : t("routines.history.none")}</h3>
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
        <div role="status" aria-label={t("routines.history.loading")} className="shimmer-container">
          <BoneList rows={4} />
        </div>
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
              const kind = runKind(row);
              const Icon = ICON[kind];
              return (
                <li key={row.id} data-run={row.id} data-state={kind} className="run-row">
                  <span aria-hidden="true" className="run-row-icon">
                    <Icon size={14} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <RunState kind={kind} />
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
