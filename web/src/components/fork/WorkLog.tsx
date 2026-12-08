// fork: what a bot's message shows about its work (frames 01 and 02): the message's header (the bot's face and name in
// its colour, the time, "worked for 1 min 3 s" or the live "working for 38 s") and the work log as a step timeline
// before the answer. Chat.tsx wraps its transcript in WorkLogProvider once, with the items and runs it already holds, so
// no message subscribes to the thread on its own. The data is lib/fork/workLog.ts's; this draws it.
import { clsx } from "clsx";
import { ChevronRight, CircleCheck, FilePen, GitBranch, Globe, Search, Terminal, Wrench, X } from "lucide-react";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { botTextColor } from "../../lib/character";
import { usePhone } from "../../lib/fork/usePhone";
import { usePresence } from "../../lib/fork/presence";
import {
  elapsed,
  headsByRun,
  runElapsed,
  runIsActive,
  runIsWorking,
  stepPlaces,
  stepsByRun,
  stepsSummary,
  workedLine,
  type RunHead as RunFirst,
  type StepKind,
  type WorkStep,
} from "../../lib/fork/workLog";
import type { Bot, Run, TurnItem } from "../../lib/types";
import { ActivityAvatar } from "../ActivityAvatar";
import { Avatar } from "../Avatar";
import { MessageTime } from "../Cards";
import { EnterApproves } from "./approvalKeys";
import { ShimmerText } from "./Shimmer";

type WorkLog = {
  steps: Map<string, WorkStep[]>;
  heads: Map<string, RunFirst>;
  /** The steps that follow an entry on screen, by the entry's id. */
  places: Map<string, WorkStep[]>;
  runs: Record<string, Run>;
};
const WorkLogContext = createContext<WorkLog | null>(null);

/** The items and runs of the conversation on screen, grouped once for every message that wants them. */
export function WorkLogProvider({
  items,
  runs,
  entryIds = [],
  children,
}: {
  items: readonly TurnItem[];
  runs: readonly Run[];
  /** The entries on screen, in order: a step goes after the one recorded before it. */
  entryIds?: readonly string[];
  children: ReactNode;
}) {
  const steps = useMemo(() => stepsByRun(items), [items]);
  const heads = useMemo(() => headsByRun(items), [items]);
  const ordinals = useMemo(() => new Map(items.map((item) => [item.id, item.ordinal])), [items]);
  // Keyed by the ids, not the array: Chat builds a new one on every render.
  const entryKey = entryIds.join("\n");
  const places = useMemo(
    () =>
      stepPlaces(
        (entryKey ? entryKey.split("\n") : []).map((id) => ({ id, ordinal: ordinals.get(id) })),
        steps,
        heads,
      ),
    [entryKey, ordinals, steps, heads],
  );
  const byId = useMemo(() => Object.fromEntries(runs.map((run) => [run.id, run])), [runs]);
  const value = useMemo(() => ({ steps, heads, places, runs: byId }), [steps, heads, places, byId]);
  return (
    <WorkLogContext value={value}>
      <EnterApproves value>{children}</EnterApproves>
    </WorkLogContext>
  );
}

/** The clock a live counter reads: it ticks every second while `on`, and never otherwise. */
export function useNow(on: boolean, every = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    // A first reading right away, so a counter that starts late does not show a stale second.
    const first = window.setTimeout(() => setNow(Date.now()), 0);
    const timer = window.setInterval(() => setNow(Date.now()), every);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [on, every]);
  return now;
}

const ICON: Record<StepKind, typeof Terminal> = {
  command: Terminal,
  edit: FilePen,
  search: Search,
  web: Globe,
  tool: Wrench,
  agent: GitBranch,
};

