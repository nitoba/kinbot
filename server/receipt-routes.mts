// What the page is told of the receipts (receipts.mts).
//   GET /api/receipts?thread=<id> | ?room=<id> | ?bot=<slug>&since=<ISO>   -> ReceiptAnswer, oldest first
import type { IncomingMessage, ServerResponse } from "node:http";
import type { ReceiptAnswer, ReceiptLine, ReceiptWhat } from "../shared/receipt.mts";
import type { CallPlace } from "./call-approvals.mts";
import type { ReceiptStore, StoredLine } from "./receipt-store.mts";

/** Who is looking: whose lines they see, and in which of them they may do something (which is who is told the values). */
export type Onlooker = {
  /** The server's owner, who is also told what is missing. */
  owner: boolean;
  sees: (slug: string, from: readonly CallPlace[]) => boolean;
  may: (slug: string, from: readonly CallPlace[]) => boolean;
};

const MAX_LINES = 500;

const hiddenOf = (what: ReceiptWhat): ReceiptWhat => ({
  kind: "hidden",
  of: what.kind === "event" || what.kind === "program" ? what.kind : what.kind.startsWith("mail") ? "mail" : "tool",
});

/** A line as whoever is looking sees it, or null when it isn't theirs to see, or there is nothing done to show. */
export function lineView(bot: { slug: string; name: string }, line: StoredLine, who: Onlooker): ReceiptLine | null {
  const from = line.from ?? [];
  if (!who.sees(bot.slug, from)) return null;
  // Waiting for a yes in Executor, one call hasn't run. Of several, or of a program, some may have.
  const alone = line.what.kind !== "program" && (line.part?.of ?? 1) === 1;
  if (line.outcome === "paused" && alone) return null;
  const may = who.may(bot.slug, from);
  const place = from.length === 1 ? from[0]! : null;
  return {
    id: line.id,
    bot,
    at: line.at,
    app: line.app,
    toolTitle: may ? line.toolTitle : "",
    what: may ? line.what : hiddenOf(line.what),
    outcome: line.outcome === "paused" ? "unanswered" : line.outcome,
    way: line.way,
    threadId: place?.threadId ?? null,
    roomId: place?.rooms[0] ?? null,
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
      const answer: ReceiptAnswer = { lines: [], lost: [], cut: [] };
      for (const slug of await store.slugs()) {
        if (only && slug !== only) continue;
        const book = await store.read(slug);
        const bot = { slug, name: await botName(slug) };
        for (const line of book.lines) {
          if (Number.isFinite(since) && Date.parse(line.at) < since) continue;
          const view = lineView(bot, line, who);
          if (!view || (thread && view.threadId !== thread) || (room && !line.from?.[0]?.rooms.includes(room)))
            continue;
          if (room && !view.roomId) continue;
          answer.lines.push(view);
        }
        // That something is missing is the owner's to know: of a person's rooms nothing says it was theirs.
        if (who.owner && book.lostAt) answer.lost.push({ slug, at: book.lostAt });
        if (who.owner && book.cutAt) answer.cut.push({ slug, at: book.cutAt });
      }
      answer.lines = answer.lines.toSorted((a, b) => a.at.localeCompare(b.at)).slice(-MAX_LINES);
      return (send(res, 200, answer, noStore), true);
    },
  };
}
