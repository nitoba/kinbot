// The room turn engine. A room runs one turn at a time: address the members the user asked for,
// dispatch the framed prompt to each of their room threads, wait for their runs, read the replies
// and store what the room needs (status, run ids, last reply time). Bot replies are never copied
// into rooms.json: they stay in their threads.
import { randomUUID } from "node:crypto";
import {
  addressedMembers,
  chainReply,
  clip,
  formatRoomLine,
  HEARD,
  TOLD,
  isPass,
  recordedRoomReply,
  ROOM_RUN_OVER,
  type ChainRun,
  type ChainTask,
  type ReplyItem,
  type RoomLine,
} from "./room-lines.mts";
import { launchRoomThread, type LaunchDefaults, type RoomBot, type RoomRpc } from "./rooms-threads.mts";
import type { WithThreadAccess } from "./access-levels.mts";
import type { RoomRouter, Routed } from "./room-router.mts";
import type { Reserve } from "./reserve.mts";
import { continuedRun, runsOn, T3_GOES_ON_MS } from "../shared/reserve.mts";
import { discussionHint } from "./room-discussions.mts";
import type { RoomFolders } from "./room-folder.mts";
import {
  goingOn,
  LONGEST_ELSEWHERE_MS,
  LONGEST_MS,
  MAX_RETURNS,
  MAX_RETURNS_IN_ALL,
  SKIPPED_FOLDER,
  SKIPPED_KEY,
  SKIPPED_LEVEL,
  STILL_RUNS,
  type TurnCut,
} from "../shared/long-work.mts";
import { tr } from "./owner-language.mts";
import {
  attachedLine,
  cameBack,
  FILES_ONLY,
  GOES_ON,
  longWork,
  PANEL_MODE,
  programAttached,
  programFilesOnly,
  programLines,
  programMessage,
  RECENT_ROOM,
  REPLY_QUOTE,
  roomAboutBy,
  roomFolder,
  roomFolderReads,
  roomHeader,
  roomNamedBy,
  roomIntro,
  ROUNDTABLE_MODE,
  turnLine,
  USER_ADDRESS,
  USER_MESSAGE,
  personWrote,
  personTurn,
  PERSON_ADDRESS,
  PERSON_MESSAGE,
  personAttached,
  personFilesOnly,
  PRIVATE_FILES,
  privateIntro,
  privateWrote,
  quietPiece,
  WORK_ENDED,
} from "./room-preamble.mts";
import {
  RoomsError,
  validateAttachments,
  type Room,
  type RoomAttachment,
  type RoomMember,
  type RoomCardRef,
  type RoomRun,
  type RoomTurn,
  type RoomsStore,
} from "./rooms.mts";
import { forUser, mentionsUser } from "../shared/room-attention.mts"; // Bots talking to each other are not news
import {
  labelOf,
  isGuest,
  personLines,
  readAuthor,
  spendRoomOf,
  whoLabel,
  type MessageAuthor,
} from "./room-author.mts";
import {
  SPEND_NOT_CHECKED,
  type SpendDecision,
  type SpendRefusalReason,
  type TurnAttribution,
} from "../shared/room-people.mts";
import { onCodex, quiet, unquiet } from "../shared/prompt-words.mts";
import { SKIPPED_PAUSED } from "../shared/bot-pause.mts";
import { isBotPaused } from "./bot-pause-gate.mts";
import { turnsFromProjection, type UsageProjection } from "./bot-usage.mts";
import { liveRunFromProjection, type LiveProjection, type LiveTurn } from "./spend-live.mts";

export type RoomMessage = {
  text: string;
  mentions?: string[];
  replyTo?: string | null;
  attachments?: RoomAttachment[];
  /** (#204) The card this message answers. */
  answersCard?: RoomCardRef;
  /** The name of the access key that sent it. */
  fromKey?: string;
  /** (stage 2.4) Who wrote it, as the gateway worked out from the session; the engine never reads it from a request. */
  author?: MessageAuthor;
  /** Nobody wrote it: this member came back because what it had left running ended. */
  woke?: { slug: string };
};
/** A run T3 has already, by itself: a bot that came back (room-work.mts). */
export type Woken = {
  slug: string;
  threadId: string;
  runId: string;
  messageId: string;
  turnId: string;
  work: string;
  at: string;
};
/** Where a turn goes on from: the parts T3 still has, which are waited for and not asked again, and who speaks. */
type GoesOn = { has: RoomRun[]; next: string[]; cut?: true };

/** What a member stopped for, as the room's notice and the people it goes to need to know. */
export type RoomAsk = "approval" | "question" | "secret";

/** `speaker`: the Bot that is waiting or spoke last; its avatar is the notification's (a room has none of its own). */
export type RoomNotification = {
  title: string;
  body: string;
  url: string;
  room: string;
  kind: "waiting" | "finished" | "resolved" | "failed";
  speaker?: string;
  /** (stage 2.8) Whose turn it was, so the push reaches the people it concerns. Absent: the owner's, as before accounts. */
  author?: MessageAuthor | null;
  /** (stage 2.8) What a "waiting" notice waits for. */
  ask?: RoomAsk;
  /** a waiting notice and the "resolved" that closes it share this; the rest use the room's link. */ tag?: string;
};

export type EngineRpc = RoomRpc & { dispatch(command: object): Promise<unknown> };

export type EngineDeps = {
  rooms: RoomsStore;
  rpc: EngineRpc;
  bots: () => Promise<Map<string, RoomBot>>;
  defaults: () => Promise<LaunchDefaults>;
  /** A room-level notification. `room` lets the gateway hold it back on a device that has it open. */
  notify?: (payload: RoomNotification) => Promise<void> | void;
  log?: (line: string) => void;
  /** How often a run's projection is read. Tests pass 0. */
  pollMs?: number;
  nowMs?: () => number;
  /** Every message to a member thread goes through this: the member's bot's saved mode is acknowledged by T3 and the message sent in the same turn of the bot's queue. */
  withAccess?: WithThreadAccess;
  /** How the person is named in a room (their name in Settings), so a reply that @mentions them is theirs even when bots wrote it to each other. */
  userName?: () => string | undefined | Promise<string | undefined>;
  /** (#125) Picks who answers a message that names nobody, when the room is set to "The router picks". */
  router?: Pick<RoomRouter, "route">;
  /**
   * Whether nobody but the server owner reads this room: only there does what they write reach Claude as typed (`promptFor`). Without
   * it, or when it can't be told, other people do.
   */
  ownerOnly?: (room: Room) => Promise<boolean>;
  /** (custom roles) Who wrote the room's own words, where it wasn't the server's owner. */
  writersOf?: (room: Room) => RoomWriters;
  /** (#306) Why the room can't run now (a member outside its organization), or null. Asked before each message is taken. */
  mayRun?: (room: Room) => string | null;
  /**
   * (stage 3, security) Asked again when a queued message's turn comes: what may have changed while it waited (a switch an admin
   * turned off, a room the person left, a role that lost the room). `why`: the message doesn't run; `skipped`, when given, is
   * the reason the room shows for each bot it was for. One that can't be checked doesn't run either.
   */
  mayStart?: (room: Room, turn: RoomTurn) => Promise<{ why: string; skipped?: string } | null>;
  /**
   * (stage 2.11) Why a bot can't run for a person (`shareBlockers`: Codex, Windows, macOS, not isolated, an adopted project,
   * another machine). Empty: it can. Asked for every member a person's message reaches, also those a bot brings in. Without
   * it no bot runs for a person: what can't be checked is not shared.
   */
  guestBlockers?: (slug: string) => Promise<string[]>;
  /**
   * (stage 3) The team's spend limits. Asked before each bot runs for a person's message, also those a bot brings in, so a
   * delegation never starts past a limit the person's own message was under. A bot it stops is skipped with the limit as the
   * reason. The server owner's turns are never asked. Without it nothing is limited.
   */
  spend?: {
    check: (attribution: TurnAttribution) => Promise<SpendDecision>;
    orgOf: (roomId: string) => string | null;
    /** `check` with what the person's running turn has used so far (T3's live figures): past a limit the run is stopped. */
    live?: (attribution: TurnAttribution, running: readonly LiveTurn[]) => Promise<SpendDecision>;
  };
  /** (#423) Goes on with an answer its AI plan stopped (`goOn` in reserve.mts). Without it such an answer failed. */
  goOn?: Reserve["goOn"];
  /** (#423) What a model that took over has to be told of the apps another used, on top of the next message. */
  carry?: Reserve["carry"];
  /**
   * (section 54) Asked before each bot runs: true when it is paused, and then this message is kept for it. Throws when that can't be
   * told, and then it doesn't run. A bot that is paused while its message is on its way is kept the same (`BotPausedError`).
   */
  paused?: (room: Room, turn: RoomTurn, slug: string) => Promise<boolean>;
  /** A member's part ended: it may have left something running (room-work.mts). */
  spoke?: (threadId: string) => void;
  /** Ends what a room's bots left running (room-work.mts), for Stop. */
  stopWork?: (room: Room) => Promise<void>;
  /** Whether a conversation still has more access than its bot does now: T3 doesn't change it while a command runs. */
  looser?: (slug: string, threadId: string) => Promise<boolean>;
  /** (beta) The room's project folder, asked for each message. Without it no room has one. */
  folders?: Pick<RoomFolders, "turn" | "usable">;
  /**
   * The conversations of a member that hold what the room may not hear (a bot's memory from before it was split, own-memory.mts): the next
   * message opens a new context in the same thread, with the room's history told again. `can`: whether T3 does that.
   */
  startsOver?: {
    needs: (slug: string, threadId: string) => Promise<boolean>;
    can: () => Promise<boolean>;
    done: (slug: string, threadId: string) => Promise<void>;
  };
};

type Projection = {
  runs?: (ChainRun & { status: string; userMessageId?: string; startedAt?: string | null })[] | null;
  turnItems?: ReplyItem[] | null;
  subagents?: ChainTask[] | null;
} | null;

/** `floor`: a bot that came back by itself waits for the room, to bring a teammate in. */
type QueuedMessage = { turnId: string; message: RoomMessage; floor?: () => void };
type ActiveTurn = {
  turnId: string;
  abort: boolean;
  threads: Map<string, string | null>;
  /** Members taken out of the room during the turn (an Undo): their part stops like the whole turn's on Stop. */
  left: Set<string>;
  /** (section 54) Those of them that were paused with their message unanswered: it waits. */
  held?: Set<string>;
};

