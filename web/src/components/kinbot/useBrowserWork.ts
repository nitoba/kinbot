// What the Bot has done in T3's browser, read from the thread the chat already holds (#119). No request of its own:
// the items are the chat's, so the action line and the timeline move as the chat does.
import { useMemo } from "react";
import {
  browserActions,
  browserRuns,
  type BrowserAction,
  type BrowserRunSummary,
} from "../../lib/kinbot/browserActions";
import { isActiveRun } from "../../lib/transcript";
import { useApp } from "../../store";
import type { Run, TurnItem } from "../../lib/types";

export type BrowserWork = {
  items: readonly TurnItem[];
  /** Every browser run of the thread, oldest first. */
  runs: BrowserRunSummary[];
  /** The run the view is about: the one given, else the latest that used the browser. */
  run: BrowserRunSummary | null;
  actions: BrowserAction[];
  /** The Bot is working on that run right now. */
  working: boolean;
  /** That run has finished (or was stopped). */
  ended: boolean;
};

export function useBrowserWork(threadId: string | null, runId?: string | null): BrowserWork {
  const data = useApp((s) => (threadId ? s.threadData[threadId] : undefined));
  const items = useMemo(() => Object.values(data?.items ?? {}), [data?.items]);
  const runs = useMemo(() => browserRuns(items), [items]);
  const run = (runId !== undefined ? runs.find((entry) => entry.runId === runId) : runs.at(-1)) ?? null;
  const actions = useMemo(() => (run ? browserActions(items, { runId: run.runId }) : []), [items, run]);
  const record: Run | undefined = run?.runId ? data?.runs?.[run.runId] : undefined;
  const working = isActiveRun(record) || actions.some((action) => action.state === "running");
  return {
    items,
    runs,
    run,
    actions,
    working: working && data?.stale !== true,
    ended: !!record && !isActiveRun(record),
  };
}
