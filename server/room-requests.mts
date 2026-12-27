// What the bots of a room wait on, and who may answer (organizations stage 2.8 and 2.9; proposal's "Regras": Aprovações, Perguntas do
// bot, Início e Precisa de você). Pure rules at the top, then the service the routes and the pushes ask. Nothing here talks to T3
// or the accounts itself: what is waiting, who is who, and how an answer reaches T3 are handed in.
//
// - An approval a bot raises in a room goes to whoever asked, if they may approve there (stage 4: the role's `rooms.approve`, an
//   admin or owner's included); else to those of the organization who may. The server owner hears every one. A visitor or member
//   never approves (unless the room lets Members), and nobody but the server owner gives a bot more freedom: only "accept" and
//   "decline" are taken, never "always allow" or "for the session".
// - A question goes to whoever asked. In a room the first answer wins and the others see who gave it. A visitor never answers.
// - "Whoever asked" is the author of the newest turn that started the bot in that room (server/room-author.mts).
import { logEvent } from "./action-log.mts";
import { readAuthor, type MessageAuthor } from "./room-author.mts";
import type { LogWhat } from "../shared/action-log.mts";
import { checkAnswers, type AskedQuestions } from "./room-questions.mts";
import type { Membership, OrgRole } from "./principal.mts";
import { can } from "./permission-check.mts";
import type { AnswerRecord, AnswerStore } from "./request-answers.mts";
import type { Room } from "./rooms.mts";
import { forUser } from "../shared/room-attention.mts";
import { isDismissed, type Dismissed } from "../shared/needs-dismissed.mts";
import type {
  CannotAnswer,
  HomeView,
  NeedView,
  RequestKind,
  RoomAuthorView,
  RoomNewsView,
  RoomRequestView,
} from "../shared/room-people.mts";

// ---------- the rules ----------

/** Only an admin or an owner approves; a member asks, a visitor reads. */
export const mayApprove = (role: OrgRole | null) => role === "admin" || role === "owner";
/** A member and above answer a bot's question; a visitor only reads. */
export const mayAnswerQuestion = (role: OrgRole | null) => role === "member" || role === "admin" || role === "owner";

/**
 * Whether a role may answer a request of this kind, and why not. `membersApprove` (stage 3): the room lets its Members approve what
 * its bots ask; a Visitor never does, and nobody gives a bot more freedom than "accept" or "decline" through here.
 */
export function answerRule(
  kind: RequestKind,
  role: OrgRole | null,
  membersApprove = false,
): { ok: true } | { ok: false; why: CannotAnswer } {
  if (kind === "approval") {
    if (mayApprove(role) || (membersApprove && role === "member")) return { ok: true };
    return { ok: false, why: role === "member" ? "admins-approve" : "visitors-read" };
  }
  return mayAnswerQuestion(role) ? { ok: true } : { ok: false, why: "visitors-read" };
}

/**
 * (stage 4) `answerRule` for a membership, built-in or custom, in one room (or its channel, for a discussion). A custom role
 * approves where its `rooms.approve` says, whatever the room's switch: the switch is the built-in Member's. A private chat is
 * in no room: whoever talks alone answers their own chat's question, and only who approves everywhere its approvals.
 */
export function answerRuleFor(
  kind: RequestKind,
  held: Membership | null,
  {
    rooms,
    privateChat = false,
    membersApprove = false,
  }: { rooms: readonly string[]; privateChat?: boolean; membersApprove?: boolean },
): { ok: true } | { ok: false; why: CannotAnswer } {
  const writes = privateChat ? can(held, "bots.private") : rooms.some((room) => can(held, "rooms.post", room));
  if (kind === "approval") {
    const approves = rooms.some((room) => can(held, "rooms.approve", room));
    if (approves || (membersApprove && held !== null && !held.custom && held.role === "member")) return { ok: true };
    return { ok: false, why: writes ? "admins-approve" : "visitors-read" };
  }
  return writes ? { ok: true } : { ok: false, why: "visitors-read" };
}

