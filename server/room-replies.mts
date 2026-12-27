// What each member bot answered in a room's turns, read from T3 by the gateway for a person who never reaches T3
// (organizations stage 2.5). The room keeps only its own record (the turns and, per member, the run that answered); the replies
// live in each member's thread. This reads those threads with the gateway's own token and keeps only what belongs to the room's
// recorded runs, reduced: the final words (masked), how the bot stands, the files it posted and a count of what it did.
//
// What never leaves here: a thread id, a run id, a user message (the room's framed prompt: the guidance, the other bots' lines,
// the memory the bot was handed), reasoning, a tool's input or output, a title or path a tool row carries, an approval's details
// (they go through `/api/rooms/:id/requests`), and anything from a thread's other chats.
import { SKILL_OFFER } from "./guest-turn-tools.mts";
import { createHash } from "node:crypto";
import type {
  PersonTurnView,
  ProgressKind,
  ReplyProgress,
  RoomFileView,
  TurnReplyView,
} from "../shared/room-people.mts";
import { chainReply, isPass, recordedRoomReply, type ChainRun, type ChainTask, type ReplyItem } from "./room-lines.mts";
import type { Room, RoomRun, RoomTurn } from "./rooms.mts";
import { continuedRun } from "../shared/reserve.mts";
import { unquiet } from "../shared/prompt-words.mts";

/** A bot's face, as the room's members show it. */
export type Face = { name: string; label?: string; color?: string; shape?: string; avatarImage?: string | null };

type Item = ReplyItem & {
  streaming?: boolean;
  toolName?: unknown;
  startedAt?: string | null;
  requestId?: unknown;
  /** A `user_input_request` row's questions. */
  questions?: unknown;
  /** An `error` row's. */
  failure?: { class?: unknown } | null;
};
type RunRow = ChainRun & { startedAt?: string | null; requestedAt?: string | null };
/** One member thread as T3's projection gives it (`orchestration.getThreadProjection`). */
export type ThreadRead = { runs: RunRow[]; items: Item[]; subagents: ChainTask[] };

// ---------- files ----------

/** The name a room's file is known by: opaque and stable for the room, and not T3's id (which names a thread). */
export function fileKey(roomId: string, attachmentId: string): string {
  return createHash("sha256").update(`kinbot-room-file\0${roomId}\0${attachmentId}`).digest("hex").slice(0, 32);
}
export const FILE_KEY = /^[0-9a-f]{32}$/;
/** A private chat's id starts with `dm_` (private-chats.mts): its files are served under `/api/dm`, never under the rooms'. */
export const PRIVATE_CHAT_ID = /^dm_[a-f0-9]{10}$/;
const fileUrl = (roomId: string, key: string) =>
  `/api/${PRIVATE_CHAT_ID.test(roomId) ? "dm" : "rooms"}/${roomId}/files/${key}`;

/** A file name that is only a name: no folders, no control characters. */
export function plainName(value: unknown): string {
  const text = typeof value === "string" ? unquiet(value) : "";
  const base = text.split(/[\\/]/).pop() ?? "";
  const clean = base
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  return clean && clean !== "." && clean !== ".." ? clean : "file";
}
const MIME = /^[a-z0-9][a-z0-9.+-]{0,60}\/[a-z0-9][a-z0-9.+-]{0,80}$/;

/** What a file attached to a message or a reply says of itself; null when it isn't one. */
export type RawFile = { id: string; type?: unknown; name?: unknown; mimeType?: unknown; sizeBytes?: unknown };
export function fileOf(roomId: string, raw: unknown): { view: RoomFileView; id: string } | null {
  if (!raw || typeof raw !== "object") return null;
  const { id, name, mimeType, sizeBytes } = raw as RawFile;
  if (typeof id !== "string" || !id || id.length > 256) return null;
  const mime =
    typeof mimeType === "string" && MIME.test(mimeType.toLowerCase())
      ? mimeType.toLowerCase()
      : "application/octet-stream";
  const size = typeof sizeBytes === "number" && Number.isSafeInteger(sizeBytes) && sizeBytes >= 0 ? sizeBytes : 0;
  const key = fileKey(roomId, id);
  return {
    id,
    view: {
      id: key,
      type: mime.startsWith("image/") ? "image" : "file",
      name: plainName(name),
      mimeType: mime,
      sizeBytes: size,
      url: fileUrl(roomId, key),
    },
  };
}
const filesOf = (roomId: string, list: unknown): RoomFileView[] =>
  (Array.isArray(list) ? list : []).flatMap((raw) => fileOf(roomId, raw)?.view ?? []).slice(0, 10);

