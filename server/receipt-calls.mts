// What a call to an app does, for the receipt (receipts.mts): read from the gateway's own copy of the call and of the app's answer,
// never from what the bot says. Nothing here runs or refuses anything. What isn't known is said to be unknown.
import { plainText } from "../shared/plain-text.mts";
import { classifyTool, type ToolClass, type ToolFacts } from "../shared/tool-access.mts";
import type { ReceiptWay, ReceiptWhat, ReceiptWhen } from "../shared/receipt.mts";
import { parseToolPath } from "./tool-path.mts";

export type Json = Record<string, unknown>;
export const object = (value: unknown): value is Json =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Characters drawn as nothing that Unicode doesn't call spaces or marks: Hangul's fillers and the empty Braille cell. */
const BLANK = /[\u115f\u1160\u3164\uffa0\u2800]/gu;
/** One line of a stranger's text. The page puts it in curly quotes, so it has none of its own: it can't close them and go on. */
export const words = (value: unknown, max: number): string => {
  if (typeof value !== "string") return "";
  const line = plainText(value.slice(0, max * 4))
    .replace(BLANK, " ")
    .replace(/[“”„‟]/gu, '"')
    .replace(/[\p{Cf}\p{Zl}\p{Zp}\s]+/gu, " ")
    .trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
};

/** A value with every secret in its words taken out. */
export function masked<T>(value: T, mask: (text: string) => string): T {
  if (typeof value === "string") return mask(value) as T;
  if (Array.isArray(value)) return value.map((one) => masked(one, mask)) as T;
  if (!object(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, masked(one, mask)])) as T;
}

// ---------- the call ----------

export type SeenCall = { app: string; tool: string; input: unknown };
/** What one `tools/call` message asks. `resume` goes on with something paused; `reads` changes nothing. */
export type Asked =
  | { kind: "calls"; calls: SeenCall[] }
  | { kind: "program"; code: string }
  | { kind: "resume"; ids: string[]; accepts: boolean }
  | { kind: "reads" };

/** Executor's own tools that only read what there is. */
const DISCOVERY = new Set(["skills", "search", "describe"]);

/**
 * What a message to Executor asks. Unlike the gate, nothing is turned down here, so nothing may be missed either: a path this can't
 * read, or a tool it doesn't know, is still a call.
 */
export function askedOfExecutor(params: unknown): Asked {
  const given = object(params) ? params : {};
  const name = typeof given.name === "string" ? given.name : "";
  const args = object(given.arguments) ? given.arguments : {};
  if (DISCOVERY.has(name)) return { kind: "reads" };
  if (name === "execute") return { kind: "program", code: typeof args.code === "string" ? args.code : "" };
  // Line 1 of Executor (1.6.12) calls it `executionId`, with the answer beside it. Each line reads only its own, so with both, both count.
  const ids = [args.requestId, args.executionId].filter((one) => typeof one === "string");
  if (name === "resume" && ids.length) {
    const said = object(args.response) ? args.response.action : args.action;
    return { kind: "resume", ids, accepts: said !== "decline" && said !== "cancel" };
  }
  if (name !== "call") return { kind: "calls", calls: [{ app: "", tool: name, input: args }] };
  const calls = (Array.isArray(args.calls) ? args.calls : [args.calls]).map((one): SeenCall => {
    const path = object(one) ? one.path : undefined;
    const found = parseToolPath(path);
    return { ...(found ?? { app: "", tool: words(path, 200) }), input: object(one) ? one.input : null };
  });
  return { kind: "calls", calls };
}

/** An API app's input: `{ path, query, body }`, by itself or beside the account it is for. */
export function inputOf(input: unknown): { account: string | null; path: Json; query: Json; body: Json } {
  const outer = object(input) ? input : {};
  const inner = object(outer.input) ? outer.input : outer;
  const part = (name: string) => (object(inner[name]) ? (inner[name] as Json) : {});
  return {
    account: typeof outer.accountId === "string" ? outer.accountId : null,
    path: part("path"),
    query: part("query"),
    body: part("body"),
  };
}

// ---------- the answer ----------

/**
 * `paused`: it waits for an answer; `midway` when its own tool asked for something, so it had started. `not-run`: refused before
 * anything happened.
 */
export type CallEnd =
  | { state: "done"; value: unknown }
  /** `limited`: the app wants fewer requests for a while. `refused`: it surely didn't do it. */
  | { state: "error"; limited?: true; refused?: true }
  | { state: "not-run" }
  | { state: "paused"; requestId: string; midway: boolean }
  | { state: "unanswered" };

