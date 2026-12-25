// What T3 doesn't keep for a conversation: the roster preview, which its wire
// projection always nulls, plus reactions and the voice call log.
import { promises as fs } from "node:fs";
import path from "node:path";
import { roomMessage } from "./room-preamble.mts";
import { firstRead } from "./first-read.mts";
import { replaceFile } from "./safe-write.mts"; // Never through a link a bot put at a fixed name
import { isSilentRoutinePass } from "../shared/routine-pass.mts";
import { didWork, fromPerson } from "../shared/turn.mts"; // What the latest turn was and did (#57)
import { readLocationAnswerId } from "../shared/location-answer.mts";
import { tr } from "./owner-language.mts";
import { originRun } from "../shared/reserve.mts";
import { scheduledIn } from "../shared/scheduled-message.mts";

const THREAD_ID = /^[\w:%.-]{1,300}$/;
const ITEM_ID = /^[\w:%.-]{1,600}$/;
const EMOJI =
  /^(?=.*[\p{Extended_Pictographic}\p{Regional_Indicator}])[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Component}‍️]{1,16}$/u;
const MAX_STAMPS = 200;

/** One turn item of T3's thread projection, as far as the preview reads it. */
export type TurnItem = {
  ordinal: number;
  type?: string;
  status?: string;
  toolName?: string;
  completedAt?: string | null;
  startedAt?: string | null;
  updatedAt?: string | null;
  text?: unknown;
  /** An assistant reply T3 is still writing. */
  streaming?: boolean;
  attachments?: unknown[] | null;
  questions?: unknown;
  input?: unknown;
  /** What the turn item says about who wrote a message and which run it belongs to. */
  runId?: string | null;
  messageId?: string | null;
  createdBy?: string | null;
  creationSource?: string | null;
  senderThreadId?: string | null;
  scheduledTaskId?: string | null;
};
/** T3's `orchestration.getThreadProjection` result; rows are either the item or `{ item }`. */
export type ThreadProjection = {
  visibleTurnItems?: ProjectionRow[] | null;
  turnItems?: ProjectionRow[] | null;
  /** The message rows carry the routine that sent them; newer projections only. */
  messages?: ProjectionMessage[] | null;
  runs?: ProjectionRun[] | null;
  subagents?:
    | {
        status?: unknown;
        completedAt?: string | null;
        updatedAt?: string;
        remoteChild?: { stoppedThere?: boolean } | null;
      }[]
    | null;
};
type ProjectionRow = (Partial<TurnItem> & { item?: TurnItem | null }) | null | undefined;
type ProjectionMessage = { id?: unknown; runId?: unknown; scheduledTaskId?: unknown };
type ProjectionRun = { id?: unknown; userMessageId?: unknown; requestedAt?: unknown };
export type Preview = {
  kind: "text" | "attachment" | "question" | "sent";
  role: "user" | "assistant";
  text: string;
  at: string | null;
  /** Set when the newest run was sent by a routine: the message it dispatched is that task's. */
  routine?: { taskId: string; runId: string };
  /** The routine that created the conversation, even after a manual follow-up. */
  routineOrigin?: { taskId: string; runId: string };
  remoteWork?: { kind: "active" } | { kind: "done"; at: string };
  /** The full assistant reply was a quiet "(pass)"; `text` is shortened and flattened, so it can't tell. */
  pass?: true;
  /** (#57) About the newest run, for "finished without replying": whose message it answered and whether the bot did anything. */
  turn?: { fromPerson: boolean; worked: boolean };
};
export type NameFor = (threadId: string) => string | null | undefined;
type VoiceCall = { at: string; seconds: number };
type ThreadState = { reactions: Record<string, string[]>; voiceCalls: VoiceCall[] };

const toolName = (item: TurnItem) =>
  String(item.toolName ?? "")
    .split(/__|\./)
    .at(-1);
// Tool inputs and questions are T3's JSON, read loosely.
function parsed(value: unknown): any {
  if (typeof value !== "string") return value ?? {};
  try {
    return JSON.parse(value);
  } catch {
    return {};
  }
}

/** (#65) The first message of "Start fresh with a link back", the block and nothing after it (web: continuation.ts). */
const CONTINUED = /^<continued-from thread="[\w:%.-]{1,300}" title="([^"\n]*)">\n[\s\S]*?\n<\/continued-from>\s*/;

