// What the page is told of the receipts (receipts.mts).
//   GET /api/receipts?thread=<id> | ?room=<id> | ?bot=<slug>&since=<ISO>   -> ReceiptAnswer, oldest first
import type { IncomingMessage, ServerResponse } from "node:http";
import type { ReceiptAnswer, ReceiptLine, ReceiptWhat } from "../shared/receipt.mts";
import type { CallPlace } from "./call-approvals.mts";
import { withoutOldest, type ReceiptStore, type StoredLine } from "./receipt-store.mts";

/** Who is looking: whose lines they see, and in which of them they may do something (which is who is told the values). */
export type Onlooker = {
  /** The server's owner, who is also told what is missing. */
  owner: boolean;
  /** The person, or null for the owner. */
  id: string | null;
  sees: (slug: string, from: readonly CallPlace[] | null) => boolean;
  may: (slug: string, from: readonly CallPlace[] | null) => boolean;
};

const MAX_LINES = 500;
const inRoom = (place: CallPlace | undefined, room: string) =>
  Boolean(place) && (place!.rooms.includes(room) || place!.chat?.id === room);

const hiddenOf = (what: ReceiptWhat): ReceiptWhat => ({
  kind: "hidden",
  of: what.kind === "event" || what.kind === "program" ? what.kind : what.kind.startsWith("mail") ? "mail" : "tool",
});

/**
 * What a person is told of what was done in their own private chat: what they and the bot said there is theirs, what the app held
 * before is not (whose event was changed, who the e-mails are from).
 */
function ownWords(what: ReceiptWhat): ReceiptWhat {
  if (what.kind === "mail-marked") return { ...what, from: [] };
  const made = what.kind === "event" && what.did === "created";
  return made ||
    what.kind === "mail-sent" ||
    what.kind === "mail-draft" ||
    what.kind === "sheet" ||
    what.kind === "tool"
    ? what
    : hiddenOf(what);
}
const ownChat = (from: readonly CallPlace[] | null, who: Onlooker) =>
  who.id !== null && Boolean(from?.length) && from!.every((place) => place.chat?.personId === who.id);
/** Whether it was, or may have been, done in somebody's private chat. */
const inPrivate = (from: readonly CallPlace[] | null) => Boolean(from?.some((place) => place.privateChat));

/** Waiting for a yes in Executor, one call hasn't run. Of several, or of a program, some may have; so may one that asked midway. */
const wasDone = ({ outcome, what, part, midway }: StoredLine) =>
  outcome !== "paused" || what.kind === "program" || (part?.of ?? 1) > 1 || midway === true;

/** The start of a day here. */
const dayOf = (at: number) => new Date(at).setHours(0, 0, 0, 0);

/** A line as whoever is looking sees it, or null when it isn't theirs to see, or there is nothing done to show. */
export function lineView(bot: { slug: string; name: string }, line: StoredLine, who: Onlooker): ReceiptLine | null {
  const { from } = line;
  if (!who.sees(bot.slug, from)) return null;
  if (!wasDone(line)) return null;
  const may = who.may(bot.slug, from);
  const place = from?.length === 1 ? from[0]! : null;
  return {
    id: line.id,
    bot,
    at: line.at,
    app: line.app,
    what: may ? line.what : ownChat(from, who) ? ownWords(line.what) : hiddenOf(line.what),
    outcome: line.outcome === "paused" ? "waiting" : line.outcome,
    way: line.way,
    threadId: (who.owner && place?.threadId) || null,
    roomId: place?.rooms[0] ?? place?.chat?.id ?? null,
    mayUndo: may,
  };
}

export function createReceiptRoutes({
  store,
  onlooker,
  botName,
  send,
}: {
  store: ReceiptStore;
  onlooker: (req: IncomingMessage) => Onlooker;
  botName: (slug: string) => Promise<string>;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
}) {
  const noStore = { "cache-control": "no-store" };
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      if (url.pathname !== "/api/receipts" || req.method !== "GET") return false;
      const [thread, room, only] = ["thread", "room", "bot"].map((name) => url.searchParams.get(name));
      const since = Date.parse(url.searchParams.get("since") ?? "");
      if (!thread && !room && !(only && Number.isFinite(since)))
        return (send(res, 400, { error: "Send thread, room, or bot and since." }, noStore), true);
      const who = onlooker(req);
      const answer: ReceiptAnswer = { lines: [], lost: [], cut: [], more: null, elsewhere: [] };
      const elsewhere = new Map<string, number>();
      for (const slug of await store.slugs()) {
        if (only && slug !== only) continue;
        const book = await store.read(slug);
        const bot = { slug, name: await botName(slug) };
        for (const line of book.lines) {
          // Of somebody's private chat the owner is told how much was done, and in which app: nothing of what, when or whose. It is
          // counted by whole days, whatever time was asked: asking again with another would give the time of each.
          if (who.owner && only && inPrivate(line.from)) {
            const counts = !Number.isFinite(since) || dayOf(Date.parse(line.at)) >= dayOf(since);
            if (counts && wasDone(line)) elsewhere.set(line.app.name, (elsewhere.get(line.app.name) ?? 0) + 1);
            continue;
          }
          if (Number.isFinite(since) && Date.parse(line.at) < since) continue;
          const view = lineView(bot, line, who);
          if (!view || (thread && view.threadId !== thread) || (room && !inRoom(line.from?.[0], room))) continue;
          if (room && !view.roomId) continue;
          answer.lines.push(view);
        }
        // That something is missing is the owner's to know: of a person's rooms nothing says it was theirs.
        if (who.owner && book.lostAt) answer.lost.push({ slug, at: book.lostAt });
        if (who.owner && book.cutAt) answer.cut.push({ slug, at: book.cutAt });
      }
      answer.elsewhere = [...elsewhere].map(([app, count]) => ({ app, count }));
      const sorted = answer.lines.toSorted((a, b) => a.at.localeCompare(b.at));
      const { kept, dropped } = withoutOldest(sorted, sorted.length - MAX_LINES);
      answer.lines = kept;
      if (dropped.length) answer.more = { count: dropped.length, before: dropped.at(-1)!.at };
      return (send(res, 200, answer, noStore), true);
    },
  };
}
