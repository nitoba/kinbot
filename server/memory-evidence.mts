// Where a memory came from, worked out from what the gateway itself can see of the bot's turns (issue #66). The bot can
// claim any source in a tool call, so it is never asked: T3's own record of the turn says whether the bot fetched a page, read
// mail, drove a browser, ran a download or a script that goes online, or opened a file in a downloads folder. Any of those makes
// the memory "outside content", and outside content never saves without the person. What can't be read at all is asked about too.
//
// The unit is the thread the save came from, and everything in its context: every turn since the session's context was last
// compacted, not only the last one, so "read a page, then say ok, then save" still asks. The thread is found by T3's record of the
// `memory_remember` call itself (T3 writes the call, with its text, before the tool answers), so a page another chat read does not
// make this chat's save wait, and a bot can't say "I'm in the quiet chat". The ledger keeps a per-thread "read outside" flag too
// (memory-ledger.mts), for a context older than what T3 still returns.
import path from "node:path";
import { readFileSync, statSync } from "node:fs";
import { cleanMemoryText, lineKey, type MemorySource, type OutsideKind } from "../shared/memory-review.mts";
import { unquiet } from "../shared/prompt-words.mts";
import { threadNotFound } from "./t3rpc.mts";
import { programsIn } from "./room-preamble.mts";
import { outsideOfCommand, type CommandContext } from "./memory-commands.mts";

type Loose = Record<string, any>;

export type OutsideSource = {
  outside: OutsideKind;
  label: string;
  url: string | null;
  fileName: string | null;
  /** How many turns before the save it was read (0: the same turn); missing when only the ledger's flag remembers it. */
  turnsAgo?: number | null;
};

/** What one thread's context holds, for the ledger's per-thread flag. */
export type ThreadContext = {
  threadId: string;
  /** Outside content read since the context was last reset. */
  outside: OutsideSource[];
  /** When the latest of those was read (ms since epoch), or null. */
  outsideAt: number | null;
  /** When the context was last reset by a compaction (ms), or null: a flag set before it no longer holds. */
  resetAt: number | null;
};

export type Evidence = {
  /** False when the turn couldn't be read, or the save couldn't be tied to a thread: nothing is known, so the gateway asks. */
  readable: boolean;
  /** Where in the person's own life this happened: the chat, or the routine. Null when nothing could be read. */
  origin: Pick<MemorySource, "kind" | "label" | "threadId" | "messageId" | "quote" | "quoteAt"> | null;
  /** Everything the judged threads read from outside. Empty is the only case where "save on its own" is allowed. */
  outside: OutsideSource[];
  runId: string | null;
  /** The threads this was judged on, so the ledger can keep (and clear) their flags. */
  contexts?: ThreadContext[];
};

export const UNREADABLE: Evidence = Object.freeze({ readable: false, origin: null, outside: [], runId: null });

/** A thread that is running, or finished this recently, may still be the one that wrote the bot's file. */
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
/** The bot's own tools that bring back what other bots wrote: the shared project board. Its memory, Vault and writes are its own. */
const BOT_READS = /^projects_(?:find|get|overview)$/u;
/**
 * T3's tools that return no text someone else wrote: status, settings, the bot's own writes and acknowledgements. Every other T3 tool
 * (reading a chat or a thread, a helper's result, an issue, a pull request, its comments or CI logs) brings in other people's or
 * other bots' words, and so counts as outside.
 */
