// Who named a chat (issue #293). A new chat is first called after the start of the person's message; after its first reply the
// bot gives it a short name (the `chat_name_set` tool below), and a name the person types is never changed again. T3 holds
// the title itself; this file only remembers, per chat, whose name it is: "bot" (given once) or "hand" (the person's). A chat
// with no entry still carries the name it was first given, and may take a bot's.
//   GET    /api/chat-titles                      -> { titles: { [threadId]: "bot" | "hand" } }
//   POST   /api/chat-titles { threadId }         -> { titles }  the person named it: nothing renames it again
//   DELETE /api/chat-titles?thread=<id>          -> { titles }  a deleted chat is forgotten
import { promises as fs } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { NEW_CHAT_TITLE, isTaggedBotChat } from "../shared/bot-chat.mts";
import { replaceFile } from "./safe-write.mts";

export type TitleBy = "bot" | "hand";
export type ChatTitles = Readonly<Record<string, TitleBy>>;

const ID = /^[\w:%.-]{1,300}$/;
/** More chats than a person makes; the file never grows without a bound. */
export const MAX_TITLES = 5_000;
/** A short name: a handful of words, never a sentence. */
export const TITLE_MAX = 60;

export function parseTitles(raw: unknown): ChatTitles {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const pairs = Object.entries(raw as Record<string, unknown>).filter(
    (pair): pair is [string, TitleBy] => ID.test(pair[0]) && (pair[1] === "bot" || pair[1] === "hand"),
  );
  return Object.fromEntries(pairs.slice(-MAX_TITLES));
}

/** What a bot's suggestion becomes: one line, no Markdown, no quotes around it, no full stop. Null when nothing is left. */
export function cleanTitle(value: unknown): string | null {
  const line = String(value ?? "")
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/[*_`#>~]+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^["'“”‘’«»\s]+|["'“”‘’«».。\s]+$/gu, "");
  if (!line || line.toLowerCase() === NEW_CHAT_TITLE.toLowerCase()) return null;
  if (line.length <= TITLE_MAX) return line;
  const cut = line.slice(0, TITLE_MAX - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 20)).trimEnd()}…`;
}

export function createChatTitles({
  file,
  onChange = () => {},
}: {
  file: string;
  onChange?: (titles: ChatTitles) => void;
}) {
  let state: ChatTitles | null = null;
  let chain: Promise<unknown> = Promise.resolve();
  async function read(): Promise<ChatTitles> {
    if (state) return state;
    try {
      state = parseTitles(JSON.parse(await fs.readFile(file, "utf8")));
    } catch {
      state = {}; // a file that can't be read is no marks: every chat may take a bot's name once, never the person's changed
    }
    return state;
  }
  const queued = <T,>(job: () => Promise<T>): Promise<T> => {
    const next = chain.then(job);
    chain = next.catch(() => {});
    return next;
  };
  async function write(next: ChatTitles) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await replaceFile(file, JSON.stringify(next, null, 2) + "\n");
    state = next;
    onChange(next);
    return next;
  }
  return {
    get: () => queued(read),
    /** The person's name always wins: it replaces a bot's mark. */
    set: (threadId: string, by: TitleBy) =>
      queued(async () => {
        const before = await read();
        if (before[threadId] === by) return before;
        const { [threadId]: _old, ...rest } = before;
        return write(parseTitles({ ...rest, [threadId]: by }));
      }),
    /** The bot's name, only for a chat nobody named yet; false when it already has a mark. */
    claimForBot: (threadId: string) =>
      queued(async () => {
        const before = await read();
        if (before[threadId]) return false;
        await write(parseTitles({ ...before, [threadId]: "bot" }));
        return true;
      }),
    /** Gives a claim back (T3 refused the name). */
    release: (threadId: string, by: TitleBy) =>
      queued(async () => {
        const before = await read();
        if (before[threadId] !== by) return before;
        const { [threadId]: _old, ...rest } = before;
        return write(rest);
      }),
    forget: (threadId: string) =>
      queued(async () => {
        const before = await read();
        if (!before[threadId]) return before;
        const { [threadId]: _old, ...rest } = before;
        return write(rest);
      }),
  };
}

const ROUTE = "/api/chat-titles";

export function createChatTitlesRoutes({
  store,
  send,
  readBody,
  requireJson,
  checkOrigin,
  visible = async () => null,
}: {
  store: ReturnType<typeof createChatTitles>;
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
        const titles = keep ? Object.fromEntries(Object.entries(all).filter(([id]) => keep(id))) : all;
        return (send(res, 200, { titles }, noStore), true);
      }
      if (req.method !== "POST" && req.method !== "DELETE") return false;
      if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
      if (req.method === "DELETE") {
        const thread = url.searchParams.get("thread") ?? "";
        if (!ID.test(thread))
          return (send(res, 400, { error: "thread must be a chat id", code: "bad-chat-title" }, noStore), true);
        return (send(res, 200, { titles: await store.forget(thread) }, noStore), true);
      }
      requireJson(req);
      const body = ((await readBody(req, 2 << 10)) ?? {}) as { threadId?: unknown };
      if (typeof body.threadId !== "string" || !ID.test(body.threadId))
        return (send(res, 400, { error: "threadId must be a chat id", code: "bad-chat-title" }, noStore), true);
      return (send(res, 200, { titles: await store.set(body.threadId, "hand") }, noStore), true);
    },
  };
}

