// The helpers of one team card, read from the store: each member's own record (the newer of its turn item and the subagent
// record the thread holds), its thread's shell when it is a local child, and what that says it waits on. No subscription
// to a child thread: everything here arrives with the parent conversation and the shell list.
import { useMemo } from "react";
import { useApp } from "../../store";
import { t } from "../i18n";
import { waitsOnBot } from "./needsYou";
import { agentStatus, subagentTarget, threadIdentity, variantShape, type ThreadTarget } from "../threadFamily";
import type { Bot, ThreadShell, TurnItem } from "../types";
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

const threadsAt = (key: string) => ({ key, list: useApp.getState().threads });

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
  const key = useApp((s) => shellKey(bot, threadId, childIds, s.threads));
  // The list as it was when `key` last changed: everything the card reads from it is in the key.
  const threads = useMemo(() => threadsAt(key), [key]).list;
  // The clock runs while any helper might still be going (its status says so, or its thread does): the silent-for rule needs it.
  const going = merged.some((item) => ACTIVE_STATUS.has(String(item.status)));
  const now = useClock(going, 15_000);
  const views = useMemo<HelperView[]>(() => {
    const parentShape = threadIdentity(bot, threadId, threads).shape;
    return merged.map((item, at) => {
      const target = subagentTarget(item);
      const child = target?.kind === "local" ? threads[target.threadId] : undefined;
      const record = readHelper(item);
      const status = agentStatus({
        thread: child,
        fallback: String(item.status),
        updatedAt: String(item.updatedAt ?? ""),
      });
      const childUpdated = child ? Date.parse(child.updatedAt) : NaN;
      const news = [record.updatedAt, Number.isFinite(childUpdated) ? childUpdated : null].filter(
        (value): value is number => value !== null,
      );
      const state = helperState({
        status,
        record,
        question: questionOf(child),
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
      const machine =
        target?.kind === "remote"
          ? (machines?.find((candidate) => candidate.environmentId === target.environmentId)?.label ??
            (helperLine(target.label) || null))
          : null;
      return {
        id: record.id || String(item.id),
        n: at + 1,
        record,
        state,
        name: record.title || helperLine(child?.title) || t("helper.title.fallback"),
        shape: identity.shape,
        color: identity.color,
        target,
        childId: child?.id ?? null,
        machine,
        gone: target?.kind === "local" && !child && threadsReady && state.terminal,
        called: child ? (calledCounts(threads).get(child.id) ?? 0) : 0,
      };
    });
  }, [merged, threads, machines, bot, threadId, threadsReady, now]);
  return { views, now, going };
}