const T3_INSIDE = new Set([
  "orchestrator_capabilities",
  "task_cancel",
  "t3_background_wait",
  "send_to_user",
  "request_secret",
  "html_render",
  "schedule_task",
  "list_scheduled_tasks",
  "delete_scheduled_task",
  "run_scheduled_task_now",
  "link_pull_request",
  "link_pull_requests",
  "unlink_pull_request",
  "unlink_pull_requests",
  "link_issue",
  "unlink_issue",
  "watch_pull_request",
  "unwatch_pull_request",
  "create_issue",
  "comment_on_issue",
  "set_issue_state",
  "t3_thread_send",
  "t3_thread_launch",
  "create_threads",
  "t3_thread_list",
  "t3_thread_configure",
  "t3_thread_update",
  "t3_thread_group",
  "t3_thread_organize",
  "t3_thread_interrupt",
  "t3_thread_transfer",
  "t3_thread_handoff",
  "t3_project_list",
  "t3_project_read",
  "t3_theme_read",
  "t3_theme_set",
  "t3_environment_read",
  "t3_environment_links",
  "t3_environment_preferences_update",
  "t3_mcp_servers_read",
  "t3_mcp_server_update",
  "t3_worktree_list",
  "t3_worktree_status",
  "t3_queue",
  "t3_workflow_stop",
  "t3_submit_output",
  "t3_pending_request",
  "t3_preview_list",
  "t3_preview_close",
]);
const other = (label: string): OutsideSource => ({ outside: "other", label, url: null, fileName: null });
function t3Outside(tool: string): OutsideSource | null {
  const name = tool.toLowerCase();
  if (T3_INSIDE.has(name)) return null;
  if (/issue|pull_request|ci_|review/u.test(name)) return other("GitHub");
  if (/delegate|task_status|thread_(?:read|search|wait)|subagent/u.test(name)) return other("another chat");
  return other(name);
}
/** T3's own tools that drive a browser or open a page. */
const BROWSER_TOOL =
  /preview_(?:navigate|open|snapshot|evaluate|act|wait|dialog)|device_(?:open|screenshot)|html_preview|browser/iu;
const EMAIL = /(?:gmail|e-?mail|imap|smtp|outlook|inbox|mailbox|mail_)/iu;
const WEB =
  /(?:web[_-]?(?:fetch|search)|fetch[_-]?url|open[_-]?url|browse|browser|playwright|puppeteer|chrome|firefox|navigate|scrape|crawl|http[_-]?(?:get|request)|search_web|google|bing|duckduckgo|tavily|exa|firecrawl|slack|discord|telegram|whatsapp|sms)/iu;
/** Native tools that read nothing from outside on their own: a Read is judged by the path it opens, a Bash by what it runs. */
const NATIVE = new Set([
  "read",
  "edit",
  "write",
  "multiedit",
  "glob",
  "grep",
  "ls",
  "notebookedit",
  "notebookread",
  "todowrite",
  "update_plan",
  "view_image",
  "toolsearch",
  "listmcpresources",
  "listmcpresourcestool",
  "monitor",
  "taskoutput",
  "bash",
  "bashoutput",
  "killshell",
  "kill_shell",
  "exitplanmode",
  "enterplanmode",
  "askuserquestion",
  "skill",
  "slashcommand",
  "read_file",
  "write_file",
  "edit_file",
  "list_directory",
  "apply_patch",
]);
/** Native tools that run a command: judged by the command. */
const RUNS_COMMAND = new Set(["bash", "monitor"]);
const DOWNLOADS = /(?:^|[/\\])(?:downloads?|inbox|attachments?|mail|emails?|incoming|\.cache\/downloads)(?:[/\\]|$)/iu;

/** What the judge knows about the bot: its folder, and a way to read a script it ran. */
export type ItemContext = { botDir?: string | null; readScript?: (file: string) => string | null };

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
  text(input?.notebook_path) ||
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
const file = (name: string): OutsideSource => ({
  outside: "file",
  label: baseName(name),
  url: null,
  fileName: baseName(name),
});

const insideOf = (root: string | null | undefined, target: string) => {
  if (!root || !target) return false;
  const relative = path.relative(root, path.resolve(root, target));
  return !relative.startsWith("..") && !path.isAbsolute(relative);
};

