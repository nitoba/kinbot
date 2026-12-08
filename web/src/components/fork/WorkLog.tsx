// fork: what a bot's message shows about its work (frames 01 and 02): the message's header (the bot's face and name in
// its colour, the time, "worked for 1 min 3 s" or the live "working for 38 s") and the work log as a step timeline
// before the answer. Chat.tsx wraps its transcript in WorkLogProvider once, with the items and runs it already holds, so
// no message subscribes to the thread on its own. The data is lib/fork/workLog.ts's; this draws it.
import { clsx } from "clsx";
import { ChevronRight, CircleCheck } from "lucide-react";
import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { botTextColor } from "../../lib/character";
import { botTokens } from "../../lib/fork/botTokens";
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
  type WorkStep,
} from "../../lib/fork/workLog";
import type { Bot, Run, TurnItem } from "../../lib/types";
import { ActivityAvatar } from "../ActivityAvatar";
import { Avatar } from "../Avatar";
import { MessageTime } from "../Cards";
import { EnterApproves } from "./approvalKeys";
import { ShimmerText } from "./Shimmer";
import { ApprovalCards, StepTimeline } from "./ToolCalls";
import { useNow } from "../../lib/fork/useNow";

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
  // The ids of the entries on screen: an approval among them has its card in the transcript, so a call waiting on it says "See below".
  const cards = useMemo(() => new Set(entryKey ? entryKey.split("\n") : []), [entryKey]);
  const byId = useMemo(() => Object.fromEntries(runs.map((run) => [run.id, run])), [runs]);
  const value = useMemo(() => ({ steps, heads, places, runs: byId }), [steps, heads, places, byId]);
  return (
    <WorkLogContext value={value}>
      <ApprovalCards value={cards}>
        <EnterApproves value>{children}</EnterApproves>
      </ApprovalCards>
    </WorkLogContext>
  );
}

export { useNow }; // fork: it moved to lib/fork/useNow.ts (the tool call rows read it); callers keep importing it from here
export { StepTimeline }; // fork: the rows are components/fork/ToolCalls.tsx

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
      <div className={clsx("kin-turn", !phone && "pl-[46px]", head && "pt-1")} style={botTokens(identity.color)}>
        {!fold && before.length > 0 && <StepTimeline steps={before} />}
        {children}
        {!head && <MessageTime at={at} className="mt-0.5 block px-1" />}
      </div>
    </div>
  );
}

/** The steps recorded after this entry and before the next, of a run that has written: they sit right under it. */
export function RunSteps({ entryId, color }: { entryId: string; color?: string }) {
  const log = useContext(WorkLogContext);
  const phone = usePhone();
  const placed = log?.places.get(entryId);
  if (!placed) return null;
  // On a phone a finished run's steps are in the fold under its head.
  const shown = phone ? placed.filter((step) => runIsActive(log!.runs[step.runId])) : placed;
  if (shown.length === 0) return null;
  return (
    <div className={clsx("kin-turn", !phone && "pl-[46px]")} style={botTokens(color)}>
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
              style={botTokens(identity.color)}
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
      <div className="pt-1 pl-[46px]" style={botTokens(identity.color)}>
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
