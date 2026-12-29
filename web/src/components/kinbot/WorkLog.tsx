// What a bot's message shows about its work (frames 01 and 02): the message's header (the bot's face and name in
// its colour, the time, "worked for 1 min 3 s" or the live "working for 38 s") and the work log as a step timeline
// before the answer. Chat.tsx wraps its transcript in WorkLogProvider once, with the items and runs it already holds, so
// no message subscribes to the thread on its own. The data is lib/kinbot/workLog.ts's; this draws it.
import { clsx } from "clsx";
import { ChevronRightIcon, CircleCheckIcon } from "../../icons";
import { createContext, memo, useContext, useMemo, useState, type ReactNode } from "react";
import { botTextColor } from "../../lib/character";
import { botTokens } from "../../lib/kinbot/botTokens";
import { t } from "../../lib/i18n";
import { usePhone } from "../../lib/kinbot/usePhone";
import { usePresence } from "../../lib/kinbot/presence";
import {
  elapsed,
  headsByRun,
  runElapsed,
  runIsActive,
  runIsWorking,
  stepPlaces,
  stepRows,
  stepsByRun,
  stepsSummary,
  workedLine,
  type RunHead as RunFirst,
  type WorkStep,
} from "../../lib/kinbot/workLog";
import type { Bot, Run, TurnItem } from "../../lib/types";
import { ActivityAvatar } from "../ActivityAvatar";
import { Avatar } from "../Avatar";
import { MessageTime } from "../Cards";
import { EnterApproves } from "./approvalKeys";
import { RedoOf, turnAnchor } from "./WhatIDidParts";
import { ShimmerText } from "./Shimmer";
import { ApprovalCards, StepTimeline } from "./ToolCalls";
import { useNow } from "../../lib/kinbot/useNow";
import { personRedo, redosByRun } from "../../lib/kinbot/redo";
import { blockAnchors, itemsByRun, keptEvidence, latestTurn, type TurnEvidence } from "../../lib/kinbot/whatIDidPlace";
import { useKept } from "../../lib/kinbot/threadParts";
import { useStableCallback } from "../../lib/useStableCallback";
import { useApp } from "../../store";

/** What a redo's turn says about the turn it redoes, for its head ("redo of 10:43"). */
export type RedoLink = { ofRunId: string; ofAt: string; note: string };

type WorkLog = {
  steps: Map<string, WorkStep[]>;
  heads: Map<string, RunFirst>;
  /** The steps that follow an entry on screen, by the entry's id. */
  places: Map<string, WorkStep[]>;
  runs: Record<string, Run>;
  /** (#64) The conversation's items as they are now, for what Redo sends. */
  readItems: () => readonly TurnItem[];
  /** The turns that ended and did something, by run. */
  turns: Map<string, TurnEvidence>;
  /** The entry each "What I did" block goes after (entry id → run id). */
  blocks: Map<string, string>;
  /** A turn that was redone: the redo's run (null while it is queued) and the message that asked. */
  redone: Map<string, { runId: string | null; itemId: string; at: string }>;
  /** A redo's own run: which turn it redoes and the note. */
  redoOf: Map<string, RedoLink>;
  /** The turn that ended last: the only block that may open by itself. */
  latest: string | null;
  /** The items by run, and the entries on screen: where a turn's receipt goes too (AppReceipt.tsx). */
  grouped: ReadonlyMap<string, readonly TurnItem[]>;
  entries: readonly { id: string; ordinal: number; runId: string | null }[];
};
const WorkLogContext = createContext<WorkLog | null>(null);

