// Undo, in the receipt (DESIGN.md, section 53): what Kinbot itself does in an app because a person pressed, with the values kept when
// the change was made (receipt-ways.mts). A press is a yes to that one way back, once, for a day from the change on this clock.
//
// - What is being undone is written down before anything is sent: Kinbot stopping in the middle leaves "not known", and nothing is done
//   again until somebody presses, which looks at the thing first.
// - One at a time per line: a second press, from another page or another person, gets what the first one did.
// - The reads before a change have a second in all; the call goes on with or without them.
import type { UndoRefusal } from "../shared/receipt.mts";
import { callHash } from "./call-approvals.mts";
import { masked, NEVER_RAN, object, type Json, type SeenCall } from "./receipt-calls.mts";
import type { ReceiptStore, StoredLine } from "./receipt-store.mts";
import {
  needsBefore,
  readBefore,
  toolsBack,
  touches,
  undoIt,
  wayBack,
  whoseAccount,
  type Before,
  type Called,
  type Run,
} from "./receipt-ways.mts";
import { executorSession, scrubber, type SendFileDeps } from "./executor-send-file.mts";
import { withTimeout } from "./timeout.mts";

export const UNDO_MS = 24 * 3_600_000;
/** The most a call waits for what is there before it. */
export const BEFORE_MS = 1_000;
/** A session with Executor is kept this long after its last use, so a read before a change doesn't have to open one. */
const SESSION_MS = 10 * 60_000;

/** Whether Kinbot may use a tool for this bot now. `ask`: only with a person's yes, which a press is. */
export type ToolSay = "yes" | "ask" | "no" | "signed-out" | "unknown";

export type UndoDeps = {
  store: ReceiptStore;
  /**
   * Executor, as the bot reaches it, with the levels left to `may` (executor-proxy.mts `request`, `asBot: false`), and in places of
   * Kinbot's own: the bot's are never taken by what Kinbot looks up.
   */
  request: SendFileDeps["request"];
  /** The tools an app has, by name. */
  tools: (slug: string, app: string) => Promise<readonly string[]>;
  /** Changes when what was opened before can't be used any more. */
  generation: (slug: string) => string;
  may: (slug: string, app: string, tool: string) => Promise<ToolSay>;
  now?: () => number;
  beforeMs?: number;
  /** Takes the secrets the gateway knows out of what is kept. */
  mask?: (text: string) => string;
  log?: (line: string) => void;
};
type Session = ReturnType<typeof executorSession>;

/** Google's own words for it, and its status: "Account not found" and the like say nothing of the thing. */
const GONE = /\b(404|410)\b|\bNot Found\b|[Ee]ntity was not found|[Rr]esource has been deleted/;
const SAID_NO = /\b(400|401|403|409|412|429)\b/;
/** One call's answer. Only what the app itself says isn't there counts as gone. */
function called(item: unknown): Called {
  if (object(item) && item.ok === true) return { ok: true, value: item.value };
  const error = object(item) && object(item.error) ? item.error : {};
  const status = object(error.response) ? Number(error.response.status) : NaN;
  const gone = Number.isFinite(status)
    ? status === 404 || status === 410
    : error.kind === "ToolFailure" && GONE.test(String(error.message));
  // A no the app surely gave: it didn't do it. An app that gave up or broke may have.
  const refused = Number.isFinite(status)
    ? status >= 400 && status < 500 && status !== 408
    : NEVER_RAN.has(String(error.kind)) || (error.kind === "ToolFailure" && SAID_NO.test(String(error.message)));
  return { ok: false, gone, refused: gone || refused };
}

/** Whether a press does something: not once it is undone, nor while it is being. */
const settled = ({ undo }: StoredLine) =>
  undo?.state === "done" || undo?.state === "gone" || (undo?.state === "partial" && !undo.again);