/** What T3 asks of a person, as the shell stream names it. `user_input` is a question; the rest of the listed kinds are approvals. */
const APPROVALS = new Set(["command", "file-change", "file-read", "permission", "mcp-elicitation"]);
export const kindOfWhat = (what: string): RequestKind | null =>
  APPROVALS.has(what) ? "approval" : what === "user_input" ? "question" : null;

/** A thing T3 holds, waiting for a person. */
export type Waiting = { threadId: string; requestId: string; what: string; at: string | null };
export type Viewer = { personId: string; name: string; serverOwner: boolean };

export type Directory = {
  /** The role a person has in an organization (a row); the server owner has none and is handled by the caller. */
  roleOf(personId: string, orgId: string): OrgRole | null;
  /** (stage 4) The person's membership, for what a custom role allows. Without it, the built-in role's rules. */
  rights?(personId: string, orgId: string): Membership | null;
  /**
   * (stage 4) Who of the organization may approve in this room (`channelId`: the channel a discussion was opened from). Without
   * it, its admins and owners.
   */
  approvers?(orgId: string, roomId: string, channelId?: string): string[];
  /** Whether the person was given this room (or is an admin or owner of its organization); `channelId` as above. */
  mayOpen(personId: string, roomId: string, orgId: string, channelId?: string): boolean;
  /** Everyone with an admin or owner row in the organization. */
  admins(orgId: string): string[];
};

/** Who hears a thing: these people, and the server owner (always, as today). */
export type Audience = { people: ReadonlySet<string>; owner: boolean };

/** What an answer sends T3: a decision for an approval, answers or a dismissal for a question. */
export type AnswerInput =
  | { decision: "accept" | "decline" }
  | { answers: Record<string, string | string[] | boolean | number> }
  | { dismiss: true };

export type Outcome = { status: number; body: unknown };

const ANSWERED_KEPT_MS = 10 * 60_000;
const FAILED_WINDOW_MS = 7 * 24 * 3600_000;
const view = (author: MessageAuthor | null): RoomAuthorView | null =>
  author
    ? {
        personId: author.personId,
        name: author.name,
        serverOwner: author.serverOwner,
        role: author.role,
        ...(author.roleName ? { roleName: author.roleName } : {}),
      }
    : null;

/** The questions' answers T3 takes, cut to what they can be: a few short strings. Null for anything else. */
export function cleanAnswers(value: unknown): Record<string, string | string[] | boolean | number> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const entries = Object.entries(value);
  if (entries.length === 0 || entries.length > 50) return null;
  const out: Record<string, string | string[] | boolean | number> = {};
  for (const [key, one] of entries) {
    if (key.length === 0 || key.length > 200) return null;
    if (typeof one === "string") {
      if (one.length > 20_000) return null;
      out[key] = one;
    } else if (typeof one === "boolean" || (typeof one === "number" && Number.isFinite(one))) out[key] = one;
    else if (
      Array.isArray(one) &&
      one.length <= 50 &&
      one.every((each) => typeof each === "string" && each.length <= 2_000)
    )
      out[key] = one as string[];
    else return null;
  }
  return out;
}