/** The items and runs of the conversation on screen, grouped once for every message that wants them. */
export function WorkLogProvider({
  items,
  runs,
  entryIds = [],
  workspaceRoot = "",
  children,
}: {
  items: readonly TurnItem[];
  runs: readonly Run[];
  /** The conversation's entries, in order: a step goes after the one recorded before it. */
  entryIds?: readonly string[];
  /** The bot's folder, for the paths "What I did" shows (#64). */
  workspaceRoot?: string;
  children: ReactNode;
}) {
  // A streamed word makes `items` new: what each message reads below stays the same object unless its own turn changed.
  const steps = useKept(useMemo(() => stepsByRun(items), [items]));
  const heads = useKept(useMemo(() => headsByRun(items), [items]));
  const ordinals = useMemo(() => new Map(items.map((item) => [item.id, item.ordinal])), [items]);
  // Keyed by the ids, not the array: Chat builds a new one on every render.
  const entryKey = entryIds.join("\n");
  const places = useKept(
    useMemo(
      () =>
        stepPlaces(
          (entryKey ? entryKey.split("\n") : []).map((id) => ({ id, ordinal: ordinals.get(id) })),
          steps,
          heads,
        ),
      [entryKey, ordinals, steps, heads],
    ),
  );
  // The ids of the entries on screen: an approval among them has its card in the transcript, so a call waiting on it says "See below".
  const cards = useMemo(() => new Set(entryKey ? entryKey.split("\n") : []), [entryKey]);
  const byId = useMemo(() => Object.fromEntries(runs.map((run) => [run.id, run])), [runs]);
  // (#64) What each turn that ended did, and where its block goes.
  const bots = useApp((state) => state.bots);
  const nameOfThread = useMemo(() => {
    const names = new Map(
      Object.values(bots).flatMap((bot) => (bot.mainThreadId ? [[bot.mainThreadId, bot.name] as const] : [])),
    );
    return (threadId: string) => names.get(threadId);
  }, [bots]);
  const grouped = useMemo(() => itemsByRun(items), [items]);
  const turns = useMemo(
    () => keptEvidence(runs, grouped, { workspaceRoot, nameOfThread }),
    [runs, grouped, workspaceRoot, nameOfThread],
  );
  const entries = useMemo(() => {
    const byItem = new Map(items.map((item) => [item.id, item]));
    return (entryKey ? entryKey.split("\n") : []).flatMap((id) => {
      const item = byItem.get(id);
      return item ? [{ id, ordinal: item.ordinal, runId: item.runId }] : [];
    });
  }, [items, entryKey]);
  const blocks = useMemo(() => blockAnchors(turns, grouped, entries), [turns, grouped, entries]);
  const redone = useKept(useMemo(() => redosByRun(items), [items]));
  const redos = useMemo(() => {
    const out = new Map<string, RedoLink>();
    for (const item of items) {
      // Only the person's own redo: another bot's message that starts with the block is not one.
      const asked = item.runId ? personRedo(item) : null;
      if (item.runId && asked?.redo)
        out.set(item.runId, { ofRunId: asked.redo.runId, ofAt: asked.redo.at, note: asked.note.trim() });
    }
    return out;
  }, [items]);
  const redoOf = useKept(redos);
  const readItems = useStableCallback(() => items);
  const latest = useMemo(() => latestTurn(turns, grouped), [turns, grouped]);
  const value = useMemo(
    () => ({ steps, heads, places, runs: byId, readItems, turns, blocks, redone, redoOf, latest, grouped, entries }),
    [steps, heads, places, byId, readItems, turns, blocks, redone, redoOf, latest, grouped, entries],
  );
  return (
    <WorkLogContext value={value}>
      <ApprovalCards value={cards}>
        <EnterApproves value>{children}</EnterApproves>
      </ApprovalCards>
    </WorkLogContext>
  );
}

/** The context of a conversation's work, for the pieces that draw "What I did" (#64). */
export const useWorkLog = () => useContext(WorkLogContext);

