import { promises as fs } from "node:fs";
import path from "node:path";
import { botThreadOwner, type BotThread } from "./auto-update.mts";
import type { Bot } from "./main-bot.mts";
import type { T3Client } from "./t3rpc.mts";
import { botMessages, recentTimes, TALK_WINDOW_MS } from "./bot-talk.mts"; // When each message arrived, for the Bot map's ranges
import { replaceFile } from "./safe-write.mts"; // Never through a link a bot put at a fixed name

type MapBot = Pick<Bot, "slug" | "projectId" | "mainThreadId"> & { hidden?: boolean; adopted?: boolean };
type MapThread = Pick<BotThread, "id" | "projectId" | "lineage"> & { tags?: readonly string[] | null }; // Tags tell a Bot's chat
type MapItem = {
  id?: string;
  messageId?: string;
  type?: string;
  senderThreadId?: unknown;
  startedAt?: unknown;
  updatedAt?: unknown;
};
type ItemRow = (MapItem & { item?: MapItem | null }) | null;
type Messages = Record<string, string>;
/**
 * `times` is when each message arrived (message id to ISO time). A receiver saved before times existed has none,
 * so it is read in full (never from its cursor) until a pass saves it with its times, across restarts too.
 */
type Receiver = { sequence: number; messages: Messages; times?: Messages };
type ThreadRead = Receiver & { full: boolean };
type State = { receivers: Record<string, Receiver>; senders: Record<string, MapThread> };
type Edge = { from: string; to: string; count: number };

const REFRESH_MS = 60_000;
// a full read (an untimed receiver) that fails waits before the next try, doubling up to 6 h, so a huge thread that
// keeps timing out isn't scanned from the start on every refresh.
const FULL_RETRY_MS = 5 * 60_000;
const FULL_RETRY_MAX_MS = 6 * 60 * 60_000;
const READ_TIMEOUT_MS = 120_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isOptionalString(value: unknown) {
  return value == null || typeof value === "string";
}

function isState(value: unknown): value is State {
  return (
    isRecord(value) &&
    isRecord(value.receivers) &&
    isRecord(value.senders) &&
    Object.values(value.receivers).every(
      (receiver) =>
        isRecord(receiver) &&
        Number.isSafeInteger(receiver.sequence) &&
        isRecord(receiver.messages) &&
        Object.values(receiver.messages).every((id) => typeof id === "string") &&
        (receiver.times === undefined ||
          (isRecord(receiver.times) && Object.values(receiver.times).every((at) => typeof at === "string"))),
    ) &&
    Object.values(value.senders).every(
      (sender) =>
        isRecord(sender) &&
        typeof sender.id === "string" &&
        isOptionalString(sender.projectId) &&
        (sender.lineage == null ||
          (isRecord(sender.lineage) &&
            isOptionalString(sender.lineage.rootThreadId) &&
            isOptionalString(sender.lineage.parentThreadId))),
    )
  );
}

export function aggregateBotEdges(bots: MapBot[], senders: State["senders"], receivers: State["receivers"]): Edge[] {
  const owner = botThreadOwner(bots);
  const edges = new Map<string, Edge>();
  for (const { slug: to, mainThreadId } of bots) {
    const receiver = mainThreadId && receivers[mainThreadId];
    if (!receiver) continue;
    for (const id of Object.values(receiver.messages)) {
      const from = owner(senders[id] ?? { id })?.slug;
      if (!from || from === to) continue;
      const key = `${from}:${to}`;
      const edge = edges.get(key);
      if (edge) edge.count++;
      else edges.set(key, { from, to, count: 1 });
    }
  }
  return [...edges.values()];
}

function collectMessage(messages: Map<string, string>, times: Map<string, string>, row: ItemRow) {
  const item = row?.item ?? row;
  const messageId = item?.messageId ?? item?.id;
  if (item?.type === "user_message" && typeof messageId === "string" && typeof item.senderThreadId === "string") {
    messages.set(messageId, item.senderThreadId);
    const at = item.startedAt ?? item.updatedAt; // The same time the exchange view shows
    if (typeof at === "string") times.set(messageId, at);
  }
}

export async function readBotMapThread(
  client: Pick<T3Client, "stream">,
  threadId: string,
  afterSequence?: number,
): Promise<ThreadRead> {
  let stream: ReturnType<T3Client["stream"]> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<ThreadRead>((resolve, reject) => {
      let sequence = afterSequence;
      const messages = new Map<string, string>();
      const times = new Map<string, string>();
      timer = setTimeout(() => reject(new Error("T3 thread read timed out")), READ_TIMEOUT_MS);
      stream = client.stream(
        "orchestration.subscribeThread",
        {
          threadId,
          afterSequence,
          requestCompletionMarker: true,
          acceptBoundedSnapshot: false,
        },
        (frame) => {
          if (frame.kind === "snapshot") {
            const rows = frame.projection?.turnItems ?? frame.projection?.visibleTurnItems;
            if (frame.hasMoreHistory || !Array.isArray(rows) || !Number.isSafeInteger(frame.snapshotSequence)) {
              reject(new Error("T3 did not send a complete thread snapshot"));
              return;
            }
            messages.clear();
            times.clear();
            for (const row of rows) collectMessage(messages, times, row);
            resolve({
              sequence: frame.snapshotSequence,
              full: true,
              messages: Object.fromEntries(messages),
              times: Object.fromEntries(times),
            });
          } else if (frame.kind === "event" && sequence !== undefined && Number.isSafeInteger(frame.sequence)) {
            sequence = Math.max(sequence, frame.sequence);
            if (frame.event?.type === "turn-item.updated") collectMessage(messages, times, frame.event.payload);
          } else if (frame.kind === "synchronized" && sequence !== undefined) {
            resolve({
              sequence,
              full: false,
              messages: Object.fromEntries(messages),
              times: Object.fromEntries(times),
            });
          }
        },
      );
      void stream.done.then(() => reject(new Error("T3 ended the thread read before catch-up")), reject);
    });
  } finally {
    clearTimeout(timer);
    try {
      stream?.cancel();
    } catch {}
  }
}

