// Which chat was continued in which (issue #65, "Start fresh with a link back"). The new chat's first message says
// "Continued from …" in the transcript itself; the old chat needs "Continued in …", and a chat is a T3 thread that holds
// nothing of Kinbot's, so the gateway keeps the pairs: one small JSON file, <appDir>/chat-links.json, written whole by one
// writer at a time. A pair is two thread ids; titles are read from T3 when the row is drawn, so a rename follows.
//   GET  /api/chat-links  -> { links: { [fromThreadId]: toThreadId } }
//   POST /api/chat-links  { from, to } -> { links }; 400 for anything else
//   DELETE /api/chat-links?thread=<id> -> { links }: a deleted chat takes every pair it is in with it
import { promises as fs } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { replaceFile } from "./safe-write.mts";

export type ChatLinks = Readonly<Record<string, string>>;

/// A bound so the file can't grow without limit: far more continuations than a person makes.
export const MAX_LINKS = 5_000;
const ID = /^[\w:%.-]{1,300}$/;

/** The pairs in a parsed file: only well-formed ids, never a chat continued in itself, at most MAX_LINKS. */
export function parseLinks(raw: unknown): ChatLinks {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const pairs = Object.entries(raw as Record<string, unknown>).filter(
    (pair): pair is [string, string] =>
      typeof pair[1] === "string" && ID.test(pair[0]) && ID.test(pair[1]) && pair[0] !== pair[1],
  );
  return Object.fromEntries(pairs.slice(-MAX_LINKS));
}

/** A request's body as one pair, or why not. */
export function parsePair(body: unknown): { value: { from: string; to: string } } | { error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b.from !== "string" || typeof b.to !== "string" || !ID.test(b.from) || !ID.test(b.to))
    return { error: "from and to must be chat ids" };
  if (b.from === b.to) return { error: "a chat can't be continued in itself" };
  return { value: { from: b.from, to: b.to } };
}

export function createChatLinksStore({
  file,
  onChange = () => {},
}: {
  file: string;
  onChange?: (links: ChatLinks) => void;
}) {
  let state: ChatLinks | null = null;
  let chain: Promise<unknown> = Promise.resolve();
  async function read(): Promise<ChatLinks> {
    if (state) return state;
    try {
      state = parseLinks(JSON.parse(await fs.readFile(file, "utf8")));
    } catch {
      state = {}; // a file that can't be read is no links: nothing is claimed by mistake
    }
    return state;
  }
  const queued = <T,>(job: () => Promise<T>): Promise<T> => {
    const next = chain.then(job);
    chain = next.catch(() => {});
    return next;
  };
  return {
    get: () => queued(read),
    link: ({ from, to }: { from: string; to: string }) =>
      queued(async () => {
        const before = await read();
        if (before[from] === to) return before;
        const { [from]: _old, ...rest } = before; // the newest continuation of a chat is the one that counts, and goes last
        const next = parseLinks({ ...rest, [from]: to });
        await fs.mkdir(path.dirname(file), { recursive: true });
        await replaceFile(file, JSON.stringify(next, null, 2) + "\n");
        state = next;
        onChange(next);
        return next;
      }),
    /** Drops every pair `threadId` is in, as the old chat or the new one: a deleted chat links nowhere. */
    forget: (threadId: string) =>
      queued(async () => {
        const before = await read();
        const next = parseLinks(
          Object.fromEntries(Object.entries(before).filter(([from, to]) => from !== threadId && to !== threadId)),
        );
        if (Object.keys(next).length === Object.keys(before).length) return before;
        await replaceFile(file, JSON.stringify(next, null, 2) + "\n");
        state = next;
        onChange(next);
        return next;
      }),
  };
}

const ROUTE = "/api/chat-links";

export function createChatLinksRoutes({
  store,
  send,
  readBody,
  requireJson,
  checkOrigin,
  visible = async () => null,
}: {
  store: ReturnType<typeof createChatLinksStore>;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
  /** (#306) Which chats a request may see: null for every one (the server's owner), else a test per chat id. */
  visible?: (req: IncomingMessage) => Promise<((threadId: string) => boolean) | null>;
}) {
  const noStore = { "cache-control": "no-store" };
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      if (url.pathname !== ROUTE) return false;
      if (req.method === "GET") {
        const [all, keep] = await Promise.all([store.get(), visible(req)]);
        const links = keep
          ? Object.fromEntries(Object.entries(all).filter(([from, to]) => keep(from) && keep(to)))
          : all;
        return (send(res, 200, { links }, noStore), true);
      }
      if (req.method !== "POST" && req.method !== "DELETE") return false;
      if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
      if (req.method === "DELETE") {
        const thread = url.searchParams.get("thread") ?? "";
        if (!ID.test(thread))
          return (send(res, 400, { error: "thread must be a chat id", code: "bad-chat-link" }, noStore), true);
        return (send(res, 200, { links: await store.forget(thread) }, noStore), true);
      }
      requireJson(req);
      const pair = parsePair(await readBody(req, 2 << 10));
      if ("error" in pair) return (send(res, 400, { error: pair.error, code: "bad-chat-link" }, noStore), true);
      return (send(res, 200, { links: await store.link(pair.value) }, noStore), true);
    },
  };
}