/** The step timeline: a node per step on one rail, the label, a code chip and the time it took. They arrive in turn. */
export function StepTimeline({ steps }: { steps: readonly WorkStep[] }) {
  if (steps.length === 0) return null;
  return (
    <ol aria-label="Work steps" className="kin-steps my-1 flex flex-col">
      {steps.map((step, index) => {
        // A step shows what it did (the boards' neutral icon per kind); only a failure swaps it, for a red cross.
        const Icon = step.state === "failed" ? X : ICON[step.kind];
        return (
          <li
            key={step.id}
            data-state={step.state}
            data-kind={step.kind}
            style={{ ["--kin-step-i" as string]: Math.min(index, 6) }}
            className="kin-step relative flex min-h-[30px] items-center gap-3 text-[13px]"
          >
            <span className="kin-step-node relative z-[1] grid size-5 shrink-0 place-items-center rounded-full bg-fill-1 text-muted">
              <Icon size={11} strokeWidth={2} aria-hidden="true" />
            </span>
            <span className={clsx("min-w-0 truncate", step.state === "running" ? "text-fg" : "text-muted")}>
              {step.state === "running" ? <ShimmerText>{step.label}</ShimmerText> : step.label}
            </span>
            {step.chip && (
              <code className="kin-step-chip min-w-0 shrink truncate rounded-md bg-fill-1 px-1.5 py-0.5 font-mono text-[12px] text-fg">
                {step.chip}
              </code>
            )}
            <span className="tabular ml-auto shrink-0 pl-2 text-[12px] text-text-subtle">
              {step.ms !== null ? elapsed(step.ms) : ""}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

const NO_STEPS: WorkStep[] = [];

/**
 * A bot's message inside its run. The run's first message wears the head (its face and name, when, and how long it
 * worked; a run that is going shows the live count and its face acts the work out); each message is preceded by the
 * steps recorded since the one before it, and the run's last message is followed by the steps recorded after it. So a
 * run reads once, in order, however many messages, approvals or cards it has. On a phone a finished run folds all its
 * steps into one row under the head. `children` is the message itself.
 */
export function BotTurn({
  bot,
  identity,
  threadId,
  entryId,
  runId,
  at,
  tight,
  children,
}: {
  bot: Bot;
  identity: Pick<Bot, "shape" | "color" | "avatarImage" | "name">;
  threadId: string;
  entryId: string;
  runId: string | null;
  at: string;
  /** The entry before it is a message too: the gap shrinks. */
  tight?: boolean;
  children: ReactNode;
}) {
  const log = useContext(WorkLogContext);
  const run = runId ? log?.runs[runId] : undefined;
  const all = (runId && log?.steps.get(runId)) || NO_STEPS;
  const first = runId ? log?.heads.get(runId) : undefined;
  // The run's first message wears the head (a message the items don't list does too, as it always did).
  const head = !first || first.id === entryId;
  const before = head && first ? all.filter((step) => step.ordinal < first.ordinal) : head ? all : NO_STEPS;
  const phone = usePhone();
  const fold = phone && !runIsActive(run) && all.length > 0;
  return (
    <div className={head ? "mt-4" : tight ? "mt-1" : "mt-3"}>
      {head && (
        <RunHead bot={bot} identity={identity} threadId={threadId} run={run} at={at} steps={fold ? all : null} />
      )}
      <div className={clsx("kin-turn", !phone && "pl-[46px]", head && "pt-1")}>
        {!fold && before.length > 0 && <StepTimeline steps={before} />}
        {children}
        {!head && <MessageTime at={at} className="mt-0.5 block px-1" />}
      </div>
    </div>
  );
}

/** The steps recorded after this entry and before the next, of a run that has written: they sit right under it. */
export function RunSteps({ entryId }: { entryId: string }) {
  const log = useContext(WorkLogContext);
  const phone = usePhone();
  const placed = log?.places.get(entryId);
  if (!placed) return null;
  // On a phone a finished run's steps are in the fold under its head.
  const shown = phone ? placed.filter((step) => runIsActive(log!.runs[step.runId])) : placed;
  if (shown.length === 0) return null;
  return (
    <div className={clsx("kin-turn", !phone && "pl-[46px]")}>
      <StepTimeline steps={shown} />
    </div>
  );
}

/** The head of a run: the face, the name in the bot's colour, the time and "worked for"; on a phone, the folded steps. */
function RunHead({
  bot,
  identity,
  threadId,
  run,
  at,
  steps,
}: {
  bot: Bot;
  identity: Pick<Bot, "shape" | "color" | "avatarImage" | "name">;
  threadId: string;
  run: Run | undefined;
  at: string;
  /** The run's steps to fold into one row (a phone, a finished run), or null. */
  steps: readonly WorkStep[] | null;
}) {
  const working = runIsWorking(run);
  const now = useNow(working);
  const [open, setOpen] = useState(false);
  const drawer = usePresence(open);
  const worked = steps ? null : workedLine(run, now);
  return (
    <div className="kin-msg-head fade-up">
      <div className="flex items-center gap-3.5 px-0.5">
        {working ? (
          <ActivityAvatar
            threadId={threadId}
            status="working"
            shape={identity.shape}
            color={identity.color}
            picture={identity.avatarImage}
            size={32}
            workPose
          />
        ) : (
          <Avatar shape={identity.shape} color={identity.color} picture={identity.avatarImage} size={32} />
        )}
        <span className="font-display text-[13px] font-semibold" style={{ color: botTextColor(identity.color) }}>
          {identity.name || bot.name}
        </span>
        <span className="text-[12px] text-muted">
          <MessageTime at={at} className="inline text-[12px] leading-5" />
          {worked && (
            <>
              {" · "}
              <span key={working ? "live" : run?.status} className="kin-swap kin-worked tabular inline-block">
                {working ? <ShimmerText>{worked}</ShimmerText> : worked}
              </span>
            </>
          )}
        </span>
      </div>
      {steps && (
        <div className="pt-1.5">
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
            className="kin-steps-fold flex min-h-11 w-full items-center gap-2 rounded-xl bg-fill-1 px-3 text-left text-[13px] text-muted hover:bg-hover"
          >
            <CircleCheck size={15} aria-hidden="true" className="shrink-0 text-success-text" />
            <span className="tabular min-w-0 flex-1 truncate">{stepsSummary(steps, runElapsed(run, now))}</span>
            <ChevronRight size={15} aria-hidden="true" className="kin-steps-caret shrink-0" />
          </button>
          {drawer.mounted && (
            <div
              className="kin-fold px-1"
              data-open={open ? "" : undefined}
              data-leaving={drawer.leaving ? "" : undefined}
            >
              <StepTimeline steps={steps} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Steps and live count of the run in progress when the bot has not written anything yet: the timeline builds as it works. */
export function LiveWork({
  bot,
  identity,
  threadId,
  runId,
  phrase,
}: {
  bot: Bot;
  identity: Pick<Bot, "shape" | "color" | "avatarImage" | "name">;
  threadId: string | null | undefined;
  runId: string | null;
  phrase: string;
}) {
  const log = useContext(WorkLogContext);
  const run = runId ? log?.runs[runId] : undefined;
  const now = useNow(!!run);
  const ms = runElapsed(run, now);
  const list = runId ? (log?.steps.get(runId) ?? []) : [];
  const busy = list.some((step) => step.state === "running");
  return (
    // Not a live region: the counter ticks every second and the phrase turns every few, which a screen reader would
    // read out each time. One status line says the bot is working, once; the steps are there to read when wanted.
    <div className="kin-live-work fade-up mt-3">
      <span role="status" className="sr-only">
        {(identity.name || bot.name) + " is working"}
      </span>
      <div className="flex items-center gap-3.5 px-0.5">
        <ActivityAvatar
          threadId={threadId}
          status="working"
          shape={identity.shape}
          color={identity.color}
          picture={identity.avatarImage}
          size={32}
          workPose
        />
        <span className="font-display text-[13px] font-semibold" style={{ color: botTextColor(identity.color) }}>
          {identity.name || bot.name}
        </span>
        <span aria-hidden="true" className="kin-worked tabular text-[12px] text-muted">
          <ShimmerText>{ms !== null ? `working for ${elapsed(ms)}` : "working"}</ShimmerText>
        </span>
      </div>
      <div className="pt-1 pl-[46px]">
        <StepTimeline steps={list} />
        {!busy && phrase && (
          <p key={phrase} aria-hidden="true" className="kin-swap py-1 text-[13px]">
            <ShimmerText>{phrase}</ShimmerText>
          </p>
        )}
      </div>
    </div>
  );
}