export type RequestsDeps = {
  rooms: () => Promise<readonly Room[]>;
  /** Everything T3 holds waiting for a person right now. */
  waiting: () => Promise<readonly Waiting[]>;
  roomOrg: (roomId: string) => string | null;
  botOrg: (slug: string) => string | null;
  botName: (slug: string) => string;
  directory: Directory;
  /**
   * (stage 2.9) What a waiting question asks, from the member thread's own row, cut to safe text (room-questions.mts) and masked;
   * null when it can't be read. Without it a person is shown no question and can only dismiss one.
   */
  questions?: (threadId: string, requestId: string) => Promise<AskedQuestions | null>;
  /** Sends the answer to T3. Rejects when T3 refuses. */
  respond: (threadId: string, requestId: string, input: AnswerInput) => Promise<void>;
  answers: AnswerStore;
  /** What a person dismissed from Needs you (failures of their own turns). */
  dismissed?: (personId: string) => Promise<Dismissed>;
  /** (stage 3) Whether Members approve this room's requests (an admin's switch on the room). A private chat's never. */
  membersApprove?: (roomId: string) => boolean;
  /** (stage 3) Set for the private chats' instance: an approval reaches the organization's admins even when the asker may approve. */
  approvalsToAdmins?: boolean;
  /**
   * (stage 4) `true` for the rooms' instance: an approval answered goes in the organization's action log. `"private"` for the
   * private chats': (owner's decision) an admin's answer goes in as the fact alone, its kind and the bot, never whose chat it
   * is, nor anything of it; the chat's own person answering writes nothing.
   */
  logged?: boolean | "private";
  /** When a person last looked at each room (ISO), by room id. */
  seen?: (personId: string) => Promise<Readonly<Record<string, string>>>;
  now?: () => number;
};