/** One line of Markdown as it reads, without its syntax or T3's hidden context. */
/** How long a preview is. */
const PREVIEW_MAX = 200;
/**
 * (#180) How much of a message a preview keeps until it is masked: the cut to `PREVIEW_MAX` comes after the mask, so it never cuts a
 * secret into a piece the mask can't recognise.
 */
const PREVIEW_READ = 2000;
/** A masked preview cut to its length, before a mark rather than through one. */
function cutPreview(text: string): string {
  if (text.length <= PREVIEW_MAX) return text;
  const cut = text.slice(0, PREVIEW_MAX);
  const open = cut.lastIndexOf("⟦");
  return (open > cut.lastIndexOf("⟧") ? cut.slice(0, open) : cut).trimEnd();
}

export function previewText(value: unknown, max = PREVIEW_MAX): string {
  return String(value ?? "")
    .replace(/^Ultrathink:\s*/i, "")
    .replace(/^(?:<chat-reference [^>]*>[\s\S]*?<\/chat-reference>\s*)+/, "") // @conversation chips
    .replace(/^<reply-context(?:\s[^>]*)?>[\s\S]*?<\/reply-context>\s*/, "")
    .replace(/<\/?voice-note(?:\s[^>]*)?>/g, "") // (#298) a voice message reads as its words
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\s*<t3-thread:[^>]*>/g, "")
    .replace(/^From [^:\n]{1,80}:\s*/, "")
    .replace(/```[^\n]*\n?/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+])\s+/gm, "")
    .replace(/(\*\*|__|`)/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function routineForRun(projection: ThreadProjection | null | undefined, run: ProjectionRun | undefined) {
  if (typeof run?.id !== "string" || !run.id) return null;
  const from = originRun(projection?.runs ?? [], run); // (#423)
  const message = (projection?.messages ?? []).find(
    (item) =>
      item &&
      (item.runId === from.id || (typeof from.userMessageId === "string" && item.id === from.userMessageId)) &&
      typeof item.scheduledTaskId === "string" &&
      item.scheduledTaskId,
  );
  const taskId = message
    ? message.scheduledTaskId
    : (projection?.messages ?? []).some((one) => one?.id === from.userMessageId)
      ? null
      : scheduledIn(from.userMessageId); // T3 leaves older messages out
  return typeof taskId === "string" ? { taskId, runId: run.id } : null;
}

/**
 * The newest thing a person would recognize in this conversation, or null when it has none. `room`: a room member's
 * thread, whose user messages are the room's framed prompts.
 */
