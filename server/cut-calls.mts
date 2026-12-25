// What a call that was cut was doing, in what a person can be told (section 54): which app and action, also through Executor, who an
// e-mail was going to, and what of it a person can be asked about. Read from T3's record of it, which the bot wrote: names and
// addresses only, and nothing that doesn't look like one.
//
// `leftOpen` is the one place that says what was left open. The card (cut-answer.mts) and the message to the model
// (reserve-continue.mts) both read it, so the model is told of everything the card promises not to repeat.
import { A_GAP, A_HELPER } from "../shared/reserve.mts";
import { classifyTool } from "../shared/tool-access.mts";
import type { CutCall } from "../shared/cut-answer.mts";

/** A call, `raw` being what it was given, as T3 has it. */
export type OpenCall = { tool: string; raw: unknown; command?: true; helper?: true };
/** One of an answer's calls, in their order. `ended`: how, when it has a result; one without may have happened. */
export type TracedCall = OpenCall & { runId: string; ended?: "ok" | "failed" };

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

/** The app and the action a call names, and what it gave them. Null: several, or it can't be told. */
function target({ tool, raw }: OpenCall): { app?: string; action: string; args: unknown } | null {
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
    return { app: inner, action: rest, args: record(given) && "input" in given ? parsed(given.input) : given };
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
const PLACES = /^(?:to|cc|bcc)(?:_?(?:recipients?|emails?|addresses))?$|^recipients?(?:_?emails?)?$/iu;
/** Everybody an e-mail goes to, copies and hidden copies too. Null when a recipient isn't an address: it may be a list of people. */
function people(args: Record<string, unknown>): string[] | null {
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
      else if (!found.includes(address)) found.push(address);
    }
  };
  for (const [key, value] of Object.entries(args)) if (PLACES.test(key)) take(value);
  return odd || !found.length ? null : found;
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

/** The one e-mail (and who it goes to) or the one event that what was given shows for sure. Null for anything else, and in doubt. */
function oneThing({ app, action, args }: NonNullable<ReturnType<typeof target>>): { to?: string[] } | null {
  if (!app || !record(args)) return null;
  if (MAIL_APP.test(app) && MAIL_SENDS.test(action)) {
    const to = people(args);
    return to && only(args, MAIL_WORDS, new RegExp(`${PLACES.source}|^attachments$`, "iu")) ? { to } : null;
  }
  const event =
    EVENT_APP.test(app) &&
    EVENT_MAKES.test(action) &&
    [args.summary, args.title, args.subject].some((one) => typeof one === "string" && one.trim()) &&
    Object.keys(args).some((key) => /^start/iu.test(key)) &&
    !Array.isArray(args.start);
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

export type LeftOpen = {
  /** The only thing left, when a person can go and see about it. */
  ask?: TracedCall;
  /** `ask` is one the person had already asked for again, and the answer stopped once more before it was seen to be made. */
  again?: true;
  /** Else, all of it. */
  calls: TracedCall[];
  /** There may be more that isn't listed. */
  gap: boolean;
  /** Among `calls`, the one the person had asked for again. */
  owed?: TracedCall;
};
/** What makes one of them the same thing made again: its words may have changed, who it goes to or what it is called not. */
function thing(call: OpenCall): string {
  const at = target(call);
  const one = at && oneThing(at);
  if (!one) return "";
  const args = at.args as Record<string, unknown>;
  return JSON.stringify([at.app, at.action, one.to?.toSorted() ?? [args.summary ?? args.title ?? args.subject]]);
}

/** What an answer left open when it was cut. `redo`: the run whose call the person asked to be made again (reserve-store.mts). */
export function leftOpen({
  runId,
  trail,
  unsure,
  redo,
}: {
  runId: string;
  trail: readonly TracedCall[];
  unsure: readonly string[];
  redo?: string;
}): LeftOpen {
  const here = trail.filter((call) => call.runId === runId && !call.ended && shownCall(call));
  const gap = unsure.some((tool) => tool === A_GAP || tool === A_HELPER);
  const asked =
    redo && redo !== runId ? trail.find((one) => one.runId === redo && !one.ended && askable(one)) : undefined;
  // Made since, or made again and cut in the middle: that one says it.
  const owed =
    asked &&
    !trail.slice(trail.indexOf(asked) + 1).some((one) => one.ended !== "failed" && thing(one) === thing(asked));
  const calls = owed ? [...here, asked] : here;
  const [one] = calls;
  if (calls.length === 1 && !gap && askable(one!))
    return { ask: one!, ...(owed ? { again: true as const } : {}), calls: [], gap };
  return { calls, gap, ...(owed ? { owed: asked } : {}) };
}