export function createRoomRequests(deps: RequestsDeps) {
  const { directory, answers } = deps;
  const now = deps.now ?? Date.now;

  /** The role a viewer has in an organization: the server owner owns them all. */
  const roleIn = (viewer: Pick<Viewer, "personId" | "serverOwner">, orgId: string): OrgRole | null =>
    viewer.serverOwner ? "owner" : directory.roleOf(viewer.personId, orgId);
  /** A discussion's channel, by the rooms last read here: a discussion is under its channel's switch. */
  const channelOf = new Map<string, string>();
  const roomsNow = async () => {
    const rooms = await deps.rooms();
    for (const room of rooms) if (room.parentId) channelOf.set(room.id, room.parentId);
    return rooms;
  };
  /**
   * Whether Members approve here: the room's own switch, or its channel's for a discussion (`parentId ?? id`). Still only
   * "accept" or "decline" (`answerRule`), and never a private chat's (its instance has no `membersApprove`).
   */
  const membersApprove = (roomId: string) => deps.membersApprove?.(channelOf.get(roomId) ?? roomId) === true;

  /**
   * Whether a viewer (or an asker) may answer a request of this kind in a room. The private chats' own instance is the one
   * whose approvals reach the admins (`approvalsToAdmins`): its rooms are chats, in no room's scope.
   */
  const ruleFor = (
    kind: RequestKind,
    viewer: Pick<Viewer, "personId" | "serverOwner">,
    orgId: string | null,
    roomId: string,
  ) => {
    if (viewer.serverOwner) return answerRule(kind, "owner", membersApprove(roomId));
    if (!orgId || !directory.rights) {
      const role = orgId ? roleIn(viewer, orgId) : null;
      return answerRule(kind, role, membersApprove(roomId));
    }
    const channel = channelOf.get(roomId);
    return answerRuleFor(kind, directory.rights(viewer.personId, orgId), {
      rooms: channel ? [roomId, channel] : [roomId],
      privateChat: deps.approvalsToAdmins === true,
      membersApprove: membersApprove(roomId),
    });
  };

  /** Whether the viewer may open the room at all (a refusal reads as "not there"). */
  const mayOpen = (viewer: Viewer, room: Room): boolean => {
    if (viewer.serverOwner) return true;
    const org = deps.roomOrg(room.id);
    return org !== null && directory.mayOpen(viewer.personId, room.id, org, room.parentId ?? undefined);
  };

  /** The rooms' waiting requests: each with its room, the bot, and the kind. A request of a bot that is not in the room's organization is none. */
  async function open(rooms: readonly Room[]) {
    const waiting = await deps.waiting();
    const out: { room: Room; slug: string; kind: RequestKind; request: Waiting; org: string | null }[] = [];
    for (const room of rooms) {
      const org = deps.roomOrg(room.id);
      for (const member of room.members) {
        if (!member.threadId) continue;
        for (const request of waiting) {
          const kind = kindOfWhat(request.what);
          if (!kind || request.threadId !== member.threadId) continue;
          if (deps.botOrg(member.slug) !== org) continue; // never answered across organizations
          out.push({ room, slug: member.slug, kind, request, org });
        }
      }
    }
    return out;
  }

  /** Who a request falls to (see the file's header). */
  function audienceOf(kind: RequestKind, asker: MessageAuthor | null, orgId: string | null, roomId: string): Audience {
    const people = new Set<string>();
    const channel = channelOf.get(roomId);
    if (orgId && !(asker?.serverOwner === true)) {
      const direct =
        asker !== null &&
        directory.mayOpen(asker.personId, roomId, orgId, channel) &&
        ruleFor(kind, { personId: asker.personId, serverOwner: false }, orgId, roomId).ok;
      if (direct) people.add(asker!.personId);
      // (stage 3) A private chat's approval always reaches the admins too: nobody else was in the conversation to see it.
      if (!direct || (kind === "approval" && deps.approvalsToAdmins === true))
        for (const admin of directory.approvers?.(orgId, roomId, channel) ?? directory.admins(orgId)) people.add(admin);
    }
    return { people, owner: true };
  }

  return {
    audienceOf,

    /**
     * Who hears a room's push (stage 2.8): a reply or a failure, the person whose message it answers; a request, who it falls to
     * (`audienceOf`); a secret, nobody but the server owner, who is deaf to a failure only when it isn't theirs (it is the author's).
     * A person who can no longer open the room is out, whatever the turn says.
     */
    pushAudience(event: {
      roomId: string;
      kind: "waiting" | "finished" | "resolved" | "failed";
      author: MessageAuthor | null;
      ask?: "approval" | "question" | "secret";
      /** The channel a discussion was opened from: who approves or reads there is told. */
      parentId?: string | null;
    }): Audience {
      if (event.parentId) channelOf.set(event.roomId, event.parentId);
      const org = deps.roomOrg(event.roomId);
      const guest = event.author && !event.author.serverOwner ? event.author : null;
      let people = new Set<string>();
      if (event.kind === "finished" || event.kind === "failed") {
        if (guest) people.add(guest.personId);
      } else if (event.ask === "approval" || event.ask === "question") {
        people = new Set(audienceOf(event.ask, event.author, org, event.roomId).people);
      }
      const channel = channelOf.get(event.roomId);
      const hearing = new Set(
        [...people].filter((id) => org !== null && directory.mayOpen(id, event.roomId, org, channel)),
      );
      return { people: hearing, owner: event.kind !== "failed" };
    },

    /** Whether the viewer may open the room (it is theirs to look at). */
    async canOpen(viewer: Viewer, roomId: string): Promise<boolean> {
      const room = (await roomsNow()).find((each) => each.id === roomId);
      return Boolean(room && mayOpen(viewer, room));
    },

    /** The requests of a room the viewer may see (waiting, and answered in the last ten minutes). Null: no such room for them. */
    async list(viewer: Viewer, roomId: string): Promise<RoomRequestView[] | null> {
      const room = (await roomsNow()).find((each) => each.id === roomId);
      if (!room || !mayOpen(viewer, room)) return null;
      const org = deps.roomOrg(roomId);
      const list: RoomRequestView[] = [];
      const seenKeys = new Set<string>();
      for (const one of await open([room])) {
        const key = keyOf(one.request);
        seenKeys.add(key);
        const rule = ruleFor(one.kind, viewer, org, roomId);
        const asker = askerOf(room, one.slug);
        const audience = audienceOf(one.kind, asker, org, roomId);
        const done = answerOf(await answers.get(key), one.request, now());
        const asked =
          one.kind === "question" && !done
            ? await deps.questions?.(one.request.threadId, one.request.requestId).catch(() => null)
            : null;
        list.push({
          state: done ? "answered" : "waiting",
          kind: one.kind,
          roomId,
          threadId: one.request.threadId,
          requestId: one.request.requestId,
          slug: one.slug,
          botName: deps.botName(one.slug),
          what: one.request.what,
          at: one.request.at,
          askedBy: view(asker),
          forYou: viewer.serverOwner || audience.people.has(viewer.personId),
          mayAnswer: rule.ok && !done,
          ...(rule.ok ? {} : { why: rule.why }),
          answered: done ? { by: done.by, at: done.at, ...(done.decision ? { decision: done.decision } : {}) } : null,
          ...(asked?.view.length ? { questions: asked.view } : {}),
        });
      }
      // Answered a moment ago, and T3 no longer holds them: the second person who opens the room still sees who did.
      for (const [key, done] of await answers.recent(roomId, ANSWERED_KEPT_MS)) {
        if (seenKeys.has(key)) continue;
        const [threadId = "", ...rest] = key.split(":");
        const requestId = rest.join(":");
        const member = room.members.find((each) => each.threadId === threadId);
        if (!member) continue;
        list.push({
          state: "answered",
          kind: done.decision ? "approval" : "question",
          roomId,
          threadId,
          requestId,
          slug: member.slug,
          botName: deps.botName(member.slug),
          what: "",
          at: null,
          askedBy: view(askerOf(room, member.slug)),
          forYou: false,
          mayAnswer: false,
          answered: { by: done.by, at: done.at, ...(done.decision ? { decision: done.decision } : {}) },
        });
      }
      return list;
    },

    /**
     * Answers a request. The role is checked here, whatever the gate let in: the bot's organization is the room's, and the viewer's
     * role in it decides. The first to claim wins and is recorded; T3 refusing gives the claim back.
     */
    async answer(
      viewer: Viewer,
      roomId: string,
      { threadId, requestId }: { threadId: string; requestId: string },
      input: AnswerInput,
    ): Promise<Outcome> {
      const room = (await roomsNow()).find((each) => each.id === roomId);
      if (!room || !mayOpen(viewer, room)) return { status: 404, body: { error: "not found" } };
      // A request id is a thread's own (two bots' threads may both have a "1"): the thread and the id name one request.
      const wanted = `${threadId}:${requestId}`;
      const found = (await open([room])).find((one) => keyOf(one.request) === wanted);
      const org = deps.roomOrg(roomId);
      if (!found) {
        // Not waiting any more: say who answered it when we know.
        const recent = (await answers.recent(roomId, ANSWERED_KEPT_MS)).find(([key]) => key === wanted);
        if (recent)
          return {
            status: 409,
            body: { error: "Already answered.", code: "already-answered", answered: recent[1] && stripRoom(recent[1]) },
          };
        return { status: 409, body: { error: "That request is not waiting any more.", code: "gone" } };
      }
      const rule = ruleFor(found.kind, viewer, org, roomId);
      if (!rule.ok)
        return {
          status: 403,
          body: {
            error: rule.why === "admins-approve" ? "Only admins approve." : "A visitor only reads.",
            code: rule.why,
          },
        };
      const isApproval = "decision" in input;
      if ((found.kind === "approval") !== isApproval)
        return { status: 400, body: { error: "That is not the kind of answer this asks for.", code: "bad-answer" } };
      // A person's answer is kept to what the question asks (its ids, its options, typed text only where allowed); the server
      // owner's goes as it always did. A question that can't be read can only be dismissed by a person.
      if (deps.questions && "answers" in input && !viewer.serverOwner) {
        const asked = await deps.questions(found.request.threadId, found.request.requestId).catch(() => null);
        const checked = asked?.view.length ? checkAnswers(asked, input.answers) : null;
        if (!checked)
          return { status: 400, body: { error: "That isn't an answer to this question.", code: "bad-answer" } };
        input = { answers: checked };
      }
      const key = keyOf(found.request);
      const record: AnswerRecord = {
        roomId,
        at: new Date(now()).toISOString(),
        by: { personId: viewer.personId, name: viewer.name, serverOwner: viewer.serverOwner },
        ...("decision" in input ? { decision: input.decision } : {}),
      };
      const claim = await answers.claim(key, record, (existing) => !answerOf(existing, found.request, now()));
      if (!claim.won)
        return {
          status: 409,
          body: { error: "Already answered.", code: "already-answered", answered: stripRoom(claim.existing) },
        };
      try {
        await deps.respond(found.request.threadId, found.request.requestId, input);
      } catch {
        await answers.release(key, viewer.personId);
        return { status: 502, body: { error: "T3 didn't take the answer. Try again.", code: "t3-failed" } };
      }
      // Who approved what, by its kind, the bot and the room: never what the request asked to run or read. A discussion is told
      // by its channel's name: its own is a conversation's title.
      if (deps.logged === "private" && org && "decision" in input) {
        if (room.privateChat && room.privateChat.personId !== viewer.personId)
          logEvent({
            orgId: org,
            actor: { personId: viewer.personId, serverOwner: viewer.serverOwner },
            kind: "approval.private",
            details: {
              what: found.request.what as LogWhat,
              bot: deps.botName(found.slug),
              approved: input.decision === "accept",
            },
          });
      } else if (deps.logged && org && "decision" in input) {
        const channel = room.parentId ? (await roomsNow()).find((each) => each.id === room.parentId) : room;
        logEvent({
          orgId: org,
          actor: { personId: viewer.personId, serverOwner: viewer.serverOwner },
          kind: input.decision === "accept" ? "approval.approved" : "approval.denied",
          details: {
            what: found.request.what as LogWhat,
            bot: deps.botName(found.slug),
            ...(channel ? { room: channel.name } : {}),
          },
        });
      }
      return { status: 200, body: { ok: true, answered: stripRoom(record) } };
    },

    /**
     * (stage 3) What waits in other people's private chats that falls to this viewer: the admins' approvals, and nothing else. A line is
     * who asked and what the bot wants to do (`what`), never a word of the conversation: no name of the chat, no turn, no time of a
     * message. Meant for an instance whose rooms are private chats (private-chats.mts).
     */
    async privateNeeds(viewer: Viewer): Promise<NeedView[]> {
      if (viewer.serverOwner) return []; // the server owner's own Needs you is what T3 holds
      const needs: NeedView[] = [];
      for (const one of await open(await roomsNow())) {
        if (one.kind !== "approval") continue;
        const asker = askerOf(one.room, one.slug);
        if (asker?.personId === viewer.personId) continue; // their own: it is in their own chat
        if (!audienceOf(one.kind, asker, one.org, one.room.id).people.has(viewer.personId)) continue;
        const rule = ruleFor(one.kind, viewer, one.org, one.room.id);
        needs.push({
          id: keyOf(one.request),
          kind: one.kind,
          roomId: one.room.id,
          roomName: "",
          slug: one.slug,
          botName: deps.botName(one.slug),
          at: null, // (security) when someone's private chat was active is theirs too
          threadId: one.request.threadId,
          requestId: one.request.requestId,
          what: one.request.what,
          askedBy: view(asker),
          mayAnswer: rule.ok,
          private: true,
          ...(rule.ok ? {} : { why: rule.why }),
        });
      }
      return needs;
    },

    /** `beforeLastNews` of a room the person may open. */
    async unreadFrom(viewer: Viewer, roomId: string): Promise<string | null> {
      const room = (await roomsNow()).find((one) => one.id === roomId);
      return room && mayOpen(viewer, room) ? beforeLastNews(room, viewer.personId) : null;
    },
    /** The viewer's Needs you and the news of their rooms. */
    async home(viewer: Viewer): Promise<HomeView> {
      const rooms = (await roomsNow()).filter((room) => mayOpen(viewer, room));
      const needs: NeedView[] = [];
      for (const one of await open(rooms)) {
        const asker = askerOf(one.room, one.slug);
        const audience = audienceOf(one.kind, asker, one.org, one.room.id);
        if (!viewer.serverOwner && !audience.people.has(viewer.personId)) continue;
        const rule = one.org ? ruleFor(one.kind, viewer, one.org, one.room.id) : ({ ok: true } as const);
        needs.push({
          id: keyOf(one.request),
          kind: one.kind,
          roomId: one.room.id,
          roomName: one.room.name,
          slug: one.slug,
          botName: deps.botName(one.slug),
          at: one.request.at,
          threadId: one.request.threadId,
          requestId: one.request.requestId,
          what: one.request.what,
          askedBy: view(asker),
          mayAnswer: rule.ok,
          ...(rule.ok ? {} : { why: rule.why }),
        });
      }
      // A failure in a room is its author's: nobody else's Needs you lists it.
      const dismissed = (await deps.dismissed?.(viewer.personId)) ?? {};
      for (const room of rooms)
        for (const turn of room.turns) {
          const mine = readAuthor(turn.author)?.personId === viewer.personId;
          if (turn.status !== "failed" || !mine || Date.parse(turn.at) < now() - FAILED_WINDOW_MS) continue;
          const id = `failed:${room.id}:${turn.id}`;
          if (isDismissed(dismissed, id, turn.at)) continue;
          needs.push({
            id,
            kind: "failed",
            roomId: room.id,
            roomName: room.name,
            slug: null,
            botName: null,
            at: turn.at,
            mayAnswer: false,
          });
        }
      needs.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
      const looked = (await deps.seen?.(viewer.personId)) ?? {};
      return {
        needs,
        rooms: rooms.map((room) => news(room, viewer.personId, looked[room.id] ?? null)),
      };
    },
  };
}

