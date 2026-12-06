// fork: what a bot's message shows about its work (frames 01 and 02): the message's header (the bot's face and name in
// its colour, the time, "worked for 1 min 3 s" or the live "working for 38 s") and the work log as a step timeline
// before the answer. Chat.tsx wraps its transcript in WorkLogProvider once, with the items and runs it already holds, so
// no message subscribes to the thread on its own. The data is lib/fork/workLog.ts's; this draws it.
import { clsx } from "clsx";
import { Check, ChevronRight, CircleCheck, FilePen, GitBranch, Globe, Search, Terminal, Wrench, X } from "lucide-react";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { botTextColor } from "../../lib/character";
import { usePhone } from "../../lib/fork/usePhone";
import {
  elapsed,
  runElapsed,
  runIsActive,
  stepsByRun,
  stepsSummary,
  workedLine,
  type StepKind,
  type WorkStep,
} from "../../lib/fork/workLog";
import type { Bot, Run, TurnItem } from "../../lib/types";
import { ActivityAvatar } from "../ActivityAvatar";
import { Avatar } from "../Avatar";
import { MessageTime } from "../Cards";
import { ShimmerText } from "./Shimmer";

type WorkLog = { steps: Map<string, WorkStep[]>; runs: Record<string, Run> };
const WorkLogContext = createContext<WorkLog | null>(null);

/** The items and runs of the conversation on screen, grouped once for every message that wants them. */
export function WorkLogProvider({
  items,
  runs,
  children,
}: {
  items: readonly TurnItem[];
  runs: readonly Run[];
  children: ReactNode;
}) {
  const steps = useMemo(() => stepsByRun(items), [items]);
  const byId = useMemo(() => Object.fromEntries(runs.map((run) => [run.id, run])), [runs]);
  const value = useMemo(() => ({ steps, runs: byId }), [steps, byId]);
  return <WorkLogContext value={value}>{children}</WorkLogContext>;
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
        const Icon = step.state === "done" ? Check : step.state === "failed" ? X : ICON[step.kind];
        return (
          <li
            key={step.id}
            data-state={step.state}
            data-kind={step.kind}
            style={{ ["--kin-step-i" as string]: Math.min(index, 6) }}
            className="kin-step relative flex min-h-[30px] items-center gap-3 text-[13px]"
          >
            <span className="kin-step-node relative z-[1] grid size-5 shrink-0 place-items-center rounded-full bg-fill-1 text-muted">
              <Icon size={11} strokeWidth={step.state === "done" ? 3 : 2} aria-hidden="true" />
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

/**
 * The head of a bot's message: its face and name, when, and how long it worked. A run that is going shows the live
 * count (its face acts the work out too); one that ended shows what it took. `steps` draws the timeline under it.
 */
export function BotMessageHead({
  bot,
  identity,
  threadId,
  runId,
  at,
  steps = true,
}: {
  bot: Bot;
  identity: Pick<Bot, "shape" | "color" | "avatarImage" | "name">;
  threadId: string;
  runId: string | null;
  at: string;
  steps?: boolean;
}) {
  const log = useContext(WorkLogContext);
  const run = runId ? log?.runs[runId] : undefined;
  const live = runIsActive(run);
  const now = useNow(live);
  const list = runId ? (log?.steps.get(runId) ?? []) : [];
  // On a phone a finished run folds into one row; the duration moves into it.
  const phone = usePhone();
  const fold = phone && !live && list.length > 0;
  const [open, setOpen] = useState(false);
  const worked = fold ? null : workedLine(run, now);
  return (
    <div className="kin-msg-head fade-up">
      <div className="flex items-center gap-2.5 px-0.5">
        {live ? (
          <ActivityAvatar
            threadId={threadId}
            status="working"
            shape={identity.shape}
            color={identity.color}
            picture={identity.avatarImage}
            size={28}
          />
        ) : (
          <Avatar shape={identity.shape} color={identity.color} picture={identity.avatarImage} size={28} />
        )}
        <span className="font-display text-[14px] font-semibold" style={{ color: botTextColor(identity.color) }}>
          {identity.name || bot.name}
        </span>
        <span className="text-[12px] text-muted">
          <MessageTime at={at} className="inline text-[12px] leading-5" />
          {worked && (
            <>
              {" · "}
              <span key={live ? "live" : "done"} className="kin-swap tabular inline-block">
                {live ? <ShimmerText>{worked}</ShimmerText> : worked}
              </span>
            </>
          )}
        </span>
      </div>
      {steps && list.length > 0 && fold && (
        <div className="pt-1.5">
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
            className="kin-steps-fold flex min-h-11 w-full items-center gap-2 rounded-xl bg-fill-1 px-3 text-left text-[13px] text-muted hover:bg-hover"
          >
            <CircleCheck size={15} aria-hidden="true" className="shrink-0 text-success-text" />
            <span className="tabular min-w-0 flex-1 truncate">{stepsSummary(list, runElapsed(run, now))}</span>
            <ChevronRight size={15} aria-hidden="true" className="kin-steps-caret shrink-0" />
          </button>
          <div className="kin-fold" data-open={open ? "" : undefined}>
            <div className="min-h-0 overflow-hidden px-1">
              <StepTimeline steps={list} />
            </div>
          </div>
        </div>
      )}
      {steps && list.length > 0 && !fold && (
        <div className="pt-1 pl-[38px]">
          <StepTimeline steps={list} />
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
    <div className="kin-live-work fade-up mt-3" role="status" aria-label={`${bot.name} is working`}>
      <div className="flex items-center gap-2.5 px-0.5">
        <ActivityAvatar
          threadId={threadId}
          status="working"
          shape={identity.shape}
          color={identity.color}
          picture={identity.avatarImage}
          size={28}
        />
        <span className="font-display text-[14px] font-semibold" style={{ color: botTextColor(identity.color) }}>
          {identity.name || bot.name}
        </span>
        <span className="tabular text-[12px] text-muted">
          <ShimmerText>{ms !== null ? `working for ${elapsed(ms)}` : "working"}</ShimmerText>
        </span>
      </div>
      <div className="pt-1 pl-[38px]">
        <StepTimeline steps={list} />
        {!busy && phrase && (
          <p key={phrase} className="kin-swap py-1 text-[13px]">
            <ShimmerText>{phrase}</ShimmerText>
          </p>
        )}
      </div>
    </div>
  );
}