/**
 * Whether a T3 attachment id is one of this thread's own. T3 names an attachment `<thread>-<uuid>[-<ext>]`, the thread cut to a
 * safe word exactly as below, and serves any id it holds to the gateway's token, whatever thread it is from (`assets.createUrl`
 * checks nothing more). So a file a reply names is the room's only when its id carries the member thread's own word: a bot
 * that writes another chat's attachment id into its message gets nothing.
 */
const T3_ATTACHMENT_ID =
  /^([a-z0-9_]+(?:-[a-z0-9_]+)*)-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:-([a-z0-9]{1,10}))?$/i;
function threadWord(threadId: string): string | null {
  const word = threadId
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gi, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 80)
    .replace(/[-_]+$/g, "");
  return !word ? null : word === "pending" ? "_pending" : word;
}
export function threadOwnsAttachment(threadId: string, attachmentId: string): boolean {
  const word = threadWord(threadId);
  const found = T3_ATTACHMENT_ID.exec(attachmentId);
  return Boolean(word && found && found[1]!.toLowerCase() === word);
}
/** The files of one of a member thread's own messages: what isn't the thread's own is left out. */
const ownFilesOf = (roomId: string, threadId: string, list: unknown): RoomFileView[] =>
  filesOf(
    roomId,
    (Array.isArray(list) ? list : []).filter((raw) =>
      threadOwnsAttachment(threadId, String((raw as { id?: unknown } | null)?.id ?? "")),
    ),
  );

// ---------- progress ----------

const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_.:-]{0,47}$/;
const READ = /^(read|view|cat|open_file|read_file|notebookread)$/;
const SEARCH = /^(grep|glob|search|find|ls|list|list_dir|toolsearch|file_search)$/;
const EDIT = /^(edit|write|multiedit|notebookedit|apply_patch|create_file|str_replace)$/;
const COMMAND = /^(bash|shell|run|exec|powershell|terminal|command)$/;
const WEB = /^(webfetch|websearch|web_fetch|web_search|fetch)$/;
const AGENT = /^(task|agent)$/;
const ACTIVE = new Set(["pending", "running", "in_progress", "waiting"]);

/** A tool's own name: the last part of `mcp__server__tool`. Only a plain identifier; anything else is no name at all. */
export function toolNameOf(raw: unknown): { name: string | null; viaServer: boolean } {
  const full = typeof raw === "string" ? raw.trim() : "";
  const mcp = /^mcp__(.+?)__(.+)$/i.exec(full);
  const tool = mcp ? mcp[2]! : full;
  return { name: TOOL_NAME.test(tool) ? tool : null, viaServer: Boolean(mcp) };
}

/** What kind of step a turn item is, or null when it isn't one a person is told about (messages, reasoning, requests). */
function kindOf(item: Item): { kind: ProgressKind; tool: string | null } | null {
  switch (item.type) {
    case "command_execution":
      return { kind: "command", tool: null };
    case "file_change":
      return { kind: "edit", tool: null };
    case "file_search":
      return { kind: "search", tool: null };
    case "web_search":
      return { kind: "web", tool: null };
    case "subagent":
      return { kind: "agent", tool: null };
    case "dynamic_tool":
    case "mcp_tool_call":
    case "tool_call": {
      const { name, viaServer } = toolNameOf(item.toolName);
      const lower = (name ?? "").toLowerCase();
      if (!viaServer && name) {
        if (READ.test(lower)) return { kind: "read", tool: null };
        if (SEARCH.test(lower)) return { kind: "search", tool: null };
        if (EDIT.test(lower)) return { kind: "edit", tool: null };
        if (COMMAND.test(lower)) return { kind: "command", tool: null };
        if (WEB.test(lower)) return { kind: "web", tool: null };
        if (AGENT.test(lower)) return { kind: "agent", tool: null };
      }
      return { kind: "tool", tool: name };
    }
    default:
      return null;
  }
}

const WAITING_APPROVAL = new Set(["approval_request", "command_approval_request", "file_change_approval_request"]);
const WAITING_QUESTION = new Set(["user_input_request", "secret_request"]);

/**
 * What the bot did, counted from its tool rows: kinds and names only. The rows' inputs, outputs, titles and paths are never
 * read, so none of them can be in the answer.
 */
