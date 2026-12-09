// The Bot map's exchanges, read from the three sources (`lib/kinbot/botTalkApi.ts`) and turned into one list.
// A source that fails keeps what it last showed and the page says so ("Couldn't load exchanges · Retry"); the org chart
// itself never waits on any of it.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { discussionExchanges, messageExchanges, roundtableExchanges, type Exchange } from "../../lib/kinbot/botTalk";
import { loadBotTalk, type TalkSnapshot, type TalkSource } from "../../lib/kinbot/botTalkApi";
import type { Bot } from "../../lib/types";
import { useApp } from "../../store";

const SETTLED_MS = 60_000;
/** While the gateway is still counting a bot's messages the numbers can grow, so ask again soon. */
const COUNTING_MS = 5_000;

export type BotTalk = {
  exchanges: Exchange[];
  /** loading: nothing read yet. ready: every source answered. partial: some failed. failed: every one did. */
  status: "loading" | "ready" | "partial" | "failed";
  failed: TalkSource[];
  /** Bots the gateway is still counting messages for. */
  unread: string[];
  retry: () => void;
  now: number;
};

export function useBotTalk(bots: readonly Bot[]): BotTalk {
  const [snapshot, setSnapshot] = useState<TalkSnapshot | null>(null);
  const [failed, setFailed] = useState<TalkSource[] | null>(null);
  const pollNow = useRef<() => void>(() => {});
  const [now, setNow] = useState(Date.now);
  const threads = useApp((state) => state.threads);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let reading = false;
    const poll = async () => {
      if (reading) return;
      reading = true;
      const at = Date.now();
      const next = await loadBotTalk(at, controller.signal).catch(() => null);
      reading = false;
      if (controller.signal.aborted) return;
      if (next) {
        // A source that failed this time keeps its last answer, so a blip never blanks a line.
        setSnapshot((previous) => ({
          messages: next.failed.includes("messages") ? (previous?.messages ?? []) : next.messages,
          unread: next.unread,
          rooms: next.failed.includes("rooms") ? (previous?.rooms ?? []) : next.rooms,
          roundtables: next.failed.includes("rooms") ? (previous?.roundtables ?? []) : next.roundtables,
          failed: next.failed,
        }));
        setFailed(next.failed);
      } else setFailed(["messages", "rooms"]);
      setNow(Date.now());
      timer = setTimeout(poll, next?.unread.length ? COUNTING_MS : SETTLED_MS);
    };
    pollNow.current = () => {
      clearTimeout(timer);
      void poll();
    };
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, []);

  const mainThreads = useMemo(
    () => new Set(bots.flatMap((bot) => (bot.mainThreadId ? [bot.mainThreadId] : []))),
    [bots],
  );
  const exchanges = useMemo(
    () =>
      snapshot
        ? [
            ...messageExchanges(snapshot.messages, (id) => threads[id]?.title, mainThreads),
            ...discussionExchanges(snapshot.rooms),
            ...roundtableExchanges(snapshot.roundtables),
          ]
        : [],
    [snapshot, threads, mainThreads],
  );
  const retry = useCallback(() => {
    setFailed(null);
    pollNow.current();
  }, []);
  const status =
    failed === null ? "loading" : failed.length === 0 ? "ready" : failed.length === 2 ? "failed" : "partial";
  return { exchanges, status, failed: failed ?? [], unread: snapshot?.unread ?? [], retry, now };
}
