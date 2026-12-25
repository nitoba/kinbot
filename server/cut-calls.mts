// What a call that was cut was doing, in what a person can be told (section 54): which app and action, also through Executor, who an
// e-mail was going to, and whether it is one thing or may be many. Read from T3's record of it, which the bot wrote: names and
// addresses only, and nothing that doesn't look like one.
import { classifyTool } from "../shared/tool-access.mts";
import type { CutCall } from "../shared/cut-answer.mts";

/** A call without a known result. `raw`: what it was given, as T3 has it. */
export type OpenCall = { tool: string; raw: unknown; command?: true; helper?: true };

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
  /^(?:exec|execute|eval|run|code|script|program|batch|bulk|multi|many|workflow|pipeline|query|sql|shell|command|commands|terminal|bash)$/iu;
const words = (action: string) => action.split(/[^\p{L}\p{N}]+|(?<=[\p{Ll}\p{N}])(?=\p{Lu})/u).filter(Boolean);

/** The app and the action a call names, and what it gave them. Null: several, or it can't be told. */
function target({ tool, raw }: OpenCall): { app?: string; action: string; args: unknown } | null {
  const parts = tool
    .replace(/^mcp__/u, "")
    .split(/__|\.|:/u)
    .filter(Boolean);
  const [app, action] = parts.length > 1 ? [parts[0]!, parts.slice(1).join(".")] : [undefined, parts[0] ?? ""];
  const args = parsed(raw);
  // Executor's `call` has the app, the action and what it is given inside (tool-gate.mts).
  if (app && /^executor/iu.test(app) && action === "call") {
    const calls = record(args) ? parsed(args.calls) : null;
    const list = Array.isArray(calls) ? calls : [calls];
    const one: unknown = list.length === 1 ? list[0] : null;
    if (!record(one) || typeof one.path !== "string") return null;
    const [, inner, rest] = /^(?:tools\.)?([^.]+)\.(.+)$/u.exec(one.path) ?? [];
    if (!inner || !rest) return null;
    const given = parsed(one.input);
    return { app: inner, action: rest, args: record(given) && "input" in given ? parsed(given.input) : given };
  }
  return { ...(app ? { app } : {}), action, args };
}

const ADDRESS = /^[\w.+-]{1,64}@[\w.-]{3,120}$/u;
const SHOWN = 3;
/** Everybody an e-mail goes to, copies and hidden copies too. */
function people(args: unknown): string[] {
  if (!record(args)) return [];
  const found: string[] = [];
  const take = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(take);
    if (record(value)) return take(value.email ?? value.address ?? value.emailAddress);
    if (typeof value !== "string") return;
    for (const piece of value.split(/[,;]/u)) {
      const address = (/<([^<>]+)>\s*$/u.exec(piece)?.[1] ?? piece).trim();
      if (ADDRESS.test(address) && !found.includes(address)) found.push(address);
    }
  };
  const PLACES = /^(?:to|cc|bcc)(?:_?(?:recipients?|emails?|addresses))?$|^recipients?(?:_?emails?)?$/iu;
  for (const holder of [args, ...Object.values(args).filter(record)])
    for (const [key, value] of Object.entries(holder)) if (PLACES.test(key)) take(value);
  return found;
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
      ...(at?.app ? { app: name(at.app) } : {}),
      action: name(at?.action ?? call.tool),
      ...helper,
    };
  const { kind, marks } = classifyTool({ name: at.action });
  // The addresses a person may send as are a list like any other; the word makes the classifier doubt.
  if (kind === "read" || /^(?:get|list)_?send_?as(?:_|$)/iu.test(at.action)) return null;
  const mail =
    marks.includes("sends") && /mail|outlook/iu.test(`${at.app ?? ""} ${at.action}`) && !/draft/iu.test(at.action);
  const to = mail ? people(at.args) : [];
  return {
    kind: mail ? "mail" : "tool",
    ...(at.app ? { app: name(at.app) } : {}),
    action: name(at.action),
    ...(to.length ? { to: to.slice(0, SHOWN) } : {}),
    ...(to.length > SHOWN ? { more: to.length - SHOWN } : {}),
    ...helper,
  };
}
/** Whether a person can say of it that it went through, or that it didn't: one thing, of the bot's own, in an app. */
export const askable = (call: CutCall) => (call.kind === "mail" || call.kind === "tool") && !call.helper;