export function reduceProgress(items: readonly Item[], running: boolean): ReplyProgress | null {
  const steps = new Map<ProgressKind, number>();
  const tools = new Set<string>();
  let now: ProgressKind | null = null;
  let waitingOn: ReplyProgress["waitingOn"] = null;
  const ordered = items.toSorted((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0));
  for (const item of ordered) {
    const type = String(item.type ?? "");
    if (running && item.status === "waiting") {
      if (WAITING_APPROVAL.has(type)) waitingOn = "approval";
      else if (WAITING_QUESTION.has(type)) waitingOn ??= "question";
    }
    const step = kindOf(item);
    if (!step || step.tool === SKILL_OFFER) continue;
    steps.set(step.kind, (steps.get(step.kind) ?? 0) + 1);
    if (step.tool && tools.size < 8) tools.add(step.tool);
    now = running && ACTIVE.has(String(item.status ?? "")) ? step.kind : null;
  }
  if (!steps.size && !waitingOn) return null;
  return {
    steps: [...steps].map(([kind, count]) => ({ kind, count })),
    tools: [...tools],
    now: running ? now : null,
    waitingOn,
  };
}

// ---------- text ----------

/**
 * A reply's words for a person: markdown stays; references that only mean something inside T3 (context chips, `file:` targets)
 * are cut to their label, so the person's browser never asks anything of a machine's own files.
 */
export function replyText(value: unknown): string {
  return String(value ?? "")
    .replace(/!?\[([^\]]*)\]\((?:t3-[a-z-]+|file|attachment|vscode|cursor):[^)]*\)/gi, "$1")
    .trim();
}

// ---------- one reply ----------

type Context = {
  room: Room;
  reads: ReadonlyMap<string, ThreadRead | null>;
  faces: ReadonlyMap<string, Face>;
  mask: <T>(value: T) => T;
  now: number;
  /** (#423) The run each thread keeps until its AI plan is back. */
  waits?: ReadonlyMap<string, string>;
};

const threadOf = (room: Room, slug: string) =>
  [...room.members, ...room.formerMembers].find((member) => member.slug === slug)?.threadId ?? null;

function replyOf(ctx: Context, turn: RoomTurn, run: RoomRun): TurnReplyView {
  const face: Face = ctx.faces.get(run.slug) ?? { name: run.slug };
  const base = {
    slug: run.slug,
    name: face.name,
    ...(face.label ? { label: face.label } : {}),
    ...(face.color ? { color: face.color } : {}),
    ...(face.shape ? { shape: face.shape } : {}),
    avatarImage: face.avatarImage ?? null,
    ...(run.viaBot ? { viaBot: true } : {}),
  };
  const threadId = threadOf(ctx.room, run.slug);
  const read = threadId ? (ctx.reads.get(threadId) ?? null) : null;
  const turnOver =
    turn.status === "done" || turn.status === "stopped" || turn.status === "interrupted" || turn.status === "failed";
  let status: TurnReplyView["status"];
  let why: TurnReplyView["why"];
  switch (run.status) {
    case "replied":
      status = "done";
      break;
    case "passed":
      status = "done";
      why = "passed";
      break;
    case "no-reply":
      status = "done";
      why = "no-reply";
      break;
    case "failed":
      status = "failed";
      break;
    case "timeout":
      status = "failed";
      why = "timeout";
      break;
    case "stopped":
      status = "stopped";
      break;
    default:
      status =
        turn.status === "stopped" || turn.status === "interrupted"
          ? "stopped"
          : turn.status === "failed"
            ? "failed"
            : turnOver
              ? "done"
              : "working";
  }

  const runIds = new Set<string>();
  let text = "";
  let partial = false;
  let startedAt: string | null = null;
  let at: string | null = run.at ?? null;
  let progress: ReplyProgress | null = null;
  let files: RoomFileView[] = [];

  if (read && run.runId) {
    const chain = chainReply(read.items, read.runs, run.runId, ctx.now, read.subagents).chain;
    for (const id of chain.runIds) runIds.add(id);
    const mine = read.items.filter((item) => item.runId && runIds.has(item.runId));
    const row = read.runs.find((candidate) => candidate.id === run.runId);
    startedAt = row?.startedAt ?? row?.requestedAt ?? null;
    const recorded = recordedRoomReply(read.items, read.runs, run, turn.status, read.subagents);
    if (recorded && !isPass(recorded.text)) {
      text = replyText(recorded.text);
      at = recorded.at ?? at;
      if (status === "failed" && why === "timeout") {
        status = "done"; // it answered after its time: the room shows the answer
        why = undefined;
      }
    }
    // (#423) Its AI plan ran out. Kept, it answers by itself when the plan is back; a person's isn't kept, and can be asked again.
    if (status === "failed" && threadId) {
      const last = continuedRun(read.runs, run.runId);
      if (ctx.waits?.get(threadId) === last) [status, why] = ["waiting", "plan"];
      else if (read.items.some((item) => item.runId === last && item.failure?.class === "usage_limit")) why = "plan";
    }
    const running = status === "working";
    progress = reduceProgress(mine, running);
    if (running && !text) {
      // The answer so far: the newest assistant message, only while nothing came after it (a tool row after it means it was narration).
      const newest = mine.toSorted((a, b) => (b.ordinal ?? 0) - (a.ordinal ?? 0))[0];
      if (
        newest &&
        newest.type === "assistant_message" &&
        (newest.streaming === true || newest.status !== "completed") &&
        typeof newest.text === "string" &&
        newest.text.trim()
      ) {
        text = replyText(newest.text);
        partial = true;
      }
    }
    files = mine
      .filter((item) => item.type === "assistant_message" && item.status === "completed")
      .flatMap((item) => (threadId ? ownFilesOf(ctx.room.id, threadId, item.attachments) : []))
      .filter((file, index, all) => all.findIndex((other) => other.id === file.id) === index)
      .slice(0, 10);
  }
  // A failure's own words (`run.error`) are never sent: they may name paths. The status and `why` say enough.

  return ctx.mask({
    ...base,
    status,
    text,
    ...(partial ? { partial: true } : {}),
    startedAt,
    at,
    progress,
    files,
    ...(why ? { why } : {}),
  });
}

