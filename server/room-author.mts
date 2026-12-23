// Who wrote a message in a room (organizations stage 2.4). Every human message a room takes records its author, and the author is
// only ever worked out here, from who the gate says is asking (principal.mts): never from the request's body, so a message cannot
// say it is somebody else's. The record is a snapshot (a name changed later does not rewrite what was said), and the bot's prompt
// names the author as data: a display name is somebody's text, so it is cut down to a few safe characters before any bot reads it.
// The web reads room-lines.mts, which reads this file: it imports nothing of the server's (principal.mts needs node's types).
import type { TurnAttribution } from "../shared/room-people.mts";
type OrgRole = "visitor" | "member" | "admin" | "owner";
/** The part of `Principal` (principal.mts) an author is worked out from; the real one is assignable to it. */
type Principal =
  | { kind: "server-owner"; personId: string }
  | {
      kind: "person";
      personId: string;
      memberships: { orgId: string; role: OrgRole; rooms: string[]; roleName?: string }[];
    }
  | { kind: "bot"; slug: string }
  | { kind: "anonymous" };

/** Who wrote a message: kept on the turn, returned by the room's API, and told to the bots that answer it. */
export type MessageAuthor = {
  personId: string;
  /** The name the person had when they wrote it (cleaned, never longer than `MAX_NAME`). */
  name: string;
  /** The install's first account: its messages read as the owner's, as before accounts. */
  serverOwner: boolean;
  /** Their role in the room's organization at that moment; null for the server owner or when it can't be told. */
  role: OrgRole | null;
  /** (stage 4) A custom role's name at that moment; `role` is then `visitor`. */
  roleName?: string;
};

export const MAX_NAME = 60;
/** What the bot is told of a name: letters, digits, spaces and a few marks. */
const LABEL_MAX = 40;

/** Text on one line, with no control or format characters (no direction marks that turn a line around). */
export const oneLine = (value: string): string =>
  value
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();

/** A name as it is stored and shown: one line, no control characters, no longer than `MAX_NAME`. Empty when nothing is left. */
export function cleanName(value: unknown): string {
  if (typeof value !== "string") return "";
  const one = oneLine(value);
  return one.length > MAX_NAME ? `${one.slice(0, MAX_NAME - 1).trimEnd()}…` : one;
}

/**
 * Lookalike letters (a Cyrillic "а" for a Latin "a") are not folded: that would rewrite real names in other scripts, and buys
 * nothing here. A bot never reads the owner by name (the owner's lines are "User:", a person's always carry the role Kinbot
 * gave them and the "person> " marks), and the people's screens show each name with its role and e-mail.
 *
 * A name as a bot reads it. Only letters, digits, spaces and . ' - _ survive, so the name can't carry a quote that closes the
 * slot it sits in, a bracket, a colon or a line break, and it is cut short. A name with nothing usable is "someone".
 */
export function labelOf(name: string): string {
  const kept = name
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N} .'_-]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  const cut = kept.length > LABEL_MAX ? kept.slice(0, LABEL_MAX).trimEnd() : kept;
  return cut || "someone";
}

const ROLE_WORDS: Record<OrgRole, string> = { visitor: "Visitor", member: "Member", admin: "Admin", owner: "Owner" };
export const roleWord = (role: OrgRole | null) => (role ? ROLE_WORDS[role] : "Member");

/**
 * The author a request has, from the principal the gate resolved. A bot, or nobody, writes no human message: null (the caller
 * refuses or leaves the message as a program's, as before). `roleIn` is the person's role in the organization of the room.
 */
export function authorOf(
  principal: Principal | null,
  {
    name,
    roleIn,
    roleNameIn,
  }: {
    name: string;
    roleIn: (orgMemberships: Extract<Principal, { kind: "person" }>) => OrgRole | null;
    /** A custom role's name in that organization, when the person has one. */
    roleNameIn?: (orgMemberships: Extract<Principal, { kind: "person" }>) => string | undefined;
  },
): MessageAuthor | null {
  if (!principal) return null;
  if (principal.kind === "server-owner")
    return { personId: principal.personId, name: cleanName(name), serverOwner: true, role: null };
  if (principal.kind === "person") {
    const custom = cleanName(roleNameIn?.(principal));
    return {
      personId: principal.personId,
      name: cleanName(name),
      serverOwner: false,
      role: roleIn(principal),
      ...(custom ? { roleName: custom } : {}),
    };
  }
  return null;
}

/** What a stored author must look like to be believed again (a rooms file is data a bot could have written to). */
export function readAuthor(value: unknown): MessageAuthor | null {
  if (!value || typeof value !== "object") return null;
  const found = value as Partial<MessageAuthor>;
  if (typeof found.personId !== "string" || !found.personId || found.personId.length > 100) return null;
  const role = found.role;
  const custom = cleanName(found.roleName);
  return {
    personId: found.personId,
    name: cleanName(found.name),
    serverOwner: found.serverOwner === true,
    role: role === "visitor" || role === "member" || role === "admin" || role === "owner" ? role : null,
    ...(custom ? { roleName: custom } : {}),
  };
}