export { useNow }; // It moved to lib/kinbot/useNow.ts (the tool call rows read it); callers keep importing it from here
export { StepTimeline }; // The rows are components/kinbot/ToolCalls.tsx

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
  // The log is new on every streamed word; what this message reads of it isn't, and only that draws it again.
  return (
    <TurnView
      bot={bot}
      identity={identity}
      threadId={threadId}
      entryId={entryId}
      runId={runId}
      at={at}
      tight={tight}
      run={runId ? log?.runs[runId] : undefined}
      all={(runId && log?.steps.get(runId)) || NO_STEPS}
      first={runId ? log?.heads.get(runId) : undefined}
      redo={(runId && log?.redoOf.get(runId)) || null}
    >
      {children}
    </TurnView>
  );
}

const TurnView = memo(function TurnView({
  bot,
  identity,
  threadId,
  entryId,
  runId,
  at,
  tight,
  run,
  all,
  first,
  redo,
  children,
}: Parameters<typeof BotTurn>[0] & {
  run: Run | undefined;
  /** The run's steps, and the message that wears its head. */
  all: WorkStep[];
  first: RunFirst | undefined;
  redo: RedoLink | null;
}) {
  // The run's first message wears the head (a message the items don't list does too, as it always did).
  const head = !first || first.id === entryId;
  const before = stepRows(head && first ? all.filter((step) => step.ordinal < first.ordinal) : head ? all : NO_STEPS);
  const phone = usePhone();
  const fold = phone && !runIsActive(run) && stepRows(all).length > 0;
  return (
    <div className={head ? "mt-4" : tight ? "mt-1" : "mt-3"}>
      {head && (
        <RunHead
          bot={bot}
          identity={identity}
          threadId={threadId}
          run={run}
          runId={runId}
          at={at}
          steps={fold ? all : null}
          redo={redo}
        />
      )}
      <div
        className={clsx("kin-turn", !phone && "pl-[46px]", head && "kin-turn-first")}
        style={botTokens(identity.color)}
      >
        {!fold && before.length > 0 && <StepTimeline steps={before} />}
        {children}
        {!head && <MessageTime at={at} className="mt-0.5 block px-1" />}
      </div>
    </div>
  );
});

/** The steps recorded after this entry and before the next, of a run that has written: they sit right under it. */
export function RunSteps({ entryId, color }: { entryId: string; color?: string }) {
  const log = useContext(WorkLogContext);
  const phone = usePhone();
  const placed = log?.places.get(entryId) ?? NO_STEPS;
  // On a phone a finished run's steps are in the fold under its head.
  const shown = useKept(stepRows(phone ? placed.filter((step) => runIsActive(log!.runs[step.runId])) : placed));
  return shown.length > 0 ? <PlacedSteps steps={shown} indent={!phone} color={color} /> : null;
}

const PlacedSteps = memo(function PlacedSteps({
  steps,
  indent,
  color,
}: {
  steps: WorkStep[];
  indent: boolean;
  color?: string;
}) {
  return (
    <div className={clsx("kin-turn", indent && "pl-[46px]")} style={botTokens(color)}>
      <StepTimeline steps={steps} />
    </div>
  );
});

