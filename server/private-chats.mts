// Private chats (organizations stage 3, front 1): one person of an organization talking alone with one of its bots. The proposal's
// "Regras": "Conversas a sós: privadas, nem os admins veem no app"; "Falar a sós com bots: Membros podem, com todos os bots das salas
// deles; o admin desliga onde quiser"; "Sair da organização: as conversas a sós ficam guardadas 30 dias e são apagadas".
//
// A chat is a `Room` record (so the room engine, the replies a person is served, the live channel, the files and the requests all
// work on it as they do on a room) kept in a store of its own, `private-chats.json`: the rooms' list never holds one, so nothing that
// lists, searches or counts rooms (the sidebar, Home, search, the owner's pushes, the admins' rooms) can show one. Its id starts with
// `dm_`, its one member is the bot, and `privateChat` names the organization and the one person it belongs to. Only the owning person
// is ever served it (`dm-routes`, behind the gate's `dm` subject); an admin is told of an approval request, never of a message.
//
// What this module decides: which bots a person may start a chat with, when an open chat can't take a new message (`closedReason`),
// and what happens to the chats of a person who loses access (kept `RETENTION_MS`, deleted by `sweep`, restored if they come back).
import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { OrgRole } from "./principal.mts";
import { can } from "./permission-check.mts";
import { effectivePermissions, scopeHas, type Held, type Permissions } from "../shared/permissions.mts";
import { createRooms, RoomsError, type Room, type RoomsStore } from "./rooms.mts";
import type { PrivateChatRules } from "./private-chat-rules.mts";
import { replaceFile } from "./safe-write.mts";
import { cleanName } from "./room-author.mts";
import { PRIVATE_CHAT_ID } from "./room-replies.mts";
import type { PrivateBotView, PrivateChatSummary, PrivateClosed } from "../shared/private-chats.mts";

/** How long the chats of a person who lost their access are kept before they are deleted. */
export const RETENTION_MS = 30 * 24 * 3600_000;
/** A person's chats with all the bots of one organization. */
export const MAX_CHATS = 100;
const TITLE_MAX = 80;

/** A visitor only reads rooms: no private chat. A member, an admin and an owner may (a custom role: its `bots.private`). */
export const mayTalkAlone = (role: OrgRole | null): role is "member" | "admin" | "owner" =>
  role !== null && can({ role }, "bots.private");
/**
 * Whether a person opens a chat: their own while they may talk alone with its bot (a custom role must still name it), another's
 * only to answer an approval it raised, never to read it.
 */
export const mayOpenChat = (
  held: Held | null,
  personId: string,
  chatId: string,
  mark: NonNullable<Room["privateChat"]>,
) => (mark.personId === personId ? can(held, "bots.private", mark.slug) : can(held, "rooms.approve", chatId));
const isAdmin = (held: { role: OrgRole; custom?: Permissions }) =>
  !held.custom && (held.role === "admin" || held.role === "owner");

/** What the chats need to know of the people (the gateway hands in the people store). */
export type PrivatePeople = {
  /** Whether the people store answers now. False (a server with no people store, or one not read yet): nobody's access can be told. */
  ready(): boolean;
  /** The person's membership in the organization right now; null when they have none. The server's owner has none here. */
  membership(personId: string, orgId: string): (Held & { role: OrgRole; rooms: string[] }) | null;
};

export type PrivateWorld = {
  /** Whether the organizations answer now. False before the first placing went through, or while it fails. */
  ready(): boolean;
  orgExists(orgId: string): boolean;
  botOrg(slug: string): string | null;
  roomOrg(roomId: string): string | null;
  /** Every room (never a private chat). */
  rooms(): Promise<ReadonlyArray<{ id: string; parentId?: string | null; members: ReadonlyArray<{ slug: string }> }>>;
  /** The bots a chat may be with: not adopted, with the face the list shows. */
  bots(): Promise<
    ReadonlyArray<{
      slug: string;
      name: string;
      label?: string;
      color?: string;
      shape?: string;
      avatarImage?: string | null;
    }>
  >;
  /** Why a bot can't be shared with people (`shareBlockers`); empty: it can. */
  blockers(slug: string): Promise<string[]>;
};

type Gone = Record<string, string>;
const goneKey = (orgId: string, personId: string) => `${orgId}\n${personId}`;