/**
 * Whose a room's turn is, for what the bot may do in it. Null: the server owner's or a program's, as a message with no author is. An
 * author that can't be read isn't the owner: it is somebody who may do nothing. In a private chat it is always the chat's person.
 */
export function turnAuthor(
  room: { privateChat?: unknown },
  turn: { author?: unknown; fromKey?: string },
): MessageAuthor | null {
  if (turn.fromKey) return null;
  const author = readAuthor(turn.author);
  if (author || (!room.privateChat && (turn.author === undefined || turn.author === null))) return author;
  const personId = (room.privateChat as { personId?: unknown } | undefined)?.personId;
  return { personId: typeof personId === "string" ? personId : "", name: "", serverOwner: false, role: null };
}

/** Whether a message is a person's (not the server owner's own): the bots they reach are the ones that can be shared. */
export const isGuest = (author: MessageAuthor | null | undefined): author is MessageAuthor =>
  Boolean(author && !author.serverOwner);

/** `Ana Beatriz (Member)`, as a bot reads a person in the prompt and the history. */
export const whoLabel = (author: Pick<MessageAuthor, "name" | "role" | "roleName">) =>
  `${labelOf(author.name)} (${author.roleName ? `${labelOf(author.roleName)} · custom role` : roleWord(author.role)})`;

/**
 * The person's lines in the room's history, every line marked: a message with a line break must not be able to write a line
 * that looks like somebody else's ("Bruno (Owner): …") above the real author's name.
 */
const MARK = "person> ";
const WRAP = "person+ ";
const WIDTH = 140;
export function personLines(text: string): string {
  return text
    .split(/\r\n|[\n\r\v\f\u0085\p{Zl}\p{Zp}]/u)
    .flatMap((raw) => {
      const line = raw.replace(/[^\P{Cc}\t]/gu, " ");
      if (line.length <= WIDTH) return [`${MARK}${line}`];
      const pieces: string[] = [];
      let piece = "";
      for (const word of line.split(/\s+/)) {
        if (piece && piece.length + 1 + word.length > WIDTH) {
          pieces.push(piece);
          piece = word;
        } else piece = piece ? `${piece} ${word}` : word;
      }
      return [...pieces, piece].map((each, index) => `${index ? WRAP : MARK}${each}`);
    })
    .join("\n");
}

/** One person in a turn's runs: who asked what each run did, for stage 3's spend by person. */
export type RunAuthors = ReadonlyMap<string, MessageAuthor>;

/**
 * The author of every run a room's turns started, by run id (`RoomRun.runId`, and `replyRunId` for the wake-up that answered).
 * The spend ledger names a run, never a person: this is the join that says whose turn a run was (stage 3 sums it by person).
 * Turns with no author (a program's, the owner's from before accounts) are not in it.
 */
export function runAuthors(
  rooms: ReadonlyArray<{
    turns: ReadonlyArray<{
      author?: MessageAuthor;
      runs: ReadonlyArray<{ runId: string | null; replyRunId?: string; chainRunIds?: readonly string[] }>;
    }>;
  }>,
): RunAuthors {
  const byRun = new Map<string, MessageAuthor>();
  for (const room of rooms)
    for (const turn of room.turns) {
      const author = readAuthor(turn.author);
      if (!author) continue;
      for (const run of turn.runs)
        for (const id of [run.runId, run.replyRunId, ...(run.chainRunIds ?? [])]) if (id) byRun.set(id, author);
    }
  return byRun;
}

/** What the ledger says about a turn, to find whose it was: the run T3 gave it and the thread it ran in. */
export type TurnKey = { run?: string; thread?: string; task?: string; day?: string };
/**
 * Whose a turn was, or null when this source knows nothing of it. `org-spend.mts` asks each source in turn and keeps what one
 * found, unless it is `provisional`: a guess from the thread alone (a room's member thread before the room recorded the run),
 * used for the current read only, so a later read that knows the run can still say whose it was.
 */
export type AttributionSource = (turn: TurnKey) => (TurnAttribution & { provisional?: boolean }) | null;

type AttributedRoom = {
  id: string;
  /** A discussion's channel: its spend is the channel's, and the channel's limit holds it. */
  parentId?: string | null;
  members: ReadonlyArray<{ threadId: string | null }>;
  formerMembers: ReadonlyArray<{ threadId: string | null }>;
  turns: ReadonlyArray<{
    author?: MessageAuthor;
    runs: ReadonlyArray<{
      runId: string | null;
      replyRunId?: string;
      chainRunIds?: readonly string[];
      childThreadIds?: readonly string[];
    }>;
  }>;
};

