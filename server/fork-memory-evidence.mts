// fork: where a memory came from, worked out from what the gateway itself can see of the bot's turns (issue #66). The bot can
// claim any source in a tool call, so it is never asked: T3's own record of the turn says whether the bot fetched a page, read
// mail, drove a browser, ran a download, or opened a file it (or someone else) put in a downloads folder. Any of those makes the
// memory "outside content", and outside content never saves without the person. What can't be read at all is asked about too.
//
// The unit is the thread's current run and the one before it: what a bot read stays in its context for the next turn.
// Every thread of the bot that is running, or finished a moment ago, counts, so a bot can't say "I'm in the other chat".
import type { MemorySource, OutsideKind } from "../shared/fork-memory-review.mts";

type Loose = Record<string, any>;

export type OutsideSource = { outside: OutsideKind; label: string; url: string | null; fileName: string | null };

export type Evidence = {
  /** False when the turn couldn't be read: nothing is known, so the gateway asks. */
  readable: boolean;
  /** Where in the person's own life this happened: the chat, or the routine. Null when nothing could be read. */
  origin: Pick<MemorySource, "kind" | "label" | "threadId" | "messageId" | "quote" | "quoteAt"> | null;
  /** Everything the turn read from outside. Empty is the only case where "save on its own" is allowed. */
  outside: OutsideSource[];
  runId: string | null;
};

export const UNREADABLE: Evidence = Object.freeze({ readable: false, origin: null, outside: [], runId: null });

/** A turn that is running, or finished this recently, still decides what the bot may keep. */
export const EVIDENCE_WINDOW_MS = 20 * 60_000;
const QUOTE_MAX = 240;

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** A tool name as `[server, tool]`: "mcp__gmail__search" and "gmail.search" both split; a bare name has no server. */
export function splitToolName(full: string): { server: string; tool: string } {
  const mcp = /^mcp__(.+?)__(.+)$/iu.exec(full);
  if (mcp) return { server: mcp[1]!, tool: mcp[2]! };
  const dot = full.indexOf(".");
  if (dot > 0 && dot < full.length - 1) return { server: full.slice(0, dot), tool: full.slice(dot + 1) };
  return { server: "", tool: full };
}

/** Kinbot's own tools (the Vault, rooms, memory): they read what is already the bot's. */
const INWARD_SERVERS = new Set(["bot", "kinbot"]);
/** T3's own tools that drive a browser or open a page. */
const BROWSER_TOOL =
  /preview_(?:navigate|open|snapshot|evaluate|act|wait|dialog)|device_(?:open|screenshot)|html_preview|browser/iu;
const EMAIL = /(?:gmail|e-?mail|imap|smtp|outlook|inbox|mailbox|mail_)/iu;
const WEB =
  /(?:web[_-]?(?:fetch|search)|fetch[_-]?url|open[_-]?url|browse|browser|playwright|puppeteer|chrome|firefox|navigate|scrape|crawl|http[_-]?(?:get|request)|search_web|google|bing|duckduckgo|tavily|exa|firecrawl|slack|discord|telegram|whatsapp|sms)/iu;