/**
 * What a stopped member waits for, from the thread's items still waiting. An approval wins over the rest (it goes to fewer
 * people), and what can't be told is taken for an approval: the stricter audience.
 */
function askOf(items: readonly ReplyItem[]): RoomAsk {
  const waiting = new Set(items.filter((item) => item.status === "waiting").map((item) => item.type));
  if (waiting.has("approval_request")) return "approval";
  if (waiting.has("user_input_request")) return "question";
  if (waiting.has("secret_request")) return "secret";
  return "approval";
}

/** (stage 3) How often a person's running turn is weighed against the limits with T3's live figures. */
const LIVE_CHECK_MS = 5_000;
/** An answer that takes this long is looked at less often. */
const SLOW_AFTER_MS = 5 * 60_000;
/** A run T3 cut is looked at this many times at least before nothing goes on from it: T3 may have been away until now. */
const LOOKS_FOR_MORE = 5;
type Refused = { why: string; skipped?: string };
const NOT_CHECKED: Refused = { why: "couldn't be checked", skipped: "not-checked" };
/**
 * The limit a bot's return reaches, or null. In a row: the turn that left the command was itself a return, and so on, back to one
 * somebody or a routine began, or a person said to go on. Ten renders one answer left running are ten first returns.
 */
function returnsLimit(turns: readonly RoomTurn[], left: RoomTurn): number | null {
  let inARow = 0;
  for (let turn: RoomTurn | undefined = left; turn?.woke && !turn.resumed; inARow += 1) {
    const from: string | undefined = turn.woke.turnId;
    turn = turns.find((one) => one.id === from);
  }
  if (inARow >= MAX_RETURNS) return MAX_RETURNS;
  const since = turns.findLastIndex((turn) => turn.resumed || (!turn.woke && (turn.routine || !turn.fromKey)));
  return turns.slice(since + 1).filter((turn) => turn.woke).length >= MAX_RETURNS_IN_ALL ? MAX_RETURNS_IN_ALL : null;
}

/**
 * (stage 3) What a person's turn counts for, for the spend limits: a private chat's organization and person with no room (its
 * mark), or the room's (a discussion's channel) in the room's organization. Null: a room in no organization, which has no limits.
 */
export function spendOf(
  room: Pick<Room, "id" | "parentId" | "privateChat">,
  personId: string,
  orgOf: (roomId: string) => string | null,
): TurnAttribution | null {
  if (room.privateChat) return { orgId: room.privateChat.orgId, roomId: null, personId, privateChat: true };
  const roomId = spendRoomOf(room);
  const orgId = orgOf(roomId);
  return orgId ? { orgId, roomId, personId, privateChat: false } : null;
}
/** A turn as the message it was written from. */
const messageOf = (turn: RoomTurn): RoomMessage => ({
  text: turn.text,
  mentions: turn.mentions,
  replyTo: turn.replyTo,
  ...(turn.attachments ? { attachments: turn.attachments } : {}),
  ...(turn.fromKey ? { fromKey: turn.fromKey } : {}),
  ...(readAuthor(turn.author) ? { author: readAuthor(turn.author)! } : {}),
  ...(turn.woke && turn.mentions[0] ? { woke: { slug: turn.mentions[0] } } : {}),
});
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const nameOfSlug = (slug: string) => slug;
/** The tag of a room's "waiting for you" notice; its "resolved" carries the same one. Room ids and slugs have no colon. */
export const roomWaitingTag = (roomId: string, slug: string) => `waiting:room:${roomId}:${slug}`;
const LIMIT_OF: { [why in TurnCut["why"]]?: "turnDeadlineMin" | "maxWaves" | "maxReplies" | "memberTimeoutMin" } = {
  time: "turnDeadlineMin",
  rounds: "maxWaves",
  replies: "maxReplies",
  member: "memberTimeoutMin",
};
/** What ended a turn before those `left` could speak; null: it ended by itself. */
function cutBy(
  left: readonly RoomMember[] | null,
  at: { time: boolean; replies: boolean; silent: boolean },
): TurnCut["why"] | null {
  if (!left || (left.length === 0 && !at.silent)) return null;
  if (at.time) return "time";
  return left.length === 0 ? "member" : at.replies ? "replies" : "rounds";
}
/** Whether a model leaves commands running by itself: Claude does. */
const leavesWork = (model: unknown) =>
  /^claude/iu.test(String((model as { model?: unknown } | null | undefined)?.model ?? ""));
/** A member's part ended because the room was stopped before its message went out. */
class StoppedError extends Error {}

/**
 * The members a message names: an explicit `mentions` list from the composer wins, then `@all`, then the text parsed
 * with the same rules the composer uses. Null when nobody is named (the one place the router may decide).
 */
export function namedSpeakers(
  room: Room,
  message: RoomMessage,
  nameOf: (slug: string) => string = nameOfSlug,
): RoomMember[] | null {
  const available = room.members.filter((member) => member.status !== "unavailable");
  const bySlug = new Map(available.map((member) => [member.slug, member]));
  const named = (message.mentions ?? []).map((slug) => slug.toLowerCase());
  if (named.some((slug) => slug === "all" || slug === "everyone")) return available;
  const explicit = (message.mentions ?? []).flatMap((slug) => (bySlug.has(slug) ? [bySlug.get(slug)!] : []));
  if (explicit.length > 0) return explicit;
  if (!message.mentions?.length && message.text.trim() !== "") {
    const parsed = addressedMembers(
      message.text,
      available.map((member) => ({ slug: member.slug, name: nameOf(member.slug) })),
      room.settings.mentionPolicy,
    );
    const matched = parsed.slugs.flatMap((slug) => (bySlug.has(slug) ? [bySlug.get(slug)!] : []));
    if (matched.length > 0) return matched;
  }
  return null;
}

/**
 * The members a message addresses. Whoever it names wins. Nobody named falls back to `settings.defaultResponder`: the
 * lead, everyone, nobody at all, or (#125) the member the room router `routed` the message to, "nobody" when it
 * said so, and the lead when it didn't decide.
 */
export function speakersFor(
  room: Room,
  message: RoomMessage,
  nameOf: (slug: string) => string = nameOfSlug,
  routed: Routed = null,
): RoomMember[] {
  const named = namedSpeakers(room, message, nameOf);
  if (named) return named;
  const available = room.members.filter((member) => member.status !== "unavailable");
  const bySlug = new Map(available.map((member) => [member.slug, member]));
  if (room.settings.defaultResponder === "everyone") return available;
  if (room.settings.defaultResponder === "mentions") return [];
  if (room.settings.defaultResponder === "router" && routed) {
    if (routed === "nobody") return [];
    const picked = bySlug.get(routed.slug);
    if (picked) return [picked];
  }
  const lead = bySlug.get(room.settings.lead);
  return lead ? [lead] : available.slice(0, 1);
}

const LINES = 24;
const calls = (text: string, member: RoomMember, nameOf: (slug: string) => string) => {
  const { slugs, all } = addressedMembers(text, [{ slug: member.slug, name: nameOf(member.slug) }], "anywhere");
  return all || slugs.length > 0;
};
/** Lines the member has not seen: the room history after its last turn, newest 24, at most half of them programs'. */
export function linesFor(
  room: Room,
  member: RoomMember,
  history: RoomLine[] = [],
  nameOf: (slug: string) => string = nameOfSlug,
  /** It already read these in this turn: said again, they are short. */
  again = false,
): string[] {
  const since = Date.parse(member.lastTurnAt ?? "");
  const unseen = history.filter((line) => !Number.isFinite(since) || (Date.parse(line.at) || 0) > since);
  const programs = unseen.filter((line) => line.author.kind === "program").slice(-LINES / 2);
  const others = unseen.filter((line) => line.author.kind !== "program").slice(programs.length - LINES);
  const kept = new Set([...programs, ...others]);
  // What calls it, and the newest one, are what it has to work on: a long review with what to do at the end, cut, is no use to anybody.
  const newest = others.at(-1);
  const whole = (line: RoomLine) =>
    !again && (line === newest || (line.author.kind === "bot" && calls(line.text, member, nameOf)));
  return unseen.filter((line) => kept.has(line)).map((line) => formatRoomLine(line, whole(line) ? TOLD : HEARD));
}

/**
 * Round-robin the first speaker of a roundtable turn. The turn index, not a counter, keeps the
 * rotation stable across restarts and queued messages.
 */
export function rotateSpeakers(members: RoomMember[], by: number): RoomMember[] {
  if (members.length < 2 || by <= 0) return members;
  const offset = by % members.length;
  return [...members.slice(offset), ...members.slice(0, offset)];
}

/** The name of the person who wrote each of a room's own words; null or absent: the server's owner. */
export type RoomWriters = { [what in "name" | "description" | "guidance"]?: string | null };

/**
 * The framed prompt: who the Bot is in this room, and what just happened. Everything in it is only words (`quiet`): a person's message,
 * the history, the bots' answers that may repeat them, every name. So are the owner's own in a room other people read, where a file they
 * name with `@` would be put whole in a conversation everybody there talks to; the bot can still open it when asked. Only what the owner
 * writes now, in a room that is theirs alone (`ownerOnly`), goes as typed.
 */