/** Error codes of JSON-RPC that mean the message itself was turned down. A server may say "invalid params" of its own, midway. */
const TURNED_DOWN = new Set([-32700, -32600, -32601]);
const BAD_PARAMS = -32602;
const NEVER_RAN = new Set(["UnknownTool", "InvalidToolInput", "ToolCallLimitExceeded"]);
/**
 * Executor's own names for a call its tool never got, with the number each has (its `packages/sdk/src/contracts/tools.ts` and
 * `packages/mcp/src/contracts/execute.ts`, b96e676f). A number by itself says nothing: an app's own errors come with one too.
 */
const REFUSED_FIRST = new Map([
  ["InputInvalid", 422],
  ["ToolBlocked", 403],
  ["ToolApprovalRequired", 409],
  ["ToolKindMismatch", 409],
  ["AppAccountRequired", 409],
  ["ToolNotRunYet", 503],
]);
/** What it says of one a person said no to, with no more than the name. */
const SAID_NO = new Set(["ApprovalDenied", "ApprovalCancelled"]);

const responseOf = (error: Json) => (object(error.response) ? error.response : {});
/** Whether Executor surely never gave the call to its tool. */
export function neverRan(error: Json): boolean {
  if (NEVER_RAN.has(String(error.kind))) return true;
  if (error.kind !== "ToolFailure") return false;
  if (error.response === undefined) return SAID_NO.has(String(error.message));
  const { code, status } = responseOf(error);
  return REFUSED_FIRST.get(String(code)) === status;
}

/** Why a call was refused by Executor before its tool: what it was given (its schema), or a yes nobody gave. */
export const refusedFor = (error: Json): "input" | "approval" | null =>
  !neverRan(error)
    ? null
    : responseOf(error).code === "InputInvalid"
      ? "input"
      : SAID_NO.has(String(error.message))
        ? "approval"
        : null;
/** Executor's own sentence for an app's API that answered: the request it made, and right after it the number. */
const RESPONDED = /^The app's API call failed: (?:[A-Z]+ \S+|The API request) responded with HTTP (\d{3})(?!\d)/;
/**
 * The number an app's API answered with. Executor's own is always 502, and the app's is in its sentence, before the app's words, which
 * are a stranger's and are never looked in. Null when it isn't there, and for `AppProviderFailed`, the name Executor gives to 401, 403,
 * 429 and 5xx: it says of those that something may have been done.
 */
export function appStatus(error: Json): number | null {
  const { code, message } = responseOf(error);
  const found = code === "ToolCallFailed" ? RESPONDED.exec(String(message)) : null;
  return found ? Number(found[1]) : null;
}
/** Whether the app itself surely said no, and did nothing: not one that gave up (408) or broke. */
export function saidNo(error: Json): boolean {
  const status = appStatus(error) ?? 0;
  return status >= 400 && status < 500 && status !== 408;
}
/** Whether the app is limiting requests, in Executor's own words. The sentence also names whose account it is: it goes nowhere. */
export const isLimited = (error: Json) => {
  const { code, message } = responseOf(error);
  return code === "AppProviderFailed" && /\bis limiting requests\b/.test(String(message));
};
/** It ran, and what it answered didn't fit. */
export const tooLarge = (error: Json) => {
  const { code, status } = responseOf(error);
  return code === "ToolResultTooLarge" && status === 413;
};

function endOfOne(item: unknown): CallEnd {
  if (!object(item)) return { state: "unanswered" };
  if (item.ok === true) return { state: "done", value: item.value };
  const error = object(item.error) ? item.error : {};
  if (neverRan(error)) return { state: "not-run" };
  if (tooLarge(error)) return { state: "done", value: null };
  return {
    state: "error",
    ...(isLimited(error) ? { limited: true as const } : {}),
    ...(saidNo(error) ? { refused: true as const } : {}),
  };
}