/** The head of a run: the face, the name in the bot's colour, the time and "worked for"; on a phone, the folded steps. */
function RunHead({
  bot,
  identity,
  threadId,
  run,
  runId,
  at,
  steps,
  redo,
}: {
  bot: Bot;
  identity: Pick<Bot, "shape" | "color" | "avatarImage" | "name">;
  threadId: string;
  run: Run | undefined;
  runId: string | null;
  at: string;
  /** (#64) This turn redoes an earlier one. */
  redo: RedoLink | null;
  /** The run's steps to fold into one row (a phone, a finished run), or null. */
  steps: readonly WorkStep[] | null;
}) {
  const working = runIsWorking(run);
  const now = useNow(working);
  const [open, setOpen] = useState(false);
  const drawer = usePresence(open);
  const worked = steps ? null : workedLine(run, now);
  // The live block wore this head until the run's first words: it doesn't arrive again.
  const [arrives] = useState(!working);
  return (
    <div className={clsx("kin-msg-head", arrives && "fade-up")} id={runId ? turnAnchor(runId) : undefined}>
      <div className="kin-msg-who flex items-start gap-3.5">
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
        {/* The time follows the name; beside a name that takes the line, it goes under. */}
        <span className="flex min-w-0 flex-1 flex-wrap gap-x-2">
          <span
            className="font-display text-[14px] leading-6 font-semibold"
            style={{ color: botTextColor(identity.color) }}
          >
            {identity.name || bot.name}
          </span>
          <span className="text-[12px] leading-6 text-muted">
            <MessageTime at={at} className="inline text-[12px] leading-6" />
            {worked && (
              <>
                {" · "}
                <span key={working ? "live" : run?.status} className="kin-swap kin-worked tabular inline-block">
                  {worked}
                </span>
              </>
            )}
            {redo && <RedoOf link={redo} />}
          </span>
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
            <CircleCheckIcon size={15} aria-hidden="true" className="shrink-0 text-success-text" />
            <span className="tabular min-w-0 flex-1 truncate">{stepsSummary(steps, runElapsed(run, now))}</span>
            <ChevronRightIcon size={15} aria-hidden="true" className="kin-steps-caret shrink-0" />
          </button>
          {drawer.mounted && (
            <div
              className="kin-fold px-1"
              style={botTokens(identity.color)}
              data-open={open ? "" : undefined}
              data-leaving={drawer.leaving ? "" : undefined}
            >
              <StepTimeline steps={stepRows(steps)} />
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
  const phone = usePhone();
  const now = useNow(!!run);
  const ms = runElapsed(run, now);
  const list = stepRows((runId && log?.steps.get(runId)) || NO_STEPS);
  return (
    // Not a live region: the counter ticks every second and the phrase turns every few, which a screen reader would
    // read out each time. One status line says the bot is working, once; the steps are there to read when wanted.
    <div className="kin-live-work fade-up mt-4">
      <span role="status" className="sr-only">
        {t("chat.working", { bot: identity.name || bot.name })}
      </span>
      <div className="flex items-start gap-3.5">
        <ActivityAvatar
          threadId={threadId}
          status="working"
          shape={identity.shape}
          color={identity.color}
          picture={identity.avatarImage}
          size={32}
          workPose
        />
        <span className="flex min-w-0 flex-1 flex-wrap gap-x-2">
          <span
            className="font-display text-[14px] leading-6 font-semibold"
            style={{ color: botTextColor(identity.color) }}
          >
            {identity.name || bot.name}
          </span>
          <span aria-hidden="true" className="kin-worked tabular text-[12px] leading-6 text-muted">
            {ms !== null && elapsed(ms)}
          </span>
        </span>
      </div>
      <div className={clsx("kin-turn kin-turn-first", !phone && "pl-[46px]")} style={botTokens(identity.color)}>
        <StepTimeline steps={list} />
        <WorkingLine runId={runId} phrase={phrase} />
      </div>
    </div>
  );
}

/**
 * The chat's one loading line: what the bot is doing, in the live shimmer, at the end of its turn. While a call runs, that
 * call's own row shimmers and is the line, so this one steps aside.
 */
export function WorkingLine({
  runId,
  phrase,
  indent = false,
}: {
  runId: string | null;
  phrase: string;
  /** Alone under the bot's messages: it starts where their text does. */ indent?: boolean;
}) {
  const phone = usePhone();
  const log = useContext(WorkLogContext);
  const busy = stepRows((runId && log?.steps.get(runId)) || NO_STEPS).some((step) => step.state === "running");
  if (busy || !phrase) return null;
  return (
    <p
      key={phrase}
      aria-hidden="true"
      className={clsx("kin-working-line kin-swap py-1 text-[13px]", indent && !phone && "pl-[46px]")}
    >
      <ShimmerText>{phrase}</ShimmerText>
    </p>
  );
}
