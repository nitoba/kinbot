// Where an offered skill came from (skill-offers.mts), worked out from T3's own record of the bot's conversations and never from the
// bot's words: which conversation the offer was made in, whether the ones it names are the bot's and hold that many requests, and
// what they read from outside. The judge is the memory review's (memory-evidence.mts), but over all a conversation ever read, as a
// skill gathers what several of them taught. What can't be told is said (`unknown`), never passed over.
import { OFFER_LIMITS, type OfferOutside, type SkillOffer } from "../shared/skill-offers.mts";
import {
  isBotCall,
  itemsOf,
  readThreadContext,
  threadReadBy,
  type OutsideSource,
  type Projection,
} from "./memory-evidence.mts";
import { unquiet } from "../shared/prompt-words.mts";
import { fromPerson } from "../shared/turn.mts";
import { CONTINUE_PREFIX, originRun } from "../shared/reserve.mts";
import type { LateThread, WhoseConversation } from "./late-work.mts";
import { createOfferMemory, memoryRead, type MemorySources } from "./skill-offer-memory.mts";
import { isGuest, readAuthor } from "./room-author.mts";
import { SKILL_OFFER } from "./guest-turn-tools.mts";

type Item = Record<string, any>;
export type OfferRoom = {
  id: string;
  name?: string;
  parentId?: string | null;
  members: ReadonlyArray<{ slug: string; threadId?: string | null }>;
  formerMembers?: ReadonlyArray<{ slug: string; threadId?: string | null }>;
  privateChat?: unknown;
  /** Who wrote the messages the room no longer has. Missing: a room from before this was kept. */
  spokeBefore?: readonly unknown[];
  turns: ReadonlyArray<{
    author?: unknown;
    fromKey?: string;
    routine?: unknown;
    woke?: unknown;
    status?: string;
    at?: string;
    runs?: ReadonlyArray<{ slug: string; viaBot?: boolean }>;
  }>;
};

export type OfferFound = Pick<SkillOffer, "sources" | "outside" | "place" | "since"> & {
  /** T3 has this very call on record in a conversation of the owner's alone, no room, and answering what the owner typed. */
  owners: boolean;
};
/** `private`: a person's private chat is in it, whose words are nobody else's. */
export type OfferLook = OfferFound | { refuse: "private" | "not-yours" } | { refuse: "too-few"; inRoom: boolean };

const LIVE = new Set(["running", "pending", "inProgress", "in_progress", "waiting", ""]);
const MAX_OUTSIDE = 6;
/** A call T3 already calls finished is still this one for as long as its answer can take. */
const JUST_NOW_MS = 2 * 60_000;
/** A title as the bot meant it: what it copied from its prompt may carry marks there (prompt-words.mts). */
const said = (title: unknown) => unquiet(typeof title === "string" ? title : "").trim();

/**
 * When the owner asked this bot for something in a room. The bot's own thread can't say: a room sends every message as `agent`, the
 * owner's too (room-turn.mts), so its record is who wrote. One with no author is from before accounts, when only the owner could.
 */
const askedInRoom = (room: OfferRoom, slug: string): string[] =>
  room.turns
    .filter(
      (turn) =>
        !turn.fromKey &&
        !turn.routine &&
        !turn.woke &&
        (turn.author === undefined || turn.author === null || readAuthor(turn.author)?.serverOwner === true) &&
        turn.runs?.some((run) => run.slug === slug && !run.viaBot),
    )
    .map((turn) => turn.at ?? "");

/** What is said first: what is known to be of outside, then what isn't, and last the bot's own diary. */
const RANK: Partial<Record<OfferOutside["kind"], number>> = { other: 1, unknown: 2, diary: 3 };
/** One line for each thing it came from. */
function distinct(found: OfferOutside[]): OfferOutside[] {
  const seen = new Map<string, OfferOutside>();
  for (const one of found) seen.set(`${one.kind}|${one.label}`, one);
  return [...seen.values()].toSorted((a, b) => (RANK[a.kind] ?? 0) - (RANK[b.kind] ?? 0)).slice(0, MAX_OUTSIDE);
}

/**
 * Whose each of a bot's conversations is (late-work.mts `whoseAre`). A helper, a copy and what a deleted room left hold what was said in
 * the conversation they come from, and no room names them: only `owner` is the owner's to read.
 */
export type WhoseConversations = (
  slug: string,
  ids: readonly string[],
) => Promise<ReadonlyMap<string, WhoseConversation>>;