/** Just before the last news a room had for a person: having looked then, they have it to read again. Null: it never had any. */
export function beforeLastNews(room: Room, personId: string): string | null {
  const last = Date.parse(news(room, personId, null).lastNewsAt ?? "");
  return Number.isFinite(last) ? new Date(last - 1).toISOString() : null;
}

/** Who asked what a member of the room is doing: the author of the newest turn that started it. */
function askerOf(room: Room, slug: string): MessageAuthor | null {
  const turn = room.turns.toReversed().find((each) => each.runs.some((run) => run.slug === slug));
  return readAuthor(turn?.author);
}

const keyOf = (request: Waiting) => `${request.threadId}:${request.requestId}`;

/**
 * The record that answers this request, or null when the record answers an earlier one with the same id (T3 reuses ids): it was
 * written before the request was made or, when T3 gives no time, longer ago than an answer takes to close a request.
 */
function answerOf(done: AnswerRecord | null, request: Waiting, nowMs: number): AnswerRecord | null {
  if (!done) return null;
  const asked = request.at ? Date.parse(request.at) : Number.NaN;
  const answered = Date.parse(done.at);
  if (Number.isFinite(asked)) return answered >= asked ? done : null;
  return answered >= nowMs - ANSWERED_KEPT_MS ? done : null;
}
const stripRoom = ({ roomId: _room, ...answer }: AnswerRecord) => answer;

/**
 * What came for one person in a room since they last looked: other people's messages, and the replies that are for them to their
 * own messages (the owner's too). The person's own messages are not news to them, and nor are bots talking to each other.
 */
export function news(room: Room, personId: string, seenAt: string | null): RoomNewsView {
  const times: string[] = [];
  for (const turn of room.turns) {
    const author = readAuthor(turn.author);
    if (author?.personId === personId) {
      for (const run of turn.runs) if (run.at && forUser(run) && run.status === "replied") times.push(run.at);
    } else if (!turn.fromKey && !turn.woke) times.push(turn.at);
  }
  const fresh = seenAt ? times.filter((at) => at > seenAt) : times;
  return {
    roomId: room.id,
    name: room.name,
    unread: fresh.length > 0,
    count: fresh.length,
    lastNewsAt: times.toSorted().at(-1) ?? null,
    seenAt,
  };
}

export type RoomRequests = ReturnType<typeof createRoomRequests>;
