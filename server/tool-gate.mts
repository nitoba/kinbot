// Where the levels of "Acesso fino" are enforced (shared/tool-access.mts): every message of a limited bot on its way to
// Executor (`executor-proxy.mts`, the bot's own and `executor_send_file`'s) and to one of the owner's MCP servers that T3 serves
// through the gateway (`t3-tools-proxy.mts` `/up/`). What can't be checked doesn't pass.
//
// Executor's own tools: `skills`, `search` and `describe` only read what there is. `call` names each app tool it calls, so each is
// checked. `execute` runs any program, in which nothing can be checked, so a limited bot doesn't get it, nor anything this list
// doesn't name. `resume` continues only a program a checked `call` of the same bot left waiting.
import { callHash, HOLD_MS, type CallApprovals, type CallPlace, type CallRequest } from "./call-approvals.mts";
import { CallRefused, checkCaps } from "./call-caps.mts";
import { createCallReader, type CallReader } from "./call-reader.mts";
import { changes, destination, plain, type ToolSubject } from "./call-subject.mts";
import type { ToolAccess } from "./tool-access.mts";
import { toolTitle, type ToolFacts, type ToolMark } from "../shared/tool-access.mts";

const MAX_TRACKED = 1_000;
const MAX_WATCHED = 2 << 20;

type Json = Record<string, unknown>;
const record = (value: unknown): value is Json => value !== null && typeof value === "object" && !Array.isArray(value);

/** Protocol messages that reach no app. */
const OPEN_METHODS = new Set([
  "initialize",
  "ping",
  "logging/setLevel",
  "tools/list",
  "resources/list",
  "resources/templates/list",
  "prompts/list",
]);
const DISCOVERY = new Set(["skills", "search", "describe"]);

const toolResult = (id: unknown, text: string) => ({
  jsonrpc: "2.0",
  id: id ?? null,
  result: { content: [{ type: "text", text }], isError: true },
});

const questionKey = (slug: string, id: unknown) => `${slug}\n${JSON.stringify(id)}`;

/** A JSON-RPC message's id, or null. */
const idOf = (message: unknown) => (record(message) ? (message.id ?? null) : null);

