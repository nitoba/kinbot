// What a room reads from its members' threads. A room draws finished answers, requests, cards and helpers, never the words
// being written, so a thread's part here stays the same object while its bot only streams: nothing in the room is worked out
// or drawn again until something a room shows has changed.
import { useMemo, useRef } from "react";
import { useShallow } from "zustand/react/shallow";
import { useApp } from "../../store";
import type { ThreadData } from "../../store/context";
import { shortToolName } from "../botMessages";
import type { TurnItem } from "../types";
import { sameFields } from "../sameParts";
import { perThread } from "./threadParts";
import { itemsByRun, keptEvidence, latestTurn, type TurnEvidence } from "./whatIDidPlace";

export type RoomThread = Pick<ThreadData, "items" | "runs" | "requests" | "subagents" | "loaded" | "stale">;

/** The items a room's lines, delegations, requests and drawn cards come from (roomDelegation.ts, roomCards.ts, roomUiCards.ts). */
function roomReads(item: TurnItem): boolean {
  switch (item.type) {
    case "assistant_message":
    case "assistant":
      return item.status === "completed";
    case "notification":
    case "subagent":
    case "approval_request":
    case "user_input_request":
    case "secret_request":
      return true;
    case "dynamic_tool":
      return shortToolName(String(item.toolName ?? "")) === "ui_show";
    case "command_execution": // an approval of this driver takes its words from the command it asks about
      return item.nativeItemRef?.driver === "antigravity";
    default:
      return false;
  }
}

const roomPart = perThread<RoomThread>(({ items, runs, requests, subagents, loaded, stale }) => ({
  items: Object.fromEntries(Object.entries(items).filter(([, item]) => roomReads(item))),
  runs,
  requests,
  subagents,
  loaded,
  stale,
}));

function keepPart(previous: RoomThread | undefined, next: RoomThread): RoomThread {
  if (!previous || previous === next) return next;
  const part = sameFields(previous.items, next.items) ? { ...next, items: previous.items } : next;
  return sameFields(previous, part) ? previous : part;
}

/** The members' threads by id, as the room reads them: the same record until one of them shows something else. */
export function useRoomThreads(threadIds: readonly string[]): Record<string, RoomThread> {
  const key = threadIds.join("|");
  const ids = useMemo(() => (key ? key.split("|") : []), [key]);
  const last = useRef<Record<string, RoomThread>>({});
  return useApp((state) => {
    const parts = Object.fromEntries(
      ids.flatMap((id) => {
        const data = state.threadData[id];
        return data ? [[id, keepPart(last.current[id], roomPart(data))]] : [];
      }),
    );
    if (!sameFields(last.current, parts)) last.current = parts;
    return last.current;
  });
}

/** Every member's thread was read, or could not be (`loaded` says both). */
export const threadsRead = (
  members: readonly { threadId?: string | null }[],
  threads: Readonly<Record<string, RoomThread>>,
) => members.every(({ threadId }) => !threadId || threads[threadId]?.loaded === true);

// ---- What a member did in a run ("What I did") ----

const groupsOf = perThread((data) => itemsByRun(Object.values(data.items)));

const turnsOf = perThread((data) => {
  const byRoot = new Map<string, { turns: Map<string, TurnEvidence>; latest: string | null }>();
  return (workspaceRoot: string) => {
    let read = byRoot.get(workspaceRoot);
    if (!read) {
      const groups = groupsOf(data);
      const turns = keptEvidence(Object.values(data.runs), groups, { workspaceRoot });
      byRoot.set(workspaceRoot, (read = { turns, latest: latestTurn(turns, groups) }));
    }
    return read;
  };
});

/** What a member's run did, and whether it is the last one that did something; read once per thread for all its answers. */
export function runEvidence(data: ThreadData, runId: string, workspaceRoot: string) {
  const { turns, latest } = turnsOf(data)(workspaceRoot);
  return { turn: turns.get(runId), latest: latest === runId };
}

/** The helpers called in these runs, and what was recorded between them (what cuts them into teams): what is written after the last one changes nothing. */
export function useHelperItems(threadId: string, runIds: readonly string[]): TurnItem[] {
  return useApp(
    useShallow((state) => {
      const data = state.threadData[threadId];
      if (!data) return [];
      return runIds.flatMap((runId) => {
        const items = groupsOf(data).get(runId) ?? [];
        const places = items.flatMap((item) => (item.type === "subagent" ? [item.ordinal] : []));
        const [first, last] = [Math.min(...places), Math.max(...places)];
        return items.filter((item) => item.type === "subagent" || (item.ordinal > first && item.ordinal < last));
      });
    }),
  );
}
