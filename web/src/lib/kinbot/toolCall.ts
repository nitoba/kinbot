// What one tool call says about itself (issue #117, boards `Guide · Tool call` and `12 · Tool calls`). T3 records a
// call as a turn item with loose fields; this reads them into a kind, the words for each state ("Ran a command" once done,
// "Running a command…" while it runs, "Wants to run a command" while it waits for you), a target for the chip, how it
// ended, and the pieces the opened row shows. It reads what T3 sends and invents nothing: a field that is not there
// leaves its piece out.
import { t } from "../i18n.ts";
import { shortToolName } from "../botMessages.ts";
import type { TurnItem } from "../types.ts";

export type StepKind = "command" | "edit" | "read" | "search" | "web" | "fetch" | "tool" | "app" | "agent";
/** `waiting` is a call held on an approval; `stopped` a call that was cancelled, interrupted or declined. */
export type StepState = "running" | "done" | "failed" | "waiting" | "stopped";

/** What the opened row shows, kept raw: the component cuts it into lines and hunks only when it is opened. */
export type StepBody =
  | { type: "shell"; command: string; output: string; exitCode: number | null }
  | { type: "edit"; fileName: string; diff: string; oldStr: string; newStr: string; created: boolean }
  | { type: "fields"; args: [string, string][]; result: unknown; error: string };

/** The words of a call in each state. */
export type CallWords = { done: string; live: string; wants: string; stopped: string };

export type CallDescription = {
  kind: StepKind;
  words: CallWords;
  /** The command, path, query or URL the call worked on, whole (the chip shortens it). */
  target: string | null;
  /** Edits: lines added and removed. */
  changes: { added: number; removed: number } | null;
  exitCode: number | null;
  /** The first error line, shown under a failed row while it is closed. */
  error: string | null;
  /** "14 matches": what a search found. */
  found: string | null;
  body: StepBody | null;
  /** T3's own id for the call, which an approval for it carries too. */
  nativeId: string | null;
};

export const CHIP_MAX = 64;

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`, "g");

/** A terminal's colour and cursor codes, gone. */
export const stripAnsi = (value: string) => value.replace(ANSI, "");

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const raw = (value: unknown) => (typeof value === "string" ? value : "");

/** A one-line chip: the first line, cut with an ellipsis when it is long. */
export function chipOf(value: string, max = CHIP_MAX): string | null {
  const line = value.split("\n")[0]!.trim();
  if (!line) return null;
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

/** A path with its middle gone: "src/…/checkout/PaymentForm.tsx". The first and the last parts are the ones people know. */
export function elideMiddle(path: string, max = 34): string {
  if (path.length <= max) return path;
  const parts = path.split("/");
  const lead = path.startsWith("/") ? "/" : "";
  const segments = parts.filter(Boolean);
  if (segments.length >= 3) {
    const first = segments[0]!;
    let tail = segments.slice(-1);
    // Take segments from the end while the whole still fits.
    for (let at = segments.length - 2; at >= 1; at--) {
      const next = [segments[at]!, ...tail];
      if (`${lead}${first}/…/${next.join("/")}`.length > max) break;
      tail = next;
    }
    const whole = `${lead}${first}/…/${tail.join("/")}`;
    if (whole.length <= max) return whole;
  }
  // A single long name: keep both ends.
  const keep = Math.max(4, Math.floor((max - 1) / 2));
  return `${path.slice(0, keep)}…${path.slice(-keep)}`;
}

/** "220 ms", "1.2 s", "4 s", "2 min": how long one call took (a call is short, so it shows tenths of a second). */
export function callTime(ms: number, elapsed: (ms: number) => string): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`;
  if (ms < 10_000) return `${(ms / 1000).toFixed(1).replace(/\.0$/, "")} s`;
  return elapsed(ms);
}

const titleCase = (value: string) => {
  const words = value.replace(/[_-]+/g, " ").trim();
  return words ? `${words[0]!.toUpperCase()}${words.slice(1)}` : "";
};

/** "mcp__postgres__query_db" and "postgres.query_db" both split into a server and a tool; a bare name has no server. */
export function splitTool(full: string): { server: string; tool: string } {
  const mcp = /^mcp__(.+?)__(.+)$/i.exec(full);
  if (mcp) return { server: mcp[1]!, tool: mcp[2]! };
  const dot = full.indexOf(".");
  if (dot > 0 && dot < full.length - 1) return { server: full.slice(0, dot), tool: full.slice(dot + 1) };
  return { server: "", tool: full };
}

