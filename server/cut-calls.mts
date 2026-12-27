// What a call that was cut was doing, in what a person can be told (section 54): which app and action, also through Executor, who an
// e-mail was going to, and what of it a person can be asked about. Read from T3's record of it, which the bot wrote: names and
// addresses only, and nothing that doesn't look like one.
//
// `openRows` is the one table of it: each action, what is known of it, what the person said, and the one thing to do. The card
// (cut-answer.mts, through `leftOpen`) and the message to the model (reserve-continue.mts) both read it, so the model is told of
// everything the card promises not to repeat, and never two things of one action.
import { A_GAP, A_HELPER } from "../shared/reserve.mts";
import { classifyTool } from "../shared/tool-access.mts";
import type { CutCall, CutSaid } from "../shared/cut-answer.mts";
import type { Undone } from "./receipts.mts";

/** A call, `raw` being what it was given, as T3 has it. */
export type OpenCall = { tool: string; raw: unknown; command?: true; helper?: true };
/** One of an answer's calls, in their order. `ended`: how, when it has a result; one without may have happened. */
export type TracedCall = OpenCall & {
  runId: string;
  ended?: "ok" | "failed";
  /** Of an answer before this one, that somebody wrote on top of. */
  past?: true;
  /** What one that ended returned; null when T3 left it out for its size. */
  output?: unknown;
  /** It was made, and a person took it back since: the receipt says so, and it is told there and nowhere else. */
  undone?: true;
};

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const parsed = (value: unknown): unknown => {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
};
const line = (value: string, most: number) => {
  const text = value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, " ").trim();
  return text.length > most ? `${text.slice(0, most)}…` : text;
};
const name = (value: string) => value.replace(/[^\p{L}\p{N}_.:-]+/gu, "_").slice(0, 80);

/** Words of tools that do whatever they are given, or many things at once: part of it may have gone through. */
const MANY =
  /^(?:exec|execute|eval|run|code|script|program|batch|bulk|multi|many|parallel|resume|workflow|pipeline|query|sql|graphql|request|shell|command|commands|terminal|bash)$/iu;
const words = (action: string) => action.split(/[^\p{L}\p{N}]+|(?<=[\p{Ll}\p{N}])(?=\p{Lu})/u).filter(Boolean);

/** Executor's own tools, as each engine writes them: `mcp__executor__call`, `executor.call`, OpenCode's `executor_call`. */
const EXECUTOR = /^(?:mcp__)?(?:[\w-]*_)?executor[\w-]*?(?:__|[_.:])([a-z]+)$/iu;
/** An app at the start of a name with nothing but `_` between it and the action, as OpenCode writes them. */
const APP_FIRST = /^((?:google_?)?(?:gmail|calendar)|gcal|outlook)_(.+)$/iu;

/** Those of them that only look at what there is (tool-gate.mts). */
const EXECUTOR_READS = new Set(["search", "skills", "describe"]);
/** What may stand beside an app tool's `input`: whose account it is. */
const WHOSE = /^(?:account|connection)_?id$/iu;

/**
 * The app and the action a call names, and what it gave them. Null: several, or it can't be told. `odd`: something else was given
 * beside that, and nobody knows what it does.
 */