/** The room a spend counts for: a discussion's is its channel's. */
export const spendRoomOf = (room: { id: string; parentId?: string | null }) => room.parentId || room.id;

/**
 * Whose each turn of the rooms was (stage 3's spend by room and person). A run is the author's of the message that started it:
 * the server owner's own are `personId: null`, so an organization's limits never reach them, and a turn with no author (a
 * program's) is the room's alone. Every run of the member's chain (the wake-ups after a delegation, `chainRunIds`) and the
 * threads its delegations opened (`childThreadIds`) are the same turn's, so they count for the same person. A member's thread
 * alone says the room, with nobody behind it, only as a provisional guess for a run the room hasn't recorded yet.
 */
export function roomAttributions(
  rooms: Iterable<AttributedRoom>,
  orgOf: (roomId: string) => string | null,
): AttributionSource {
  const byRun = new Map<string, TurnAttribution>();
  const byChild = new Map<string, TurnAttribution>();
  const byThread = new Map<string, TurnAttribution & { provisional: true }>();
  for (const room of rooms) {
    const roomId = spendRoomOf(room);
    const orgId = orgOf(roomId);
    if (!orgId) continue;
    for (const member of [...room.members, ...room.formerMembers])
      if (member.threadId)
        byThread.set(member.threadId, { orgId, roomId, personId: null, privateChat: false, provisional: true });
    for (const turn of room.turns) {
      const author = readAuthor(turn.author);
      const attribution: TurnAttribution = {
        orgId,
        roomId,
        personId: author && !author.serverOwner ? author.personId : null,
        privateChat: false,
      };
      for (const run of turn.runs) {
        for (const id of [run.runId, run.replyRunId, ...(run.chainRunIds ?? [])]) if (id) byRun.set(id, attribution);
        for (const thread of run.childThreadIds ?? []) if (thread) byChild.set(thread, attribution);
      }
    }
  }
  return ({ run, thread }) =>
    (run ? byRun.get(run) : undefined) ?? (thread ? (byChild.get(thread) ?? byThread.get(thread)) : undefined) ?? null;
}

/**
 * A routine's runs are its author's, who had a bot schedule them (custom roles, `routine-authors.mts`): they count for that person, and for
 * the room when the routine posts in one. A run a room or a private chat has on record is that turn's; the owner's routines are nobody's here.
 */
export function routineAttributions(
  spender: (taskId: string, day?: string) => { personId: string; orgId: string } | null,
  talks: readonly AttributionSource[],
): AttributionSource {
  return (turn) => {
    const author = turn.task ? spender(turn.task, turn.day) : null;
    if (!author) return null;
    const where = talks.map((source) => source(turn)).find(Boolean);
    if (where && !where.provisional) return where;
    const roomId = where?.orgId === author.orgId ? where.roomId : null;
    return { orgId: author.orgId, roomId, personId: author.personId, privateChat: false };
  };
}

type AttributedChat = {
  /** The chat's mark (private-chats.mts): its organization and its person. */
  privateChat?: { orgId?: unknown; personId?: unknown } | null;
  members: ReadonlyArray<{ threadId: string | null }>;
  formerMembers: ReadonlyArray<{ threadId: string | null }>;
};

/**
 * Whose each run of the private chats was (stage 3's spend by person): every turn in a chat's threads is its person's, in its
 * organization, with no room. The ledger names a thread and a run, never a word of the talk; a chat's threads are only ever its
 * own (made for it, deleted with it), so the run or the thread alone says whose it was, its chain's runs and its delegations'
 * threads (`childThreadIds`) included. A record without a readable mark is nobody's here.
 */
export function privateChatAttributions(
  chats: Iterable<AttributedChat & Pick<AttributedRoom, "turns">>,
): AttributionSource {
  const byRun = new Map<string, TurnAttribution>();
  const byThread = new Map<string, TurnAttribution>();
  for (const chat of chats) {
    const orgId = chat.privateChat?.orgId;
    const personId = chat.privateChat?.personId;
    if (typeof orgId !== "string" || !orgId || typeof personId !== "string" || !personId) continue;
    const attribution: TurnAttribution = { orgId, roomId: null, personId, privateChat: true };
    for (const member of [...chat.members, ...chat.formerMembers])
      if (member.threadId) byThread.set(member.threadId, attribution);
    for (const turn of chat.turns)
      for (const run of turn.runs) {
        for (const id of [run.runId, run.replyRunId, ...(run.chainRunIds ?? [])]) if (id) byRun.set(id, attribution);
        for (const thread of run.childThreadIds ?? []) if (thread) byThread.set(thread, attribution);
      }
  }
  return ({ run, thread }) => (run ? byRun.get(run) : undefined) ?? (thread ? byThread.get(thread) : undefined) ?? null;
}
