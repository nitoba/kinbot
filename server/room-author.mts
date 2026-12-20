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
  | { kind: "person"; personId: string; memberships: { orgId: string; role: OrgRole; rooms: string[] }[] }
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
};

export const MAX_NAME = 60;
/** What the bot is told of a name: letters, digits, spaces and a few marks. */
const LABEL_MAX = 40;

/** A name as it is stored and shown: one line, no control characters, no longer than `MAX_NAME`. Empty when nothing is left. */
export function cleanName(value: unknown): string {
  if (typeof value !== "string") return "";
  const one = value
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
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
  }: { name: string; roleIn: (orgMemberships: Extract<Principal, { kind: "person" }>) => OrgRole | null },
): MessageAuthor | null {
  if (!principal) return null;
  if (principal.kind === "server-owner")
    return { personId: principal.personId, name: cleanName(name), serverOwner: true, role: null };
  if (principal.kind === "person")
    return { personId: principal.personId, name: cleanName(name), serverOwner: false, role: roleIn(principal) };
  return null;
}

/** What a stored author must look like to be believed again (a rooms file is data a bot could have written to). */
export function readAuthor(value: unknown): MessageAuthor | null {
  if (!value || typeof value !== "object") return null;
  const found = value as Partial<MessageAuthor>;
  if (typeof found.personId !== "string" || !found.personId || found.personId.length > 100) return null;
  const role = found.role;
  return {
    personId: found.personId,
    name: cleanName(found.name),
    serverOwner: found.serverOwner === true,
    role: role === "visitor" || role === "member" || role === "admin" || role === "owner" ? role : null,
  };
}

/** Whether a message is a person's (not the server owner's own): the bots they reach are the ones that can be shared. */
export const isGuest = (author: MessageAuthor | null | undefined): author is MessageAuthor =>
  Boolean(author && !author.serverOwner);

/** `Ana Beatriz (Member)`, as a bot reads a person in the prompt and the history. */
export const whoLabel = (author: Pick<MessageAuthor, "name" | "role">) =>
  `${labelOf(author.name)} (${roleWord(author.role)})`;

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
      runs: ReadonlyArray<{ runId: string | null; replyRunId?: string }>;
    }>;
  }>,
): RunAuthors {
  const byRun = new Map<string, MessageAuthor>();
  for (const room of rooms)
    for (const turn of room.turns) {
      const author = readAuthor(turn.author);
      if (!author) continue;
      for (const run of turn.runs) for (const id of [run.runId, run.replyRunId]) if (id) byRun.set(id, author);
    }
  return byRun;
}

/**
 * (stage 3) What each run of a private chat's turns is attributed to, by run id: the organization and the person, never a room. The
 * spend ledger names a run, never a person or a word of the talk; this is the join that sums a person's private spend without reading
 * any of it. A room's turns have no `attribution` (they are the room's and their author's: `runAuthors`).
 */
export function runAttributions(
  chats: ReadonlyArray<{
    turns: ReadonlyArray<{
      attribution?: TurnAttribution;
      runs: ReadonlyArray<{ runId: string | null; replyRunId?: string }>;
    }>;
  }>,
): ReadonlyMap<string, TurnAttribution> {
  const byRun = new Map<string, TurnAttribution>();
  for (const chat of chats)
    for (const turn of chat.turns) {
      const found = turn.attribution;
      if (!found?.privateChat || typeof found.orgId !== "string" || typeof found.personId !== "string") continue;
      const attribution: TurnAttribution = {
        orgId: found.orgId,
        roomId: null,
        personId: found.personId,
        privateChat: true,
      };
      for (const run of turn.runs) for (const id of [run.runId, run.replyRunId]) if (id) byRun.set(id, attribution);
    }
  return byRun;
}