type Listed = { id: string; title?: string | null; projectId?: string | null; lineage?: LateThread["lineage"] };
/** The bot's own chats with the owner, for a bot that can't list them itself; the newest T3 lists. */
export async function ownChats(
  slug: string,
  {
    threads,
    projectId,
    inRooms,
    whose,
  }: { threads: readonly Listed[]; projectId: string | null; inRooms: ReadonlySet<string>; whose: WhoseConversations },
): Promise<{ id: string; title: string }[]> {
  const listed = threads
    .filter((one) => projectId && one.projectId === projectId && !one.lineage?.parentThreadId && !inRooms.has(one.id))
    .slice(0, 40);
  const whoseIs = await whose(
    slug,
    listed.map((one) => one.id),
  );
  return listed
    .filter((one) => whoseIs.get(one.id) === "owner")
    .map((one) => ({ id: one.id, title: (one.title ?? "").slice(0, 80) }));
}

export function createOfferEvidence({
  threadsNow,
  projection,
  ownerOf,
  rooms,
  readers,
  whose,
  flags = async () => ({}),
  memory = async () => ({ lines: [], blocks: new Set() }),
  now = () => Date.now(),
  botDirOf = async () => null,
}: {
  /** The bot's own conversations that run now, or finished a moment ago. */
  threadsNow: (slug: string) => Promise<{ id: string; title?: string | null }[]>;
  /** All of a conversation (`readWhole`). */
  projection: (threadId: string) => Promise<Projection | null>;
  ownerOf: (threadId: string) => Promise<string | null>;
  /** Every room and private chat. */
  rooms: () => Promise<readonly OfferRoom[]>;
  /** The people who may read a room; null when that can't be told. */
  readers: (room: OfferRoom) => Promise<readonly unknown[] | null>;
  whose: WhoseConversations;
  /** What the memory's ledger remembers a conversation read, past what T3 still returns. */
  flags?: (slug: string) => Promise<Record<string, { outside?: OutsideSource[] }>>;
  /** Where each line of the bot's memory came from (memory-ledger.mts `sources`). */
  memory?: (slug: string) => Promise<MemorySources>;
  botDirOf?: (slug: string) => Promise<string | null>;
  now?: () => number;
}) {
  const read = (id: string) => projection(id).catch(() => null);

  return async function look(
    slug: string,
    wanted: {
      title: string;
      /** All the offer says, to tell which of the bot's memories are about it. */
      words: string;
      threadId: string;
      conversations: readonly string[];
      times: number;
      /** Which call this is, when it isn't an offer of a skill. */
      call?: { name: string; matches: (input: Item | null) => boolean };
    },
  ): Promise<OfferLook> {
    const { name, matches } = wanted.call ?? {
      name: SKILL_OFFER,
      matches: (input: Item | null) => said(input?.title) === said(wanted.title),
    };
    const held = new Map<string, Promise<Projection | null>>();
    const projectionOf = (id: string) => {
      const found = held.get(id) ?? read(id);
      held.set(id, found);
      return found;
    };
    // The conversation T3 recorded this very call in: a call going on now, or one that began a moment ago. An older one with the same
    // title is another offer, and says nothing of where this one is.
    const calls = new Set<string>();
    const near = (await threadsNow(slug).catch(() => [])).slice(0, 8);
    for (const { id } of near) void projectionOf(id); // At once: T3 slow with them all is waited for once
    for (const thread of near) {
      const found = await projectionOf(thread.id);
      for (const item of found ? itemsOf(found) : [])
        if (
          isBotCall(item, name, matches) &&
          (LIVE.has(String(item.status ?? "")) || now() - Date.parse(String(item.startedAt ?? "")) < JUST_NOW_MS)
        )
          calls.add(thread.id);
    }
    const recorded = calls.size === 1 ? [...calls][0]! : null;
    const threadId = recorded ?? wanted.threadId;

    const all = await rooms();
    const roomOf = (id: string) =>
      all.find((room) => [...room.members, ...(room.formerMembers ?? [])].some((one) => one.threadId === id)) ?? null;
    // Where it is made, and where the bot says it is, are always looked at, however many conversations it names.
    const here = [...new Set([...calls, wanted.threadId])];
    const cited = [...new Set(wanted.conversations)].filter((id) => !here.includes(id));
    const ids = [...cited.slice(0, OFFER_LIMITS.conversations), ...here];
    if (ids.some((id) => roomOf(id)?.privateChat)) return { refuse: "private" };
    // Not placed for sure while the bot answers a private chat: it may be from there.
    const answering = all.some(
      (room) =>
        room.privateChat &&
        room.members.some((one) => one.slug === slug) &&
        room.turns.some((turn) => turn.status === "running"),
    );
    if (!recorded && answering) return { refuse: "private" };
    const whoseIs = async (id: string) => (await whose(slug, [id]).catch(() => null))?.get(id) ?? "unknown";
    const whoses = await Promise.all(ids.map((id) => (roomOf(id) ? "owner" : whoseIs(id))));
    if (whoses.some((one) => one !== "owner")) return { refuse: "private" };
    for (const id of ids) if ((await ownerOf(id).catch(() => null)) !== slug) return { refuse: "not-yours" };

    const botDir = await botDirOf(slug).catch(() => null);
    const remembered = await flags(slug).catch(() => ({}) as Record<string, { outside?: OutsideSource[] }>);
    const outside: OfferOutside[] = recorded ? [] : [{ kind: "unknown", label: "" }];
    const remembers = await memory(slug).then(
      (sources) => createOfferMemory(sources, saidIn),
      () => null,
    );
    outside.push(...(remembers ? await remembers.handed(wanted.words) : [{ kind: "unknown" as const, label: "" }]));
    const sources: SkillOffer["sources"] = [];
    const asked: string[] = [];
    let owners = false;
    let times = 0;
    for (const id of ids) void projectionOf(id);
    for (const id of ids) {
      const found = await projectionOf(id);
      const room = roomOf(id);
      const title = room?.name ?? found?.thread?.title;
      sources.push({ threadId: id, title: String(title ?? "").slice(0, 120) });
      outside.push(...(remembered[id]?.outside ?? []).map(({ outside: kind, label }) => ({ kind, label })));
      const context = found
        ? readThreadContext(found, {
            whole: true,
            context: { botDir },
            // Opening one of these conversations again is how the bot wrote the offer: each is judged by itself.
            skip: (item) => ids.includes(threadReadBy(item) ?? ""),
          })
        : null;
      if (!found || !context) {
        outside.push({ kind: "unknown", label: "" });
        continue;
      }
      outside.push(...context.outside.map(({ outside: kind, label }) => ({ kind, label })));
      // A routine's run and another bot's message ask for nothing in the owner's name.
      const scheduled = new Set((found.messages ?? []).filter((one) => one?.scheduledTaskId).map((one) => one.id));
      const typed = (item: Item) => fromPerson(item) && !scheduled.has(item.messageId ?? item.id);
      const written = itemsOf(found).filter((item: Item) => item.type === "user_message");
      // (#423) An answer its AI plan stopped goes on under a message of Kinbot's: what it answers is still what was asked at first, and
      // that message asks for nothing itself.
      const goesOn = (item: Item) => !fromPerson(item) && String(item.messageId ?? "").startsWith(CONTINUE_PREFIX);
      const answered = (item: Item): Item | undefined => {
        if (!goesOn(item)) return item;
        const runs = (found.runs ?? []) as Item[];
        const run = runs.find((one) => one.userMessageId === item.messageId);
        const from = run && originRun(runs, run).userMessageId;
        return written.find((one) => one.messageId === from && !goesOn(one));
      };
      const last = written.at(-1);
      const asks = last && answered(last);
      if (id === recorded) owners = !room && !!asks && typed(asks);
      const requests = room
        ? askedInRoom(room, slug)
        : written.filter(typed).map((item: Item) => String(item.startedAt ?? item.createdAt ?? item.updatedAt ?? ""));
      times += requests.length;
      const at = requests.at(-1);
      if (at) asked.push(at);
      outside.push(...(await saidIn(id)));
      for (const item of itemsOf(found)) {
        const took = memoryRead(item);
        if (took && remembers) outside.push(...(await remembers.read(took, wanted.words)));
      }
    }
    if (times < wanted.times) return { refuse: "too-few", inRoom: roomOf(threadId) !== null };

    const place = roomOf(threadId);
    const mayRead = place ? await readers(place).catch(() => null) : [];
    return {
      sources,
      outside: distinct(outside),
      owners,
      place: { threadId, roomId: place?.id ?? null, people: Boolean(place) && mayRead?.length !== 0 },
      since: asked.length === ids.length && ids.length >= wanted.times ? (asked.toSorted()[0] ?? null) : null,
    };

    /** Whose words, besides the owner's, a conversation holds: a room's people, and the other bots that are or were in it. */
    async function saidIn(id: string): Promise<OfferOutside[]> {
      const room = roomOf(id);
      if (!room) {
        const whoseChat = await whoseIs(id);
        return whoseChat === "owner" ? [] : [{ kind: whoseChat === "people" ? "person" : "unknown", label: "" }];
      }
      if (room.privateChat) return [{ kind: "person", label: "" }];
      const otherBot = [...room.members, ...(room.formerMembers ?? [])].some((one) => one.slug !== slug);
      return [
        ...((await othersSpoke(room)) ? [{ kind: "person" as const, label: "" }] : []),
        ...(otherBot ? [{ kind: "other" as const, label: "another bot" }] : []),
      ];
    }

    /** Whether somebody besides the owner wrote in this room; one that can't say, and that people read, counts as yes. */
    async function othersSpoke(room: OfferRoom) {
      if (room.turns.some((turn) => turn.fromKey || (readAuthor(turn.author) && isGuest(readAuthor(turn.author)))))
        return true;
      if (room.spokeBefore) return room.spokeBefore.some((author) => isGuest(readAuthor(author)));
      return (await readers(room).catch(() => null))?.length !== 0;
    }
  };
}
export type OfferEvidence = ReturnType<typeof createOfferEvidence>;