/** Native tools that read nothing from outside on their own: a Read or a Bash is judged by what it opens or runs. */
const NATIVE = new Set([
  "read",
  "edit",
  "write",
  "multiedit",
  "glob",
  "grep",
  "ls",
  "notebookedit",
  "todowrite",
  "bash",
  "bashoutput",
  "killshell",
  "exitplanmode",
  "askuserquestion",
  "skill",
  "slashcommand",
  "read_file",
  "write_file",
  "edit_file",
  "list_directory",
  "apply_patch",
]);
const FETCH_COMMAND =
  /(?:^|[\s;&|(`$])(?:curl|wget|http|https|xh|lynx|w3m|links|aria2c|yt-dlp|youtube-dl|gallery-dl|scp|sftp|rsync|ssh|nc|ncat|telnet|ftp|gh\s+(?:api|issue|pr|release|repo)|git\s+(?:clone|fetch|pull)|npm\s+(?:view|info|pack)|pip3?\s+download|docker\s+pull|gcloud|aws|az|mutt|mail|mailx|fetchmail|offlineimap|mbsync|notmuch)(?=$|[\s;&|)`])|\bfetch\s*\(|\brequests\.(?:get|post)|\burllib\.|Invoke-WebRequest|\biwr\b/iu;
const URL_IN = /https?:\/\/[^\s"'<>)\]]+/iu;
const DOWNLOADS = /(?:^|[/\\])(?:downloads?|inbox|attachments?|mail|emails?|incoming|\.cache\/downloads)(?:[/\\]|$)/iu;

const hostOf = (value: string): string => {
  try {
    return new URL(value).host.replace(/^www\./u, "");
  } catch {
    return value.slice(0, 60);
  }
};
const baseName = (value: string) => value.split(/[/\\]/u).filter(Boolean).at(-1) ?? value;
const pathOf = (input: Loose | null, item: Loose): string =>
  text(input?.file_path) ||
  text(input?.filePath) ||
  text(input?.path) ||
  text(input?.filename) ||
  text(item.fileName) ||
  text(item.path);

function toolInput(item: Loose): Loose | null {
  const input = item.input ?? item.arguments;
  if (input && typeof input === "object" && !Array.isArray(input)) return input as Loose;
  if (typeof input === "string") {
    try {
      const parsed: unknown = JSON.parse(input);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Loose) : null;
    } catch {
      return null;
    }
  }
  return null;
}

const web = (url: string | null, fallback: string): OutsideSource => ({
  outside: "web",
  label: url ? hostOf(url) : fallback,
  url,
  fileName: null,
});

/**
 * What one turn item read from outside, or null. A command that downloads, a search, a fetch, a browser, mail and a file in a
 * downloads folder are; so is any tool of a server this code doesn't know (it could be anything: when in doubt, ask).
 */
export function outsideOfItem(item: Loose): OutsideSource | null {
  const type = text(item.type);
  if (type === "web_search") {
    const results = Array.isArray(item.results) ? item.results : [];
    const first = results.map((entry: Loose) => text(entry?.url)).find(Boolean) ?? null;
    const query = text(item.query);
    const url = /^https?:\/\//iu.test(query) ? query : first;
    return web(url, query ? `a search for “${query.slice(0, 40)}”` : "a web search");
  }
  if (type === "command_execution") {
    const command = text(item.input) || text(item.command);
    if (FETCH_COMMAND.test(command)) return web(URL_IN.exec(command)?.[0] ?? null, "a command that downloads");
    const opened = command.split(/\s+/u).find((part) => DOWNLOADS.test(part));
    if (opened) return { outside: "file", label: baseName(opened), url: null, fileName: baseName(opened) };
    return null;
  }
  if (type === "file_search" || type === "file_change") {
    const target = text(item.fileName) || text(item.path) || text(item.query);
    return target && DOWNLOADS.test(target) && type === "file_search"
      ? { outside: "file", label: baseName(target), url: null, fileName: baseName(target) }
      : null;
  }
  if (type === "subagent") return { outside: "other", label: "a helper's work", url: null, fileName: null };
  if (type === "dynamic_tool" || type === "mcp_tool_call") {
    const full = text(item.toolName) || text(item.tool) || text(item.name);
    if (!full) return { outside: "other", label: "a tool", url: null, fileName: null };
    const { server, tool } = splitToolName(full);
    const input = toolInput(item);
    const url = text(input?.url) || text(input?.uri) || null;
    const lowered = tool.toLowerCase();
    if (NATIVE.has(lowered) && !server) {
      const target = pathOf(input, item);
      if (lowered === "bash") {
        const command = text(input?.command);
        if (FETCH_COMMAND.test(command)) return web(URL_IN.exec(command)?.[0] ?? null, "a command that downloads");
        const opened = command.split(/\s+/u).find((part) => DOWNLOADS.test(part));
        return opened ? { outside: "file", label: baseName(opened), url: null, fileName: baseName(opened) } : null;
      }
      return target && DOWNLOADS.test(target)
        ? { outside: "file", label: baseName(target), url: null, fileName: baseName(target) }
        : null;
    }
    if (/^(?:web_?fetch|web_?search|fetch|open_url|fetch_url)$/iu.test(lowered) && !server)
      return web(url, lowered.includes("search") ? "a web search" : "a web page");
    if (INWARD_SERVERS.has(server.toLowerCase())) return null;
    if (server.toLowerCase() === "t3-code" && !BROWSER_TOOL.test(tool)) return null;
    if (EMAIL.test(server) || EMAIL.test(tool))
      return { outside: "email", label: "an email", url: null, fileName: null };
    if (BROWSER_TOOL.test(tool) || BROWSER_TOOL.test(server) || WEB.test(server) || WEB.test(tool))
      return web(url, "a web page");
    const target = pathOf(input, item);
    if (target && DOWNLOADS.test(target))
      return { outside: "file", label: baseName(target), url: null, fileName: baseName(target) };
    // A server this code doesn't know: it may read anything, and nothing in the record says what.
    return { outside: "other", label: server || tool || "a tool", url: null, fileName: null };
  }
  return null;
}

/** Attachments on the person's message: files they were handed, which a bot may repeat but must not be trusted to summarize. */
function attachmentsOf(message: Loose): OutsideSource[] {
  const list = Array.isArray(message.attachments) ? message.attachments : [];
  return list.map((entry: Loose) => {
    const name = text(entry?.name) || text(entry?.fileName) || text(entry?.path) || "a file";
    return { outside: "file" as const, label: baseName(name), url: null, fileName: baseName(name) };
  });
}

type Projection = {
  thread?: Loose | null;
  runs?: Loose[] | null;
  turnItems?: Loose[] | null;
  visibleTurnItems?: Loose[] | null;
  messages?: Loose[] | null;
};

const when = (value: unknown) => {
  const at = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isNaN(at) ? 0 : at;
};

const LIVE = new Set(["running", "starting", "waiting", "preparing", "queued", "pending"]);

/** One thread's evidence: the latest run (and the one before it), or null when it has none inside the window. */
export function readThreadEvidence(
  projection: Projection | null | undefined,
  {
    now = Date.now(),
    threadTitle = null,
    routineTitle,
  }: { now?: number; threadTitle?: string | null; routineTitle?: (taskId: string) => string | null } = {},
): (Evidence & { live: boolean; at: number }) | null {
  if (!projection || typeof projection !== "object") return null;
  const runs = (Array.isArray(projection.runs) ? projection.runs : [])
    .filter((run) => run && typeof run.id === "string")
    .toSorted((a, b) => when(a.requestedAt ?? a.startedAt) - when(b.requestedAt ?? b.startedAt));
  const latest = runs.at(-1);
  if (!latest) return null;
  const live = LIVE.has(text(latest.status));
  const lastAt = when(latest.completedAt) || when(latest.startedAt) || when(latest.requestedAt);
  if (!live && now - lastAt > EVIDENCE_WINDOW_MS) return null;
  const considered = new Set([latest.id as string, ...(runs.length > 1 ? [runs.at(-2)!.id as string] : [])]);
  const items = (
    Array.isArray(projection.turnItems) ? projection.turnItems : (projection.visibleTurnItems ?? [])
  ).filter((item): item is Loose => !!item && typeof item === "object");
  const outside: OutsideSource[] = [];
  let userMessage: Loose | null = null;
  for (const item of items) {
    if (!considered.has(item.runId)) continue;
    if (item.type === "user_message") {
      if (item.runId === latest.id) userMessage = item;
      outside.push(...attachmentsOf(item));
      if (item.senderThreadId) outside.push({ outside: "other", label: "another bot", url: null, fileName: null });
      continue;
    }
    const found = outsideOfItem(item);
    if (found) outside.push(found);
  }
  const messages = Array.isArray(projection.messages) ? projection.messages : [];
  const byId = messages.find((message) => message?.id === latest.userMessageId) as Loose | undefined;
  const source = userMessage ?? byId ?? null;
  const taskId = text(source?.scheduledTaskId);
  const quote = text(source?.text);
  const threadId = text(projection.thread?.id) || text(latest.threadId) || null;
  return {
    readable: true,
    live,
    at: lastAt,
    runId: latest.id as string,
    outside: dedupe(outside),
    origin: {
      kind: taskId ? "routine" : "chat",
      label: taskId ? (routineTitle?.(taskId) ?? "Routine") : (threadTitle ?? text(projection.thread?.title) ?? "Chat"),
      threadId,
      messageId: text(source?.messageId) || text(source?.id) || null,
      quote: quote ? clip(quote) : null,
      quoteAt:
        text(source?.startedAt) || text(source?.createdAt) || text(source?.at) || text(latest.requestedAt) || null,
    },
  };
}

const clip = (value: string) => {
  const flat = value.replace(/\s+/gu, " ").trim();
  return flat.length > QUOTE_MAX ? `${flat.slice(0, QUOTE_MAX - 1).trimEnd()}…` : flat;
};

function dedupe(items: OutsideSource[]): OutsideSource[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = `${item.outside}|${item.url ?? item.fileName ?? item.label}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** What every thread says together: the outside content of all of them, and the origin of the one running now. */
export function combineEvidence(threads: readonly ((Evidence & { live: boolean; at: number }) | null)[]): Evidence {
  const read = threads.filter((entry): entry is Evidence & { live: boolean; at: number } => !!entry);
  if (!read.length) return { readable: true, origin: null, outside: [], runId: null };
  const primary = read.toSorted((a, b) => Number(b.live) - Number(a.live) || b.at - a.at)[0]!;
  return {
    readable: true,
    origin: primary.origin,
    runId: primary.runId,
    outside: dedupe(read.flatMap((entry) => entry.outside)),
  };
}

/** The `source` a saved memory records, from the evidence. Outside content wins over the chat it happened in. */
export function sourceFromEvidence(evidence: Evidence, now: string): MemorySource {
  const origin = evidence.origin;
  const quote = origin?.quote ?? null;
  // The most telling source first: a page, an email or a file says more than "a tool it didn't know".
  const outside = evidence.outside.find((item) => item.outside !== "other") ?? evidence.outside[0];
  if (outside) {
    return {
      kind: "outside",
      outside: outside.outside,
      label: outside.label,
      url: outside.url,
      fileName: outside.fileName,
      threadId: origin?.threadId ?? null,
      messageId: origin?.messageId ?? null,
      // The context the bot read it in: the chat's name, never the outside text itself.
      quote: origin?.label ? `while in “${origin.label}”` : null,
      quoteAt: origin?.quoteAt ?? now,
      quoteBy: null,
    };
  }
  if (!evidence.readable || !origin) return { kind: "unknown", label: "A conversation", quote: null, quoteAt: now };
  return {
    kind: origin.kind,
    label: origin.label,
    threadId: origin.threadId ?? null,
    messageId: origin.messageId ?? null,
    quote,
    quoteAt: origin.quoteAt ?? now,
    quoteBy: quote ? "you" : null,
  };
}

/** A provider of evidence for one bot: reads every thread of it that is running or just finished. */
export type EvidenceProvider = (slug: string) => Promise<Evidence>;

export function createEvidenceProvider({
  threadsOf,
  projection,
  routineTitle,
  now = Date.now,
}: {
  /**
   * The bot's own threads that are running or finished a moment ago, running ones first, with their titles. A running thread has to
   * be readable (the save may come from it); one that only finished lately is best effort.
   */
  threadsOf: (slug: string) => Promise<{ id: string; title?: string | null; live?: boolean }[]>;
  projection: (threadId: string) => Promise<Projection | null>;
  routineTitle?: (taskId: string) => string | null;
  now?: () => number;
}): EvidenceProvider {
  return async (slug) => {
    let threads: { id: string; title?: string | null; live?: boolean }[];
    try {
      threads = await threadsOf(slug);
    } catch {
      return UNREADABLE;
    }
    const results = await Promise.all(
      threads.slice(0, 6).map(async (thread) => {
        try {
          const found = await projection(thread.id);
          // A projection that isn't there is a thread that can't be read, which is not the same as a quiet one.
          if (!found) return thread.live === false ? null : ("unreadable" as const);
          return readThreadEvidence(found, { now: now(), threadTitle: thread.title ?? null, routineTitle });
        } catch {
          return thread.live === false ? null : ("unreadable" as const);
        }
      }),
    );
    if (results.includes("unreadable")) return UNREADABLE;
    return combineEvidence(results as ((Evidence & { live: boolean; at: number }) | null)[]);
  };
}
