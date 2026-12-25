// The receipt of what a bot did in connected apps without asking (DESIGN.md, 2026-12-24, section 53): taken down as the calls go by
// in the gateway, on their way to Executor (executor-proxy.mts) and to the owner's MCP servers (t3-tools-proxy.mts `/up/`), whatever
// the bot's levels are. What each path sees is in docs/design/UNDO-RECEIPT.md.
//
// - A line is made only from a call the gateway let through and the answer it saw come back. One with no answer says so.
// - What only reads, what a person approved and what was turned down before it ran aren't in it.
// - A program is one line, and says it isn't checked. It is left out only when Executor itself lists what it called, and all of it
//   only reads.
// - Taking it down never stops a call: what fails here is logged, and the call goes on.
import type { ReceiptWhat } from "../shared/receipt.mts";
import { classifyTool, toolTitle, type ToolFacts } from "../shared/tool-access.mts";
import type { CallPlace } from "./call-approvals.mts";
import {
  askedOfExecutor,
  endOfProgram,
  endOfServerCall,
  endsOfCalls,
  masked,
  object,
  programTool,
  readsOnly,
  wayOf,
  whatOf,
  words,
  type CallEnd,
  type Json,
  type MailCard,
  type SeenCall,
} from "./receipt-calls.mts";
import type { Before } from "./receipt-ways.mts";
import type { ReceiptUndoer } from "./receipt-undo.mts";
import { RECEIPT_LIMITS, type ReceiptStore, type StoredLine } from "./receipt-store.mts";
import { withTimeout } from "./timeout.mts";
import { callKey } from "./tool-gate.mts";

/** The most of an answer that is read: past it, what it said isn't known. */
const MAX_ANSWER = 8 << 20;
/** How long a call waits for its line to be on the disk. */
const SAVE_MS = 250;

/** The numbers a message is turned down with before any of it runs: who asks, a session nobody knows, a shape, too many at once. */
const AT_THE_DOOR = new Set([400, 401, 403, 404, 405, 406, 415, 429]);

/** What the app a call names is, and what it says of the tool; `tool` null when that can't be told now. */
export type CallFacts = { appName: string; tool: ToolFacts | null };

/** A message on its way: told what comes back, in pieces, and when nothing more will. */
export type Watch = {
  /** Its status, before anything of the answer. */
  status: (status: number) => void;
  chunk: (text: string) => void;
  /** Nothing more comes; told as often as anybody likes. */
  over: () => void;
  /** It never left Kinbot. */
  cancel: () => void;
};

export type ReceiptDeps = {
  store: ReceiptStore;
  facts: (slug: string, app: string, tool: string) => Promise<CallFacts>;
  /** The conversations a call may come from (call-origin.mts); none when it can't be told, null when it may be a private chat. */
  origin: (slug: string, threadId?: string | null) => Promise<CallPlace[] | null>;
  /** Kinbot's own way back (receipt-undo.mts). */
  undo?: Pick<ReceiptUndoer, "before" | "saw" | "after" | "warm" | "limited">;
  mailCard?: (slug: string, call: SeenCall) => ReturnType<MailCard>;
  mask?: (text: string) => string;
  now?: () => number;
  log?: (line: string) => void;
};

/** The JSON-RPC messages of an answer, as they are complete: of an SSE stream, or of one JSON body. */
function answers(onMessage: (message: Json) => void) {
  let text = "";
  let from = 0;
  let over = false;
  const read = (part: string) => {
    if (!part.trim()) return true;
    try {
      const parsed: unknown = JSON.parse(part);
      for (const one of Array.isArray(parsed) ? parsed : [parsed]) if (object(one)) onMessage(one);
      return true;
    } catch {
      return false;
    }
  };
  const event = (part: string) =>
    read(
      part
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n"),
    );
  return {
    chunk(piece: string) {
      if (over) return;
      text += piece;
      if (text.length > MAX_ANSWER) {
        over = true;
        text = "";
        return;
      }
      const end = /\r?\n\r?\n/g;
      for (;;) {
        // An event's end may be split between two pieces.
        end.lastIndex = Math.max(0, from - 3);
        const found = end.exec(text);
        if (!found) break;
        event(text.slice(0, found.index));
        text = text.slice(found.index + found[0].length);
        from = 0;
      }
      from = text.length;
    },
    end() {
      if (!over && !read(text)) event(text);
      over = true;
      text = "";
    },
  };
}