function commandOutside(command: string, item: Loose, context: ItemContext): OutsideSource | null {
  const cwd = text(item.cwd) || text(toolInput(item)?.cwd) || context.botDir || null;
  const found = outsideOfCommand(command, DOWNLOADS, {
    cwd,
    readScript: context.readScript ?? readScriptFile,
  } satisfies CommandContext);
  if (!found) return null;
  return found.kind === "file" ? file(found.name) : web(found.url, found.label);
}

/** An MCP resource is the bot's own file when it is a `file:` URI inside its folder; anything else could be anything. */
function resourceOutside(input: Loose | null, context: ItemContext): OutsideSource | null {
  const uri = text(input?.uri);
  if (uri.startsWith("file://")) {
    let target = "";
    try {
      target = decodeURIComponent(new URL(uri).pathname);
    } catch {
      target = "";
    }
    if (insideOf(context.botDir, target) && !DOWNLOADS.test(path.relative(context.botDir!, target))) return null;
  }
  return { outside: "other", label: text(input?.server) || "a resource", url: null, fileName: null };
}

/**
 * What one turn item read from outside, or null. A command that downloads or runs a script that goes online, a search, a fetch,
 * a browser, mail and a file in a downloads folder are; so is any tool of a server this code doesn't know (when in doubt, ask).
 */
export function outsideOfItem(item: Loose, context: ItemContext = {}): OutsideSource | null {
  const type = text(item.type);
  if (type === "web_search") {
    const results = Array.isArray(item.results) ? item.results : [];
    const first = results.map((entry: Loose) => text(entry?.url)).find(Boolean) ?? null;
    const query = text(item.query);
    const url = /^https?:\/\//iu.test(query) ? query : first;
    return web(url, "a web search");
  }
  if (type === "command_execution") return commandOutside(text(item.input) || text(item.command), item, context);
  if (type === "file_search" || type === "file_change") {
    const target = text(item.fileName) || text(item.path) || text(item.query);
    return target && DOWNLOADS.test(target) && type === "file_search" ? file(target) : null;
  }
  if (type === "subagent") return { outside: "other", label: "a helper's work", url: null, fileName: null };
  if (type === "dynamic_tool" || type === "mcp_tool_call") {
    const full = text(item.toolName) || text(item.tool) || text(item.name);
    if (!full) return { outside: "other", label: "a tool", url: null, fileName: null };
    const { server, tool } = splitToolName(full);
    const input = toolInput(item);
    const url = text(input?.url) || text(input?.uri) || null;
    const lowered = tool.toLowerCase();
    if (!server && /^readmcpresource(?:tool)?$/u.test(lowered)) return resourceOutside(input, context);
    if (NATIVE.has(lowered) && !server) {
      if (RUNS_COMMAND.has(lowered)) return commandOutside(text(input?.command), item, context);
      const target = pathOf(input, item);
      return target && DOWNLOADS.test(target) ? file(target) : null;
    }
    if (/^(?:web_?fetch|web_?search|fetch|open_url|fetch_url)$/iu.test(lowered) && !server)
      return web(url, lowered.includes("search") ? "a web search" : "a web page");
    if (INWARD_SERVERS.has(server.toLowerCase())) return BOT_READS.test(tool) ? other("another bot's work") : null;
    if (/^t3[-_]?code$/iu.test(server) && !BROWSER_TOOL.test(tool)) return t3Outside(tool);
    if (EMAIL.test(server) || EMAIL.test(tool))
      return { outside: "email", label: "an email", url: null, fileName: null };
    if (BROWSER_TOOL.test(tool) || BROWSER_TOOL.test(server) || WEB.test(server) || WEB.test(tool))
      return web(url, "a web page");
    const target = pathOf(input, item);
    if (target && DOWNLOADS.test(target)) return file(target);
    // A server this code doesn't know, or a subagent (`Task`, `Agent`): it may read anything, and the record doesn't say what.
    return { outside: "other", label: server || tool || "a tool", url: null, fileName: null };
  }
  return null;
}

