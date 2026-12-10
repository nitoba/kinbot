// The helpers of one team card, read from the store: each member's own record (the newer of its turn item and the subagent
// record the thread holds), its thread's shell when it is a local child, and what that says it waits on. No subscription
// to a child thread: everything here arrives with the parent conversation and the shell list.
import { use, useMemo, useState } from "react";
import { WorkRows } from "../../components/useWorkOverview";
import { useApp } from "../../store";
import { t } from "../i18n.ts";
import { threadKey } from "../t3";
import { waitsOnBot } from "./needsYou";
import { agentStatus, subagentTarget, threadIdentity, variantShape, type ThreadTarget } from "../threadFamily";
import type { Bot, ThreadShell, TurnItem } from "../types";
import type { WorkRow } from "../workOverview";
import {
  helperLine,
  helperState,
  mergeRecord,
  readHelper,
  type HelperQuestion,
  type HelperRecord,
  type HelperState,
} from "./helpers";
import { useClock } from "./helperClock";

export type HelperView = {
  /** The subagent's id: what `onOpen` and `subagent.stop` name. */
  id: string;
  /** 1-based place in its team: "Helper 1". */
  n: number;
  record: HelperRecord;
  state: HelperState;
  /** What it waits on, when its thread (or, on another computer, its Work row) says. */
  question: HelperQuestion;
  /** "See" can open what it asks: false when its computer can't be reached. */
  seeable: boolean;
  /** The title the bot gave it, else its thread's, else "Helper". Plain text. */
  name: string;
  shape: string;
  color: string;
  target: ThreadTarget | null;
  /** The thread of a local child (the one a pending approval is read from), when it has one. */
  childId: string | null;
  /** The machine's name, for a helper that runs on another computer. */
  machine: string | null;
  /** The thread it points to is not in the list anymore. */
  gone: boolean;
  /** How many helpers it called itself (its thread's own subagent threads). */
  called: number;
};

/** What a shell's pending request is, for a helper: the person's approval or question, or a question its bot answers. */
export function questionOf(shell: ThreadShell | undefined): HelperQuestion {
  if (!shell?.pendingRuntimeRequest) return null;
  if (waitsOnBot(shell)) return "bot";
  // As RunControls' asksForApproval: a question and a sign-in refresh stay in the child; anything else is an approval.
  const kind = shell.pendingRuntimeRequest.kind;
  return kind !== "user_input" && kind !== "auth_refresh" ? "approval" : "person";
}

/**
 * What a helper on another computer waits on. Its record here only says "waiting"; the Work rows follow its own thread over the
 * link or the paired feed, as Needs you does. Null when no row says (the computer can't be reached): then it is just "waiting".
 */
export function remoteQuestion(target: ThreadTarget | null, rows: readonly WorkRow[]): HelperQuestion {
  if (target?.kind !== "remote") return null;
  const id = threadKey({ environmentId: target.environmentId, threadId: target.threadId });
  const row = rows.find((candidate) => candidate.id === id);
  if (row?.group !== "needs") return null;
  return row.waitsOnBot ? "bot" : row.requestKind === "approval" ? "approval" : "person";
}

const NO_ROWS: WorkRow[] = [];

const ACTIVE_STATUS = new Set(["pending", "preparing", "queued", "starting", "running", "waiting", "idle"]);

type Threads = Record<string, ThreadShell>;

// How many helpers each thread called itself, worked out once for each version of the thread list and shared by every card.
const calledCache = new WeakMap<Threads, Map<string, number>>();
function calledCounts(threads: Threads) {
  let counts = calledCache.get(threads);
  if (counts) return counts;
  counts = new Map();
  for (const shell of Object.values(threads)) {
    const parent = shell.lineage?.relationshipToParent === "subagent" ? shell.lineage.parentThreadId : null;
    if (parent) counts.set(parent, (counts.get(parent) ?? 0) + 1);
  }
  calledCache.set(threads, counts);
  return counts;
}

/** What a card reads of the thread list, as one string: a refresh that changes none of it draws nothing again. */
function shellKey(bot: Bot, threadId: string, childIds: (string | null)[], threads: Threads) {
  return JSON.stringify([
    threadIdentity(bot, threadId, threads).shape,
    childIds.map((id) => {
      const child = id ? threads[id] : undefined;
      if (!child) return null;
      return [
        child.title,
        child.status,
        child.activityRunStatus,
        child.updatedAt,
        child.pendingRuntimeRequest,
        child.archivedAt,
        child.settledOverride,
        child.settledAt,
        child.lineage,
        child.delegatedFrom,
        threadIdentity(bot, child.id, threads).shape,
        calledCounts(threads).get(child.id) ?? 0,
      ];
    }),
  ]);
}