function toolInput(item: TurnItem): Record<string, unknown> | null {
  const input = item.input ?? item.arguments;
  if (input && typeof input === "object" && !Array.isArray(input)) return input as Record<string, unknown>;
  if (typeof input === "string") {
    try {
      const parsed: unknown = JSON.parse(input);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
  return null;
}

const ARG_FOR_CHIP = [
  "query",
  "sql",
  "q",
  "command",
  "path",
  "file_path",
  "filePath",
  "url",
  "name",
  "title",
  "text",
  "id",
];

/** The argument that says what a tool call is about: a well-known name, else the first short text. */
function mainArgument(input: Record<string, unknown> | null): string {
  if (!input) return "";
  for (const key of ARG_FOR_CHIP) {
    const value = text(input[key]);
    if (value) return value;
  }
  for (const value of Object.values(input)) {
    const found = text(value);
    if (found && found.length <= 80 && !found.includes("\n")) return found;
  }
  return "";
}

/** Arguments as pairs for the opened row: text as it is, anything else as compact JSON. Empty values are left out. */
export function argPairs(input: Record<string, unknown> | null): [string, string][] {
  if (!input) return [];
  const pairs: [string, string][] = [];
  for (const [key, value] of Object.entries(input)) {
    if (value === null || value === undefined || value === "") continue;
    const shown = typeof value === "string" ? value : JSON.stringify(value);
    if (shown) pairs.push([key, shown]);
  }
  return pairs;
}

/** The first line of a failure that says what went wrong: one that names an error, else the last line there is. */
export function firstErrorLine(value: string): string | null {
  const lines = stripAnsi(value)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;
  const named = lines.find((line) =>
    /error|fail|fatal|emerg|denied|not found|cannot|can't|no such|exception|panic|invalid|unknown|refused|timed out/i.test(
      line,
    ),
  );
  const line = named ?? lines.at(-1)!;
  return line.length > 200 ? `${line.slice(0, 199).trimEnd()}…` : line;
}

function failureText(item: TurnItem): string {
  const failure = item.failure ?? item.error;
  if (typeof failure === "string") return failure;
  if (failure && typeof failure === "object")
    return text(failure.message) || text(failure.detail) || text(failure.reason);
  return "";
}

/** A tool's result as text, whatever shape the runtime stored it in: text blocks are joined, other objects pretty-printed. */
export function resultText(output: unknown): string {
  if (output === null || output === undefined) return "";
  if (typeof output === "string") return output;
  if (Array.isArray(output) && output.every((part) => part && typeof part === "object" && "text" in part)) {
    return output.map((part: { text?: unknown }) => raw(part.text)).join("\n");
  }
  if (typeof output === "object" && Array.isArray((output as { content?: unknown }).content)) {
    return resultText((output as { content: unknown }).content);
  }
  try {
    return JSON.stringify(output, null, 2);
  } catch {
    return String(output);
  }
}

export function exitCodeOf(item: TurnItem): number | null {
  const code = item.exitCode ?? item.exit_code;
  if (typeof code === "number" && Number.isFinite(code)) return code;
  if (typeof code === "string" && /^-?\d+$/.test(code.trim())) return Number(code);
  return null;
}

/** How a call ended, from T3's status. A call T3 reports as cancelled, interrupted or declined was stopped. */
export function stateOf(item: TurnItem): StepState {
  const status = String(item.status ?? "");
  if (status === "failed") return "failed";
  if (/^(cancel+ed|interrupted|declined|stopped|aborted)$/i.test(status) || item.toolNonExecutionKind === "declined")
    return "stopped";
  if (status === "waiting") return "waiting";
  return status === "completed" ? "done" : "running";
}

/** How many lines a diff adds and removes (headers and context do not count). */
export function countChanges(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  let inHunk = false;
  for (const line of diff.split("\n")) {
    if (line.startsWith("@@")) {
      inHunk = true;
      continue;
    }
    if (
      !inHunk &&
      (line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff ") || line.startsWith("index "))
    )
      continue;
    if (line.startsWith("+")) added++;
    else if (line.startsWith("-")) removed++;
  }
  return { added, removed };
}

const lineCount = (value: string) => (value ? value.replace(/\n$/, "").split("\n").length : 0);

function editOf(item: TurnItem): CallDescription {
  const fileName = text(item.fileName) || text(item.path);
  const diff = raw(item.diffStr);
  const oldStr = raw(item.oldStr);
  const newStr = raw(item.newStr);
  const operation = text(item.changes?.[0]?.operation);
  const created =
    /^(add|create|created|new)$/i.test(operation) || (!diff && !oldStr && !!newStr) || /^--- \/dev\/null/m.test(diff);
  const removedFile = /^(delete|deleted|remove)$/i.test(operation);
  let changes: CallDescription["changes"] = null;
  if (typeof item.additions === "number" || typeof item.deletions === "number") {
    changes = { added: Number(item.additions) || 0, removed: Number(item.deletions) || 0 };
  } else if (/^[+-]/m.test(diff) || /^@@/m.test(diff)) {
    changes = countChanges(diff);
  } else if (newStr || oldStr) {
    changes = { added: lineCount(newStr), removed: oldStr ? lineCount(oldStr) : 0 };
  }
  const state = stateOf(item);
  const failure = failureText(item) || (state === "failed" ? raw(item.diffStr) : "");
  const verb = created
    ? (["tc.created", "tc.creating", "tc.wantsCreate", "tc.stoppedCreating"] as const)
    : removedFile
      ? (["tc.deleted", "tc.deleting", "tc.wantsDelete", "tc.stoppedDeleting"] as const)
      : (["tc.edited", "tc.editing", "tc.wantsEdit", "tc.stoppedEditing"] as const);
  return {
    kind: "edit",
    words: {
      done: t(verb[0]),
      live: t(verb[1]),
      wants: t(verb[2]),
      stopped: t(verb[3]),
    },
    target: fileName || null,
    changes,
    exitCode: null,
    error: state === "failed" ? firstErrorLine(failure) : null,
    found: null,
    body:
      fileName || diff || newStr
        ? { type: "edit", fileName, diff: state === "failed" ? "" : diff, oldStr, newStr, created }
        : null,
    nativeId: nativeIdOf(item),
  };
}

function nativeIdOf(item: TurnItem): string | null {
  const id = item.nativeItemRef?.nativeId;
  return typeof id === "string" && id ? id : null;
}

/** A search's or a web search's results as lines of text: what T3 recorded, one result per line. */
function resultsText(results: unknown): string {
  if (!Array.isArray(results)) return "";
  return results
    .map((entry: unknown) => {
      if (typeof entry === "string") return entry;
      if (!entry || typeof entry !== "object") return "";
      const found = entry as Record<string, unknown>;
      const head = text(found.title) || text(found.fileName) || text(found.path) || text(found.url);
      const where = text(found.url) && head !== text(found.url) ? text(found.url) : "";
      const more = text(found.snippet) || text(found.preview);
      return [head, where, more].filter(Boolean).join(" · ");
    })
    .filter(Boolean)
    .join("\n");
}

const isUrl = (value: string) => /^https?:\/\//i.test(value);

/** The host of a URL for a chip ("hetzner.com"), or the text itself. */
function hostOf(value: string): string {
  try {
    return new URL(value).host.replace(/^www\./, "") + (new URL(value).pathname.length > 1 ? "…" : "");
  } catch {
    return value;
  }
}

function toolWords(name: string, server: string): CallWords {
  // (#204) A card the bot draws is its own line, not "Used ui_show on Bot".
  if (name === "ui_show")
    return { done: t("ui.drew"), live: t("ui.drawing"), wants: t("ui.drawing"), stopped: t("ui.drew") };
  // (#303) Asking where the person is: its card says it, so the line is the same words, never "Used location_ask on Bot".
  if (name === "location_ask") {
    const asked = t("location.asked");
    return { done: asked, live: asked, wants: asked, stopped: asked };
  }
  // (#297, #300) A bot's change to itself and the app it asks for are their own lines too.
  if (name.startsWith("self_change_"))
    return {
      done: t("chg.tool.done"),
      live: t("chg.tool.live"),
      wants: t("chg.tool.live"),
      stopped: t("chg.tool.done"),
    };
  // (#307) The dashboard's tools: pinning, offering and the routine's refresh are words, never "Used dashboard_pin on Bot".
  if (name.startsWith("dashboard_")) {
    const words =
      name === "dashboard_pin"
        ? "dash.tool.pin"
        : name === "dashboard_suggest"
          ? "dash.tool.suggest"
          : "dash.tool.refresh";
    return { done: t(words), live: t(words), wants: t(words), stopped: t(words) };
  }
  if (name === "skill_offer") {
    const offered = t("offer.tool");
    return { done: offered, live: offered, wants: offered, stopped: offered };
  }
  if (name === "app_connect")
    return {
      done: t("appc.tool.done"),
      live: t("appc.tool.live"),
      wants: t("appc.tool.live"),
      stopped: t("appc.tool.done"),
    };
  return server
    ? {
        done: t("tc.usedOn", { name, server }),
        live: t("tc.usingOn", { name, server }),
        wants: t("tc.wantsUseOn", { name, server }),
        stopped: t("tc.stoppedOn", { name, server }),
      }
    : {
        done: t("tc.used", { name }),
        live: t("tc.using", { name }),
        wants: t("tc.wantsUse", { name }),
        stopped: t("tc.stopped", { name }),
      };
}

function toolOf(item: TurnItem): CallDescription {
  const full = text(item.toolName) || text(item.tool) || text(item.name);
  const { server, tool } = splitTool(full);
  const input = toolInput(item);
  const state = stateOf(item);
  const result = item.output ?? item.result;
  const failure = failureText(item) || (state === "failed" ? resultText(result) : "");
  const base = { exitCode: null, changes: null, found: null, nativeId: nativeIdOf(item) };
  const body = (error = ""): StepBody | null => {
    const args = argPairs(input);
    return args.length || result !== undefined || error ? { type: "fields", args, result, error } : null;
  };
  const short = shortToolName(full).toLowerCase();
  const path = text(input?.path) || text(input?.file_path) || text(input?.filePath) || text(input?.file);
  if (!server && /^(read|read_file|readfile|view|view_file)$/.test(short)) {
    return {
      ...base,
      kind: "read",
      words: { done: t("tc.read"), live: t("tc.reading"), wants: t("tc.wantsRead"), stopped: t("tc.stoppedReading") },
      target: path || null,
      error: state === "failed" ? firstErrorLine(failure) : null,
      body: body(state === "failed" ? failure : ""),
    };
  }
  if (!server && /^(web_?fetch|fetch|open_url|fetch_url)$/.test(short)) {
    const url = text(input?.url);
    return {
      ...base,
      kind: "fetch",
      words: { done: t("tc.opened"), live: t("tc.opening"), wants: t("tc.wantsOpen"), stopped: t("tc.stoppedOpening") },
      target: url || null,
      error: state === "failed" ? firstErrorLine(failure) : null,
      body: body(state === "failed" ? failure : ""),
    };
  }
  const isApp = /(?:^|[._-])executor(?:$|[._-])/.test(full);
  const shownServer = text(item.toolSource?.name) || titleCase(server);
  const name = tool || full || "tool";
  const app = isApp ? shownServer || "Executor" : shownServer;
  // A bot other people talk with asks before it changes itself: nothing was changed by this call.
  const asks = name.startsWith("self_change_") && /"(?:waiting|needsYes)"\s*:\s*true/.test(resultText(result));
  const words = asks
    ? { done: t("chg.tool.asks"), live: t("chg.tool.asks"), wants: t("chg.tool.asks"), stopped: t("chg.tool.asks") }
    : isApp
      ? toolWords(name, app)
      : full
        ? toolWords(name, shownServer)
        : {
            done: text(item.title) || t("tc.usedTool"),
            live: text(item.title) ? `${text(item.title)}…` : t("tc.usingTool"),
            wants: t("tc.wantsTool"),
            stopped: t("tc.stoppedTool"),
          };
  return {
    ...base,
    kind: isApp ? "app" : "tool",
    words,
    // (#297) A change's card says what changed: the row doesn't repeat the whole new text.
    // (#307) A dashboard call's first argument is a chat's or a card's id: its title says more, and the card shows it.
    target:
      (name.startsWith("self_change_")
        ? text(input?.name)
        : name === "skill_offer"
          ? text(input?.title)
          : name.startsWith("dashboard_")
            ? ""
            : mainArgument(input)) || null,
    error: state === "failed" ? firstErrorLine(failure) : null,
    body: body(state === "failed" ? failure : ""),
  };
}

/** What one turn item is as a call, or null for an item that is not a call (or is setup noise). */
export function describeCall(item: TurnItem): CallDescription | null {
  const state = stateOf(item);
  const none = {
    changes: null,
    exitCode: null,
    error: null,
    found: null,
    body: null,
    nativeId: nativeIdOf(item),
  } as const;
  switch (item.type) {
    case "command_execution": {
      const title = text(item.title);
      if (title === "Workspace ready") return null; // i18n-ok: what T3 calls this step // i18n-ok: what T3 calls this step
      const command = raw(item.input).trim() || raw(item.command).trim();
      const output = raw(item.output);
      const exit = exitCodeOf(item);
      const named = title && title !== command ? title : "";
      const failure = failureText(item);
      return {
        ...none,
        kind: "command",
        words: named
          ? {
              done: named,
              live: named,
              wants: t("tc.wantsNamed", { name: named }),
              stopped: t("tc.stoppedNamed", { name: named }),
            }
          : {
              done: t("tc.ranCommand"),
              live: t("tc.runningCommand"),
              wants: t("tc.wantsCommand"),
              stopped: t("tc.stoppedCommand"),
            },
        target: command || null,
        exitCode: exit,
        error: state === "failed" ? firstErrorLine(failure || output) : null,
        body: command || output ? { type: "shell", command, output, exitCode: exit } : null,
      };
    }
    case "file_change":
      return editOf(item);
    case "file_search": {
      const target = text(item.query) || text(item.pattern) || text(item.input);
      const results = resultsText(item.results);
      const count = Array.isArray(item.results) ? item.results.length : 0;
      const found = count > 0 && state === "done" ? t("tc.matches", { count }) : null;
      return {
        ...none,
        kind: "search",
        words: {
          done: t("tc.searchedFiles"),
          live: t("tc.searchingFiles"),
          wants: t("tc.wantsSearchFiles"),
          stopped: t("tc.stoppedSearching"),
        },
        target: target || null,
        found,
        error: state === "failed" ? firstErrorLine(failureText(item)) : null,
        body:
          target || results
            ? {
                type: "fields",
                args: argPairs({ pattern: text(item.pattern) || undefined, query: text(item.query) || undefined }),
                result: results || undefined,
                error: "",
              }
            : null,
      };
    }
    case "web_search": {
      const patterns: unknown[] = Array.isArray(item.patterns) ? item.patterns : [];
      const query = text(item.query) || text(item.input) || text(patterns[0]);
      const results = resultsText(item.results);
      // T3 records a page that was opened as a web search whose pattern is the address.
      const fetched = isUrl(query) && !text(item.query);
      return {
        ...none,
        kind: fetched ? "fetch" : "web",
        words: fetched
          ? { done: t("tc.opened"), live: t("tc.opening"), wants: t("tc.wantsOpen"), stopped: t("tc.stoppedOpening") }
          : {
              done: t("tc.searchedWeb"),
              live: t("tc.searchingWeb"),
              wants: t("tc.wantsSearchWeb"),
              stopped: t("tc.stoppedSearching"),
            },
        target: fetched ? hostOf(query) : query || null,
        error: state === "failed" ? firstErrorLine(failureText(item)) : null,
        body:
          query || results
            ? {
                type: "fields",
                args: argPairs(fetched ? { url: query } : { query }),
                result: results || undefined,
                error: "",
              }
            : null,
      };
    }
    case "subagent":
      return {
        ...none,
        kind: "agent",
        words: {
          done: text(item.title) || t("log.helperStarted"),
          live: text(item.title) || t("log.helperStarted"),
          wants: t("log.helperWants"),
          stopped: t("log.helperStopped"),
        },
        target: null,
      };
    case "dynamic_tool":
    case "mcp_tool_call":
      return toolOf(item);
    default:
      return null;
  }
}

/** The label a row wears in a state. */
export function wordsFor(words: CallWords, state: StepState): string {
  switch (state) {
    case "running":
      return words.live;
    case "waiting":
      return words.wants;
    case "stopped":
      return words.stopped;
    default:
      return words.done;
  }
}

/** The element id of an approval's card in the transcript: the call waiting on it says "See below" and scrolls there. */
export const approvalAnchor = (approvalId: string) => `kin-approval-${approvalId}`;

/**
 * The calls that wait on an approval, by the id of the item behind each, with the id of the approval item (whose card is in the transcript): T3's approval carries the id of the call it is for
 * (`nativeItemRef`) on the drivers that record it; for the rest, a pending command approval is matched to the running
 * command in the same run that has the same text. A call with no approval is never "waiting".
 */
export function waitingCalls(items: readonly TurnItem[]): Map<string, string> {
  const out = new Map<string, string>();
  const pending = items.filter((item) => item.type === "approval_request" && item.status === "waiting");
  if (pending.length === 0) return out;
  const running = items.filter(
    (item) =>
      (stateOf(item) === "running" || stateOf(item) === "waiting") &&
      ["command_execution", "file_change", "dynamic_tool", "mcp_tool_call"].includes(item.type),
  );
  for (const approval of pending) {
    const native = nativeIdOf(approval);
    const prompt = raw(approval.prompt).trim();
    const match =
      (native && running.find((item) => nativeIdOf(item) === native)) ||
      (prompt &&
        running.find(
          (item) =>
            item.runId === approval.runId && item.type === "command_execution" && raw(item.input).trim() === prompt,
        ));
    if (match) out.set(match.id, approval.id);
  }
  return out;
}