/** `tools.gmail.api.send`, `tools["gmail"].send` or `gmail.send` as its app and tool; null for anything else (Executor's `canonical`). */
export function parseToolPath(path: unknown): { app: string; tool: string } | null {
  if (typeof path !== "string" || path.length > 600) return null;
  const trimmed = path.trim();
  let segments: string[] = [];
  if (trimmed.startsWith("tools.") || trimmed.startsWith("tools[")) {
    const member = /^(?:\.([A-Za-z0-9_$][\w$-]*)|\[("(?:[^"\\]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*")\])/;
    for (let rest = trimmed.slice(5); rest !== "";) {
      const found = member.exec(rest);
      if (!found) return null;
      segments.push(found[1] ?? String(JSON.parse(found[2]!)));
      rest = rest.slice(found[0].length);
    }
    segments = segments.join(".").split(".");
  } else if (/^[A-Za-z0-9_$%-]+(\.[A-Za-z0-9_$%-]+)+$/.test(trimmed)) segments = trimmed.split(".");
  if (segments.length < 2 || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(segments[0]!)) return null;
  // Executor writes its reserved names and "%" escaped in a path (`toolPath`); the app's tool is by its own name.
  const reserved = ["__proto__", "prototype", "constructor"];
  const tool = segments
    .slice(1)
    .map((part) =>
      part === "%00"
        ? ""
        : part.startsWith("%") && reserved.includes(part.slice(1))
          ? part.slice(1)
          : part.replaceAll("%25", "%"),
    )
    .join(".");
  return tool ? { app: segments[0]!, tool } : null;
}

export type GateCall = { app: string; tool: string; input: unknown };
/** `yes`: the calls among them (`callKey`) a person said yes to; the others ran by themselves. */
export type GateVerdict = { ok: true; approved: boolean; yes?: ReadonlySet<string> } | { ok: false; text: string };

/** One exact call, however many times it is written. */
export const callKey = ({ app, tool, input }: GateCall) => `${app}\n${tool}\n${callHash(input ?? null)}`;

export type ToolGateDeps = {
  access: Pick<ToolAccess, "limited" | "check" | "server" | "sawServer">;
  approvals: Pick<CallApprovals, "ensure" | "related" | "held" | "take" | "wait" | "get" | "block">;
  botName: (slug: string) => Promise<string>;
  /** The conversations a call may come from (call-origin.mts), of `threadId` when that is known; none when it can't be told. */
  origin?: (slug: string, threadId?: string | null) => Promise<CallPlace[]>;
  /** Which Executor this bot's calls go to: part of what is approved. */
  executorKey?: (slug: string) => string | null;
  /** Takes what must not be shown out of a value. */
  mask?: (text: string) => string;
  /** Reads the calls a person is asked about, away from the gateway's own thread (call-reader.mts). */
  reader?: CallReader;
  /** A limited "Always" that covers this call. */
  allowedByRule?: (slug: string, app: string, tool: string, input: unknown) => Promise<boolean>;
  holdMs?: number;
  log?: (line: string) => void;
};
export type SubjectBase = {
  appId: string;
  appName: string;
  tool: string;
  toolTitle: string;
  marks: ToolMark[];
};

const WHY = {
  unreadable:
    "Kinbot can't read this bot's tool settings, so no app tool runs. Tell the person to open this bot's Apps and tools page.",
  "unknown-app": "That app isn't connected, or you have no access to it.",
  "unknown-tool": "That tool isn't one the app has. Use search for the exact path.",
  unlisted: "Kinbot couldn't list the app's tools to check this call. Try again in a moment.",
} as const;

/** The calls a `call` names, or null when it can't be read as Executor reads it. */
function callsIn(args: unknown): GateCall[] | null {
  if (!record(args) || Object.keys(args).some((key) => key !== "calls")) return null;
  const list = Array.isArray(args.calls) ? args.calls : [args.calls];
  if (!list.length || list.length > 20) return null;
  const out: GateCall[] = [];
  for (const one of list) {
    if (!record(one) || Object.keys(one).some((key) => key !== "path" && key !== "input")) return null;
    const path = parseToolPath(one.path);
    if (!path) return null;
    out.push({ ...path, input: one.input ?? null });
  }
  return out;
}

export function createToolGate({
  access,
  approvals,
  botName,
  origin = async () => [],
  executorKey = () => null,
  mask = (text) => text,
  reader = createCallReader({ mask }),
  allowedByRule = async () => false,
  holdMs = HOLD_MS,
  log = () => {},
}: ToolGateDeps) {
  /** A program Executor paused, by its request id: the checked calls that left it waiting. */
  type Asker = { slug: string; calls: { app: string; tool: string }[]; approved: boolean };
  const paused = new Map<string, Asker>();
  /**
   * What Executor asked the bot in the middle of a checked call (an elicitation), by the bot and the question's id. Ids start over
   * in each session, so two questions may share one: then the answer must be allowed for both.
   */
  const questions = new Map<string, Asker[]>();

  /**
   * The request this call is another version of, for "the value changed": one still waiting for the same destination, or one
   * approved and not used (the bot had a yes in hand and asks something else).
   */
  async function changedFrom(slug: string, group: string, about: ToolSubject, batch: ReadonlySet<string>) {
    const others = (await approvals.related(slug, group)).flatMap((one) =>
      one.subject.kind === "tool" && !batch.has(one.id) ? [{ ...one, subject: one.subject }] : [],
    );
    const to = destination(about);
    return (
      others.find((one) => to && destination(one.subject) === to) ??
      others.find((one) => one.state === "approved") ??
      null
    );
  }

  /**
   * Whether these calls may run now: all or none. A call that asks is held for the person's answer; an approval is used once, by
   * the exact call it was given for, and what the owner set is read again at that moment.
   */
  async function decide(
    slug: string,
    calls: readonly GateCall[],
    signal?: AbortSignal,
    threadId?: string | null,
  ): Promise<GateVerdict> {
    try {
      return await decideOn(slug, calls, signal, threadId);
    } catch (error) {
      // One a person can't be asked about: the bot is told why, and nothing ran.
      if (error instanceof CallRefused) return { ok: false, text: error.message };
      throw error;
    }
  }
  async function decideOn(
    slug: string,
    calls: readonly GateCall[],
    signal?: AbortSignal,
    threadId?: string | null,
  ): Promise<GateVerdict> {
    // Reading the call, and waiting for others of the bot's to be read, is part of the time it is held.
    const until = Date.now() + holdMs;
    let waiting: CallRequest[] = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      const asking = new Map<string, { call: GateCall; base: SubjectBase; input: string; times: number }>();
      for (const call of calls) {
        const found = await access.check(slug, call.app, call.tool);
        if (!found.ok) return { ok: false, text: WHY[found.why] };
        const base: SubjectBase = {
          appId: call.app,
          appName: plain(found.app.name).slice(0, 80),
          tool: plain(call.tool).slice(0, 200),
          toolTitle: plain(toolTitle(found.tool) || call.tool).slice(0, 120),
          marks: found.marks,
        };
        if (found.level === "no") {
          approvals.block({ bot: { slug, name: await botName(slug) }, ...base });
          log(`[tool-access] ${slug}: no access to ${call.app}.${call.tool}`);
          return {
            ok: false,
            text: `No access: the owner hasn't let you use "${base.toolTitle}" in ${base.appName}. Nothing ran. Say so in the conversation and don't try another way to do it.`,
          };
        }
        // Before anything reads it: a rule, its hash, its card.
        if (found.level === "ask") checkCaps(call.input);
        if (found.level === "ask" && !(await allowedByRule(slug, call.app, call.tool, call.input))) {
          const input = callHash(call.input);
          const same = `${call.app}\n${call.tool}\n${input}`;
          asking.set(same, { call, base, input, times: (asking.get(same)?.times ?? 0) + 1 });
        }
      }
      // The same call written twice is one request that says so, and its approval is for that many times: never for one of them.
      const asks = [...asking.values()].map(({ call, base, input, times }) => ({
        call,
        base,
        times,
        hash: callHash({
          on: executorKey(slug),
          app: call.app,
          tool: call.tool,
          input,
          ...(times > 1 ? { times } : {}),
        }),
      }));
      if (!asks.length) return { ok: true, approved: false };
      if (
        await approvals.take(
          slug,
          asks.map((one) => one.hash),
        )
      )
        return { ok: true, approved: true, yes: new Set(asks.map(({ call }) => callKey(call))) };
      if (attempt) break;
      waiting = [];
      const bot = { slug, name: await botName(slug) };
      const from = await origin(slug, threadId).catch(() => []);
      /** The requests of this very call: two of them are two things asked, never one changed. */
      const batch = new Set<string>();
      const read = await reader(
        slug,
        asks.map(({ call, base }) => ({ input: call.input, base })),
      );
      for (const [index, { call, hash, times }] of asks.entries()) {
        const group = `tool:${call.app}.${call.tool}`;
        const { subject, rule, prints } = read[index]!;
        if (times > 1) subject.times = times;
        const before = await changedFrom(slug, group, subject, batch);
        if (before && before.hash !== hash) {
          const { list, more } = changes(before, { subject, prints });
          // The hash says it is another call: with nothing to point at, that much is said.
          subject.changed = list.length
            ? list
            : [{ kind: "other", path: "…", before: null, after: null, unseen: true }];
          if (more) subject.changedMore = more;
          subject.before = before.state === "approved" ? "approved" : "asked";
        }
        const request = await approvals.ensure(
          { bot, hash, group, subject, from, prints, ...(rule ? { rule } : {}) },
          // A request nobody is waiting on any more, for the same destination with other values, is the old one.
          (old) =>
            !batch.has(old.id) &&
            old.state === "pending" &&
            !approvals.held(old.id) &&
            old.subject.kind === "tool" &&
            destination(subject) !== "" &&
            destination(old.subject) === destination(subject),
        );
        batch.add(request.id);
        waiting.push(request);
      }
      if (waiting.some((one) => one.state === "denied"))
        return { ok: false, text: "The person refused this call. Nothing ran. Don't try another way; tell them." };
      await approvals.wait(
        waiting.filter((one) => one.state === "pending").map((one) => one.id),
        Math.max(until - Date.now(), Math.min(holdMs, 5_000)),
        signal,
      );
    }
    const states = await Promise.all(waiting.map(async (one) => (await approvals.get(one.id))?.state));
    if (states.includes("denied"))
      return { ok: false, text: "The person refused this call. Nothing ran. Don't try another way; tell them." };
    if (states.includes("expired"))
      return { ok: false, text: "Nobody answered in time, so it counts as refused. Nothing ran." };
    return {
      ok: false,
      text: "Waiting for a person to approve this exact call in Kinbot. Nothing ran. Call it again with exactly the same arguments to go on; any changed value asks again.",
    };
  }

  /** Remembers the program a checked call left waiting, from the answer Executor gave it. */
  function watcher(slug: string, calls: readonly GateCall[], approved: boolean) {
    let text = "";
    const asker = { slug, calls: calls.map(({ app, tool }) => ({ app, tool })), approved };
    const bind = (message: unknown) => {
      if (!record(message)) return;
      if (typeof message.method === "string" && message.id !== undefined && message.id !== null) {
        const key = questionKey(slug, message.id);
        const askers = [...(questions.get(key) ?? []), asker].slice(-20);
        questions.delete(key);
        questions.set(key, askers);
        if (questions.size > MAX_TRACKED) questions.delete(questions.keys().next().value!);
        return;
      }
      if (!record(message.result)) return;
      const result = message.result;
      let body: unknown = result.structuredContent;
      if (!record(body) && Array.isArray(result.content))
        try {
          body = JSON.parse(String((result.content[0] as Json | undefined)?.text ?? ""));
        } catch {}
      if (!record(body) || (body.status !== "approval-required" && body.status !== "input-required")) return;
      if (typeof body.requestId !== "string" || body.requestId.length > 100) return;
      paused.delete(body.requestId);
      paused.set(body.requestId, asker);
      if (paused.size > MAX_TRACKED) paused.delete(paused.keys().next().value!);
    };
    const tryParse = (part: string) => {
      try {
        bind(JSON.parse(part));
      } catch {}
    };
    return (chunk: string, ended: boolean) => {
      if (text.length < MAX_WATCHED) text += chunk;
      const events = text.split(/\r?\n\r?\n/);
      const rest = ended ? "" : events.pop()!;
      for (const event of events) {
        const data = event
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).replace(/^ /, ""))
          .join("\n");
        tryParse(data || event);
      }
      text = rest;
    };
  }

  async function resume(slug: string, args: unknown): Promise<GateVerdict> {
    const gone = {
      ok: false as const,
      text: "Kinbot can't tell which call that request belongs to, so it doesn't continue it. Make the call again.",
    };
    if (!record(args) || typeof args.requestId !== "string") return gone;
    const response = record(args.response) ? args.response : null;
    if (!response) return gone;
    // Saying no runs nothing.
    if (response.action === "decline" || response.action === "cancel") return { ok: true, approved: false };
    if (response.action !== "accept" || Object.keys(args).some((key) => key !== "requestId" && key !== "response"))
      return gone;
    const entry = paused.get(args.requestId);
    if (!entry || entry.slug !== slug) return gone;
    return mayGoOn(slug, entry, response);
  }

  /** Whether what a checked call left waiting may go on with this yes: what the owner set is read again. */
  async function mayGoOn(slug: string, entry: Asker, response: Json): Promise<GateVerdict> {
    const filled = record(response.content) && Object.keys(response.content).length > 0;
    for (const call of entry.calls) {
      const found = await access.check(slug, call.app, call.tool);
      if (!found.ok) return { ok: false, text: WHY[found.why] };
      if (found.level === "no") return { ok: false, text: "No access to that tool any more. Nothing more ran." };
      if (found.level === "ask") {
        if (!entry.approved)
          return { ok: false, text: "That tool asks a person now. Make the call again so it can be approved." };
        // Answers typed into the program would be values nobody approved.
        if (filled)
          return {
            ok: false,
            text: "That call was approved with its arguments as they were; it can't take new values.",
          };
      }
    }
    return { ok: true, approved: entry.approved };
  }

  /** Whether the bot's yes to a question of Executor's may pass: only to one asked in the middle of a call it may still make. */
  async function answers(slug: string, message: Json): Promise<boolean> {
    if (!record(message.result) || message.result.action !== "accept") return true;
    const key = questionKey(slug, message.id);
    const askers = questions.get(key);
    if (!askers) return false;
    for (const asker of askers) if (!(await mayGoOn(slug, asker, message.result)).ok) return false;
    questions.delete(key);
    return true;
  }

  type Passed = { body: Buffer; watch?: (chunk: string, ended: boolean) => void; yes?: ReadonlySet<string> };
  type Refused = { status: number; reply: unknown };

  /**
   * A limited bot's POST to Executor: the body to send on (rewritten from what was read here, so a key written twice can't mean
   * one thing to each), or the answer in Executor's place.
   */
  async function executor(slug: string, body: Buffer, signal?: AbortSignal): Promise<Passed | Refused> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(body.toString("utf8"));
    } catch {
      return { status: 400, reply: { error: "Bad request body." } };
    }
    const batch = Array.isArray(parsed);
    const messages = batch ? (parsed as unknown[]) : [parsed];
    // One tool call a request: a batch would run some while others wait.
    if (batch && messages.some((one) => record(one) && one.method === "tools/call"))
      return { status: 403, reply: { error: "Send one tool call at a time." } };
    let watch: Passed["watch"];
    let yes: Passed["yes"];
    for (const message of messages) {
      if (!record(message)) return { status: 400, reply: { error: "Bad request body." } };
      const method = message.method;
      if (method === undefined) {
        // The client's answer to something Executor asked
        if (await answers(slug, message)) continue;
        return { status: 403, reply: { error: "This bot has no access to what that question was about any more." } };
      }
      if (typeof method === "string" && (OPEN_METHODS.has(method) || method.startsWith("notifications/"))) continue;
      if (method !== "tools/call")
        return {
          status: batch ? 403 : 200,
          reply: {
            jsonrpc: "2.0",
            id: message.id ?? null,
            error: { code: -32601, message: "Not available for a bot with limited access." },
          },
        };
      const params = record(message.params) ? message.params : {};
      const name = String(params.name ?? "");
      if (DISCOVERY.has(name)) continue;
      const refuse = (text: string): Refused => ({ status: 200, reply: toolResult(message.id, text) });
      if (name === "call") {
        const calls = callsIn(params.arguments);
        if (!calls)
          return refuse(
            'Send call as {"calls": {"path": "tools.<app>.<tool>", "input": {…}}}, with the exact path from search.',
          );
        const verdict = await decide(slug, calls, signal);
        if (!verdict.ok) return refuse(verdict.text);
        watch = watcher(slug, calls, verdict.approved);
        yes = verdict.yes;
        continue;
      }
      if (name === "resume") {
        const verdict = await resume(slug, params.arguments);
        if (!verdict.ok) return refuse(verdict.text);
        const args = params.arguments as { requestId: string };
        const entry = paused.get(args.requestId);
        if (entry)
          watch = watcher(
            slug,
            entry.calls.map((call) => ({ ...call, input: null })),
            entry.approved,
          );
        continue;
      }
      return refuse(
        `You have limited access to apps, so "${plain(name).slice(0, 80)}" is off: programs can't be checked. Call the app's tools one by one, or several independent ones, with call.`,
      );
    }
    return { body: Buffer.from(JSON.stringify(parsed)), ...(watch ? { watch } : {}), ...(yes ? { yes } : {}) };
  }

  /**
   * What a bot sends one of the owner's MCP servers through the gateway: the answer in the server's place, or null to send it on
   * (`{ yes }` when a person said yes to it).
   * A server that was there before and that nobody limited passes as it is. `list` asks the server what tools it has.
   */
  async function server(
    slug: string,
    name: string,
    sent: unknown,
    list: () => Promise<ToolFacts[]>,
    signal?: AbortSignal,
    threadId?: string | null,
  ): Promise<Refused | { yes: ReadonlySet<string>; reply?: undefined } | null> {
    let yes: ReadonlySet<string> | undefined;
    const found = await access.server(slug, name);
    if (found.state === "unchanged") return null;
    const batch = Array.isArray(sent);
    const messages = batch ? (sent as unknown[]) : [sent];
    const answer = (message: unknown, text: string): Refused =>
      batch ? { status: 403, reply: { error: text } } : { status: 200, reply: toolResult(idOf(message), text) };
    if (batch && messages.some((one) => record(one) && one.method === "tools/call"))
      return { status: 403, reply: { error: "Send one tool call at a time." } };
    for (const message of messages) {
      if (!record(message)) return { status: 400, reply: { error: "Bad request body." } };
      const method = message.method;
      if (method === undefined) continue;
      if (typeof method === "string" && (OPEN_METHODS.has(method) || method.startsWith("notifications/"))) continue;
      if (found.state === "unreadable") return answer(message, WHY.unreadable);
      // What reads without a tool's name is the server's as a whole: only where it may at least all be read.
      const reads = method === "resources/read" || method === "prompts/get" || method === "completion/complete";
      if (reads && (found.state === "default" || found.state.level === "read" || found.state.level === "write"))
        continue;
      if (method !== "tools/call")
        return {
          status: batch ? 403 : 200,
          reply: {
            jsonrpc: "2.0",
            id: idOf(message),
            error: { code: -32601, message: "Not available for a bot with limited access." },
          },
        };
      const params = record(message.params) ? message.params : {};
      if (typeof params.name !== "string" || !params.name) return answer(message, WHY["unknown-tool"]);
      if (!found.has(params.name)) await list().then((tools) => access.sawServer(slug, name, tools));
      const verdict = await decide(
        slug,
        [{ app: `mcp:${name}`, tool: params.name, input: params.arguments ?? null }],
        signal,
        threadId,
      );
      if (!verdict.ok) return answer(message, verdict.text);
      yes = verdict.yes;
    }
    return yes ? { yes } : null;
  }

  return { limited: (slug: string) => access.limited(slug), executor, server, decide };
}
export type ToolGate = ReturnType<typeof createToolGate>;
