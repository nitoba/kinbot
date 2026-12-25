// What the page is told of the receipts (receipts.mts).
//   GET  /api/receipts?thread=<id> | ?room=<id> | ?bot=<slug>&since=<ISO>   -> ReceiptAnswer, oldest first
//   POST /api/receipts/:id/undo  { seen? }   -> { line } | 409 { code: UndoRefusal }
//   POST /api/receipts/:id/asked {}          -> { line }   (the bot was asked to undo it, in a message of the person's)
import type { IncomingMessage, ServerResponse } from "node:http";
import type { ReceiptAnswer, ReceiptLine, ReceiptUndo, ReceiptWhat } from "../shared/receipt.mts";
import type { CallPlace } from "./call-approvals.mts";
import type { ReceiptStore, StoredLine } from "./receipt-store.mts";
import { UNDO_MS, type ReceiptUndoer } from "./receipt-undo.mts";

/** Who is looking: whose lines they see, and in which of them they may do something (which is who is told the values). */
export type Onlooker = {
  /** The server's owner, who is also told what is missing. */
  owner: boolean;
  /** The person, or null for the owner. */
  id: string | null;
  name: string;
  sees: (slug: string, from: readonly CallPlace[]) => boolean;
  may: (slug: string, from: readonly CallPlace[]) => boolean;
};

const MAX_LINES = 500;

const hiddenOf = (what: ReceiptWhat): ReceiptWhat => ({
  kind: "hidden",
  of: what.kind === "event" || what.kind === "program" ? what.kind : what.kind.startsWith("mail") ? "mail" : "tool",
});

function undoView({ undo }: StoredLine, who: Onlooker, may: boolean): ReceiptUndo | null {
  if (!undo) return null;
  const shared = { at: undo.at, by: undo.by.name || null, mine: undo.by.id === who.id };
  if (undo.state === "partial") return { ...undo, ...shared, left: may ? undo.left : [] };
  if (undo.state === "moved") {
    const { at: _at, by: _by, ...rest } = undo;
    return { ...rest, ...shared, now: may ? undo.now : null, seen: may ? undo.seen : "" };
  }
  return { state: undo.state, ...shared };
}

/** A line as whoever is looking sees it, or null when it isn't theirs to see, or there is nothing done to show. */
export function lineView(
  bot: { slug: string; name: string },
  line: StoredLine,
  who: Onlooker,
  now = Date.now(),
): ReceiptLine | null {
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
    ...untilOf(line, now),
    undo: undoView(line, who, may),
    asked: line.asked ? { at: line.asked.at, mine: line.asked.by.id === who.id } : null,
    threadId: place?.threadId ?? null,
    roomId: place?.rooms[0] ?? null,
    mayUndo: may,
  };
}

function untilOf(line: StoredLine, now: number): Pick<ReceiptLine, "until" | "late"> {
  if (line.way !== "undo") return { until: null, late: false };
  const until = Date.parse(line.at) + UNDO_MS;
  return { until: new Date(until).toISOString(), late: now >= until };
}

const ONE = /^\/api\/receipts\/(rcp_[0-9a-f]{24})\/(undo|asked)$/u;

export function createReceiptRoutes({
  store,
  undo,
  onlooker,
  botName,
  send,
  readBody,
  requireJson,
  checkOrigin,
  undone = () => {},
  now = Date.now,
}: {
  store: ReceiptStore;
  undo: Pick<ReceiptUndoer, "press">;
  onlooker: (req: IncomingMessage) => Promise<Onlooker>;
  botName: (slug: string) => Promise<string>;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
  /** Something went back, all or part of it, for the action log. */
  undone?: (req: IncomingMessage, slug: string, line: StoredLine) => void;
  now?: () => number;
}) {
  const noStore = { "cache-control": "no-store" };
  async function one(req: IncomingMessage, res: ServerResponse, id: string, what: "undo" | "asked") {
    if (!checkOrigin(req)) return send(res, 403, { error: "forbidden origin" });
    requireJson(req);
    const body = (await readBody(req, 4 << 10)) ?? {};
    const who = await onlooker(req);
    const found = await store.find(id);
    // One somebody may do nothing about is not there for them.
    if (!found || !who.may(found.slug, found.line.from ?? []))
      return send(res, 404, { error: "That isn't in the receipt any more.", code: "gone" }, noStore);
    const { slug } = found;
    const bot = { slug, name: await botName(slug) };
    const by = { id: who.id, name: who.name };
    const view = (line: StoredLine) => lineView(bot, line, who, now());
    if (what === "asked") {
      const at = new Date(now()).toISOString();
      const line = await store.change(slug, id, (old) => ({ ...old, asked: { at, by } }));
      return send(res, line ? 200 : 404, line ? { line: view(line) } : { code: "gone" }, noStore);
    }
    const before = found.line.undo?.state;
    const seen = typeof body.seen === "string" && body.seen.length <= 200 ? body.seen : null;
    const done = await undo.press(slug, id, by, seen);
    if ("refused" in done) return send(res, 409, { error: "That can't be undone now.", code: done.refused }, noStore);
    const state = done.line.undo?.state;
    // Told once, by the press that did it.
    if (state !== before && done.line.undo?.by.id === who.id && (state === "done" || state === "partial"))
      undone(req, slug, done.line);
    return send(res, 200, { line: view(done.line) }, noStore);
  }
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      const [, id, what] = ONE.exec(url.pathname) ?? [];
      if (id && req.method === "POST") return (await one(req, res, id, what as "undo" | "asked"), true);
      if (url.pathname !== "/api/receipts" || req.method !== "GET") return false;
      const [thread, room, only] = ["thread", "room", "bot"].map((name) => url.searchParams.get(name));
      const since = Date.parse(url.searchParams.get("since") ?? "");
      if (!thread && !room && !(only && Number.isFinite(since)))
        return (send(res, 400, { error: "Send thread, room, or bot and since." }, noStore), true);
      const who = await onlooker(req);
      const answer: ReceiptAnswer = { now: new Date(now()).toISOString(), lines: [], lost: [], cut: [] };
      for (const slug of await store.slugs()) {
        if (only && slug !== only) continue;
        const book = await store.read(slug);
        const bot = { slug, name: await botName(slug) };
        for (const line of book.lines) {
          if (Number.isFinite(since) && Date.parse(line.at) < since) continue;
          const view = lineView(bot, line, who, now());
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
