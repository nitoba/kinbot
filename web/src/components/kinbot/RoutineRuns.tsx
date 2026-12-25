// The editor's History tab ("30 · Routines"): what the gateway has seen of the routine's runs
// (`GET /api/routine-history`), newest first, as a timeline: each run's result, its time and what it cost, and a way into the
// conversation it ran in. The title of a run is how it ended: T3 doesn't keep a one-line summary of what it said.
import { RoutineReserve } from "./ReserveCard"; // (#423)
import {
  BanIcon,
  BellOffIcon,
  CalendarXIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleHelpIcon,
  ClockIcon,
  CoinsIcon,
  CopyIcon,
  EllipsisIcon,
  HandIcon,
  MoonIcon,
  PlayIcon,
  PowerIcon,
  SkipForwardIcon,
  TriangleAlertIcon,
  WifiOffIcon,
  XIcon,
  type IconComponent,
} from "../../icons";
import { useEffect, useState } from "react";
import { t } from "../../lib/i18n";
import { runDay, runWords, causeText, type RunKind } from "../../lib/kinbot/runLines";
import type { AwakeWhy } from "../../../../shared/routine-run-state.mts";
import { routineHistory, type RoutineHistoryRow } from "../../lib/routines";
import type { ScheduledTask } from "../../lib/types";
import { spendLine } from "../../lib/kinbot/spend";
import { useSpend, useWatchSpend } from "../../lib/kinbot/spendStore";
import { BoneList } from "./finish";
import { RoutineHealth } from "./RoutineHealth";
import { RetryRoutine } from "./RetryRoutine";
import { PersonMarkdown } from "./people/PersonMarkdown";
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

export { runKind } from "../../lib/kinbot/runLines";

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
  "nothing-new": CoinsIcon,
  "check-failed": TriangleAlertIcon,
  late: ClockIcon,
};
/** (#299) A missed run's icon says what the computer was doing: off, asleep, no network. */
const WHY_ICON: Partial<Record<AwakeWhy["kind"], IconComponent>> = {
  off: PowerIcon,
  asleep: MoonIcon,
  offline: WifiOffIcon,
};

/** The line a run says about itself: "Mon 7:30 AM · Ran", then what that means. */
function RunState({ kind, day, title, note }: { kind: RunKind; day: string; title: string; note: string | null }) {
  return (
    // A run that ended with "(pass)" is quiet: nothing to report, so no notice and no unread dot.
    <span className={kind === "quiet" ? "kin-quiet-run block" : "block"}>
      <span className="block text-[14px] font-medium">
        <span className="tabular">{day}</span>
        {" · "}
        {kind === "running" || kind === "starting" ? <ShimmerText>{title}</ShimmerText> : title}
      </span>
      {note && <span className="block text-[12.5px] text-muted">{note}</span>}
    </span>
  );
}

/** (custom roles) What a run answered, for somebody with no conversation to open: folded, so the list stays a list. */
function RunAnswer({ text }: { text: string | undefined }) {
  if (!text) return <span className="block text-[12.5px] text-muted">{t("roleRoutines.noAnswer")}</span>;
  return (
    <details className="kin-disclosure run-answer">
      <summary>{t("roleRoutines.answer")}</summary>
      <div className="run-answer-body">
        <PersonMarkdown>{text}</PersonMarkdown>
      </div>
    </details>
  );
}

/** The newest missed row with no run after it, or null. */
export function openMissedId(rows: readonly RoutineHistoryRow[]): string | null {
  const newest = rows.find((row) => row.source === "execution" || row.status === "missed");
  return newest?.status === "missed" ? newest.id : null;
}

export function RoutineRuns({
  task,
  ran,
  now,
  zone,
  botName,
  onOpen,
}: {
  task: ScheduledTask;
  /** Whose routine it is, for "Run now"'s words. */
  botName: string;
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
  // The newest missed run, when no run came after it: the one "Run now" answers.
  const newest = task.threadId ?? result?.rows.find((row) => row.threadId && row.runId)?.threadId;
  const openId = result ? openMissedId(result.rows) : null;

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
      <RoutineReserve task={task} onOpen={newest ? () => onOpen(newest) : undefined} />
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
              const words = runWords(row, zone);
              const kind = words.kind;
              const why =
                kind === "missed" ? row.meta?.why?.kind : kind === "late" ? row.meta?.late?.why.kind : undefined;
              const Icon = (why && WHY_ICON[why]) || ICON[kind];
              return (
                <li key={row.id} data-run={row.id} data-state={kind} data-why={why} className="run-row">
                  <span aria-hidden="true" className="run-row-icon">
                    <Icon size={14} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <RunState kind={kind} day={runDay(row.at, now, zone)} title={words.title} note={words.note} />
                    {trigger(row.trigger) && row.trigger !== "scheduled" && (
                      <span className="block text-[12.5px] text-muted">
                        {row.meta?.cause ? causeText(row.meta.cause) : trigger(row.trigger)}
                      </span>
                    )}
                    {/* Tokens and estimated cost of this run; a run T3 has not reported usage for yet says so. */}
                    {row.source === "execution" && spendLoaded && (
                      <span data-run-cost={row.runId ?? undefined} className="tabular block text-[12px] text-muted">
                        {row.runId && runSpend?.[row.runId]
                          ? spendLine(runSpend[row.runId]!)
                          : t("routines.history.noUsage")}
                      </span>
                    )}
                    {result.answers &&
                      row.runId &&
                      (result.answers[row.runId] || kind === "ok" || kind === "failed") && (
                        <RunAnswer text={result.answers[row.runId]} />
                      )}
                  </span>
                  {/* (#299) The missed run nobody has answered yet: run it now, as Needs you offers. */}
                  {row.id === openId && !result.answers && (
                    <RetryRoutine missed taskId={task.id} botName={botName} className="run-row-now" />
                  )}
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
