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

export function useHelperViews(members: TurnItem[], threadId: string, bot: Bot) {
  const updates = useApp((s) => s.threadData[threadId]?.subagents);
  const threads = useApp((s) => s.threads);
  const machines = useApp((s) => s.machines);
  const threadsReady = useApp((s) => !s.shellPending);
  const merged = useMemo(
    () => members.map((item) => mergeRecord(item, updates?.[String(item.subagentId ?? item.id)]) as TurnItem),
    [members, updates],
  );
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
      };
    });
  }, [merged, threads, machines, bot, threadId, threadsReady, now]);
  return { views, now, going };
}