/** Attachments on the person's message: files they were handed, which a bot may repeat but must not be trusted to summarize. */
function attachmentsOf(message: Loose): OutsideSource[] {
  const list = Array.isArray(message.attachments) ? message.attachments : [];
  return list.map((entry: Loose) => file(text(entry?.name) || text(entry?.fileName) || text(entry?.path) || "a file"));
}

export type Projection = {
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

const LIVE = new Set(["running", "starting", "waiting", "preparing", "queued", "pending", "inProgress", "in_progress"]);

/** The turn items, from `turnItems` or, failing that, `visibleTurnItems`, whose rows may wrap the item (`{ item }`). */
export const itemsOf = (projection: Projection): Loose[] => {
  const list =
    Array.isArray(projection.turnItems) && projection.turnItems.length
      ? projection.turnItems
      : Array.isArray(projection.visibleTurnItems)
        ? projection.visibleTurnItems
        : [];
  return list
    .map((row) => (row && typeof row === "object" && row.item && typeof row.item === "object" ? row.item : row))
    .filter((item): item is Loose => !!item && typeof item === "object");
};
const runsOf = (projection: Projection) =>
  (Array.isArray(projection.runs) ? projection.runs : [])
    .filter((run) => run && typeof run.id === "string")
    .toSorted((a, b) => when(a.requestedAt ?? a.startedAt) - when(b.requestedAt ?? b.startedAt));

/** A compaction that ran: what the model holds from before it is a summary, so the context starts again there. */
const isReset = (item: Loose) =>
  item.type === "compaction" && text(item.status) === "completed" && !/nothing to compact/iu.test(text(item.title));

/** `memory_remember` as T3 recorded it: the call of the bot's own server, with the words it was given. */
export function isRememberCall(item: Loose, wanted: string, instead?: string): boolean {
  return isBotCall(
    item,
    "memory_remember",
    (input) =>
      cleanMemoryText(input?.text) === cleanMemoryText(wanted) &&
      (instead === undefined || cleanMemoryText(input?.instead) === cleanMemoryText(instead)),
  );
}

/** A call of one of the bot's own server's tools, as T3 recorded it, whose arguments are the ones looked for. */
export function isBotCall(item: Loose, name: string, matches: (input: Loose | null) => boolean): boolean {
  return ownTool(item) === name && matches(toolInput(item));
}

/** The conversation a call of T3's `t3_thread_read` opens, or null for anything else. */
export function threadReadBy(item: Loose): string | null {
  if (item.type !== "dynamic_tool" && item.type !== "mcp_tool_call") return null;
  const { tool } = splitToolName(text(item.toolName) || text(item.tool) || text(item.name));
  return tool.toLowerCase() === "t3_thread_read" ? text(toolInput(item)?.threadId) || null : null;
}

/** The tool of the bot's own server an item calls; null for anything else. */
function ownTool(item: Loose): string | null {
  if (item.type !== "dynamic_tool" && item.type !== "mcp_tool_call") return null;
  const { server, tool } = splitToolName(text(item.toolName) || text(item.tool) || text(item.name));
  return server && !INWARD_SERVERS.has(server.toLowerCase()) ? null : tool;
}
/** A `routine_progress_save` call with this note, whole. */
const isNoteCall = (item: Loose, note: SavedNote) => {
  if (ownTool(item) !== "routine_progress_save") return false;
  const input = toolInput(item);
  return text(input?.routineId) === note.routineId && text(input?.content).trim() === note.content.trim();
};

/** Whether an item is one of the calls `savedIn` goes by. */
export const isSaving = (item: Loose) => ["memory_remember", "routine_progress_save"].includes(ownTool(item) ?? "");

export type SavedNote = { routineId: string; content: string };
/**
 * What a conversation is on record for having saved with the bot's own tools: the lines, by what two are compared by, and the routines'
 * notes. The one proof of where a line was saved: what a ledger says of a line the bot wrote in its file is a guess
 * (`createEvidenceProvider`, `file`). `since`: only from then on (ms), for a room that started over: its thread keeps what was said
 * before, which nobody who came in later can read. A call with no time isn't known to be after it.
 */
export function savedIn(
  projection: Projection,
  since: number | null = null,
): { lines: Set<string>; notes: SavedNote[] } {
  const calls = itemsOf(projection).filter(
    (item) => since === null || (when(item.startedAt) || when(item.updatedAt) || when(item.createdAt)) >= since,
  );
  return {
    lines: new Set(
      calls
        .filter((item) => ownTool(item) === "memory_remember")
        .map((item) => lineKey(cleanMemoryText(unquiet(text(toolInput(item)?.text))))),
    ),
    notes: calls
      .filter((item) => ownTool(item) === "routine_progress_save")
      .map((item) => ({
        routineId: text(toolInput(item)?.routineId),
        content: text(toolInput(item)?.content).trim(),
      })),
  };
}

/** What T3 has on record of a conversation, asked again when it doesn't answer. Null only when T3 says there is none; throws without an answer. */
export async function recordOf(
  ask: () => Promise<Projection | null>,
  { tries = 3, waitMs = 300 }: { tries?: number; waitMs?: number } = {},
): Promise<Projection | null> {
  for (let left = tries; ; left--) {
    try {
      const found = await ask();
      if (found) return found;
      throw new Error("T3 Code answered nothing for a conversation.");
    } catch (error) {
      if (threadNotFound(error)) return null;
      if (left <= 1) throw error;
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
}

/** True when the item writes the bot's memory file (an edit, a patch, a command that names it). */
export function writesFile(item: Loose, relative: string): boolean {
  const ends = (value: unknown) => {
    const found = text(value).replace(/\\/gu, "/");
    return !!found && (found === relative || found.endsWith(`/${relative}`));
  };
  if (item.type === "file_change") {
    const changes = Array.isArray(item.changes) ? item.changes : [];
    return ends(item.fileName) || ends(item.path) || changes.some((change: Loose) => ends(change?.path));
  }
  if (item.type === "command_execution") return text(item.input).includes(path.basename(relative));
  if (item.type === "dynamic_tool" || item.type === "mcp_tool_call") {
    const input = toolInput(item);
    return ends(input?.file_path) || ends(input?.path) || text(input?.command).includes(path.basename(relative));
  }
  return false;
}

/**
 * One thread's context: what it read from outside since its last compaction, up to (and not after) `until` when it is given,
 * and the turn that holds `until` (or the latest) as the origin. Null when the thread has no run.
 */
export function readThreadContext(
  projection: Projection | null | undefined,
  {
    until = null,
    threadTitle = null,
    routineTitle,
    context = {},
    whole = false,
    skip = () => false,
  }: {
    until?: Loose | null;
    threadTitle?: string | null;
    routineTitle?: (taskId: string) => string | null;
    context?: ItemContext;
    /** Everything the conversation ever read, what a compaction summed up included. */
    whole?: boolean;
    /** What isn't from outside after all, for who asks: a conversation that is judged by itself. */
    skip?: (item: Loose) => boolean;
  } = {},
): (Evidence & { live: boolean; at: number; contexts: ThreadContext[] }) | null {
  if (!projection || typeof projection !== "object") return null;
  const runs = runsOf(projection);
  const items = itemsOf(projection);
  const latest = until ? (runs.find((run) => run.id === until.runId) ?? runs.at(-1)) : runs.at(-1);
  if (!latest) return null;
  const threadId = text(projection.thread?.id) || text(latest.threadId) || "";
  const turnOf = new Map(runs.map((run, index) => [run.id as string, index]));
  const latestTurn = turnOf.get(latest.id as string) ?? runs.length - 1;
  let outside: OutsideSource[] = [];
  let outsideAt: number | null = null;
  let resetAt: number | null = null;
  let userMessage: Loose | null = null;
  for (const item of items) {
    if (until && item === until) break;
    if (skip(item)) continue;
    if (isReset(item) && !whole) {
      outside = [];
      outsideAt = null;
      resetAt = when(item.completedAt) || when(item.startedAt) || when(item.updatedAt) || resetAt;
      continue;
    }
    const at = when(item.startedAt) || when(item.updatedAt) || when(item.createdAt);
    const found: OutsideSource[] = [];
    if (item.type === "user_message") {
      if (item.runId === latest.id) userMessage = item;
      found.push(...attachmentsOf(item));
      if (item.senderThreadId) found.push(other("another bot"));
      // A room's prompt can hold what one of the owner's programs passed on, as the message or in the room's history.
      found.push(...programsIn(text(item.text)).map((name) => other(`a message from your program “${name}”`)));
    } else {
      const one = outsideOfItem(item, context);
      if (one) found.push(one);
    }
    if (found.length) {
      const turn = turnOf.get(text(item.runId));
      const turnsAgo = turn === undefined ? null : Math.max(0, latestTurn - turn);
      // The newest read of a source first, so "40 turns ago" is the last time, not the first.
      outside.unshift(...found.map((one) => ({ ...one, turnsAgo })));
      outsideAt = Math.max(outsideAt ?? 0, at || when(latest.startedAt) || when(latest.requestedAt) || Date.now());
    }
  }
  const messages = Array.isArray(projection.messages) ? projection.messages : [];
  const byId = messages.find((message) => message?.id === latest.userMessageId) as Loose | undefined;
  const source = userMessage ?? byId ?? null;
  const taskId = text(source?.scheduledTaskId);
  const quote = text(source?.text);
  const deduped = dedupe(outside);
  return {
    readable: true,
    live: LIVE.has(text(latest.status)),
    at: when(latest.completedAt) || when(latest.startedAt) || when(latest.requestedAt),
    runId: latest.id as string,
    outside: deduped,
    contexts: threadId ? [{ threadId, outside: deduped, outsideAt, resetAt }] : [],
    origin: {
      kind: taskId ? "routine" : "chat",
      label: taskId
        ? (routineTitle?.(taskId) ?? "Routine")
        : (threadTitle ?? (text(projection.thread?.title) || "Chat")),
      threadId: threadId || null,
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

export function dedupe(items: OutsideSource[]): OutsideSource[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = `${item.outside}|${item.url ?? item.fileName ?? item.label}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

type Read = Evidence & { live: boolean; at: number };

/** What several threads say together: the outside content of all of them, and the origin of the one running now. */
export function combineEvidence(threads: readonly (Read | null)[]): Evidence {
  const read = threads.filter((entry): entry is Read => !!entry);
  if (!read.length) return { readable: true, origin: null, outside: [], runId: null, contexts: [] };
  const primary = read.toSorted((a, b) => Number(b.live) - Number(a.live) || b.at - a.at)[0]!;
  return {
    readable: true,
    origin: primary.origin,
    runId: primary.runId,
    outside: dedupe(read.flatMap((entry) => entry.outside)),
    contexts: read.flatMap((entry) => entry.contexts ?? []),
  };
}

/** Why a memory waits, in the person's words: "This chat read evil.test 40 turns ago". */
export function whyOutside(item: Pick<OutsideSource, "outside" | "label" | "turnsAgo">): string {
  const what = item.outside === "email" ? "an email" : item.outside === "file" ? item.label : item.label;
  const verb = item.outside === "file" ? "opened" : "read";
  const ago =
    item.turnsAgo === 0
      ? " in this turn"
      : item.turnsAgo === 1
        ? " one turn before"
        : typeof item.turnsAgo === "number"
          ? ` ${item.turnsAgo} turns ago`
          : " earlier on";
  return `This chat ${verb} ${what}${ago}.`;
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
      why: whyOutside(outside),
      threadId: origin?.threadId ?? null,
      messageId: origin?.messageId ?? null,
      // The context the bot read it in: the chat's name, never the outside text itself.
      quote: origin?.label ? `while in “${origin.label}”` : null,
      quoteAt: origin?.quoteAt ?? now,
      quoteBy: null,
    };
  }
  if (!evidence.readable || !origin)
    return {
      kind: "unknown",
      label: "A conversation",
      quote: null,
      quoteAt: now,
      why: "Kinbot couldn't tell which chat this came from.",
    };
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

/**
 * What the save is judged on. `remember` is the text of a `memory_remember` call: only the thread T3 recorded that call in counts,
 * and a call T3 has no record of is asked about. `file` is a write to the bot's memory file: the threads that wrote it count, or
 * every recent thread when none of them says it did.
 * `instead`: the line a `memory_remember` call corrects, when it does. `note`: the same for a `routine_progress_save` call.
 */
export type EvidenceTarget = { remember: string; instead?: string } | { note: SavedNote } | { file: string };

/** A provider of evidence for one bot. */
export type EvidenceProvider = (slug: string, target: EvidenceTarget) => Promise<Evidence>;

type ThreadRef = { id: string; title?: string | null; live?: boolean };

/** Reads a script the bot ran, bounded, so a command can be judged by its code. */
export function readScriptFile(script: string): string | null {
  try {
    const stat = statSync(script);
    if (!stat.isFile() || stat.size > 1024 * 1024) return null;
    return readFileSync(script, "utf8");
  } catch {
    return null;
  }
}

export function createEvidenceProvider({
  threadsOf,
  projection,
  routineTitle,
  botDirOf = async () => null,
  readScript = readScriptFile,
}: {
  /** The bot's own threads that are running or finished a moment ago, running ones first, with their titles. */
  threadsOf: (slug: string) => Promise<ThreadRef[]>;
  /** All of a conversation (`readWhole`): what it read from outside may be older than what T3 gives by itself. */
  projection: (threadId: string) => Promise<Projection | null>;
  routineTitle?: (taskId: string) => string | null;
  botDirOf?: (slug: string) => Promise<string | null>;
  readScript?: (file: string) => string | null;
}): EvidenceProvider {
  return async (slug, target) => {
    let threads: ThreadRef[];
    let context: ItemContext;
    try {
      threads = (await threadsOf(slug)).slice(0, 8);
      context = { botDir: await botDirOf(slug), readScript };
    } catch {
      return UNREADABLE;
    }
    const read = await Promise.all(
      threads.map(async (thread) => {
        try {
          const found = await projection(thread.id);
          // A projection that isn't there is a thread that can't be read, which is not the same as a quiet one.
          if (!found) return thread.live === false ? null : ("unreadable" as const);
          return { thread, projection: found };
        } catch {
          return thread.live === false ? null : ("unreadable" as const);
        }
      }),
    );
    const readable = read.filter(
      (entry): entry is { thread: ThreadRef; projection: Projection } => !!entry && entry !== "unreadable",
    );
    const judge = (entry: { thread: ThreadRef; projection: Projection }, until: Loose | null = null) =>
      readThreadContext(entry.projection, { until, threadTitle: entry.thread.title ?? null, routineTitle, context });

    if (!("file" in target)) {
      const isIt = (item: Loose) =>
        "note" in target ? isNoteCall(item, target.note) : isRememberCall(item, target.remember, target.instead);
      // The thread whose record holds this very call; a call still running beats an older one with the same words.
      const calls = readable.flatMap((entry) =>
        itemsOf(entry.projection)
          .filter(isIt)
          .map((item) => ({ entry, item, running: LIVE.has(text(item.status)) || !text(item.status) })),
      );
      const running = calls.filter((call) => call.running);
      const chosen = running.length ? running : calls.slice(-1);
      if (!chosen.length) return UNREADABLE;
      return combineEvidence(chosen.map((call) => judge(call.entry, call.item)));
    }

    if (read.includes("unreadable")) return UNREADABLE;
    const writers = readable.filter((entry) => itemsOf(entry.projection).some((item) => writesFile(item, target.file)));
    return combineEvidence((writers.length ? writers : readable).map((entry) => judge(entry)));
  };
}