export function createReceiptUndo({
  store,
  request,
  tools: toolsOf,
  generation,
  may,
  now = Date.now,
  beforeMs = BEFORE_MS,
  mask = (text) => text,
  log = () => {},
}: UndoDeps) {
  const sessions = new Map<
    string,
    { generation: string; open: Promise<Session>; timer: ReturnType<typeof setTimeout> }
  >();
  function drop(slug: string) {
    const had = sessions.get(slug);
    if (!had) return;
    sessions.delete(slug);
    clearTimeout(had.timer);
    void had.open.then((ended) => ended.close()).catch(() => {});
  }
  function session(slug: string): Promise<Session> {
    const kept = sessions.get(slug);
    if (kept?.generation === generation(slug)) {
      kept.timer.refresh();
      return kept.open;
    }
    drop(slug);
    const made = executorSession(request, slug, { client: "kinbot-undo", callMs: 45_000 });
    const open = made.open().then(() => made);
    const timer = setTimeout(() => drop(slug), SESSION_MS);
    timer.unref?.();
    sessions.set(slug, { generation: generation(slug), open, timer });
    open.catch(() => sessions.get(slug)?.open === open && drop(slug));
    return open;
  }

  /** The app's tools as this bot's Executor has them, for one account; `ahead`: reads before a call, given up when it says so. */
  function runner(slug: string, app: string, account: string | null, ahead?: AbortSignal): Run {
    const how = ahead ? { signal: ahead, lane: "ahead" as const } : {};
    const scrub = scrubber("", "");
    return async (calls, { writes = false } = {}) => {
      const given = calls.map(({ tool, ...input }) => ({
        path: `tools[${JSON.stringify(app)}].${tool}`,
        input: { ...(account ? { accountId: account } : {}), input },
      }));
      let answer: Json;
      try {
        const used = await session(slug);
        answer = await used.tool("call", { calls: given }, scrub, { write: writes, ...how });
        // The app's own question before a change: the press answers it, once and for this call. A read isn't worth asking for.
        if (answer.status === "approval-required" && typeof answer.requestId === "string")
          answer = await used.tool(
            "resume",
            {
              requestId: answer.requestId,
              response: writes ? { action: "accept", content: {} } : { action: "decline" },
            },
            scrub,
            { write: writes, ...how },
          );
      } catch (error) {
        // It may be the session that is no good: the next one starts anew. Not when it was only given up.
        if (!ahead?.aborted) drop(slug);
        throw error;
      }
      const execution = object(answer.execution) ? answer.execution : {};
      if (answer.status !== "completed" || execution.ok !== true || !Array.isArray(execution.value))
        throw new Error("Executor didn't say how that went.");
      const { value } = execution;
      return calls.map((_, index) => called(value[index]));
    };
  }

  const allReads = async (slug: string, app: string, tools: readonly string[]) =>
    (await Promise.all(tools.map((tool) => may(slug, app, tool)))).every((one) => one === "yes");

  /** One thing after another for each bot, so what Kinbot looks up after its calls never piles up. */
  const queues = new Map<string, Promise<unknown>>();
  function inLine<T>(slug: string, job: () => Promise<T>): Promise<T> {
    const next = (queues.get(slug) ?? Promise.resolve()).then(job, job);
    const over = next.then(
      () => {},
      () => {},
    );
    queues.set(slug, over);
    void over.then(() => queues.get(slug) === over && queues.delete(slug));
    return next;
  }

  /** A hash of whose account the app is connected to; null when it has no way to say, undefined when it can't be had now. */
  async function markOf(slug: string, app: string, account: string | null): Promise<string | null | undefined> {
    const names = await toolsOf(slug, app).catch(() => null);
    if (!names) return undefined;
    const name = names.find((one) => whoseAccount(one));
    if (!name) return null;
    if ((await may(slug, app, name)) !== "yes") return undefined;
    const { call, of } = whoseAccount(name)!;
    const [found] = await runner(slug, app, account)([call]).catch(() => []);
    const who = found?.ok && object(found.value) ? of(found.value) : null;
    return typeof who === "string" && who ? callHash(who.toLowerCase()) : undefined;
  }

  /** Whether each call of a message has what it needs read before it goes; within `beforeMs`, whatever happens. */
  async function before(slug: string, calls: readonly SeenCall[]): Promise<Map<SeenCall, Before>> {
    const found = new Map<SeenCall, Before>();
    const wanted = calls.filter(needsBefore);
    if (!wanted.length) return found;
    // Two calls of one message on the same thing: what is there now is before only one of them.
    const times = new Map<string, number>();
    for (const one of calls) for (const id of new Set(touches(one))) times.set(id, (times.get(id) ?? 0) + 1);
    const cut = new AbortController();
    const reading = Promise.all(
      wanted.map(async (call) => {
        if (touches(call).some((id) => times.get(id)! > 1)) return;
        if (!(await allReads(slug, call.app, toolsBack(call)!.reads))) return;
        // One that can't be read is no reason to give up the others.
        const read = await readBefore(call, runner(slug, call.app, accountOf(call), cut.signal)).catch(() => null);
        // What comes once the call has gone may be from after it.
        if (read && !cut.signal.aborted) found.set(call, read);
      }),
    );
    await withTimeout(reading, beforeMs, "what was there before wasn't read in time").catch((error: Error) =>
      log(`[receipts] ${slug}: ${error.message}`),
    );
    // Nothing goes on being read that nobody will use.
    cut.abort();
    return found;
  }

  /** Looks for the way back of a change that was made, and writes it in its line. */
  const after = (slug: string, line: StoredLine, call: SeenCall, answer: unknown, was: Before | null) =>
    toolsBack(call) ? inLine(slug, () => lookBack(slug, line, call, answer, was)) : Promise.resolve();
  async function lookBack(slug: string, line: StoredLine, call: SeenCall, answer: unknown, was: Before | null) {
    const tools = toolsBack(call);
    if (!tools || !(await allReads(slug, call.app, tools.reads))) return;
    const says = await Promise.all(tools.writes.map((tool) => may(slug, call.app, tool)));
    if (says.some((one) => one !== "yes" && one !== "ask")) return;
    const known = await knownTools(slug, call.app, tools.writes[0]!);
    const found = await wayBack(call, answer, was, runner(slug, call.app, accountOf(call)), known);
    if (!found) return;
    // The words of an e-mail are only shown. What an event gets back is written as it was, or not at all.
    if (found.back.kind === "labels") found.back.mails = masked(found.back.mails, mask);
    else if (JSON.stringify(masked(found.back, mask)) !== JSON.stringify(found.back)) return;
    if (found.what) found.what = masked(found.what, mask);
    const mark = await markOf(slug, call.app, accountOf(call));
    if (mark) found.back.mark = mark;
    await store.change(slug, line.id, (one) => ({
      ...one,
      way: "undo",
      back: found.back,
      ...(found.what ? { what: found.what } : {}),
    }));
  }
  async function knownTools(slug: string, app: string, modify: string) {
    const batch = modify.replace(/MessagesModify$/, "MessagesBatchModify");
    const say = batch === modify ? "no" : await may(slug, app, batch);
    return (tool: string) => tool === batch && (say === "yes" || say === "ask");
  }

  const stamp = (by: { id: string | null; name: string }) => ({ at: new Date(now()).toISOString(), by });
  /** Lines being undone right now. */
  const going = new Map<string, Promise<StoredLine | null>>();

  /** Why a line can't be undone now, or null. */
  async function refusal(slug: string, line: StoredLine): Promise<UndoRefusal | null> {
    const { back } = line;
    if (!back || line.way !== "undo") return "cant";
    if (now() >= Date.parse(line.at) + UNDO_MS) return "late";
    const tools = toolsBack({ app: line.app.id, tool: back.tool, input: null });
    if (!tools) return "cant";
    const says = await Promise.all([...tools.reads, ...tools.writes].map((tool) => may(slug, line.app.id, tool)));
    if (says.includes("signed-out")) return "signed-out";
    if (says.includes("no")) return "app-level";
    return says.includes("unknown") ? "unreachable" : null;
  }

  /** Whether the app is connected to another account now, or it can't be told; what was kept with no mark can't be compared. */
  async function otherAccount(slug: string, { app, back }: StoredLine): Promise<UndoRefusal | null> {
    if (!back?.mark) return null;
    const mark = await markOf(slug, app.id, back.account);
    return !mark ? "unreachable" : mark === back.mark ? null : "other-account";
  }

  async function press(
    slug: string,
    id: string,
    by: { id: string | null; name: string },
    seen: string | null,
  ): Promise<{ line: StoredLine } | { refused: UndoRefusal }> {
    const running = going.get(id);
    if (running) {
      const line = await running;
      return line ? { line } : { refused: "gone" };
    }
    const work = (async (): Promise<StoredLine | { refused: UndoRefusal; line: StoredLine } | null> => {
      const { lines } = await store.read(slug);
      const line = lines.find((one) => one.id === id);
      if (!line) return null;
      if (settled(line)) return line;
      const back = line.back!;
      const refused = (await refusal(slug, line)) ?? (await otherAccount(slug, line));
      if (refused) return { refused, line };
      // On the disk before anything is sent. One that can't be written isn't done.
      await store
        .change(slug, id, (one) => ({ ...one, undo: { state: "doing", ...stamp(by) } }))
        .catch(async (error) => {
          await store
            .change(slug, id, ({ undo: _undo, ...one }) => (line.undo ? { ...one, undo: line.undo } : one))
            .catch(() => {});
          throw error;
        });
      const end = await undoIt(back, runner(slug, line.app.id, back.account), seen).catch((error: Error) => {
        log(`[receipts] undoing ${slug}'s ${line.tool}: ${error.message}`);
        return { state: "unknown" as const };
      });
      const ended = { ...(end.state === "moved" ? { ...end, now: masked(end.now, mask) } : end), ...stamp(by) };
      // It was done, whether or not the disk takes it: a restart then says it isn't known, and a press looks first.
      return store.change(slug, id, (one) => ({ ...one, undo: ended })).catch(() => ({ ...line, undo: ended }));
    })();
    const ended = work.then((one) => (one && "refused" in one ? one.line : one));
    going.set(id, ended);
    ended.catch(() => {});
    try {
      const done = await work;
      if (!done) return { refused: "gone" };
      return "refused" in done ? done : { line: done };
    } finally {
      going.delete(id);
    }
  }

  return {
    before,
    after,
    press,
    /** Opens what a read before a change needs, while the bot only looks. */
    warm: (slug: string) => void session(slug).catch(() => {}),
    /** Whether this is an app whose changes Kinbot may know the way back of. */
    knows: (call: SeenCall) => /(?:^|\.)(?:calendarEvents|gmailUsers)[A-Z]/.test(call.tool),
    close: () => [...sessions.keys()].forEach(drop),
  };
}
export type ReceiptUndoer = ReturnType<typeof createReceiptUndo>;

const accountOf = (call: SeenCall) =>
  object(call.input) && typeof call.input.accountId === "string" ? call.input.accountId : null;
