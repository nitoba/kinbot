// fork: a chat's context reading for the components (#65): what the meter shows, whether T3 is writing a summary, and
// whether a turn is running (summarizing waits for it). It derives from the store's thread data and nothing else.
import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { useApp } from "../../store";
import { isActiveRun } from "../transcript";
import { readContext, summarizingOf, type ContextReading, type Summarizing } from "./contextUsage";

export type ChatContext = {
  reading: ContextReading;
  summarizing: Summarizing;
  /** A turn of the chat is running: "Summarize" is available after it. */
  busy: boolean;
  /** Painted from this device's copy, not live. */
  stale: boolean;
};

const IDLE: Summarizing = { state: "idle" };

export function useChatContext(threadId: string | null | undefined): ChatContext {
  const data = useApp((state) => (threadId ? state.threadData[threadId] : undefined));
  const items = data?.items;
  const runs = data?.runs;
  const usage = data?.usage;
  return useMemo(() => {
    const itemList = Object.values(items ?? {});
    const runList = Object.values(runs ?? {});
    return {
      reading: readContext(usage, itemList, runList),
      summarizing: itemList.length || runList.length ? summarizingOf(itemList, runList) : IDLE,
      busy: runList.some((run) => isActiveRun(run)),
      stale: data?.stale === true,
    };
    // `data` itself changes on every patch; the three records are what the reading reads.
  }, [items, runs, usage, data?.stale]);
}

/** A room's members, each with the reading of the thread the room keeps for it (RoomView already watches those threads). */
export function useMemberContexts(
  members: readonly { slug: string; name: string; threadId: string | null; removed?: boolean }[],
): { slug: string; name: string; reading: ContextReading }[] {
  const live = members.filter((member) => member.threadId && !member.removed);
  const datas = useApp(useShallow((state) => live.map((member) => state.threadData[member.threadId!])));
  return live.map((member, index) => {
    const data = datas[index];
    return {
      slug: member.slug,
      name: member.name,
      reading: readContext(data?.usage, Object.values(data?.items ?? {}), Object.values(data?.runs ?? {})),
    };
  });
}