export function promptFor({
  room,
  member,
  message,
  lines,
  nameOf = nameOfSlug,
  ownerOnly = false,
  writers = {},
  folder = null,
  longest = null,
  goesOn = false,
  folderReads = [],
}: {
  room: Room;
  member: RoomMember;
  message: RoomMessage;
  lines: string[];
  nameOf?: (slug: string) => string;
  ownerOnly?: boolean;
  writers?: RoomWriters;
  /** The project folder the room works in, when it has one this member can reach. */
  folder?: string | null;
  /** How long a command it leaves running may take; null: it isn't on Claude, and can't leave one. */
  longest?: number | null;
  /** The turn was cut and goes on. */
  goesOn?: boolean;
  /** Files of it to read before working there. */
  folderReads?: readonly string[];
}): string {
  const others = room.members
    .filter((candidate) => candidate.slug !== member.slug)
    .map((candidate) => nameOf(candidate.slug));
  const header = roomHeader(room.name, others.join(", ") || "the user"); // The frame's wording is room-preamble.mts's
  const intro = roomIntro(nameOf(member.slug), others.join(", "));
  const mine = room.privateChat;
  const about = (["description", "guidance"] as const)
    .filter((part) => room[part]?.trim())
    .map((part) => (writers[part] ? `${roomAboutBy(labelOf(writers[part]))}\n${room[part]}` : room[part]))
    .join("\n");
  const calledBy = writers.name ? roomNamedBy(labelOf(writers.name)) : "";
  const mode = room.settings.mode === "roundtable" ? ROUNDTABLE_MODE : PANEL_MODE;
  const body = lines.length > 0 ? `${RECENT_ROOM}\n${lines.join("\n")}` : "";
  const quote = message.replyTo ? REPLY_QUOTE : "";
  // The message being answered is always there in full, even when it waited in the queue behind a
  // turn the member already answered.
  const files = message.attachments ?? [];
  const named = files.map((file) => `${file.name} (${file.type === "image" ? "image" : "file"})`).join(", ");
  const words = message.text.trim();
  const { fromKey } = message;
  const guest = !fromKey && isGuest(message.author) ? message.author : null;
  const who = guest ? whoLabel(guest) : "";
  const wrote = guest ? personWrote(who) : ""; // (stage 2.4) who asked, as data
  // A person's words are theirs, every line marked, under their own label: never "The user's message:", which is the owner's.
  const attached = !named
    ? ""
    : fromKey
      ? programAttached(fromKey, named)
      : guest
        ? personAttached(who, named)
        : attachedLine(named);
  const asked = words
    ? fromKey
      ? `${programMessage(fromKey)}\n${programLines(words)}`
      : guest
        ? `${PERSON_MESSAGE}\n${personLines(words)}`
        : `${USER_MESSAGE}\n${words}`
    : files.length > 0
      ? fromKey
        ? programFilesOnly(fromKey)
        : guest
          ? personFilesOnly(who)
          : FILES_ONLY
      : "";
  const typed = ownerOnly && !fromKey && !guest && !mine ? asked : null;
  const runs = onCodex(member.model);
  const prompt = (parts: string[]) =>
    parts
      .filter((part) => part !== "")
      .map((part) => (part === typed ? part : quietPiece(part, runs)))
      .join("\n\n");
  if (mine) {
    // (stage 3) A private chat: the frame's header, then the private rules instead of the room's. The person is always a guest.
    const label = who || `${mine.personName || "someone"} (Member)`;
    return prompt([
      roomHeader("Private chat", label),
      privateIntro(nameOf(member.slug), label),
      PRIVATE_FILES,
      guest ? personTurn(who) : "",
      body,
      quote,
      attached,
      guest ? privateWrote(who) : "",
      asked,
      turnLine(nameOf(member.slug)),
    ]);
  }
  return prompt([
    header,
    calledBy,
    intro,
    guest ? personTurn(who) : "",
    guest ? PERSON_ADDRESS : USER_ADDRESS,
    about,
    mode,
    folder ? roomFolder(folder, nameOf(room.settings.lead)) : "",
    longest ? longWork(longest) : "",
    folder && folderReads.length ? roomFolderReads(folderReads.join(", ")) : "",
    discussionHint(room), // One line on discussions
    body,
    quote,
    attached,
    wrote,
    asked,
    message.woke ? (message.woke.slug === member.slug ? WORK_ENDED : cameBack(nameOf(message.woke.slug))) : "",
    goesOn ? GOES_ON : "",
    turnLine(nameOf(member.slug)),
  ]);
}

/**
 * Members a wave brings back in: the teammates a reply @mentions, or everyone but the speaker for
 * `@all`. Only ready members, and only when the room allows cross-mentions.
 */
export function crossMentions(
  replies: { slug: string; text: string }[],
  room: Room,
  nameOf: (slug: string) => string = nameOfSlug,
): RoomMember[] {
  const available = room.members.filter((member) => member.status !== "unavailable");
  const roster = available.map((member) => ({ slug: member.slug, name: nameOf(member.slug) }));
  const next = new Map<string, RoomMember>();
  for (const reply of replies) {
    const { slugs, all } = addressedMembers(reply.text, roster, "anywhere");
    if (all) {
      for (const member of available) if (member.slug !== reply.slug) next.set(member.slug, member);
      continue;
    }
    for (const slug of slugs) {
      const member = available.find((candidate) => candidate.slug === slug);
      if (member && member.slug !== reply.slug) next.set(member.slug, member);
    }
  }
  return [...next.values()];
}

/** The files T3 reports on the user message it stored, after claiming a copy for that thread. */
function claimedAttachments(value: unknown): RoomAttachment[] {
  try {
    return validateAttachments(value).map((file) => ({ ...file, name: unquiet(file.name) }));
  } catch {
    return [];
  }
}

