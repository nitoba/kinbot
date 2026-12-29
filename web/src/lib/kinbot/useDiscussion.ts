// One discussion, loaded the way the channel is. A discussion is a child room, so its room comes from
// `GET /api/rooms/:id` and its replies live in its participants' own threads, read with the same line and card
// functions the channel uses (`roomLines`, `roomCards`, `delegatedRows`) and watched the same way.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { deadline, GATEWAY_PATIENCE_MS } from "../../store/context";
import { useApp, watchThread } from "../../store";
import { fetchRoom, sendRoomMessage as sendRoomMessageApi, type RoomView } from "../rooms";
import { roomCards } from "../roomCards";
import { delegatedRows, roomLines } from "../roomDelegation";
import { handoffs } from "./roomDiscussions";
import { keepParts } from "../sameParts";
import { threadsRead, useRoomThreads } from "./roomThreads";
import { useKept } from "./threadParts";
import { t } from "../i18n.ts";

export type DiscussionLoad =
  | { status: "loading" }
  | { status: "ready"; room: RoomView }
  | { status: "gone" }
  | { status: "error"; message: string; room: RoomView | null };

/**
 * `version` is anything that changes when the channel list says the discussion moved (a reply, a state): the room is
 * read again then. While it has a turn in flight it is also read every 2 s, in case the list's event was missed.
 */
export function useDiscussion(id: string, version: string) {
  const [load, setLoad] = useState<DiscussionLoad>({ status: "loading" });
  const [reading, setReading] = useState(0);
  const latest = useRef(0);
  const room = load.status === "ready" ? load.room : load.status === "error" ? load.room : null;

  const read = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const next = await fetchRoom(id, deadline(GATEWAY_PATIENCE_MS));
      if (mine !== latest.current) return;
      // Most reads find what is on screen: the same object, so nothing is drawn again.
      setLoad((previous) => {
        const before = previous.status === "ready" || previous.status === "error" ? previous.room : null;
        const kept = keepParts(before, next);
        return previous.status === "ready" && previous.room === kept ? previous : { status: "ready", room: kept };
      });
    } catch (cause) {
      if (mine !== latest.current) return;
      if ((cause as { status?: number })?.status === 404) return setLoad({ status: "gone" });
      setLoad((previous) => ({
        status: "error",
        message: cause instanceof Error ? cause.message : t("sm.discussionFailed"),
        room: previous.status === "ready" ? previous.room : previous.status === "error" ? previous.room : null,
      }));
    }
  }, [id]);

  useEffect(() => {
    setLoad({ status: "loading" });
  }, [id]);
  useEffect(() => {
    void read();
  }, [read, version, reading]);

  const busy = room?.turns.some((turn) => turn.status === "running" || turn.status === "queued") ?? false;
  useEffect(() => {
    if (!busy) return;
    const timer = window.setInterval(() => void read(), 2000);
    return () => window.clearInterval(timer);
  }, [busy, read]);

  // The same subscription the channel holds: watchThread feeds threadData for every participant's thread.
  const members = useKept(
    useMemo(
      () =>
        room ? [...room.members, ...(room.formerMembers ?? [])].map((member) => ({ ...member, lastTurnAt: null })) : [],
      [room],
    ),
  );
  const threadKey = members.flatMap((member) => (member.threadId ? [member.threadId] : [])).join("|");
  useEffect(() => {
    const unsubs = (threadKey ? threadKey.split("|") : []).map((threadId) => watchThread(threadId, false));
    return () => {
      for (const unsubscribe of unsubs) unsubscribe();
    };
  }, [threadKey]);

  const threadData = useRoomThreads(threadKey ? threadKey.split("|") : []);
  const bots = useApp((s) => s.bots);
  const lines = useKept(
    useMemo(() => roomLines(members, room?.turns ?? [], threadData), [members, room?.turns, threadData]),
  );
  const delegated = useMemo(
    () => delegatedRows(members, room?.turns ?? [], threadData),
    [members, room?.turns, threadData],
  );
  const passed = useMemo(() => handoffs(members, room?.turns ?? [], lines), [members, room?.turns, lines]);
  const knownRuns = useMemo(
    () =>
      new Set([
        ...(room?.turns ?? []).flatMap((turn) => turn.runs.flatMap((run) => (run.runId ? [run.runId] : []))),
        ...delegated.flatMap((row) => row.chain.runIds),
      ]),
    [room?.turns, delegated],
  );
  const present = useMemo(() => room && { members: members.slice(0, room.members.length) }, [room, members]);
  const cards = useKept(
    useMemo(() => roomCards(present, threadData, bots, knownRuns), [present, threadData, bots, knownRuns]),
  );

  const send = useCallback(
    async (text: string, mentions: string[]) => {
      await sendRoomMessageApi(id, { text, mentions });
      setReading((count) => count + 1);
    },
    [id],
  );

  return {
    load,
    room,
    read: threadsRead(members, threadData),
    lines,
    passed,
    cards,
    send,
    retry: () => setReading((count) => count + 1),
  };
}