export function latestPreview(
  projection: ThreadProjection | null | undefined,
  nameFor: NameFor = () => null,
  room = false,
): Preview | null {
  const rows = projection?.visibleTurnItems ?? projection?.turnItems ?? [];
  const items = (rows.map((row) => row?.item ?? row).filter(Boolean) as TurnItem[]).sort(
    (a, b) => b.ordinal - a.ordinal,
  );
  const runs = (projection?.runs ?? [])
    .filter((run) => typeof run?.id === "string" && run.id)
    .sort((a, b) => String(a.requestedAt ?? "").localeCompare(String(b.requestedAt ?? "")));
  const routine = routineForRun(projection, runs.at(-1));
  const routineOrigin = routineForRun(projection, runs[0]);
  const remoteAgents = routineOrigin ? (projection?.subagents?.filter((agent) => agent?.remoteChild) ?? []) : [];
  const active = remoteAgents.some(
    (agent) =>
      !agent.remoteChild?.stoppedThere &&
      typeof agent.status === "string" &&
      ["pending", "preparing", "queued", "starting", "running", "waiting"].includes(agent.status),
  );
  const latestFinish = remoteAgents
    .flatMap((agent) => {
      if (
        typeof agent.status !== "string" ||
        !["completed", "failed", "cancelled", "interrupted", "rolled_back"].includes(agent.status)
      )
        return [];
      const at = agent.completedAt ?? agent.updatedAt;
      return at && Number.isFinite(Date.parse(at)) ? [at] : [];
    })
    .sort()
    .at(-1);
  const remoteWork: Preview["remoteWork"] = active
    ? { kind: "active" }
    : latestFinish
      ? { kind: "done", at: latestFinish }
      : undefined;
  // The newest run, as the person sees it. A room's prompts are framed by the room, never typed by the person.
  const latestRun = runs.at(-1);
  const everything = (
    (projection?.turnItems ?? projection?.visibleTurnItems ?? [])
      .map((row) => row?.item ?? row)
      .filter(Boolean) as TurnItem[]
  ).sort((a, b) => b.ordinal - a.ordinal);
  const started = latestRun
    ? everything.find(
        (item) =>
          item.type === "user_message" &&
          (item.runId === latestRun.id ||
            (typeof latestRun.userMessageId === "string" && item.messageId === latestRun.userMessageId)),
      )
    : undefined;
  const turn =
    latestRun && typeof latestRun.id === "string"
      ? { fromPerson: !room && !!started && fromPerson(started) && !routine, worked: didWork(everything, latestRun.id) }
      : undefined;
  const withRoutine = (preview: Preview): Preview => ({
    ...preview,
    ...(routine ? { routine } : {}),
    ...(routineOrigin ? { routineOrigin } : {}),
    ...(remoteWork ? { remoteWork } : {}),
    ...(turn ? { turn } : {}),
  });
  for (const item of items) {
    const at = item.completedAt ?? item.startedAt ?? item.updatedAt ?? null;
    if (
      item.type === "user_message" &&
      String(item.text ?? "")
        .trim()
        .toLowerCase() === "/compact" &&
      !item.attachments?.length
    )
      continue; // (#65) a summary request is no message to preview
    // (#303) A location answer's coordinates go with that message only: the preview, which the gateway and the page both
    // keep, says what happened, never where.
    const location = item.type === "user_message" && fromPerson(item) ? readLocationAnswerId(item.messageId) : null;
    if (location)
      return withRoutine({
        kind: "text",
        role: "user",
        text: tr(location.choice === "no" ? "location.declined.title" : "location.sent.title"),
        at,
      });
    const continued = item.type === "user_message" && fromPerson(item) ? CONTINUED.exec(String(item.text ?? "")) : null; // (#65) Only the person's own block, alone
    if (continued && continued[0].length === String(item.text).length)
      return withRoutine({ kind: "text", role: "user", text: `Continued from ${continued[1]}`.slice(0, 200), at });
    if (item.type === "user_message" || item.type === "assistant_message") {
      const role = item.type === "user_message" ? "user" : "assistant";
      const framed = room && role === "user" ? roomMessage(String(item.text ?? "")) : null;
      const words = previewText(framed ? framed.words : item.text, PREVIEW_READ);
      const text = words && framed?.fromKey ? `${framed.fromKey}: ${words}` : words; // a program's, never the person's
      if (text)
        return withRoutine({
          kind: "text",
          role,
          text,
          at,
          ...(role === "assistant" && typeof item.text === "string" && isSilentRoutinePass(item.text)
            ? { pass: true as const }
            : {}),
        });
      if (item.attachments?.length) return withRoutine({ kind: "attachment", role, text: "Attachment", at });
    } else if (item.type === "user_input_request") {
      const text = previewText(parsed(item.questions)?.[0]?.question, PREVIEW_READ);
      if (text) return withRoutine({ kind: "question", role: "assistant", text, at });
    } else if (item.type === "dynamic_tool" && item.status === "completed" && toolName(item) === "t3_thread_send") {
      const input = parsed(item.input);
      const text = previewText(input.message, PREVIEW_READ);
      if (text)
        return withRoutine({
          kind: "sent",
          role: "assistant",
          text: `Messaged ${nameFor(input.threadId) ?? "a Bot"}: ${text}`,
          at,
        });
    }
  }
  return null;
}

/** A projection with the text of each item T3 is still streaming passed through `hold`. */
function heldBack(projection: ThreadProjection | null | undefined, hold: (text: string) => string) {
  if (!projection) return projection;
  const held = <T extends Partial<TurnItem>>(item: T): T =>
    item.streaming === true && typeof item.text === "string" ? { ...item, text: hold(item.text) } : item;
  const rows = (list: ProjectionRow[] | null | undefined) =>
    list?.map((row) => (!row ? row : row.item ? { ...row, item: held(row.item) } : held(row)));
  return { ...projection, turnItems: rows(projection.turnItems), visibleTurnItems: rows(projection.visibleTurnItems) };
}