export function createRoomEngine({
  rooms,
  rpc,
  bots,
  defaults,
  notify,
  log = () => {},
  pollMs = 1_000,
  nowMs = () => Date.now(),
  goOn,
  carry,
  withAccess,
  userName,
  router,
  ownerOnly,
  writersOf = () => ({}),
  mayRun,
  mayStart,
  guestBlockers,
  spend,
  startsOver,
  folders,
  spoke,
  stopWork,
  looser,
  paused,
}: EngineDeps) {
  /** One entry per room with a turn in flight. */
  const active = new Map<string, ActiveTurn>();
  /** The bots that came back by themselves, by turn: each is waited for beside the room's turn, never behind it. */
  const aside = new Map<string, ActiveTurn & { roomId: string }>();
  /** What was running when the gateway started is looked at once: later it would be what this gateway began. */
  let recovered: Promise<string[]> | null = null;
  const stateOf = (roomId: string, turnId: string): ActiveTurn | undefined => {
    const state = active.get(roomId);
    return state?.turnId === turnId ? state : aside.get(turnId);
  };
  const statesOf = (roomId: string): ActiveTurn[] => [
    ...(active.has(roomId) ? [active.get(roomId)!] : []),
    ...[...aside.values()].filter((state) => state.roomId === roomId),
  ];
  const release = (roomId: string, turnId: string) => {
    aside.delete(turnId);
    if (active.get(roomId)?.turnId === turnId) active.delete(roomId);
  };
  /** Before a bot that came back brings a teammate in: the room answers one thing at a time. */
  async function takeFloor(roomId: string, state: ActiveTurn): Promise<void> {
    if (active.get(roomId) === state) return;
    if (!active.has(roomId)) {
      aside.delete(state.turnId);
      active.set(roomId, state);
      return;
    }
    await new Promise<void>((floor) => {
      queues.set(roomId, [{ turnId: state.turnId, message: { text: "" }, floor }, ...(queues.get(roomId) ?? [])]);
    });
  }
  /**
   * Why this message can't run now, or null: what was so when it was written may have changed. Asked by every way a turn begins but
   * `send`, whose caller has just asked. Throws when it can't be told.
   */
  async function whyNot(room: Room, turn: RoomTurn): Promise<Refused | null> {
    const out = mayRun?.(room);
    if (out) return { why: out };
    // The room may have been given a folder since (rooms-routes.mts refuses a program's message sent after).
    if (turn.fromKey && (await folders?.usable(room))) return { why: tr("roomFolder.key"), skipped: SKIPPED_KEY };
    return (await mayStart?.(room, turn)) ?? null;
  }
  /** Why a run T3 has already can't go on in the conversation it is in. A new message puts both right before it goes. */
  async function outOfPlace(room: Room, member: RoomMember): Promise<string | null> {
    const loaded = member.folder && member.folder.threadId === member.threadId ? member.folder.path : null;
    if (loaded && (await folders?.usable(room)) !== loaded) return SKIPPED_FOLDER;
    return member.threadId && (await looser?.(member.slug, member.threadId)) ? SKIPPED_LEVEL : null;
  }
  /** Whether T3 may still go on by itself with a run it cut, as it does after it is started again. */
  const mayGoOn = (run: { status: string; startedAt?: string | null; completedAt?: string | null }, looks: number) =>
    run.status === "cancelled" &&
    run.startedAt !== null &&
    pollMs > 0 &&
    (looks < LOOKS_FOR_MORE || nowMs() - Date.parse(run.completedAt ?? "") < T3_GOES_ON_MS);

  /** Messages waiting behind the active turn, in arrival order. */
  const queues = new Map<string, QueuedMessage[]>();
  /** Display names resolved from the Bot list, refreshed on every turn. */
  const names = new Map<string, string>();
  const nameOf = (slug: string) => names.get(slug) ?? slug;

  /**
   * Everything the room has said: the user's turns plus every member's completed replies, in time
   * order. `linesFor` then cuts it at the member's own last turn. Only runs the room recorded count:
   * a message the user sends directly in a member's thread stays out of the room.
   */
  async function readHistory(room: Room): Promise<RoomLine[]> {
    // A file named in the history is a fact of the conversation: the members addressed then got a
    // copy, and a member addressed later only learns that it exists. The name is not a handle.
    const history: RoomLine[] = room.turns
      .filter((turn) => turn.text.trim() !== "" || (turn.attachments?.length ?? 0) > 0)
      .map((turn) => {
        const files = turn.attachments?.map((attachment) => attachment.name) ?? [];
        const marker = files.length > 0 ? `[attached: ${files.join(", ")}]` : "";
        return {
          at: turn.at,
          author: turn.fromKey
            ? { kind: "program" as const, name: turn.fromKey }
            : isGuest(readAuthor(turn.author))
              ? { kind: "person" as const, who: readAuthor(turn.author)! }
              : { kind: "user" as const },
          text: [marker, clip(turn.text.trim(), TOLD)].filter(Boolean).join(" "),
        };
      });
    const people = [...room.members, ...room.formerMembers];
    const seenThreads = new Set<string>();
    await Promise.all(
      people.map(async (member) => {
        const threadId = member.threadId;
        if (!threadId || seenThreads.has(threadId)) return;
        seenThreads.add(threadId);
        const projection = (await rpc
          .call("orchestration.getThreadProjection", { threadId })
          .catch(() => null)) as Projection;
        const items = projection?.turnItems ?? [];
        const runs = projection?.runs ?? [];
        // One line per run the room recorded, read through its delegated chain so a report that
        // arrives after the turn closed is still what the other members see next time.
        const registered = room.turns.flatMap((turn) =>
          turn.runs.filter((run) => run.slug === member.slug).map((run) => ({ run, status: turn.status })),
        );
        for (const { run, status } of registered) {
          const reply = recordedRoomReply(items, runs, run, status, projection?.subagents ?? []);
          if (!reply) continue;
          const text = reply.text.trim();
          if (text === "" || isPass(text)) continue;
          history.push({
            at: reply.at ?? "",
            author: { kind: "bot", slug: member.slug, name: nameOf(member.slug) },
            text: clip(text, TOLD),
          });
        }
      }),
    );
    return history
      .filter((line) => (Date.parse(line.at) || 0) > 0)
      .sort((left, right) => (Date.parse(left.at) || 0) - (Date.parse(right.at) || 0));
  }

  async function ensureThread(
    room: Room,
    member: RoomMember,
    roster: Map<string, RoomBot>,
    launchDefaults: LaunchDefaults,
  ): Promise<RoomMember> {
    if (member.threadId) return member;
    const bot = roster.get(member.slug);
    if (!bot) throw new Error(`unknown Bot: ${member.slug}`);
    const launched = await launchRoomThread({
      rpc,
      room,
      slug: member.slug,
      bot,
      settings: room.settings,
      defaults: launchDefaults,
    });
    const updated = await rooms.setMember(room.id, member.slug, {
      threadId: launched.threadId,
      status: "ready",
      model: launched.modelSelection,
      runtimeMode: launched.runtimeMode,
    });
    return updated.members.find((candidate) => candidate.slug === member.slug) ?? member;
  }

  /**
   * Waits until the run behind `messageId` is terminal, the turn is stopped, or the deadline passes.
   * `onWaiting` fires if the member stops for an approval, a question or a secret, and `onResumed` when that wait is over.
   */
  async function waitForRun(
    threadId: string,
    messageId: string,
    deadline: number,
    aborted: () => boolean,
    hooks: {
      onRun?: (runId: string) => void;
      onWaiting?: (ask: RoomAsk) => void;
      onResumed?: () => void;
      onSent?: (attachments: unknown[]) => void;
      /** (stage 3) Every run of the chain so far and the threads its delegations opened: whose spend they are. */
      onChain?: (runIds: string[], childThreadIds: string[]) => void;
      /** (stage 3) Whether a limit is crossed with what the chain's runs have used so far: a reason stops the run. */
      overLimit?: (projection: NonNullable<Projection>, runIds: string[]) => Promise<SpendRefusalReason | null>;
      /** (#423) The run ended without an answer: "go" when another run takes over, "wait" when one will, later. */
      onStopped?: (runId: string) => Promise<"go" | "wait" | "none">;
    } = {},
  ): Promise<{
    status: string;
    runId: string | null;
    reply: { id: string; runId: string; text: string; at: string | null } | null;
    delegated: number;
    limit?: SpendRefusalReason;
    /** Its AI plan ran out, and it answers by itself when it is back. */
    kept?: true;
  }> {
    let runId: string | null = null;
    let waiting = false;
    let sentSeen = false;
    let delegated = 0;
    let looksForMore = 0;
    const began = nowMs();
    const askedAbout = new Set<string>();
    for (;;) {
      if (aborted()) return { status: "stopped", runId, reply: null, delegated };
      const projection = (await rpc
        .call("orchestration.getThreadProjection", { threadId })
        .catch(() => null)) as Projection;
      if (aborted()) return { status: "stopped", runId, reply: null, delegated };
      const now = nowMs();
      const runs = projection?.runs ?? [];
      const items = projection?.turnItems ?? [];
      const first = runs.find((candidate) => candidate.userMessageId === messageId) ?? null;
      const wentOn = first ? runsOn(runs, first.id) : [];
      const run = first && (runs.find((candidate) => candidate.id === wentOn.at(-1)) ?? first);
      if (run && run.id !== runId) {
        runId = run.id;
        looksForMore = 0;
        hooks.onRun?.(run.id);
      }
      if (run && now < deadline && mayGoOn(run, looksForMore)) {
        looksForMore += 1;
        await sleep(pollMs);
        continue;
      }
      if (
        run &&
        (run.status === "failed" || run.status === "interrupted") &&
        hooks.onStopped &&
        !askedAbout.has(run.id)
      ) {
        askedAbout.add(run.id);
        const next = await hooks.onStopped(run.id).catch(() => "none" as const);
        if (next === "wait") return { status: "timeout", runId, reply: null, delegated, kept: true };
        if (next === "go" && now < deadline && pollMs > 0) {
          await sleep(pollMs);
          continue;
        }
      }
      const resolved =
        run && ROOM_RUN_OVER.has(run.status) ? chainReply(items, runs, run.id, now, projection?.subagents ?? []) : null;
      const chainNow = resolved ?? (run ? chainReply(items, runs, run.id, now, projection?.subagents ?? []) : null);
      const activeRuns = chainNow?.chain.runIds ?? (run ? [run.id] : []);
      if (chainNow)
        hooks.onChain?.(
          [...new Set([...wentOn, ...chainNow.chain.runIds])],
          chainNow.chain.children.map((child) => child.childThreadId).filter(Boolean),
        );
      if (run && projection && hooks.overLimit && !(resolved?.chain.settled ?? false)) {
        const limit = await hooks.overLimit(projection, activeRuns).catch(() => null);
        if (limit) {
          await rpc.dispatch({ type: "thread.stop", threadId, stopDelegatedTasks: true }).catch(() => {});
          return { status: "spend-limit", runId, reply: null, delegated, limit };
        }
      }
      const stopped = runs.some((candidate) => candidate.status === "waiting" && activeRuns.includes(candidate.id));
      if (!waiting && stopped) {
        waiting = true;
        hooks.onWaiting?.(askOf(items));
      } else if (waiting && !stopped) {
        // Answered (here, in T3 Code or on another device): the notice that asked is closed.
        waiting = false;
        hooks.onResumed?.();
      }
      const sent = items.find((item) => item.type === "user_message" && item.messageId === messageId);
      // T3 stores the message with its claimed copies before the run finishes; report them at once.
      if (!sentSeen && sent) {
        sentSeen = true;
        hooks.onSent?.(sent.attachments ?? []);
      }
      if (run && resolved) {
        const { chain, reply, answerStatus, completedAt } = resolved;
        delegated = chain.children.length;
        if (chain.settled && (completedAt || Date.parse(reply?.at ?? "") || now) <= deadline) {
          return {
            status: answerStatus ?? run.status,
            runId: run.id,
            reply: reply ? { ...reply, text: reply.text.trim() } : null,
            delegated,
          };
        }
        if (chain.stalled) break;
      }
      if (now >= deadline || pollMs <= 0) break;
      await sleep(Math.min(now - began > SLOW_AFTER_MS ? pollMs * 5 : pollMs, deadline - now));
    }
    return { status: "timeout", runId, reply: null, delegated };
  }

  /** `late`: the members that were paused when the message came, answering it now. What the others said of it stays. */
  async function runTurn(
    roomId: string,
    turn: RoomTurn,
    message: RoomMessage,
    late = false,
    from: GoesOn | null = null,
  ): Promise<void> {
    const state = stateOf(roomId, turn.id);
    const room = await rooms.get(roomId);
    if (!state) return;
    if (!room) {
      release(roomId, turn.id);
      void drain(roomId);
      return;
    }

    const roster = await bots();
    for (const [slug, bot] of roster) names.set(slug, bot.name);
    // A member whose Bot was deleted (or can no longer join) never answers, even as the lead.
    room.members = room.members.map((member) =>
      roster.has(member.slug) ? member : { ...member, status: "unavailable" as const },
    );
    for (const former of room.formerMembers)
      if (!names.has(former.slug) && former.name) names.set(former.slug, former.name);
    const launchDefaults = await defaults();
    const history = await readHistory(room);
    const alone = (await ownerOnly?.(room).catch(() => false)) ?? false;
    const started = nowMs();
    // Two clocks: one message may not hold the room forever, and each member gets its own wait.
    let turnDeadline = started + room.settings.turnDeadlineMin * 60_000;
    const memberTimeoutMs = room.settings.memberTimeoutMin * 60_000;
    const roundtable = room.settings.mode === "roundtable";
    // (stage 2.11) A person's message reaches only the bots that can be shared with people; the server owner's own reach all.
    const author = readAuthor(message.author);
    const guest = isGuest(author) ? author : null;
    // (stage 3) Whose spend a person's turn is: a discussion's counts for its channel, and the channel's limit holds it; a private
    // chat's counts for its person in its organization, with no room.
    const spendAttribution: TurnAttribution | null =
      !guest || !spend ? null : spendOf(room, guest.personId, spend.orgOf);
    /** A limit one of this turn's runs crossed while it ran: the turn stops there. */
    let limitHit: SpendRefusalReason | null = null;
    const skipped = new Map((turn.skipped ?? []).map((one) => [one.slug, one.reasons]));
    const blockedFor = async (slug: string): Promise<string[]> => {
      if (!guest) return [];
      if (!guestBlockers) return ["not-checked"];
      return guestBlockers(slug).catch(() => ["not-checked"]); // what can't be checked is not shared
    };
    const noteSkipped = async (slug: string, reasons: string[]) => {
      if (skipped.get(slug)?.join() === reasons.join()) return;
      skipped.set(slug, reasons);
      await rooms
        .patchTurn(roomId, turn.id, { skipped: [...skipped].map(([name, why]) => ({ slug: name, reasons: why })) })
        .catch(() => {});
    };
    const maxWaves = roundtable ? room.settings.maxWaves : 1;
    const budget = Math.max(1, room.settings.maxReplies);
    /** Every time a member spoke in this turn, in order: a roundtable can bring a member back in. */
    const parts: RoomRun[] = [];
    const refused: RoomRun[] = [];
    /** The last to speak took longer than its time, with no reason that is told elsewhere. */
    let silent = false;
    const has = new Map((from?.has ?? []).map((part) => [part.slug, part]));
    const earlier =
      late || from ? turn.runs.filter((run) => has.get(run.slug)?.messageId !== run.messageId || !run.messageId) : [];
    /** What this turn has said so far, in order: the roundtable's shared floor. */
    const spoken: {
      slug: string;
      text: string;
      /** The person was waiting for it, or it speaks to them */ forUser: boolean;
      part: RoomRun;
    }[] = [];
    /**
     * The files each member's thread already claimed in this turn. A second dispatch to the same
     * member (a roundtable wave) resends those ids: T3 keeps them as they are, so the file is not
     * copied twice. Everyone else gets the pending uploads from the message.
     */
    const claimed = new Map<string, RoomAttachment[]>();
    let claimedByRoom = false;
    let said = 0;
    let wave = 0;
    /** Whether T3 goes on with a part it has. One it has just cut is waited for a little: asked again, it would be done twice. */
    const goesOnInT3 = async ({ slug, threadId }: RoomMember, { messageId }: RoomRun): Promise<boolean> => {
      for (let looks = 0; !state.abort && !state.left.has(slug) && nowMs() < turnDeadline; looks += 1) {
        const seen = (await rpc
          .call("orchestration.getThreadProjection", { threadId })
          .catch(() => null)) as Projection;
        const runs = seen?.runs ?? [];
        const first = runs.find((run) => run.userMessageId === messageId);
        const last = first && runs.find((run) => run.id === continuedRun(runs, first.id));
        if (last && !mayGoOn(last, looks)) return last.status !== "cancelled";
        if (pollMs <= 0) break;
        await sleep(pollMs);
      }
      return true;
    };

    // a reply brought this member in: the person is not waiting for it. `after`: who speaks next once it has.
    const speakOne = async (candidate: RoomMember, viaBot: boolean, after: () => string[]): Promise<void> => {
      const at = () => new Date(nowMs()).toISOString();
      let had = has.get(candidate.slug);
      has.delete(candidate.slug);
      /** What T3 began by itself is stopped too. */
      const refuse = async (reasons: string[]) => {
        if (had) refused.push({ ...had, status: "stopped", at: at() }); // what it spent till then is still its turn's
        if (had && candidate.threadId)
          await rpc
            .dispatch({ type: "thread.stop", threadId: candidate.threadId, stopDelegatedTasks: true })
            .catch((error: Error) => log(`[rooms] ${room.name}: ${candidate.slug} wasn't stopped: ${error.message}`));
        await noteSkipped(candidate.slug, reasons);
      };
      // Also a bot another brought in: a person can't @-mention a bot that can't be shared into acting.
      const reasons = await blockedFor(candidate.slug);
      if (reasons.length > 0) return refuse(reasons);
      if (spendAttribution && spend) {
        // A limit a run of this turn crossed stops the rest of it too; what can't be checked doesn't run (`not-checked`).
        const decision: SpendDecision = limitHit
          ? { ok: false, reason: limitHit, resetsAt: "" }
          : await spend.check(spendAttribution).catch(() => SPEND_NOT_CHECKED);
        if (!decision.ok) return refuse([decision.reason]);
      }
      try {
        if (await paused?.(room, turn, candidate.slug)) return await refuse([SKIPPED_PAUSED]);
      } catch (error) {
        log(`[rooms] ${room.name}: whether ${candidate.slug} is paused can't be told: ${(error as Error).message}`);
        return refuse(["not-checked"]);
      }
      if (had) {
        const why = await outOfPlace(room, candidate).catch(() => "not-checked");
        if (why) return refuse([why]);
        if (!(await goesOnInT3(candidate, had))) {
          const over: RoomRun = { ...had, status: "stopped", at: at() };
          refused.push(over);
          await rooms.setTurnRun(roomId, turn.id, over);
          had = undefined;
        }
      }
      const { status: _over, late: _late, error: _error, ...known } = had ?? { runId: null };
      const part: RoomRun = { ...known, slug: candidate.slug, ...(viaBot ? { viaBot: true } : {}) };
      parts.push(part);
      silent = false;
      const cut = () => state.abort || state.left.has(candidate.slug);
      let lastLiveCheck = 0;
      const stoppedRuns: string[] = [];
      try {
        const member = await ensureThread(room, candidate, roster, launchDefaults);
        if (!member.threadId) throw new Error("the member has no thread");
        // Ending its session isn't enough: Claude reads back, when it resumes, all that a conversation ever loaded.
        const over = !had && ((await startsOver?.needs(member.slug, member.threadId)) ?? false);
        if (over) {
          if (!(await startsOver!.can().catch(() => false)))
            throw new Error("this conversation has to start over first: use Start over in the room's menu");
          member.fresh = true;
          member.lastTurnAt = null; // it is told what was said here again
        }
        const messageId = had?.messageId ?? randomUUID();
        part.messageId = messageId; // The room tools tell this member's run by it
        state.threads.set(member.slug, member.threadId);
        // The member's own unseen user messages, then — in a roundtable — what was said before it.
        const lastSaid = spoken.findLastIndex((line) => line.slug === member.slug);
        const floor = roundtable
          ? spoken
              .filter((line) => line.slug !== member.slug)
              // What it was told before it last spoke it has read already.
              .map((line) => {
                const news = spoken.indexOf(line) > lastSaid && calls(line.text, member, nameOf);
                return `${nameOf(line.slug)}: ${clip(line.text, news ? TOLD : HEARD)}`;
              })
          : [];
        // The user's messages from this one on are not history: this one is quoted in full below,
        // and later ones are still waiting in the queue.
        const before = history.filter((line) => line.author.kind === "bot" || line.at < turn.at);
        if (cut()) throw new StoppedError();
        // It had them, when it was already asked in this turn.
        const files =
          claimed.get(member.slug) ??
          (from && [...earlier, ...refused].some((run) => run.slug === member.slug) ? [] : (message.attachments ?? []));
        const dispatchMessage = async () => {
          const note = await carry?.(member.threadId!);
          const work = await folders?.turn(room, member, note?.modelSelection);
          try {
            if (work?.startsOver) {
              member.fresh = true;
              member.lastTurnAt = null; // it is told what was said here again
            }
            const modelSelection = work?.selection ?? note?.modelSelection;
            /** A command goes on for hours only on the account's copy with the folder. */
            const textOn = (copy: boolean) =>
              [
                member.fresh === true ? "" : note?.text,
                promptFor({
                  room,
                  member: note?.model ? { ...member, model: note.model } : member,
                  message,
                  lines: [...linesFor(room, member, before, nameOf, lastSaid >= 0), ...floor],
                  nameOf,
                  ownerOnly: alone,
                  writers: writersOf(room),
                  folder: work?.folder,
                  folderReads: work?.reads,
                  longest: leavesWork(work?.selection ?? note?.modelSelection ?? member.model)
                    ? copy
                      ? LONGEST_MS
                      : LONGEST_ELSEWHERE_MS
                    : null,
                  goesOn: from?.cut === true,
                }),
              ]
                .filter(Boolean)
                .join("\n\n");
            const command = {
              type: "message.dispatch",
              threadId: member.threadId,
              messageId,
              ...(modelSelection ? { modelSelection } : {}), // (#423) it changes model with this message, or the account with the room's folder
              text: textOn(!!work?.instead),
              attachments: files.map((file) => ({ ...file, name: quiet(file.name) })), // T3 writes the names in the prompt
              // Start over: the member's next message opens a new provider session. T3 refuses this
              // while the last session still runs background work; the failed part says so below.
              ...(member.fresh === true ? { freshContext: true } : {}),
              createdBy: "agent",
              creationSource: "server",
              dispatchMode: { type: "queue_after_active" },
            };
            await rpc.dispatch(command).catch((error: Error) => {
              // T3 took nothing: the account with the folder is off or gone there, and the bot answers on its own.
              if (!work?.instead || !/Provider instance .*_room-/u.test(error.message)) throw error;
              return rpc.dispatch({ ...command, modelSelection: work.instead, text: textOn(false) });
            });
            await note?.done().catch(() => {}); // or it is told once more
            await work?.sent?.().catch(() => {}); // or it starts over once more
          } finally {
            work?.over?.();
          }
        };
        if (!had) await rooms.setTurnRun(roomId, turn.id, part); // The member is answering from its dispatch on, not from T3's first report of the run; the room tools check this
        if (had) {
          // T3 has it: it is only waited for.
        } else if (withAccess) {
          // The bot's level now (read in its queue, not from this turn's roster) is acknowledged by T3 and the message sent in one turn of that queue. A failure ends this member's part without sending.
          await withAccess(member.slug, member.threadId, async (mode) => {
            if (cut()) throw new StoppedError();
            // Stored inside the queue turn, so a level change after a slow send isn't overwritten by this older mode.
            if (member.runtimeMode !== mode)
              await rooms.setMember(room.id, member.slug, { runtimeMode: mode }).catch(() => {});
            await dispatchMessage();
          });
        } else await dispatchMessage();
        if (over) await startsOver!.done(member.slug, member.threadId).catch(() => {}); // or it starts over once more
        // Accepted: the flag is spent, so a later message continues this new session.
        if (member.fresh === true) {
          member.fresh = false;
          void rooms.setMember(room.id, member.slug, { fresh: false }).catch(() => {});
        }
        // Stop, or an Undo of this member, may have run while this message was on its way; it could not stop a run that did not
        // exist yet.
        if (cut()) {
          await rpc
            .dispatch({ type: "thread.stop", threadId: member.threadId, stopDelegatedTasks: true })
            .catch(() => {});
          throw new StoppedError();
        }
        // Each member gets its own wait. In a roundtable the fifth speaker must not inherit the
        // seconds the first four left from one shared deadline.
        const memberDeadline = Math.min(turnDeadline, nowMs() + memberTimeoutMs);
        // The room's request for the person, open until it is answered (or the run ends another way): then its notice is closed everywhere.
        let askedFor = false;
        let asking: RoomAsk = "approval";
        const closeAsk = () => {
          if (!askedFor) return;
          askedFor = false;
          void Promise.resolve(
            notify?.({
              title: `#${room.name}`,
              body: "Answered",
              url: `/?room=${room.id}`,
              room: room.id,
              kind: "resolved",
              speaker: member.slug,
              tag: roomWaitingTag(room.id, member.slug),
              ...(author ? { author } : {}),
              ask: asking,
            }),
          ).catch(() => {});
        };
        const result = await waitForRun(
          member.threadId,
          messageId,
          memberDeadline,
          () => cut() || !stateOf(roomId, turn.id),
          {
            onRun: (runId) => {
              part.runId = runId;
              void rooms
                .setTurnRun(roomId, turn.id, { slug: member.slug, runId, messageId: part.messageId })
                .catch(() => {});
            },
            onChain: (runIds, childThreadIds) => {
              // Recorded as T3 names them, so the spend of a wake-up or a delegated thread is the person's from its first read.
              // (#423) A half its AI plan stopped is still the person's: it isn't in the chain of the run that went on.
              const chained = [...new Set([...stoppedRuns, ...runIds])].filter((id) => id !== part.runId);
              if (
                chained.join() === (part.chainRunIds ?? []).join() &&
                childThreadIds.join() === (part.childThreadIds ?? []).join()
              )
                return;
              if (chained.length) part.chainRunIds = chained;
              if (childThreadIds.length) part.childThreadIds = childThreadIds;
              void rooms.setTurnRun(roomId, turn.id, { ...part }).catch(() => {});
            },
            ...(spendAttribution && spend?.live
              ? {
                  overLimit: async (projection: NonNullable<Projection>, runIds: string[]) => {
                    // T3's live figures, at most every few seconds: a long, expensive run stops when the limit is crossed.
                    if (nowMs() - lastLiveCheck < LIVE_CHECK_MS) return null;
                    lastLiveCheck = nowMs();
                    // The chain's finished turns (the ledger may not have them yet: `live` leaves out those it has) and its
                    // running ones.
                    const chained = new Set(runIds);
                    const finished: LiveTurn[] = turnsFromProjection(projection as UsageProjection, {
                      bot: member.slug,
                    })
                      .filter((entry) => entry.run && chained.has(entry.run))
                      .map((entry) => ({
                        key: entry.key,
                        model: entry.model,
                        tokens: {
                          input: entry.input,
                          cached: entry.cached,
                          cacheWrite: entry.cacheWrite,
                          output: entry.output,
                        },
                      }));
                    const running = [
                      ...finished,
                      ...runIds.flatMap((id) => liveRunFromProjection(projection as LiveProjection, id)?.turns ?? []),
                    ];
                    if (!running.length) return null;
                    const decision = await spend.live!(spendAttribution, running);
                    return decision.ok ? null : decision.reason;
                  },
                }
              : {}),
            ...(goOn
              ? {
                  onStopped: (runId: string) =>
                    goOn(member.threadId!, runId, {
                      // Kept for later only when it is the owner's: whose turn a person's late answer is ends with the turn.
                      mayKeep: !guest,
                      record: async (nextId) => {
                        part.messageId = nextId;
                        stoppedRuns.push(runId);
                        part.chainRunIds = [...new Set([...(part.chainRunIds ?? []), runId])];
                        await rooms.setTurnRun(roomId, turn.id, { ...part });
                      },
                    }),
                }
              : {}),
            onSent: (attachments) => {
              // T3 claimed a copy for this thread; keep it, which is what the room shows.
              const received = claimedAttachments(attachments);
              if (received.length === 0) return;
              claimed.set(member.slug, received);
              if (claimedByRoom) return;
              claimedByRoom = true;
              void rooms.patchTurn(roomId, turn.id, { attachments: received }).catch(() => {});
            },
            onWaiting: (ask) => {
              if (!room.settings.notifications) return;
              askedFor = true;
              asking = ask;
              void Promise.resolve(
                notify?.({
                  title: `#${room.name}`,
                  body: `${nameOf(member.slug)} is waiting for you`,
                  url: `/?room=${room.id}`,
                  room: room.id,
                  kind: "waiting",
                  speaker: member.slug,
                  ...(author ? { author } : {}),
                  ask,
                  tag: roomWaitingTag(room.id, member.slug), // Its own tag, so the "resolved" below closes this and nothing else
                }),
              ).catch(() => {});
            },
            onResumed: () => closeAsk(),
          },
        );
        closeAsk();
        if (result.limit) {
          limitHit = result.limit;
          await noteSkipped(member.slug, [result.limit]);
          log(`[rooms] ${room.name}: ${member.slug} stopped at a spend limit (${result.limit})`);
        }
        part.runId = result.runId;
        if (state.held?.has(member.slug)) {
          await noteSkipped(member.slug, [SKIPPED_PAUSED]);
          Object.assign(part, { status: "stopped", at: at() });
          return;
        }
        if (result.reply) {
          if (result.reply.runId !== result.runId) part.replyRunId = result.reply.runId;
          if (result.reply.id) part.replyItemId = result.reply.id;
        }
        if (result.status === "timeout" && result.delegated > 0) part.delegationTimedOut = true;
        if (result.status === "timeout" && result.runId) part.late = true;
        silent = part.late === true && !result.kept;
        const replied = result.reply && !isPass(result.reply.text) ? result.reply.text : null;
        if (replied) {
          said += 1;
          // a reply bots gave each other is for the person only when it speaks to them.
          if (viaBot && mentionsUser(replied, await userName?.())) part.toUser = true;
          spoken.push({ slug: member.slug, text: replied, forUser: forUser(part), part }); // whole: who it calls may be in its last line
        }
        Object.assign(part, {
          at: at(),
          status:
            result.status === "completed"
              ? replied
                ? "replied"
                : result.reply
                  ? "passed"
                  : "no-reply"
              : result.status === "timeout"
                ? "timeout"
                : result.status === "stopped" ||
                    result.status === "interrupted" || // T3's word for a run stopped from outside the turn, as Undo does
                    result.status === "spend-limit"
                  ? "stopped"
                  : "failed",
        });
        await rooms.setMember(roomId, member.slug, { lastTurnAt: (replied ? result.reply?.at : null) ?? at() });
        log(
          `[rooms] ${room.name}: ${member.slug} ${result.status === "timeout" ? "late" : result.status}${replied ? "" : " (no reply)"}${result.delegated > 0 ? ` (${result.delegated} delegated)` : ""}`,
        );
      } catch (err) {
        if (err instanceof StoppedError) {
          Object.assign(part, { status: "stopped", at: at() });
          return;
        }
        if (isBotPaused(err) && (await paused?.(room, turn, candidate.slug).catch(() => false))) {
          await noteSkipped(candidate.slug, [SKIPPED_PAUSED]);
          Object.assign(part, { status: "stopped", at: at() });
          return;
        }
        log(`[rooms] ${room.name}: ${candidate.slug} failed: ${(err as Error).message}`);
        const error = STILL_RUNS.test((err as Error).message) ? tr("roomWork.stillRuns") : (err as Error).message;
        Object.assign(part, { status: "failed", error: clip(error, 200), at: at() });
      } finally {
        // In one write with its answer: a gateway that stops in between would ask it twice.
        await rooms.setTurnRun(roomId, turn.id, part, after());
        const threadId = state.threads.get(candidate.slug);
        if (threadId) spoke?.(threadId);
      }
    };

    const runList = (): RoomRun[] => [...earlier, ...refused, ...parts.map((part) => ({ ...part }))];
    const statusAfter = (): RoomTurn["status"] => {
      if (state.abort) return "stopped";
      const list = parts.filter((part) => part.status !== undefined);
      if (list.length > 0 && list.every((outcome) => outcome.status === "stopped")) return "stopped"; // a turn whose every answer was stopped (an Undo) reads as stopped, not failed
      const everyFailed =
        list.length > 0 &&
        list.every(
          (outcome) => outcome.status === "failed" || outcome.status === "timeout" || outcome.status === "stopped",
        );
      return everyFailed ? "failed" : "done";
    };

    try {
      // (#125) Only a person's message that names nobody, in a room set to the router, is its to decide; a mention wins before it is asked.
      const routed: Routed =
        room.settings.defaultResponder === "router" && router && !namedSpeakers(room, message, nameOf)
          ? await router.route({
              room,
              text: message.text,
              history,
              before: turn.at,
              nameOf,
              fromPerson: true,
              fromKey: message.fromKey,
            })
          : null;
      let speakers = from
        ? from.next.flatMap(
            (slug) => room.members.find((one) => one.slug === slug && one.status !== "unavailable") ?? [],
          )
        : speakersFor(room, message, nameOf, routed);
      if (roundtable && !from) {
        const turnIndex = Math.max(
          0,
          room.turns.findIndex((candidate) => candidate.id === turn.id),
        );
        speakers = rotateSpeakers(speakers, turnIndex);
      }
      /** Written down as it changes: a gateway that stops now goes on from here. */
      const due = async (next: RoomMember[]) => {
        speakers = next;
        await rooms.patchTurn(roomId, turn.id, { next: next.map(({ slug }) => slug) }).catch(() => {});
      };
      while (!state.abort && speakers.length > 0 && wave < maxWaves && said < budget && nowMs() < turnDeadline) {
        wave += 1;
        if (wave > 1) {
          const asked = nowMs();
          await takeFloor(roomId, state);
          turnDeadline += nowMs() - asked;
          if (state.abort) break;
        }
        const batch = speakers.slice(0, Math.max(1, budget - said));
        await due(speakers);
        if (roundtable) {
          const heard = spoken.length;
          // A reply that @mentions a teammate brings it back in, even one that already spoke; the
          // round, reply and time limits bound it.
          const called = () =>
            room.settings.allowCrossMentions ? crossMentions(spoken.slice(heard), room, nameOf) : [];
          // A roundtable hears itself: one at a time, in room order, so each reply can be answered.
          let left = speakers;
          const rest = () => [...left, ...called().filter(({ slug }) => !left.some((one) => one.slug === slug))];
          for (const member of batch) {
            // The time limit counts before each Bot, not only between rounds: a dispatch past it is wasted.
            if (state.abort || said >= budget || nowMs() >= turnDeadline) break;
            left = left.slice(1);
            // After the first wave only a reply that @mentioned a teammate brings it in
            await speakOne(member, wave > 1, () => rest().map(({ slug }) => slug));
            await due(rest());
          }
          if (left.length > 0 && said < budget && nowMs() < turnDeadline) await due(called()); // the budget had no room for them
        } else {
          await Promise.all(
            batch.map(async (member) => {
              const rest = () => (speakers = speakers.filter((one) => one.slug !== member.slug));
              await speakOne(member, wave > 1, () => rest().map(({ slug }) => slug));
              await due(rest());
            }),
          );
          break;
        }
      }
      const cut = cutBy(state.abort || !roundtable ? null : speakers, {
        time: nowMs() >= turnDeadline,
        replies: said >= budget,
        silent,
      });

      // The last word of a turn is the room's answer, even when bots passed the floor to each other to reach it; only the
      // exchanges in between are chatter. (A discussion a bot opens carries the person's own message, so it has an answer too.)
      const closing = spoken.at(-1);
      if (closing && !closing.forUser) {
        closing.part.toUser = true;
        closing.forUser = true;
      }
      const finalStatus = statusAfter();
      const last = parts.at(-1)?.slug;
      await rooms.patchTurn(roomId, turn.id, {
        runs: runList(),
        status: finalStatus,
        cut: cut
          ? {
              why: cut,
              at: new Date(nowMs()).toISOString(),
              ...(LIMIT_OF[cut] ? { limit: room.settings[LIMIT_OF[cut]!] } : {}),
            }
          : undefined,
        next: cut ? (speakers.length > 0 ? speakers.map(({ slug }) => slug) : last ? [last] : []) : undefined,
      });

      // Only a reply the person was waiting for, or one that speaks to them, is worth a push; bots answering each other are not.
      const toPerson = spoken.filter((line) => line.forUser);
      if (room.settings.notifications && finalStatus !== "stopped" && toPerson.length > 0) {
        const last = toPerson.at(-1)!;
        await Promise.resolve(
          notify?.({
            title: `#${room.name}`,
            body: clip(last.text.replace(/\s+/g, " "), 140),
            url: `/?room=${room.id}`,
            room: room.id,
            kind: "finished",
            speaker: last.slug,
            ...(author ? { author } : {}),
          }),
        ).catch(() => {});
      }
      // (stage 2.8) A person whose message nobody could answer is told, and only they: a failure in their room is theirs.
      if (guest && room.settings.notifications && finalStatus === "failed") {
        await Promise.resolve(
          notify?.({
            title: `#${room.name}`,
            body: "Nobody could answer your message",
            url: `/?room=${room.id}`,
            room: room.id,
            kind: "failed",
            author: guest,
          }),
        ).catch(() => {});
      }
    } catch (err) {
      log(`[rooms] turn failed: ${(err as Error).message}`);
      await rooms
        .patchTurn(roomId, turn.id, { runs: runList(), status: state.abort ? "stopped" : "failed" })
        .catch(() => {});
    } finally {
      // Only this turn may release the room: a Stop followed by a new message must not have its
      // successor's active entry deleted by the turn that is still unwinding.
      release(roomId, turn.id);
      void drain(roomId);
    }
  }

  /** Marks the turn running and lets it run in the background. The caller owns the active slot. */
  async function begin(
    roomId: string,
    turn: RoomTurn,
    message: RoomMessage,
    late = false,
    from: GoesOn | null = null,
  ): Promise<void> {
    if (!stateOf(roomId, turn.id)) {
      // A Stop won the race while the message was being written.
      await rooms.patchTurn(roomId, turn.id, { status: "stopped" }).catch(() => {});
      return;
    }
    await rooms.patchTurn(roomId, turn.id, { status: "running" });
    void runTurn(roomId, turn, message, late, from).catch((err) => {
      log(`[rooms] turn failed: ${(err as Error).message}`);
      void rooms.patchTurn(roomId, turn.id, { status: "failed" }).catch(() => {});
      release(roomId, turn.id);
      void drain(roomId);
    });
  }

  /** Runs the next queued message, if any. */
  async function drain(roomId: string): Promise<void> {
    if (active.has(roomId)) return;
    const queue = queues.get(roomId);
    const next = queue?.shift();
    if (!queue || queue.length === 0) queues.delete(roomId);
    if (!next) return;
    if (next.floor) {
      const state = aside.get(next.turnId);
      if (state) {
        aside.delete(next.turnId);
        active.set(roomId, state);
      } else void drain(roomId);
      return next.floor();
    }
    // Reserve the room before the first await: a send or another drain must not start a turn meanwhile.
    active.set(roomId, { turnId: next.turnId, abort: false, threads: new Map(), left: new Set() });
    const room = await rooms.get(roomId);
    const turn = room?.turns.find((candidate) => candidate.id === next.turnId);
    if (!turn || turn.status !== "queued") {
      if (active.get(roomId)?.turnId === next.turnId) active.delete(roomId);
      void drain(roomId);
      return;
    }
    const refused = await whyNot(room!, turn).catch(() => NOT_CHECKED);
    if (refused) {
      log(`[rooms] a queued message didn't run: ${refused.why}`);
      const { skipped } = refused;
      const said = skipped
        ? { skipped: speakersFor(room!, next.message, nameOf).map(({ slug }) => ({ slug, reasons: [skipped] })) }
        : {};
      await rooms.patchTurn(roomId, turn.id, { status: "failed", ...said }).catch(() => {});
      if (active.get(roomId)?.turnId === turn.id) active.delete(roomId);
      void drain(roomId);
      return;
    }
    try {
      await begin(roomId, turn, next.message);
    } catch (err) {
      log(`[rooms] queued turn failed to start: ${(err as Error).message}`);
      if (active.get(roomId)?.turnId === turn.id) active.delete(roomId);
      await rooms.patchTurn(roomId, turn.id, { status: "failed" }).catch(() => {});
      void drain(roomId);
    }
  }

  /**
   * (stage 2.11) The bots a person's message names (or, naming nobody, the room's default) that can't run for a person, with why.
   * What the turn finds out later (a router's pick, a bot brought in) is added when it happens (`noteSkipped`).
   */
  async function skippedFor(room: Room, message: RoomMessage): Promise<Pick<RoomTurn, "skipped">> {
    if (!isGuest(message.author)) return {};
    for (const [slug, bot] of await bots()) names.set(slug, bot.name);
    const out: NonNullable<RoomTurn["skipped"]> = [];
    for (const member of speakersFor(room, message, nameOf)) {
      const reasons = guestBlockers ? await guestBlockers(member.slug).catch(() => ["not-checked"]) : ["not-checked"];
      if (reasons.length > 0) out.push({ slug: member.slug, reasons });
    }
    return out.length > 0 ? { skipped: out } : {};
  }

  /** Where a turn that was cut goes on: what T3 has of the parts nobody saw the end of, and who is still to speak. */
  async function whereItStopped(room: Room, turn: RoomTurn): Promise<GoesOn & { runs: RoomRun[] }> {
    const has: RoomRun[] = [];
    const first: string[] = [];
    const runs: RoomRun[] = [];
    for (const run of turn.runs) {
      const unseen =
        !run.status || (turn.cut?.why !== "restart" && run === turn.runs.at(-1) && run.status === "timeout");
      const threadId = room.members.find((member) => member.slug === run.slug)?.threadId;
      if (!unseen || !threadId) {
        runs.push(run);
        continue;
      }
      first.push(run.slug);
      // Not caught: with T3 away nobody is asked twice.
      const seen = (await rpc.call("orchestration.getThreadProjection", { threadId })) as Projection;
      const begun = seen?.runs?.find((one) =>
        run.messageId ? one.userMessageId === run.messageId : !!run.runId && one.id === run.runId,
      );
      const now = begun && seen!.runs!.find((one) => one.id === continuedRun(seen!.runs!, begun.id));
      if (now && (!["failed", "cancelled", "interrupted", "rolled_back"].includes(now.status) || mayGoOn(now, 0)))
        has.push({ ...run, runId: begun.id, messageId: begun.userMessageId });
      else if (begun) runs.push({ ...run, runId: begun.id, status: "stopped", at: new Date(nowMs()).toISOString() });
      // Else T3 never got it: it is asked as if for the first time.
    }
    const next = [...new Set([...first, ...(turn.next ?? [])])].filter((slug) =>
      room.members.some((member) => member.slug === slug && member.status !== "unavailable"),
    );
    return { has, next, runs: [...runs, ...has] };
  }

  return {
    isBusy: (roomId: string) => statesOf(roomId).length > 0,
    queued: (roomId: string) => queues.get(roomId)?.length ?? 0,

    /**
     * A message sent while a turn runs is written down as `queued` and waits its turn, like the
     * one-to-one composer's queue. The record is persisted before the turn starts, so the room
     * shows it immediately and a reload/another device sees it too.
     */
    async send(roomId: string, message: RoomMessage): Promise<{ turn: RoomTurn; queued: boolean }> {
      const room = await rooms.get(roomId);
      if (!room) throw new Error("no such room");
      const refused = mayRun?.(room);
      if (refused) throw new RoomsError(refused, 409);
      // (stage 2.4) The author is the caller's to give, and is cut to what it must be; a program's message has none.
      const author = message.fromKey ? null : readAuthor(message.author);
      const { author: _given, ...rest } = message;
      const clean = { ...rest, ...(author ? { author } : {}), text: String(message.text ?? "").trim() };
      const files = message.attachments ?? [];
      if (!clean.text && !message.mentions?.length && files.length === 0)
        throw new Error("a room message needs text or a file");
      // (#204) A card is answered once, by the first message that says it answers it, and only a card of this room's members.
      if (message.answersCard) {
        const { threadId, itemId } = message.answersCard;
        if (!room.members.some((member) => member.threadId === threadId))
          throw new RoomsError("that card isn't in this room", 400);
        if (
          room.turns.some(
            (earlier) => earlier.answersCard?.threadId === threadId && earlier.answersCard.itemId === itemId,
          )
        )
          throw new RoomsError("that card was already answered", 409);
      }
      const turn: RoomTurn = {
        id: randomUUID(),
        at: new Date().toISOString(),
        text: clean.text,
        mentions: clean.mentions ?? [],
        replyTo: clean.replyTo ?? null,
        status: "queued",
        runs: [],
        ...(files.length > 0 ? { attachments: files } : {}),
        ...(message.answersCard ? { answersCard: message.answersCard } : {}),
        ...(message.fromKey ? { fromKey: message.fromKey } : {}),
        ...(author ? { author } : {}),
        ...(await skippedFor(room, clean)),
      };
      // Reserve before the first write: two sends in the same tick must not both start a turn.
      const busy = active.has(roomId);
      if (!busy) active.set(roomId, { turnId: turn.id, abort: false, threads: new Map(), left: new Set() });
      try {
        await rooms.appendTurn(roomId, turn);
      } catch (err) {
        if (active.get(roomId)?.turnId === turn.id) active.delete(roomId);
        void drain(roomId);
        throw err;
      }
      if (busy) {
        const queue = queues.get(roomId) ?? [];
        queue.push({ turnId: turn.id, message: clean });
        queues.set(roomId, queue);
        // The turn we queued behind may have finished while this message was being written: its
        // finally drained an empty queue and would leave this one stranded.
        if (!active.has(roomId)) void drain(roomId);
        return { turn, queued: true };
      }
      try {
        await begin(roomId, turn, clean);
      } catch (err) {
        if (active.get(roomId)?.turnId === turn.id) active.delete(roomId);
        await rooms.patchTurn(roomId, turn.id, { status: "failed" }).catch(() => {});
        void drain(roomId);
        throw err;
      }
      return { turn, queued: false };
    },

    /**
     * (section 54) A message that waited for a paused bot is answered by it now, in the turn it was written in. Once: a turn that bot
     * already has a part in is left as it is. Resolves when the bot's part is written down; refused while the room answers another.
     */
    async answerLate(roomId: string, turnId: string, slug: string): Promise<void> {
      const room = await rooms.get(roomId);
      const turn = room?.turns.find((one) => one.id === turnId);
      if (!room || !turn) throw new RoomsError("that message is gone", 404);
      const kept = turn.skipped?.find((one) => one.slug === slug && one.reasons.includes(SKIPPED_PAUSED));
      if (!kept) {
        // It was answered, or a stop came between taking the note off and sending: its part says which, and else T3 does.
        const part = turn.runs.findLast((run) => run.slug === slug);
        if (part?.status) return;
        const threadId = room.members.find((member) => member.slug === slug)?.threadId;
        if (part?.messageId && threadId) {
          const seen = (await rpc.call("orchestration.getThreadProjection", { threadId })) as Projection;
          if (seen?.runs?.some((run) => run.userMessageId === part.messageId)) return;
        }
      }
      if (!room.members.some((member) => member.slug === slug && member.status !== "unavailable"))
        throw new RoomsError("the bot isn't in that room any more", 409);
      const refused = await whyNot(room, turn);
      if (refused) throw new RoomsError(refused.why, 409);
      if (active.has(roomId)) throw new RoomsError("the room is answering another message", 423);
      active.set(roomId, { turnId, abort: false, threads: new Map(), left: new Set() });
      try {
        const left = (turn.skipped ?? []).filter((one) => one !== kept);
        // Its old part, if it was stopped as it began, gives way to the new one. A bot's own coming back stays: T3 has that run still.
        const runs = turn.runs.filter((run) => run.slug !== slug || turn.woke);
        await rooms.patchTurn(roomId, turnId, { skipped: left, runs });
        await begin(roomId, { ...turn, skipped: left, runs }, { ...messageOf(turn), mentions: [slug] }, true);
      } catch (error) {
        if (active.get(roomId)?.turnId === turnId) active.delete(roomId);
        throw error;
      }
    },

    /**
     * A bot that came back by itself: T3 already has it answering, because a command it had left running ended. The room takes the answer as
     * one of its own, in a turn nobody wrote, for whom the command was left running for: every limit of theirs is asked again.
     */
    async wake(roomId: string, woken: Woken): Promise<void> {
      const room = await rooms.get(roomId);
      const left = room?.turns.find((turn) => turn.id === woken.turnId);
      if (!room || !left || room.turns.some((turn) => turn.runs.some((run) => run.runId === woken.runId))) return;
      const { slug, threadId, runId, messageId } = woken;
      const turn: RoomTurn = {
        id: randomUUID(),
        at: woken.at,
        text: "",
        mentions: [slug],
        replyTo: null,
        status: "running",
        runs: [{ slug, runId, messageId }],
        woke: { turnId: left.id, work: woken.work },
        ...(left.fromKey ? { fromKey: left.fromKey } : {}),
        ...(left.author ? { author: left.author } : {}),
      };
      const refused = await whyNot(room, turn).catch(() => NOT_CHECKED);
      const tooMany = returnsLimit(room.turns, left);
      if (refused || tooMany) {
        await rpc.dispatch({ type: "thread.stop", threadId, stopDelegatedTasks: true }).catch(() => {});
        const at = new Date(nowMs()).toISOString();
        Object.assign(turn.runs[0]!, { status: "stopped", at });
        if (refused) {
          turn.status = "failed";
          if (refused.skipped) turn.skipped = [{ slug, reasons: [refused.skipped] }];
        } else Object.assign(turn, { status: "done", cut: { why: "returns", at, limit: tooMany }, next: [slug] });
        await rooms.appendTurn(roomId, turn);
        return;
      }
      aside.set(turn.id, {
        roomId,
        turnId: turn.id,
        abort: false,
        threads: new Map([[slug, threadId]]),
        left: new Set(),
      });
      try {
        await rooms.appendTurn(roomId, turn);
        await begin(roomId, turn, messageOf(turn), false, { has: turn.runs, next: [slug] });
      } catch (error) {
        release(roomId, turn.id);
        throw error;
      }
    },

    /**
     * "Go on from here", on a turn a restart or one of the room's limits cut. What was said in it stays, and nobody is asked again for
     * it. A bot that had come back by itself goes on beside the room's turn, as it does then (`wake`). `person`: somebody pressed it.
     */
    async resume(roomId: string, turnId: string, person = true): Promise<void> {
      const room = await rooms.get(roomId);
      const turn = room?.turns.find((one) => one.id === turnId);
      if (!room || !turn) throw new RoomsError(tr("roomCut.gone"), 404);
      if (!turn.cut || turn.status === "running") throw new RoomsError(tr("roomCut.moved"), 409);
      const refused = await whyNot(room, turn);
      if (refused) throw new RoomsError(refused.why, 409);
      if ((!turn.woke && active.has(roomId)) || stateOf(roomId, turnId)) throw new RoomsError(tr("roomCut.busy"), 423);
      const state: ActiveTurn = { turnId, abort: false, threads: new Map(), left: new Set() };
      if (turn.woke) aside.set(turnId, { ...state, roomId });
      else active.set(roomId, state);
      try {
        const { runs, has, next } = await whereItStopped(room, turn);
        const begun = turn.runs.length > 0;
        await rooms.patchTurn(roomId, turnId, { runs, cut: undefined, next, ...(person ? { resumed: true } : {}) });
        // One that waited in line, or that nobody had begun, is only answered now.
        const from =
          begun || next.length > 0
            ? { has, next: next.length > 0 ? next : [room.settings.lead], cut: true as const }
            : null;
        await begin(roomId, { ...turn, runs }, messageOf(turn), false, from);
      } catch (error) {
        release(roomId, turnId);
        void drain(roomId);
        throw error;
      }
    },

    /** The bots that had come back by themselves when the gateway stopped: T3 went on with them, and so does the room. */
    async takeBack(): Promise<void> {
      await this.recover(); // T3 may answer before the gateway came to it
      const cut = (turn: RoomTurn) =>
        turn.woke && turn.cut?.why === "restart" && turn.runs.length === 1 && !turn.runs[0]!.status;
      await Promise.all(
        (await rooms.list()).flatMap((room) =>
          room.turns
            .filter(cut)
            .map((turn) =>
              this.resume(room.id, turn.id, false).catch((error: Error) =>
                log(`[rooms] ${room.name}: ${error.message}`),
              ),
            ),
        ),
      );
    },

    /**
     * (section 54) `slug`'s message came back from T3 unanswered, because it was paused: the turn says it waits, and stops waiting for
     * it. `answerLate` answers it when the bot is back.
     */
    async heldBack(roomId: string, turnId: string, slug: string): Promise<void> {
      const state = stateOf(roomId, turnId);
      if (state) {
        (state.held ??= new Set()).add(slug);
        state.left.add(slug);
      }
      const turn = (await rooms.get(roomId))?.turns.find((one) => one.id === turnId);
      if (!turn || turn.skipped?.some((one) => one.slug === slug && one.reasons.includes(SKIPPED_PAUSED))) return;
      await rooms.patchTurn(roomId, turnId, {
        skipped: [...(turn.skipped ?? []).filter((one) => one.slug !== slug), { slug, reasons: [SKIPPED_PAUSED] }],
      });
    },

    /**
     * (Undo) `slug` leaves the turn in flight: a message to it still on its way is stopped once T3 has it, as Stop does for the
     * whole room. The caller stops the run T3 already has.
     */
    leave(roomId: string, slug: string): void {
      for (const state of statesOf(roomId)) state.left.add(slug);
    },

    /** Stop interrupts the members that are answering, ends what is left running here, and clears the queue. */
    async stop(roomId: string): Promise<boolean> {
      const states = statesOf(roomId);
      const waiting = queues.get(roomId) ?? [];
      queues.delete(roomId);
      await rooms.stopQueued(roomId).catch(() => null);
      for (const state of states) state.abort = true;
      for (const { floor } of waiting) floor?.();
      const before = stopWork && (await rooms.get(roomId));
      const left = new Set(before ? goingOn(before.turns).map((work) => work.threadId) : []);
      if (before && left.size) await stopWork(before);
      if (!states.length) return left.size > 0;
      await Promise.all(
        states
          .flatMap((state) => [...state.threads.values()])
          .map((threadId) =>
            threadId && !left.has(threadId)
              ? rpc.dispatch({ type: "thread.stop", threadId, stopDelegatedTasks: true }).catch(() => {})
              : null,
          ),
      );
      const room = await rooms.get(roomId);
      for (const { turnId } of states) {
        const turn = room?.turns.find((candidate) => candidate.id === turnId);
        // A turn that already ended keeps its own verdict; Stop must not rewrite a completed turn.
        if (turn?.status === "running" || turn?.status === "queued")
          await rooms.patchTurn(roomId, turnId, { status: "stopped" });
        release(roomId, turnId);
      }
      return true;
    },

    /** The conversation a bot has in this room, made when it has none yet. */
    async threadOf(roomId: string, slug: string): Promise<string> {
      const room = await rooms.get(roomId);
      const member = room?.members.find((one) => one.slug === slug);
      if (!room || !member) throw new RoomsError("the bot isn't in that room", 409);
      const { threadId } = await ensureThread(room, member, await bots(), await defaults());
      if (!threadId) throw new RoomsError("the bot has no conversation in that room", 409);
      return threadId;
    },

    /** What was said here after a moment, by people and bots, newest 40 lines, for a routine that watches the room. */
    async saidSince(roomId: string, since: number): Promise<string[]> {
      const room = await rooms.get(roomId);
      if (!room) return [];
      for (const [slug, bot] of await bots()) names.set(slug, bot.name);
      const lines = (await readHistory(room)).filter((line) => (Date.parse(line.at) || 0) > since);
      return lines.slice(-40).map((line) => formatRoomLine(line));
    },

    /** The room's last message once it was answered, with what each bot said to it; null while one is at work, or with none. */
    async lastExchange(roomId: string) {
      const room = await rooms.get(roomId);
      const turn = room?.turns.at(-1);
      if (!room || !turn || turn.status !== "done") return null;
      const from = Date.parse(turn.at) || 0;
      const replies = (await readHistory(room)).flatMap((line) =>
        line.author.kind === "bot" && (Date.parse(line.at) || 0) >= from
          ? [{ slug: line.author.slug, text: line.text }]
          : [],
      );
      return { room, turnId: turn.id, message: turn.text, replies };
    },

    /** A turn that was running or queued when the gateway stopped waits for somebody to say "go on" (`resume`). */
    recover(): Promise<string[]> {
      return (recovered ??= rooms.interruptRunning().then((interrupted) => {
        if (interrupted.length > 0) log(`[rooms] marked ${interrupted.length} turn(s) interrupted`);
        return interrupted;
      }));
    },
  };
}

export type RoomEngine = ReturnType<typeof createRoomEngine>;