type Draft = {
  line: StoredLine;
  call: SeenCall | null;
  end: (message: Json) => { end: CallEnd; tools?: string[] | null };
};

export function createReceipts({
  store,
  facts,
  origin,
  undo,
  mailCard,
  mask = (text) => text,
  now = Date.now,
  log = () => {},
}: ReceiptDeps) {
  const failed = (what: string) => (error: unknown) =>
    void log(`[receipts] ${what}: ${error instanceof Error ? error.message : String(error)}`);
  const what = async (slug: string, call: SeenCall, answer?: unknown): Promise<ReceiptWhat> =>
    masked(await whatOf(call, answer, mailCard && ((one) => mailCard(slug, one))), mask);

  const draft = (call: SeenCall): StoredLine => ({
    id: store.newId(),
    at: new Date(now()).toISOString(),
    app: { id: words(call.app, 200), name: words(call.app.replace(/^mcp:/, ""), 80) },
    tool: words(call.tool, 200),
    toolTitle: words(call.tool, 120),
    what: { kind: "tool" },
    outcome: "sent",
    way: wayOf(call, classifyTool({ name: call.tool })),
    from: null,
  });
  const program = (code: string): StoredLine => ({
    ...draft({ app: "", tool: "execute", input: null }),
    what: { kind: "program", code: mask(code.slice(0, RECEIPT_LIMITS.code)), cut: code.length > RECEIPT_LIMITS.code },
    way: "ask",
  });

  /** Whether a program did no more than read: Executor's own list of what it called says so, tool by tool. */
  async function onlyRead(slug: string, tools: readonly string[]): Promise<boolean> {
    for (const name of new Set(tools)) {
      const found = programTool(name);
      if (found === null) continue;
      if (!found) return false;
      const { tool } = await facts(slug, found.app, found.tool);
      if (!tool || !readsOnly(tool)) return false;
    }
    return true;
  }

  /** What is written once a call's answer came, or can't come any more. */
  async function settle(
    slug: string,
    { line, call }: Pick<Draft, "line" | "call">,
    end: CallEnd,
    tools: string[] | null | undefined,
    before: Before | null,
  ) {
    const change = (edit: (now: StoredLine) => StoredLine | null) => store.change(slug, line.id, edit);
    if (end.state === "not-run") return void (await change(() => null));
    if (end.state === "paused")
      return void (await change((found) => ({
        ...found,
        outcome: "paused",
        requestId: end.requestId,
        ...(end.midway ? { midway: true as const } : {}),
      })));
    const outcome = end.state;
    if (!call) {
      if (tools && (await onlyRead(slug, tools).catch(() => false))) return void (await change(() => null));
      return void (await change((found) => ({ ...found, outcome })));
    }
    // Written at once, and the words when they are known: whoever looks meanwhile isn't told it is still going on.
    await change((found) => ({ ...found, outcome }));
    if (end.state !== "done") return;
    // One that was paused was read when it was asked; only an event says more of itself in its answer.
    if (line.requestId !== undefined && !(object(end.value) && end.value.summary)) return;
    const said = await what(slug, call, end.value);
    await change((found) => ({ ...found, what: said }));
    // One that was paused lost the values it was asked with: there is nothing to go back by.
    if (line.requestId === undefined) await undo?.after(slug, line, call, end.value, before);
  }

  /** The app's name, what the app says of the tool, and where it was asked from: none of it is waited for by the call. */
  async function fill(slug: string, { line, call }: Pick<Draft, "line" | "call">, threadId: string | null) {
    const places = origin(slug, threadId).catch(() => null);
    const known = call?.app ? await facts(slug, call.app, call.tool).catch(() => null) : null;
    if (known?.tool && readsOnly(known.tool)) return false;
    const from = await places;
    const said = call ? await what(slug, call).catch(() => null) : null;
    await store.change(slug, line.id, (found) => ({
      ...found,
      from,
      ...(known ? { app: { ...found.app, name: words(known.appName, 80) || found.app.name } } : {}),
      ...(known?.tool && call
        ? {
            toolTitle: words(toolTitle(known.tool), 120) || found.toolTitle,
            way: wayOf(call, classifyTool(known.tool)),
          }
        : {}),
      ...(said && found.outcome === "sent" ? { what: said } : {}),
    }));
    return true;
  }

  /** The calls of one message, but for those a person approved. */
  async function drafts(slug: string, server: string | null, params: unknown, approved?: ReadonlySet<string>) {
    const out: Draft[] = [];
    if (server !== null) {
      const given = object(params) ? params : {};
      const call = { app: `mcp:${server}`, tool: String(given.name ?? ""), input: given.arguments ?? null };
      return approved?.has(callKey(call))
        ? out
        : [{ line: draft(call), call, end: (one: Json) => ({ end: endOfServerCall(one) }) }];
    }
    const asked = askedOfExecutor(params);
    if (asked.kind === "program") out.push({ line: program(asked.code), call: null, end: endOfProgram });
    if (asked.kind === "calls")
      for (const [index, call] of asked.calls.entries())
        if (!approved?.size || !approved.has(callKey(call)))
          out.push({
            line: draft(call),
            call,
            end: (one) => ({ end: endsOfCalls(one, asked.calls.length)[index]! }),
          });
    if (asked.kind === "calls" && asked.calls.length > 1)
      for (const one of out)
        one.line.part = { index: asked.calls.findIndex((call) => call === one.call), of: asked.calls.length };
    if (asked.kind === "resume") {
      const { lines } = await store.read(slug);
      for (const line of lines.filter((one) => asked.ids.includes(one.requestId ?? "") && one.outcome === "paused")) {
        const { index, of } = line.part ?? { index: 0, of: 1 };
        // Its arguments were never kept, so what is known of it is what its app answers.
        const call = line.what.kind === "program" ? null : { app: line.app.id, tool: line.tool, input: null };
        const end = !call
          ? endOfProgram
          : (one: Json) => ({
              // A no to the only call there was: it never ran, however that is worded.
              end:
                asked.accepts || of > 1 || line.midway ? endsOfCalls(one, of)[index]! : ({ state: "not-run" } as const),
            });
        out.push({ line, call, end });
      }
    }
    return out;
  }

  /**
   * A message about to leave for Executor (or for one of the owner's servers): its lines are written, and what comes back is read.
   * Null when nothing in it is to be taken down. `approved`: the calls in it a person said yes to (`callKey`).
   */
  async function begin(
    slug: string,
    body: string | Buffer,
    {
      server = null,
      approved,
      threadId = null,
    }: { server?: string | null; approved?: ReadonlySet<string>; threadId?: string | null } = {},
  ): Promise<Watch | null> {
    let parsed: unknown;
    try {
      // Some readers take a mark at the start for nothing, so it hides nothing here either.
      parsed = JSON.parse(String(body).replace(/^﻿/, ""));
    } catch {
      return null;
    }
    if (server === null) undo?.warm(slug, String(body));
    /** What waits for an answer, by its message's id. */
    const open = new Map<string, Draft[]>();
    /** Ids written on more than one message: an answer says nothing of which it is for. */
    const twice = new Set<string>();
    const ids = new Set<string>();
    const fresh: Draft[] = [];
    for (const message of [parsed].flat()) {
      if (!object(message) || typeof message.method !== "string") continue;
      const key = JSON.stringify(message.id ?? null);
      if (ids.has(key)) twice.add(key);
      ids.add(key);
      if (message.method !== "tools/call") continue;
      const found = await drafts(slug, server, message.params, approved);
      if (!found.length) continue;
      open.set(key, [...(open.get(key) ?? []), ...found]);
      fresh.push(...found);
    }
    if (!fresh.length) return null;
    const resumed = fresh.filter(({ line }) => line.requestId !== undefined);
    const made = fresh.filter(({ line }) => line.requestId === undefined);
    /** By its name it only reads: it is taken down only if the app says otherwise. */
    const reads = (one: Draft) => one.call !== null && readsOnly({ name: one.call.tool });
    const written = made.filter((one) => !reads(one));
    const adding = Promise.all([
      store.add(
        slug,
        written.map(({ line }) => line),
      ),
      ...resumed.map(({ line }) => store.change(slug, line.id, (found) => ({ ...found, outcome: "sent" }))),
    ]);
    // The bot's call waits for these two and nothing else; each has its limit.
    const [before] = await Promise.all([
      undo?.before(
        slug,
        written.flatMap(({ call }) => call ?? []),
      ),
      withTimeout(adding, SAVE_MS, "the disk is slow").catch(failed(`${slug}'s line isn't on the disk yet`)),
    ]);

    let cancelled = false;
    let status = 200;
    const turnedAway = () => cancelled || AT_THE_DOOR.has(status);
    /** Each line's last writing, so its words never come after its answer's. */
    const filled = new Map<Draft, Promise<boolean>>();
    for (const one of made)
      filled.set(
        one,
        (async () => {
          if (!reads(one)) {
            if (await fill(slug, one, threadId)) return true;
            await store.change(slug, one.line.id, () => null);
            return false;
          }
          const known = one.call!.app ? await facts(slug, one.call!.app, one.call!.tool).catch(() => null) : null;
          if (!known?.tool || readsOnly(known.tool)) return false;
          await store.add(slug, [one.line]);
          return fill(slug, one, threadId);
        })().catch((error) => {
          failed(`${slug}'s line`)(error);
          return true;
        }),
      );
    const finish = (one: Draft, end: CallEnd, tools?: string[] | null) => {
      // At once: the bot's next change may be read ahead as soon as it has this answer.
      const was =
        (end.state === "done" && one.call && undo?.saw(slug, one.call, end.value, before?.get(one.call) ?? null)) ||
        null;
      void (async () => {
        if ((await filled.get(one)) === false) return;
        await settle(slug, one, end, tools, was);
      })().catch(failed(`${slug}'s answer`));
    };

    const reader = answers((message) => {
      if (!("result" in message) && !("error" in message)) return;
      const key = JSON.stringify(message.id ?? null);
      if (twice.has(key)) return;
      for (const one of open.get(key) ?? []) {
        const { end, tools } =
          "error" in message && turnedAway() ? { end: { state: "not-run" } as const } : one.end(message);
        if (end.state === "error" && end.limited && one.call) undo?.limited(slug, one.call);
        finish(one, end, tools);
      }
      open.delete(key);
    });
    const watch: Watch = {
      status(code) {
        status = code;
      },
      chunk: (text) => reader.chunk(text),
      over() {
        reader.end();
        const end: CallEnd = turnedAway() ? { state: "not-run" } : { state: "unanswered" };
        for (const list of open.values())
          for (const one of list) {
            // One that was paused goes on waiting.
            if (end.state === "not-run" && one.line.requestId !== undefined)
              void store
                .change(slug, one.line.id, (found) => ({ ...found, outcome: "paused" }))
                .catch(failed(`${slug}'s line`));
            else finish(one, end);
          }
        open.clear();
      },
      cancel() {
        cancelled = true;
        watch.over();
      },
    };
    return watch;
  }

  return {
    /** `begin`, whatever happens here: a receipt that can't be written stops nothing. */
    begin: (...args: Parameters<typeof begin>): Promise<Watch | null> =>
      begin(...args).catch((error) => (failed(`${args[0]}'s call`)(error), null)),
    store,
  };
}
export type Receipts = ReturnType<typeof createReceipts>;