// ---------- the bot's tool ----------

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };
type ToolArgs = Record<string, unknown>;

/** The parts of a T3 thread this reads. */
export type NameableThread = {
  id: string;
  projectId?: string | null;
  title?: string | null;
  tags?: string[] | null;
  archivedAt?: string | null;
  lineage?: { parentThreadId?: string | null; sideChat?: boolean; workflowStep?: boolean } | null;
  latestRunStartedAt?: string | null;
  latestRunCompletedAt?: string | null;
};
type NameableBot = { slug: string; projectId?: string | null; mainThreadId?: string | null };

export const CHAT_NAME_TOOLS = [
  {
    name: "chat_name_set",
    title: "Give this chat a short name",
    description:
      'Name the new chat you are answering in, once, right after your first reply in it: two to six words in the language the conversation is in, about what it is for ("Recibos do IR 2026", "Trip to Lisbon with Ana"), no quotes and no full stop. Do it quietly: don\'t mention it in your reply. A name the person gave a chat is never changed, and a chat you already named refuses a second name. Not for your main conversation.',
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "The short name, at most 60 characters." },
        threadId: {
          type: "string",
          description: "The chat's thread id when you know it. Without it, the chat you are answering in is used.",
        },
      },
      required: ["title"],
    },
  },
];

const toolJson = (value: unknown): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
const toolError = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });

/** The bot's side of "the bot names the chat": which chat it means, whether it may, and the rename through T3. */
export function createChatNameTools({
  titles,
  getBot,
  threads,
  rename,
  theirs,
  log = () => {},
}: {
  titles: ReturnType<typeof createChatTitles>;
  getBot: (slug: string) => Promise<NameableBot | null>;
  threads: () => Promise<NameableThread[]>;
  rename: (threadId: string, title: string) => Promise<void>;
  /**
   * (custom roles) In a person's turn, whether a chat is one they are being answered in and may read; any other isn't there for them.
   * Null in the server owner's.
   */
  theirs?: (auth: { botSlug: string }) => Promise<((threadId: string) => Promise<boolean>) | null>;
  log?: (line: string) => void;
}) {
  return async function callChatNameTool(
    name: string,
    args: ToolArgs = {},
    context: { auth?: { botSlug: string | null } } = {},
  ): Promise<ToolResult> {
    if (name !== "chat_name_set") return toolError(`Unknown tool ${name}`);
    try {
      const { auth } = context;
      const slug = auth?.botSlug;
      const bot = slug ? await getBot(slug) : null;
      if (!bot) return toolError("Only a bot can name its chats.");
      const title = cleanTitle(args.title);
      if (!title) return toolError("Give a short name of a few words.");
      const all = (await threads()).filter((thread) => !thread.archivedAt && isTaggedBotChat(bot, thread));
      // The same object goes on: it is what the call's people are kept by.
      const may = await theirs?.(auth as { botSlug: string });
      const mine: NameableThread[] = [];
      for (const thread of all) if (!may || (await may(thread.id))) mine.push(thread);
      const asked = typeof args.threadId === "string" ? args.threadId : "";
      let chat: NameableThread | undefined;
      if (asked) {
        chat = mine.find((thread) => thread.id === asked);
        if (!chat) return toolError("That isn't one of your chats. Your main conversation keeps its name.");
      } else {
        const marks = await titles.get();
        const running = mine.filter(
          (thread) =>
            !marks[thread.id] &&
            !!thread.latestRunStartedAt &&
            (!thread.latestRunCompletedAt || thread.latestRunCompletedAt < thread.latestRunStartedAt),
        );
        if (running.length !== 1)
          return toolError(
            running.length
              ? "More than one of your chats is answering; pass the threadId of the one to name."
              : "No new chat of yours is answering right now. Your main conversation keeps its name.",
          );
        chat = running[0];
      }
      if (!(await titles.claimForBot(chat!.id)))
        return toolError("This chat already has a name that stays. Leave it as it is.");
      try {
        await rename(chat!.id, title);
      } catch (error) {
        await titles.release(chat!.id, "bot");
        throw error;
      }
      log(`${bot.slug}: chat_name_set ${chat!.id}`);
      return toolJson({ ok: true, title });
    } catch (error) {
      return toolError(String((error as { message?: unknown } | null | undefined)?.message ?? error));
    }
  };
}