/** Previews are recomputed only for threads whose `updatedAt` stamp moved. */
export function createThreadPreviews({
  projection,
  nameFor,
  roomThreads = async () => new Set(),
  concurrency = 4,
  mask = (value) => value,
  hold = (text) => text,
}: {
  /** (#179) A reply still streaming, as a preview may read it: its tail that could be the start of a secret left out (`holdTail`). */
  hold?: (text: string) => string;
  /** (#67) What a preview may say: a secret a bot printed comes out as a mark (`createMasker().maskValue`). The cache keeps the text as read, so a secret saved later is masked at once. */
  mask?: <T>(value: T) => T;
  projection: (threadId: string) => Promise<ThreadProjection | null | undefined>;
  nameFor: () => Promise<NameFor>;
  /** The room member threads (room-preamble.mts `roomThreadIds`). */
  roomThreads?: () => Promise<ReadonlySet<string>>;
  concurrency?: number;
}): (stamps: unknown) => Promise<Record<string, Preview>> {
  const cache = new Map<string, { stamp: string; preview: Preview | null }>();
  const load = async (threadId: string, stamp: string) => {
    const preview = latestPreview(
      heldBack(await projection(threadId), hold),
      await nameFor(),
      (await roomThreads()).has(threadId),
    );
    cache.set(threadId, { stamp, preview });
  };
  return async (stamps: unknown) => {
    if (!stamps || typeof stamps !== "object" || Array.isArray(stamps))
      throw Object.assign(new Error("stamps must be an object"), { status: 400 });
    const entries = Object.entries(stamps);
    if (entries.length > MAX_STAMPS || entries.some(([id, stamp]) => !THREAD_ID.test(id) || typeof stamp !== "string"))
      throw Object.assign(new Error("invalid stamps"), { status: 400 });
    const stale = entries.filter(([id, stamp]) => cache.get(id)?.stamp !== stamp);
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(concurrency, stale.length) }, async () => {
        while (next < stale.length) {
          const [id, stamp] = stale[next++];
          // A failed thread keeps its earlier preview and is retried with the next request.
          await load(id, stamp).catch(() => {});
        }
      }),
    );
    return Object.fromEntries(
      Object.entries(
        mask(
          Object.fromEntries(
            entries.flatMap(([id, stamp]) =>
              cache.get(id)?.stamp === stamp && cache.get(id)?.preview ? [[id, cache.get(id)!.preview!]] : [],
            ),
          ),
        ),
      ).map(([id, preview]) => [id, { ...preview, text: cutPreview(preview.text) }]),
    );
  };
}

function checked(value: unknown, pattern: RegExp, label: string): string {
  if (typeof value !== "string" || !pattern.test(value))
    throw Object.assign(new Error(`invalid ${label}`), { status: 400 });
  return value;
}

export function createThreadMeta({ file, now = () => new Date().toISOString() }: { file: string; now?: () => string }) {
  let state: Record<string, ThreadState> | null = null;
  let writes = Promise.resolve();
  const read = firstRead(() => state, readStore);
  async function readStore(): Promise<Record<string, ThreadState>> {
    try {
      state = JSON.parse(await fs.readFile(file, "utf8")) as Record<string, ThreadState>;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      state = {};
    }
    return state;
  }
  const save = () => {
    const text = JSON.stringify(state, null, 2) + "\n";
    writes = writes
      .catch(() => {})
      .then(async () => {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await replaceFile(file, text);
      });
    return writes;
  };
  // Only called after read(), so `state` is loaded.
  const view = (threadId: string) => ({
    reactions: state![threadId]?.reactions ?? {},
    voiceCalls: (state![threadId]?.voiceCalls ?? []).filter(
      (call) => Number.isFinite(call.seconds) && call.seconds >= 10,
    ),
  });
  const thread = (threadId: string) => (state![threadId] ??= { reactions: {}, voiceCalls: [] });
  return {
    async get(threadId: string) {
      await read();
      return view(checked(threadId, THREAD_ID, "thread"));
    },
    async toggleReaction({ threadId, itemId, emoji }: { threadId: string; itemId: string; emoji: string }) {
      checked(threadId, THREAD_ID, "thread");
      checked(itemId, ITEM_ID, "message");
      checked(emoji, EMOJI, "reaction");
      await read();
      const { reactions } = thread(threadId);
      const current = reactions[itemId] ?? [];
      const next = current.includes(emoji) ? current.filter((value) => value !== emoji) : [...current, emoji];
      if (next.length) reactions[itemId] = next;
      else delete reactions[itemId];
      await save();
      return view(threadId);
    },
    async addVoiceCall({ threadId, seconds }: { threadId: string; seconds: number }) {
      checked(threadId, THREAD_ID, "thread");
      if (!Number.isFinite(seconds) || seconds < 0 || seconds > 86_400)
        throw Object.assign(new Error("invalid duration"), { status: 400 });
      await read();
      thread(threadId).voiceCalls.push({ at: now(), seconds: Math.round(seconds) });
      await save();
      return view(threadId);
    },
  };
}