function target({ tool, raw }: OpenCall): { app?: string; action: string; args: unknown; odd?: boolean } | null {
  const args = parsed(raw);
  const own = EXECUTOR.exec(tool);
  if (own) {
    // Its `call` has the app, the action and what it is given inside (tool-gate.mts); the others run or resume a program.
    const calls = own[1] === "call" && record(args) ? parsed(args.calls) : null;
    const list = Array.isArray(calls) ? calls : [calls];
    const one: unknown = list.length === 1 ? list[0] : null;
    if (!record(one) || typeof one.path !== "string") return null;
    const path = one.path.replace(/\[\s*(["'`])([^"'`\]]+)\1\s*\]/gu, ".$2"); // tools["gmail"].send_email
    const [, inner, rest] = /^(?:tools\.)?([^.]+)\.(.+)$/u.exec(path) ?? [];
    if (!inner || !rest) return null;
    const given = parsed(one.input);
    const odd =
      Object.keys(args as object).length > 1 || Object.keys(one).some((key) => key !== "path" && key !== "input");
    if (!record(given) || !("input" in given)) return { app: inner, action: rest, args: given, odd };
    const beside = Object.entries(given).some(([key, value]) => key !== "input" && !(WHOSE.test(key) && plain(value)));
    return { app: inner, action: rest, args: parsed(given.input), odd: odd || beside };
  }
  const parts = tool
    .replace(/^mcp__/u, "")
    .split(/__|\.|:/u)
    .filter(Boolean);
  if (parts.length > 1) return { app: parts[0]!, action: parts.slice(1).join("."), args };
  const [, app, action] = APP_FIRST.exec(parts[0] ?? "") ?? [];
  return app && action ? { app, action, args } : { action: parts[0] ?? "", args };
}

const ADDRESS = /^[\w.+-]{1,64}@[\w.-]{3,120}$/u;
const SHOWN = 3;
const alike = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const PLACES = /^(?:to|cc|bcc)(?:_?(?:recipients?|emails?|addresses))?$|^recipients?(?:_?emails?)?$/iu;
/** Everybody an e-mail goes to, copies and hidden copies too. `odd`: a recipient isn't an address, and may be a list of people. */
function people(args: Record<string, unknown>, places = PLACES): { found: string[]; odd: boolean } {
  const found: string[] = [];
  let odd = false;
  const take = (value: unknown): void => {
    if (value === undefined || value === null || value === "") return;
    if (Array.isArray(value)) return value.forEach(take);
    if (record(value)) return take(value.email ?? value.address ?? value.emailAddress ?? "?");
    for (const piece of String(value).split(/[,;]/u)) {
      const address = (/<([^<>]+)>\s*$/u.exec(piece)?.[1] ?? piece).trim();
      if (!address) continue;
      if (!ADDRESS.test(address)) odd = true;
      else if (!found.some((one) => alike(one, address))) found.push(address);
    }
  };
  for (const [key, value] of Object.entries(args)) if (places.test(key)) take(value);
  return { found, odd };
}

const plain = (value: unknown) => value === null || ["string", "number", "boolean"].includes(typeof value);
/** Whether everything given has a name known to be a part of that one thing. */
const only = (args: Record<string, unknown>, known: RegExp, parts: RegExp) =>
  Object.entries(args).every(([key, value]) => parts.test(key) || (known.test(key) && plain(value)));
const MAIL_APP = /gmail|outlook/iu;
const MAIL_SENDS = /^send_?(?:e?mail|message)$/iu;
const MAIL_WORDS =
  /^(?:subject|body|text|html|message|from|(?:is|body)_?html|html_?body|(?:body|content|mime)_?type|thread_?id|in_?reply_?to|reply_?to|user_?id|account_?id)$/iu;
const EVENT_APP = /calendar|gcal|agenda|outlook/iu;
const EVENT_MAKES = /^(?:create|insert|add)_?(?:calendar_?)?event$/iu;
const EVENT_WORDS =
  /^(?:summary|title|subject|description|body|location|start|end|(?:start|end)_?(?:date_?)?time|time_?zone|calendar_?id|user_?id|account_?id|all_?day)$/iu;
const EVENT_PARTS = /^(?:start|end|attendees|guests)$/iu;
const MOMENT = /^\d{4}-\d\d-\d\d(?:[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?)?$/u;
/** One moment, written as calendars do: a text, or `{ dateTime, timeZone }`. */
const moment = (value: unknown): boolean =>
  record(value)
    ? Object.entries(value).every(([key, one]) =>
        key === "timeZone"
          ? typeof one === "string"
          : /^date(?:Time)?$/u.test(key) && typeof one === "string" && MOMENT.test(one),
      ) &&
      ("date" in value || "dateTime" in value)
    : typeof value === "string" && MOMENT.test(value.trim());
const titleOf = (args: Record<string, unknown>) =>
  [args.summary, args.title, args.subject].find((one): one is string => typeof one === "string" && !!one.trim());

/** The one e-mail (and who it goes to) or the one event that what was given shows for sure. Null for anything else, and in doubt. */
function oneThing({ app, action, args, odd }: NonNullable<ReturnType<typeof target>>): { to?: string[] } | null {
  if (!app || !record(args) || odd) return null;
  if (MAIL_APP.test(app) && MAIL_SENDS.test(action)) {
    const to = people(args);
    const sure = to.found.length > 0 && !to.odd;
    return sure && only(args, MAIL_WORDS, new RegExp(`${PLACES.source}|^attachments$`, "iu")) ? { to: to.found } : null;
  }
  const times = Object.entries(args).filter(([key]) => /^(?:start|end)/iu.test(key));
  const event =
    EVENT_APP.test(app) &&
    EVENT_MAKES.test(action) &&
    titleOf(args) &&
    times.some(([key]) => /^start/iu.test(key)) &&
    times.every(([, value]) => moment(value));
  return event && only(args, EVENT_WORDS, EVENT_PARTS) ? {} : null;
}

/** What a person is told of it; null for one that only reads, which can be made again. */
export function shownCall(call: OpenCall): CutCall | null {
  const helper = call.helper ? { helper: true as const } : {};
  if (call.command) {
    const given = parsed(call.raw);
    const text = typeof given === "string" ? given : record(given) ? String(given.command ?? given.cmd ?? "") : "";
    return { kind: "command", action: line(text, 160), ...helper };
  }
  if (EXECUTOR_READS.has(EXECUTOR.exec(call.tool)?.[1] ?? "")) return null;
  const at = target(call);
  if (!at || words(at.action).some((word) => MANY.test(word)))
    return {
      kind: "program",
      ...(at ? (at.app ? { app: name(at.app) } : {}) : { app: "executor" }),
      action: name(at?.action ?? EXECUTOR.exec(call.tool)?.[1] ?? call.tool),
      ...helper,
    };
  const { kind } = classifyTool({ name: at.action });
  // The addresses a person may send as are a list like any other; the word makes the classifier doubt.
  if (kind === "read" || /^(?:get|list)_?send_?as(?:_|$)/iu.test(at.action)) return null;
  const { to } = oneThing(at) ?? {};
  return {
    kind: to ? "mail" : "tool",
    ...(at.app ? { app: name(at.app) } : {}),
    action: name(at.action),
    ...(to ? { to: to.slice(0, SHOWN) } : {}),
    ...(to && to.length > SHOWN ? { more: to.length - SHOWN } : {}),
    ...helper,
  };
}

/**
 * Whether a person can say of it that it went through, or that it didn't, and have it made again: only when what it was given shows one
 * thing of a kind known here, of the bot's own. A name proves nothing: "send_emails", a program or a list may have done half.
 */
export function askable(call: OpenCall): boolean {
  const at = call.command || call.helper ? null : target(call);
  return !!at && !!oneThing(at);
}

const TO = /^(?:to|recipients?)/iu;
/**
 * Whether `later` is that same thing made again: the same event, or an e-mail to the same people, however their addresses are written
 * and whatever else was added (a copy, a field). Its words may have changed.
 */
function remade(later: OpenCall, asked: OpenCall): boolean {
  const [a, b] = [target(later), target(asked)];
  if (!a?.app || !b?.app || !alike(a.app, b.app) || !alike(a.action, b.action)) return false;
  if (!record(a.args) || !record(b.args)) return false;
  if (EVENT_MAKES.test(b.action)) return alike(titleOf(a.args)?.trim() ?? "", titleOf(b.args)?.trim() ?? "?");
  const who = people(b.args, TO).found;
  const all = people(a.args).found;
  return who.length > 0 && who.every((one) => all.some((other) => alike(one, other)));
}

/** Whether what a receipt says was undone may be what this call made: by an id it was given, or by the title of the event it made. */
function madeIt(call: TracedCall, { tool, ids, title }: Undone): boolean {
  const at = call.command ? null : target(call);
  if (!at || !alike([at.app, at.action].join("."), tool)) return false;
  const given = JSON.stringify(call.raw ?? "");
  if (ids.some((id) => given.includes(id))) return true;
  return !!title && record(at.args) && alike(titleOf(at.args)?.trim() ?? "", title.trim());
}
/**
 * The calls with those that were cut and that a person undid marked. An undone thing is first a finished call's: the one whose answer
 * has its id, or one whose answer isn't there to look in. What is left over can only be of a call that was cut.
 */
export function markUndone(trail: readonly TracedCall[], undone: readonly Undone[]): TracedCall[] {
  const marked = new Set<TracedCall>();
  const taken = new Set<TracedCall>();
  for (const one of undone) {
    const made = trail.filter((call) => madeIt(call, one));
    const named = (call: TracedCall) =>
      one.ids.some((id) => (JSON.stringify([call.output, call.raw]) ?? "").includes(id));
    const its =
      made.find((call) => call.ended === "ok" && named(call)) ??
      made.find((call) => call.ended === "ok" && (call.output === null || !one.ids.length) && !taken.has(call)) ??
      made.findLast((call) => !call.ended && !marked.has(call));
    if (its?.ended) taken.add(its);
    else if (its) marked.add(its);
  }
  return trail.map((call) => (marked.has(call) ? { ...call, undone: true } : call));
}

/** What the person said of the one call each run had left open (reserve-store.mts). */
export type Said = Readonly<Record<string, Exclude<CutSaid, null>>>;
export type OpenRow = {
  call: TracedCall;
  shown: CutCall;
  /** By nobody; or what the person found when they looked. */
  known: "unknown" | "went" | "not";
  /** `ask`: they had asked for it to be made again, and nothing shows that it was. `reads`: again only if it just reads. */
  order: "never" | "reads" | "once" | "ask";
};
const WEIGHT = { never: 0, reads: 0, ask: 1, once: 2 };

/**
 * Everything of these runs that was cut before its end, one row for each. `now`: what the person said just now, and of which run's call.
 * `promised`: they were shown a card that says nothing is repeated, commands included.
 */
export function openRows(
  { runId, trail, said = {} }: { runId: string; trail: readonly TracedCall[]; said?: Said },
  { now, promised = false }: { now?: { runId: string; said: Exclude<CutSaid, null> }; promised?: boolean } = {},
): OpenRow[] {
  // A person is asked only about the one thing a run left open: what they said is of no other.
  const left = new Map<string, number>();
  const open = (call: TracedCall) => !call.ended && !call.undone;
  for (const call of trail) if (open(call) && shownCall(call)) left.set(call.runId, (left.get(call.runId) ?? 0) + 1);
  const rows = trail.flatMap((call, at): OpenRow[] => {
    const shown = open(call) ? shownCall(call) : null;
    if (!shown) return [];
    const just = now?.runId === call.runId;
    const known =
      (left.get(call.runId) === 1 &&
        askable(call) &&
        (just ? now!.said : call.runId === runId ? undefined : said[call.runId])) ||
      "unknown";
    // Made since, or made again and cut in the middle: that one says it.
    const since = () =>
      trail.slice(at + 1).some((one) => one.runId !== call.runId && one.ended !== "failed" && remade(one, call));
    if (known === "not" && !just && since()) return [];
    const order = known === "not" ? (just ? "once" : "ask") : call.command && !promised ? "reads" : "never";
    return [{ call, shown, known, order }];
  });
  // One order for one thing: an older try of what is made now, or is asked about, says nothing beside it.
  return rows.filter(
    (row) =>
      !rows.some(
        (one) => WEIGHT[one.order] > WEIGHT[row.order] && (remade(one.call, row.call) || remade(row.call, one.call)),
      ),
  );
}
/** Whether a call that failed is the one that is made again now: it isn't told among those never to make. */
export const madeAgain = (rows: readonly OpenRow[], call: TracedCall) =>
  call.ended === "failed" && rows.some((row) => row.order === "once" && remade(call, row.call));

export type LeftOpen = {
  /** The only thing left, when a person can go and see about it. */
  ask?: TracedCall;
  /** `ask` is one the person had already asked for again, and the answer stopped once more before it was seen to be made. */
  again?: true;
  /** Else, all of it. */
  calls: TracedCall[];
  /** There may be more that isn't listed. */
  gap: boolean;
};
/** What a person is told of when an answer was cut: what it left open, and what they had asked for and is still to be seen. */
export function leftOpen(work: {
  runId: string;
  trail: readonly TracedCall[];
  unsure: readonly string[];
  said?: Said;
}): LeftOpen {
  const rows = openRows(work, { promised: true }).filter(
    ({ call, order }) => call.runId === work.runId || (order === "ask" && !call.past),
  );
  const gap = work.unsure.some((tool) => tool === A_GAP || tool === A_HELPER);
  const [one] = rows;
  if (rows.length === 1 && !gap && askable(one!.call))
    return { ask: one!.call, ...(one!.order === "ask" ? { again: true as const } : {}), calls: [], gap };
  return { calls: rows.map(({ call }) => call), gap };
}