/** The name the person (or, by default, their first words) gave a conversation. Only ever shown to that person. */
export const titleOf = (chat: Room): string =>
  chat.description ||
  (chat.turns
    .find((turn) => turn.text.trim())
    ?.text.trim()
    .replace(/\s+/g, " ")
    .slice(0, 60) ??
    "");

export function createPrivateChats({
  file,
  people,
  world,
  rules,
  now = () => Date.now(),
  onChange = () => {},
  log = () => {},
}: {
  /** `<app>/private-chats.json`; the retention marks are `<app>/private-chats-gone.json` beside it. */
  file: string;
  people: PrivatePeople;
  world: PrivateWorld;
  rules: PrivateChatRules;
  now?: () => number;
  onChange?: () => void;
  log?: (line: string) => void;
}) {
  const store: RoomsStore = createRooms({
    file,
    newId: () => `dm_${randomBytes(5).toString("hex")}`,
    onChange: () => {
      void refresh().then(onChange);
    },
  });
  const goneFile = path.join(path.dirname(file), "private-chats-gone.json");
  /** The chats by id, for the questions that must be answered at once (the gate's world, the engine's checks). */
  let index = new Map<string, Room>();
  let ready: Promise<void> | null = null;

  async function refresh() {
    index = new Map((await store.list()).map((room) => [room.id, room]));
  }
  const started = () => (ready ??= refresh());

  const chatOf = (id: string): Room | null => (PRIVATE_CHAT_ID.test(id) ? (index.get(id) ?? null) : null);

  // ---------- who may talk to which bot ----------

  /**
   * The bots of the organization a person's rooms hold (an admin's: every bot of it; a custom role's: the ones its scope names),
   * with the rooms they are reached through.
   */
  async function reach(personId: string, orgId: string) {
    const held = people.membership(personId, orgId);
    if (!held || !can(held, "bots.private") || !world.orgExists(orgId)) return null;
    const rooms = (await world.rooms()).filter((room) => world.roomOrg(room.id) === orgId);
    const scope = effectivePermissions(held).bots.private;
    // A custom role names its bots itself: every room of the organization counts for the rooms' switches.
    const mine = (room: (typeof rooms)[number]) =>
      Boolean(held.custom) ||
      isAdmin(held) ||
      held.rooms.includes(room.id) ||
      (room.parentId
        ? held.rooms.includes(room.parentId) ||
          rooms.some((one) => one.id === room.parentId && held.rooms.includes(one.id))
        : false);
    const via = new Map<string, string[]>();
    const bots = await world.bots();
    if (held.custom || isAdmin(held))
      for (const bot of bots) if (world.botOrg(bot.slug) === orgId && scopeHas(scope, bot.slug)) via.set(bot.slug, []);
    for (const room of rooms.filter(mine))
      for (const member of room.members) {
        if (world.botOrg(member.slug) !== orgId || !bots.some((bot) => bot.slug === member.slug)) continue;
        if (!scopeHas(scope, member.slug)) continue;
        via.set(member.slug, [...(via.get(member.slug) ?? []), room.id]);
      }
    return { role: held.role, via, bots };
  }

  /** The switch that closes a bot to a person, or null: the bot's own, or the one of every room they reach it through. */
  function offFor(slug: string, rooms: readonly string[], role: OrgRole) {
    const bot = rules.botOff(slug);
    if (bot) return bot;
    if (rooms.length > 0 && rooms.every((id) => rules.roomOff(id))) return rules.roomOff(rooms[0]!);
    // An admin reaches every bot: only the bot's own switch (or every room it is in being off, above) closes it.
    void role;
    return null;
  }

  /** What a chat can't do now, or null when it takes a message. */
  async function closedReason(chat: Room): Promise<PrivateClosed | null> {
    const mark = chat.privateChat;
    if (!mark) return { why: "no-access" };
    const reached = await reach(mark.personId, mark.orgId);
    if (!reached) return { why: "no-access" };
    const rooms = reached.via.get(mark.slug);
    if (!rooms) return rules.botOff(mark.slug) ? { why: "off", off: rules.botOff(mark.slug)! } : { why: "no-room" };
    const off = offFor(mark.slug, rooms, reached.role);
    if (off) return { why: "off", off };
    if ((await world.blockers(mark.slug)).length > 0) return { why: "not-shareable" };
    return null;
  }

  /** The synchronous part of the same answer, for the engine to ask before it takes a message (the rest is asked by the route). */
  function mayRun(room: Room): string | null {
    const mark = room.privateChat;
    if (!mark) return "not a private chat";
    const held = people.membership(mark.personId, mark.orgId);
    if (!can(held, "bots.private", mark.slug)) return "The person can't talk alone here any more.";
    if (rules.botOff(mark.slug)) return "Private chats with this bot are off.";
    return null;
  }

  const summary = async (chat: Room, running: (id: string) => boolean): Promise<PrivateChatSummary> => {
    const mark = chat.privateChat!;
    const lastTurn = chat.turns.at(-1);
    const lastRun =
      chat.turns
        .flatMap((turn) => turn.runs.map((run) => run.at ?? ""))
        .toSorted()
        .at(-1) ?? "";
    return {
      id: chat.id,
      orgId: mark.orgId,
      slug: mark.slug,
      title: titleOf(chat),
      createdAt: chat.createdAt,
      lastAt: [lastTurn?.at ?? "", lastRun, chat.createdAt].toSorted().at(-1)!,
      running: running(chat.id) || chat.turns.some((turn) => turn.status === "queued" || turn.status === "running"),
      closed: await closedReason(chat),
    };
  };

  /**
   * One person's chats in one organization. Whatever the reason they can't be reached (no membership, a Visitor now, the organization
   * gone), the same 30 days run: nothing here deletes on one look, so a store that answered wrong once (a restart, a placing that
   * failed) costs nobody their chats.
   */
  async function sweepOne(key: string, chats: Room[], gone: Gone, deleteThreads: (chat: Room) => Promise<void>) {
    const [orgId, personId] = key.split("\n") as [string, string];
    const held = world.orgExists(orgId) ? people.membership(personId, orgId) : null;
    if (can(held, "bots.private")) {
      delete gone[key]; // they are back (or never left): everything is as it was
      return;
    }
    const since = Date.parse(gone[key] ?? "");
    if (!Number.isFinite(since)) {
      gone[key] = new Date(now()).toISOString(); // first time seen without access: the 30 days start now
      return;
    }
    if (now() - since < RETENTION_MS) return;
    let kept = 0;
    for (const chat of chats)
      await dropChat(chat, deleteThreads).catch((error: Error) => {
        kept++;
        log(`private-chats: a chat wasn't deleted: ${error.message}`);
      });
    if (!kept) delete gone[key]; // one that stayed is tried again at the next sweep
  }

  /** A chat whose thread can't go yet (a routine bound to it would go too) stays whole: `deleteThreads` throws. */
  async function dropChat(chat: Room, deleteThreads: (chat: Room) => Promise<void>) {
    await deleteThreads(chat);
    await store.remove(chat.id).catch(() => {});
  }

  async function readGone(): Promise<Gone> {
    try {
      const raw = JSON.parse(await fs.readFile(goneFile, "utf8")) as { gone?: Gone };
      return raw.gone && typeof raw.gone === "object" ? { ...raw.gone } : {};
    } catch {
      return {};
    }
  }

  return {
    store,
    /** Loads the chats; the questions that must answer at once (`chatOf`) are right after it. */
    start: started,
    chatOf,
    titleOf,
    /** Every chat, for the engine, the live channel and the sweeper. Nothing that lists rooms may call this. */
    list: () => store.list(),
    get: (id: string) => store.get(id),
    closedReason,
    mayRun,
    summary,

    /** What the person's list shows for one organization: the bots a new chat may start with, and their chats. */
    async home(personId: string, orgId: string, running: (id: string) => boolean) {
      await started();
      const reached = await reach(personId, orgId);
      if (!reached) return null;
      // A custom role's old chats with a bot it no longer names are not listed (nor opened: dm-routes.mts `ownChat`).
      const held = people.membership(personId, orgId);
      const chats = (await store.list()).filter(
        (chat) =>
          chat.privateChat?.personId === personId &&
          chat.privateChat.orgId === orgId &&
          (!held?.custom || can(held, "bots.private", chat.privateChat.slug)),
      );
      const open: PrivateBotView[] = [];
      for (const bot of reached.bots) {
        const rooms = reached.via.get(bot.slug);
        if (!rooms || offFor(bot.slug, rooms, reached.role)) continue;
        if ((await world.blockers(bot.slug)).length > 0) continue;
        open.push({
          slug: bot.slug,
          name: bot.name,
          label: bot.label ?? "",
          color: bot.color ?? "gray",
          shape: bot.shape ?? "sphere",
          avatarImage: bot.avatarImage ?? null,
          chats: chats
            .filter((chat) => chat.privateChat?.slug === bot.slug)
            .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
            .map((chat) => chat.id),
        });
      }
      const lines = await Promise.all(chats.map((chat) => summary(chat, running)));
      return { bots: open, chats: lines.toSorted((a, b) => b.lastAt.localeCompare(a.lastAt)) };
    },

    /** Starts a chat with a bot the person may talk to alone, or says why not (a 404 for a bot they can't see). */
    async create(
      person: { personId: string; name: string },
      orgId: string,
      slug: string,
      title: string,
    ): Promise<Room> {
      await started();
      const reached = await reach(person.personId, orgId);
      const rooms = reached?.via.get(slug);
      const bot = reached?.bots.find((one) => one.slug === slug);
      if (!reached || !rooms || !bot || offFor(slug, rooms, reached.role)) throw new RoomsError("no such bot", 404);
      if ((await world.blockers(slug)).length > 0)
        throw Object.assign(new RoomsError("This bot can't be shared with people.", 409), { code: "not-shareable" });
      const mine = (await store.list()).filter((chat) => chat.privateChat?.personId === person.personId);
      if (mine.length >= MAX_CHATS)
        throw Object.assign(new RoomsError("Too many conversations. Delete one first.", 429), {
          code: "too-many-chats",
        });
      const chat = await store.create({
        name: `a-sos-${randomBytes(6).toString("hex")}`,
        description: cleanName(title).slice(0, TITLE_MAX),
        members: [{ slug, name: bot.name }],
        privateChat: { orgId, personId: person.personId, personName: cleanName(person.name), slug },
      });
      await refresh();
      return chat;
    },

    async rename(id: string, title: string): Promise<Room> {
      const room = await store.update(id, { description: cleanName(title).slice(0, TITLE_MAX) });
      await refresh();
      return room;
    },

    /** Deletes a chat and its thread (the person's own delete). */
    async remove(id: string, deleteThreads: (chat: Room) => Promise<void>): Promise<void> {
      const chat = await store.get(id);
      if (!chat) return;
      await dropChat(chat, deleteThreads);
      await refresh();
    },

    /**
     * Keeps the 30 days: a person with no membership in an organization has their chats there marked, deleted once the mark is older
     * than `RETENTION_MS`; one who has a membership again loses the mark (their chats were never gone). A Visitor (who can't talk alone)
     * and an organization that no longer exists are marked the same way. Safe to run often; nothing is deleted on the first look.
     * While the organizations or the people don't answer (the start, before the first placing; a placing that failed; no people
     * store) the whole sweep is skipped: what can't be checked is never taken as gone.
     */
    async sweep(
      deleteThreads: (chat: Room) => Promise<void>,
    ): Promise<{ marked: number; deleted: number; skipped?: true }> {
      await started();
      if (!world.ready() || !people.ready()) return { marked: 0, deleted: 0, skipped: true };
      const chats = await store.list();
      const groups = new Map<string, Room[]>();
      for (const chat of chats) {
        const mark = chat.privateChat;
        if (!mark) continue;
        const key = goneKey(mark.orgId, mark.personId);
        groups.set(key, [...(groups.get(key) ?? []), chat]);
      }
      const gone = await readGone();
      const before = JSON.stringify(gone);
      for (const key of Object.keys(gone)) if (!groups.has(key)) delete gone[key];
      for (const [key, list] of groups) await sweepOne(key, list, gone, deleteThreads);
      await refresh();
      if (JSON.stringify(gone) !== before) {
        await fs.mkdir(path.dirname(goneFile), { recursive: true });
        await replaceFile(goneFile, `${JSON.stringify({ version: 1, gone }, null, 2)}\n`, 0o600);
      }
      const left = new Set(index.keys());
      return { marked: Object.keys(gone).length, deleted: chats.filter((chat) => !left.has(chat.id)).length };
    },
  };
}
export type PrivateChats = ReturnType<typeof createPrivateChats>;