/** The replies of every turn of a room, from the threads read (`reads`): the room's recorded runs and nothing else. */
export function buildReplies(
  room: Room,
  reads: ReadonlyMap<string, ThreadRead | null>,
  faces: ReadonlyMap<string, Face>,
  mask: <T>(value: T) => T = (value) => value,
  now = Date.now(),
  waits?: ReadonlyMap<string, string>,
): Map<string, TurnReplyView[]> {
  const ctx: Context = { room, reads, faces, mask, now, ...(waits ? { waits } : {}) };
  const out = new Map<string, TurnReplyView[]>();
  for (const turn of room.turns) {
    const skipped = (turn.skipped ?? []).map((bot): TurnReplyView => ({
      slug: bot.slug,
      name: faces.get(bot.slug)?.name ?? bot.slug,
      ...(faces.get(bot.slug)?.label ? { label: faces.get(bot.slug)!.label! } : {}),
      ...(faces.get(bot.slug)?.color ? { color: faces.get(bot.slug)!.color! } : {}),
      ...(faces.get(bot.slug)?.shape ? { shape: faces.get(bot.slug)!.shape! } : {}),
      avatarImage: faces.get(bot.slug)?.avatarImage ?? null,
      status: "skipped",
      text: "",
      startedAt: null,
      at: turn.at,
      progress: null,
      files: [],
      reasons: bot.reasons.filter((reason) => /^[a-z0-9-]{1,32}$/.test(reason)).slice(0, 8),
    }));
    out.set(turn.id, [...skipped, ...turn.runs.map((run) => replyOf(ctx, turn, run))]);
  }
  return out;
}

// ---------- reading the threads ----------

/** The threads of a room's members, former ones too (their replies stay in the history). */
export const threadsOf = (room: Room): string[] => [
  ...new Set([...room.members, ...room.formerMembers].flatMap((member) => (member.threadId ? [member.threadId] : []))),
];

type Rpc = { call(tag: string, payload: object): Promise<unknown> };
type RawProjection = { runs?: RunRow[] | null; turnItems?: Item[] | null; subagents?: ChainTask[] | null } | null;

/**
 * The reader: one projection per thread, shared by whoever asks within `ttlMs` (a person's page and every live channel read the
 * same threads, and a projection can be large). A thread T3 can't answer for reads as `null`: its bot shows with no words.
 */