/** `shellKey`, worked out again only when the thread list is another one: most store changes leave it as it was. */
function shellKeyReader(bot: Bot, threadId: string, childIds: (string | null)[]) {
  let list: Threads | null = null;
  let key = "";
  return ({ threads }: { threads: Threads }) => {
    if (threads !== list) {
      list = threads;
      key = shellKey(bot, threadId, childIds, threads);
    }
    return key;
  };
}

const threadsAt = (key: string) => ({ key, list: useApp.getState().threads });

/** Two plain values that hold the same: what the views are made of (numbers, strings, flat objects). */
export function sameFields(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((key) => key in y && sameFields(x[key], y[key]));
}

export function useHelperViews(members: TurnItem[], threadId: string, bot: Bot) {
  const updates = useApp((s) => s.threadData[threadId]?.subagents);
  const machines = useApp((s) => s.machines);
  const threadsReady = useApp((s) => !s.shellPending);
  const merged = useMemo(
    () => members.map((item) => mergeRecord(item, updates?.[String(item.subagentId ?? item.id)]) as TurnItem),
    [members, updates],
  );
  const childIds = useMemo(
    () =>
      merged.map((item) => {
        const target = subagentTarget(item);
        return target?.kind === "local" ? target.threadId : null;
      }),
    [merged],
  );
  const key = useApp(useMemo(() => shellKeyReader(bot, threadId, childIds), [bot, threadId, childIds]));
  // The list as it was when `key` last changed: everything the card reads from it is in the key.
  const threads = useMemo(() => threadsAt(key), [key]).list;
  // The clock runs while any helper might still be going (its status says so, or its thread does): the silent-for rule needs it.
  const going = merged.some((item) => ACTIVE_STATUS.has(String(item.status)));
  const now = useClock(going, 15_000);
  // The Work rows are new on every change of the store, so only a team with a helper elsewhere reads them.
  const elsewhere = going && merged.some((item) => subagentTarget(item)?.kind === "remote");
  const rows = elsewhere ? use(WorkRows) : NO_ROWS;
  const asked = merged.map((item) => remoteQuestion(subagentTarget(item), rows) ?? "").join();
  const [drawn] = useState(() => new Map<string, HelperView>());
  const views = useMemo<HelperView[]>(() => {
    const questions = asked.split(",") as (Exclude<HelperQuestion, null> | "")[];
    const parentShape = threadIdentity(bot, threadId, threads).shape;
    return merged.map((item, at) => {
      const target = subagentTarget(item);
      const child = target?.kind === "local" ? threads[target.threadId] : undefined;
      const record = readHelper(item);
      const remote = questions[at] || null;
      const recorded = agentStatus({
        thread: child,
        fallback: String(item.status),
        updatedAt: String(item.updatedAt ?? ""),
      });
      const status = remote && recorded !== "idle" && ACTIVE_STATUS.has(recorded) ? "waiting" : recorded;
      const question = remote ?? questionOf(child);
      const childUpdated = child ? Date.parse(child.updatedAt) : NaN;
      const news = [record.updatedAt, Number.isFinite(childUpdated) ? childUpdated : null].filter(
        (value): value is number => value !== null,
      );
      const state = helperState({
        status,
        record,
        question,
        lastNewsAt: news.length ? Math.max(...news) : null,
        now,
      });
      const identity = child
        ? threadIdentity(bot, child.id, threads)
        : {
            shape: variantShape(
              parentShape,
              target
                ? target.kind === "remote"
                  ? `${target.environmentId}:${target.threadId}`
                  : target.threadId
                : record.id || item.id,
            ),
            color: bot.color,
          };
      const there =
        target?.kind === "remote"
          ? machines?.find((candidate) => candidate.environmentId === target.environmentId)
          : undefined;
      const machine = target?.kind === "remote" ? (there?.label ?? (helperLine(target.label) || null)) : null;
      const view: HelperView = {
        id: record.id || String(item.id),
        n: at + 1,
        record,
        state,
        question,
        seeable: target?.kind !== "remote" || (there?.status === "online" && there.route !== "none"),
        name: record.title || helperLine(child?.title) || t("helper.title.fallback"),
        shape: identity.shape,
        color: identity.color,
        target,
        childId: child?.id ?? null,
        machine,
        gone: target?.kind === "local" && !child && threadsReady && state.terminal,
        called: child ? (calledCounts(threads).get(child.id) ?? 0) : 0,
      };
      // A helper that draws the same keeps its object, so its card (a memo) doesn't draw again for a sibling's news or the clock.
      const held = drawn.get(view.id);
      if (held && sameFields(held, view)) return held;
      drawn.set(view.id, view);
      return view;
    });
  }, [merged, threads, machines, bot, threadId, threadsReady, now, asked, drawn]);
  return { views, now, going };
}