/** What Executor's result holds, wherever its client is told to look for it. */
export function resultBody(result: Json): Json | null {
  if (object(result.structuredContent)) return result.structuredContent;
  const first = Array.isArray(result.content)
    ? result.content.find((part) => object(part) && part.type === "text")
    : null;
  try {
    const parsed: unknown = JSON.parse(String((first as Json | null)?.text ?? ""));
    return object(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * What a result says is waiting, by the name each line of Executor gives it. In line 1 (1.6.12) only a program waits, for whoever asks
 * or for its page: it had started.
 */
function pauseOf(body: Json): CallEnd | null {
  const { status } = body;
  const old = status === "waiting_for_interaction" || status === "user_approval_required";
  if (!old && status !== "approval-required" && status !== "input-required") return null;
  const requestId = old ? body.executionId : body.requestId;
  return typeof requestId === "string" ? { state: "paused", requestId, midway: status !== "approval-required" } : null;
}

/** How each of `count` calls ended, from the answer to their message. */
export function endsOfCalls(message: Json, count: number): CallEnd[] {
  const all = (end: CallEnd): CallEnd[] => Array.from({ length: count }, () => end);
  if (object(message.error))
    return all({
      state:
        TURNED_DOWN.has(Number(message.error.code)) || message.error.code === BAD_PARAMS ? "not-run" : "unanswered",
    });
  const result = object(message.result) ? message.result : {};
  if (result.isError === true) return all({ state: "error" });
  const body = resultBody(result);
  if (!body) return all({ state: "unanswered" });
  if (body.status === "capacity-exceeded") return all({ state: "not-run" });
  const pause = pauseOf(body);
  if (pause) return all(pause);
  const execution = object(body.execution) ? body.execution : null;
  if (body.status !== "completed" || !execution) return all({ state: "unanswered" });
  if (execution.ok !== true) {
    const kind = object(execution.error) ? String(execution.error.kind) : "";
    return all({ state: NEVER_RAN.has(kind) ? "not-run" : "error" });
  }
  const items = Array.isArray(execution.value) ? execution.value : [execution.value];
  return Array.from({ length: count }, (_, index) => endOfOne(items[index]));
}

/** How a call to one of the owner's MCP servers ended. */
export function endOfServerCall(message: Json): CallEnd {
  if (object(message.error)) {
    const code = Number(message.error.code);
    return { state: TURNED_DOWN.has(code) ? "not-run" : code === BAD_PARAMS ? "error" : "unanswered" };
  }
  if (!object(message.result)) return { state: "unanswered" };
  return message.result.isError === true ? { state: "error" } : { state: "done", value: null };
}

/**
 * How a program ended, and the app tools Executor says it called (its own list, which the program can't write in); null when it gave
 * none, as when no answer came.
 */
export function endOfProgram(message: Json): { end: CallEnd; tools: string[] | null } {
  const [end] = endsOfCalls(message, 1) as [CallEnd];
  const body = object(message.result) ? resultBody(message.result) : null;
  const execution = object(body?.execution) ? body.execution : null;
  const list = body?.status === "completed" && Array.isArray(execution?.toolCalls) ? execution.toolCalls : null;
  const tools = list?.map((one) => (object(one) && typeof one.name === "string" ? one.name : "")) ?? null;
  // Its value is the program's own: whatever it looks like, it says nothing of how the calls went.
  if (body?.status !== "completed") return { end, tools };
  // Line 1 of Executor (1.6.12) gives no `execution`: one that went wrong is `isError`, with a status of its own.
  const went = body.execution === undefined ? end.state !== "error" : execution?.ok === true;
  return { end: went ? { state: "done", value: null } : { state: "error" }, tools };
}

// ---------- what it was ----------

const CALENDAR = /(?:^|\.)calendarEvents([A-Z][A-Za-z]*)$/;
const GMAIL = /(?:^|\.)gmailUsers([A-Z][A-Za-z]*)$/;
const SHEETS = /(?:^|\.)sheetsSpreadsheets(?:Values)?[A-Z][A-Za-z]*$/;

/** The Google Calendar tool of events this is ("Insert", "Delete"…), or null. */
export const calendarTool = (tool: string) => CALENDAR.exec(tool)?.[1] ?? null;
/** The Gmail tool this is ("MessagesSend", "ThreadsTrash"…), or null. */
export const gmailTool = (tool: string) => GMAIL.exec(tool)?.[1] ?? null;

export const whenOf = (value: unknown): ReceiptWhen | null => {
  if (!object(value)) return null;
  if (typeof value.dateTime === "string") return { at: words(value.dateTime, 40), allDay: false };
  return typeof value.date === "string" ? { at: words(value.date, 10), allDay: true } : null;
};
export const eventOf = (value: Json) => ({ title: words(value.summary, 200), start: whenOf(value.start) });

const list = (value: unknown) => (Array.isArray(value) ? value.filter((one) => typeof one === "string") : []);

const only = (labels: readonly string[], label: string) => labels.length === 1 && labels[0] === label;

/** What a change of labels is called, when it is one of those a person knows. */
export function labelWords(
  add: readonly string[],
  remove: readonly string[],
): Extract<ReceiptWhat, { kind: "mail-marked" }>["did"] {
  if (!add.length && only(remove, "UNREAD")) return "read";
  if (!remove.length && only(add, "UNREAD")) return "unread";
  if (!add.length && only(remove, "INBOX")) return "archived";
  if (add.includes("TRASH")) return "trashed";
  if (remove.includes("TRASH")) return "restored";
  return "labels";
}

/** The recipients and the subject of a call that writes an e-mail, read away from the gateway's own thread; it may throw. */
export type MailCard = (call: SeenCall) => Promise<{ to: string[]; subject: string }>;

/** What a call did, by its tool, what it was given and what the app answered (undefined: nothing yet). */
export async function whatOf(call: SeenCall, answer?: unknown, card?: MailCard): Promise<ReceiptWhat> {
  const { path, body } = inputOf(call.input);
  const value = object(answer) ? answer : {};
  const event = calendarTool(call.tool);
  if (event) {
    const did =
      event === "Insert" || event === "QuickAdd" || event === "Import"
        ? "created"
        : event === "Delete"
          ? "deleted"
          : event === "Patch" || event === "Update" || event === "Move"
            ? "changed"
            : null;
    // The app's own copy of the event says more than what was sent.
    return did ? { kind: "event", did, ...eventOf(value.summary || value.start ? value : body) } : { kind: "tool" };
  }
  const mail = gmailTool(call.tool);
  if (mail) {
    if (mail === "MessagesSend" || mail === "DraftsSend") {
      // One Kinbot can't read is still an e-mail that went.
      const read = await card?.(call).catch(() => null);
      const to = read?.to ?? [];
      return {
        kind: "mail-sent",
        to: to.slice(0, 3).map((one) => words(one, 160)),
        more: Math.max(0, to.length - 3),
        subject: words(read?.subject, 200),
      };
    }
    if (mail === "DraftsCreate" || mail === "DraftsUpdate") {
      const read = await card?.(call).catch(() => null);
      return { kind: "mail-draft", subject: words(read?.subject, 200) };
    }
    const did = {
      MessagesTrash: "trashed" as const,
      ThreadsTrash: "trashed" as const,
      MessagesUntrash: "restored" as const,
      ThreadsUntrash: "restored" as const,
    }[mail];
    if (did) return { kind: "mail-marked", did, count: 1, from: [] };
    if (mail === "MessagesModify" || mail === "ThreadsModify" || mail === "MessagesBatchModify")
      return {
        kind: "mail-marked",
        did: labelWords(list(body.addLabelIds), list(body.removeLabelIds)),
        count: mail === "MessagesBatchModify" ? new Set(list(body.ids)).size : path.id === undefined ? 0 : 1,
        from: [],
      };
    return { kind: "tool" };
  }
  if (SHEETS.test(call.tool)) {
    const inner = object(value.updates) ? value.updates : value;
    const rows = Number(inner.updatedRows ?? value.totalUpdatedRows);
    return { kind: "sheet", rows: Number.isSafeInteger(rows) && rows >= 0 ? rows : null };
  }
  return { kind: "tool" };
}

/**
 * What can be done about a call, before Kinbot looks for a way back of its own. Sent, paid and posted can't be taken back; anything
 * else, the bot may be asked to try.
 */
export function wayOf(call: SeenCall, cls: ToolClass): Exclude<ReceiptWay, "undo"> {
  const mail = gmailTool(call.tool);
  if (mail === "MessagesDelete" || mail === "ThreadsDelete" || mail === "MessagesBatchDelete") return "none";
  // Calendar's tools count as sending, for the guests an event may have: the event itself can be changed back.
  if (calendarTool(call.tool)) return "ask";
  return cls.marks.includes("sends") || cls.marks.includes("pays") ? "none" : "ask";
}

/** Whether a tool only reads: by what the app says of it, or, with nothing said, by its name alone. */
export const readsOnly = (facts: ToolFacts) => classifyTool(facts).kind === "read";

/** The app tool a program's call names, or null for one of Executor's own that only read; "" when it can't be told. */
export function programTool(name: string): { app: string; tool: string } | null | "" {
  const plain = name.trim().replace(/^tools\./, "");
  if (plain === "search" || plain === "search.describe") return null;
  return parseToolPath(name) ?? "";
}