export function createRoomReplies({
  rpc,
  faces,
  mask = (value) => value,
  ttlMs = 600,
  now = () => Date.now(),
  waits,
}: {
  rpc: Rpc;
  /** (#423) The run each thread keeps until its AI plan is back. */
  waits?: () => Promise<ReadonlyMap<string, string>>;
  faces: () => Promise<ReadonlyMap<string, Face>>;
  mask?: <T>(value: T) => T;
  ttlMs?: number;
  now?: () => number;
}) {
  const cache = new Map<string, { at: number; read: Promise<ThreadRead | null> }>();

  function readThread(threadId: string): Promise<ThreadRead | null> {
    const held = cache.get(threadId);
    if (held && now() - held.at < ttlMs) return held.read;
    const read = rpc
      .call("orchestration.getThreadProjection", { threadId })
      .then((raw) => {
        const projection = raw as RawProjection;
        return projection
          ? {
              runs: projection.runs ?? [],
              items: projection.turnItems ?? [],
              subagents: projection.subagents ?? [],
            }
          : null;
      })
      .catch(() => null);
    cache.set(threadId, { at: now(), read });
    if (cache.size > 200) for (const [key, value] of cache) if (now() - value.at >= ttlMs) cache.delete(key);
    return read;
  }

  return {
    /** The replies of each turn of `room`, by turn id. */
    async forRoom(room: Room): Promise<Map<string, TurnReplyView[]>> {
      const wanted = room.turns.length ? threadsOf(room) : [];
      const reads = new Map<string, ThreadRead | null>(
        await Promise.all(wanted.map(async (threadId) => [threadId, await readThread(threadId)] as const)),
      );
      return buildReplies(room, reads, await faces(), mask, now(), await waits?.());
    },
    /** The replies of one turn of a room as it is now. */
    async forTurn(room: Room, turnId: string): Promise<TurnReplyView[]> {
      return (
        (await this.forRoom({ ...room, turns: room.turns.filter((turn) => turn.id === turnId) })).get(turnId) ?? []
      );
    },
    /**
     * The questions a waiting `user_input_request` row of this thread holds (raw: room-questions.mts cuts them to what a person is shown),
     * or null. The thread is one a room member's: the caller found the request there.
     */
    async questionsOf(threadId: string, requestId: string): Promise<unknown> {
      const read = await readThread(threadId);
      const row = read?.items.find((item) => item.type === "user_input_request" && item.requestId === requestId);
      return row?.questions ?? null;
    },
    /** A file a bot posted in this room: its T3 id, when `key` names one of the room's replies. */
    async botFile(room: Room, key: string): Promise<{ id: string; view: RoomFileView } | null> {
      const reads = new Map<string, ThreadRead | null>(
        await Promise.all(threadsOf(room).map(async (threadId) => [threadId, await readThread(threadId)] as const)),
      );
      for (const turn of room.turns)
        for (const run of turn.runs) {
          const threadId = threadOf(room, run.slug);
          const read = threadId ? reads.get(threadId) : null;
          if (!threadId || !read || !run.runId) continue;
          const ids = new Set(chainReply(read.items, read.runs, run.runId, now(), read.subagents).chain.runIds);
          for (const item of read.items) {
            if (item.type !== "assistant_message" || item.status !== "completed" || !item.runId || !ids.has(item.runId))
              continue;
            for (const raw of Array.isArray(item.attachments) ? item.attachments : []) {
              const file = fileOf(room.id, raw);
              if (file && file.view.id === key && threadOwnsAttachment(threadId, file.id))
                return { id: file.id, view: file.view };
            }
          }
        }
      return null;
    },
  };
}
export type RoomReplies = ReturnType<typeof createRoomReplies>;

/** A turn as a person is served it, without its replies (those are `forRoom`'s). */
export function personTurn(room: Room, turn: RoomTurn, replies: TurnReplyView[] = []): PersonTurnView {
  return {
    id: turn.id,
    at: turn.at,
    text: turn.text,
    mentions: turn.mentions,
    replyTo: turn.replyTo,
    status: turn.status,
    ...(turn.author ? { author: turn.author } : {}),
    ...(turn.fromKey ? { fromKey: turn.fromKey } : {}),
    ...(turn.routine ? { routine: {} } : {}),
    ...(turn.woke ? { woke: {} } : {}),
    attachments: filesOf(room.id, turn.attachments),
    ...(turn.skipped?.length ? { skipped: turn.skipped } : {}),
    runs: turn.runs.map((run) => ({
      slug: run.slug,
      ...(run.status ? { status: run.status } : {}),
      ...(run.at ? { at: run.at } : {}),
      ...(run.viaBot ? { viaBot: true } : {}),
    })),
    replies,
  };
}