export function createBotMap({
  file,
  bots,
  threads,
  readThread,
  log = () => {},
  now = Date.now,
}: {
  file: string;
  bots: () => Promise<MapBot[]>;
  threads: () => Promise<MapThread[]>;
  readThread: (threadId: string, afterSequence?: number) => Promise<ThreadRead>;
  log?: (message: string, error: unknown) => void;
  now?: () => number; // The clock that ages the saved times out
}) {
  let state: Promise<State> | undefined;
  let pending: Promise<void> | undefined;
  let refreshedAt = 0;
  const failedFull = new Map<string, { failures: number; nextAt: number }>(); // Full reads that failed, and when to try again

  function load(): Promise<State> {
    return (state ??= fs.readFile(file, "utf8").then(
      (raw) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {}
        if (isState(parsed)) return parsed;
        log("Bot Map could not load its saved state", "Invalid JSON or state shape");
        return { receivers: {}, senders: {} };
      },
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return { receivers: {}, senders: {} };
        state = undefined;
        throw error;
      },
    ));
  }

  async function save(next: State) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await replaceFile(file, JSON.stringify(next) + "\n", 0o600);
    state = Promise.resolve(next);
  }

  const visibleBots = async () => (await bots()).filter((bot) => !bot.hidden);
  function refresh(roster?: MapBot[]): Promise<void> {
    return (pending ??= (async () => {
      let current = await load();
      const visible = roster ?? (await visibleBots());
      const mainThreads = new Set(visible.flatMap((bot) => (bot.mainThreadId ? [bot.mainThreadId] : [])));
      if (!mainThreads.size) return;
      for (const threadId of failedFull.keys()) if (!mainThreads.has(threadId)) failedFull.delete(threadId); // Forget the waits of Bots that left
      const shell = await threads().catch((error) => {
        log("Bot Map could not read sender threads", error);
        return [];
      });
      const byThread = new Map(shell.map(({ id, projectId, lineage, tags }) => [id, { id, projectId, lineage, tags }])); // tags
      const senderDetails = (receivers: State["receivers"]) => {
        const senders = { ...current.senders };
        for (const { messages } of Object.values(receivers)) {
          for (const id of Object.values(messages)) {
            const thread = byThread.get(id);
            if (thread) senders[id] = thread;
          }
        }
        return senders;
      };
      for (const threadId of mainThreads) {
        const previous = current.receivers[threadId];
        const full = !previous?.times;
        const waiting = failedFull.get(threadId);
        if (full && waiting && now() < waiting.nextAt) continue;
        try {
          const next = await readThread(threadId, previous?.times ? previous.sequence : undefined); // Untimed reads in full
          // a time older than the longest range the app shows is dropped; its message still counts all-time.
          const times = recentTimes(next.full ? next.times : { ...previous?.times, ...next.times }, now());
          const aged = Object.keys(times ?? {}).length !== Object.keys(previous?.times ?? {}).length;
          if (!next.full && next.sequence === previous?.sequence && !Object.keys(next.messages).length && !aged)
            continue;
          const messages = next.full ? next.messages : { ...previous?.messages, ...next.messages };
          const receivers = {
            ...current.receivers,
            [threadId]: { sequence: next.sequence, messages, times: times ?? {} },
          };
          const updated = { receivers, senders: senderDetails(receivers) };
          await save(updated);
          current = updated;
          failedFull.delete(threadId);
        } catch (error) {
          log(`Bot Map could not refresh thread ${threadId}`, error);
          if (full) {
            // Wait before scanning this thread from the start again
            const failures = (failedFull.get(threadId)?.failures ?? 0) + 1;
            failedFull.set(threadId, {
              failures,
              nextAt: now() + Math.min(FULL_RETRY_MS * 2 ** (failures - 1), FULL_RETRY_MAX_MS),
            });
          }
        }
      }
      const senders = senderDetails(current.receivers);
      if (JSON.stringify(senders) !== JSON.stringify(current.senders)) await save({ ...current, senders });
    })()
      .catch((error) => log("Bot Map refresh failed", error))
      .finally(() => {
        refreshedAt = Date.now();
        pending = undefined;
      }));
  }

  async function snapshot() {
    const [visible, current] = await Promise.all([visibleBots(), load()]);
    if (Date.now() - refreshedAt >= REFRESH_MS) void refresh(visible);
    // a Bot is still being counted until its thread has been read, and again when it only has the old, untimed state.
    const unread = visible.filter((bot) => bot.mainThreadId && !current.receivers[bot.mainThreadId]?.times);
    return { visible, current, unread: unread.map((bot) => bot.slug) };
  }

  return {
    refresh: () => refresh(),
    async read() {
      const { visible, current } = await snapshot();
      return {
        edges: aggregateBotEdges(visible, current.senders, current.receivers),
        unread: visible
          .filter((bot) => bot.mainThreadId && !current.receivers[bot.mainThreadId])
          .map((bot) => bot.slug),
      };
    },
    /** Every Bot-to-Bot message of the last 31 days with the time it arrived, for the Bot map's 24 h, 7 and 30 day ranges. */
    async talk(now = Date.now()) {
      const { visible, current, unread } = await snapshot();
      return { messages: botMessages(visible, current.senders, current.receivers, now - TALK_WINDOW_MS), unread };
    },
  };
}
