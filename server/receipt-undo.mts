// Undo, in the receipt (DESIGN.md, section 53): what Kinbot itself does in an app because a person pressed, with the values kept when
// the change was made (receipt-ways.mts). A press is a yes to that one way back, once, for a day from the change on this clock.
//
// - What is being undone is written down before anything is sent: Kinbot stopping in the middle leaves "not known", and nothing is done
//   again until somebody presses, which looks at the thing first.
// - One at a time per line: a second press, from another page or another person, gets what the first one did.
// - The reads before a change have a few seconds at most; the call goes on with or without them, and keeps what came.
import type { UndoRefusal } from "../shared/receipt.mts";
import { callHash } from "./call-approvals.mts";
import {
  appStatus,
  isLimited,
  masked,
  neverRan,
  object,
  programTool,
  refusedFor,
  saidNo,
  tooLarge,
  type CallEnd,
  type Json,
  type SeenCall,
} from "./receipt-calls.mts";
import type { ReceiptStore, StoredLine } from "./receipt-store.mts";
import {
  MAX_READS,
  alters,
  isBehind,
  leftBy,
  needsBefore,
  readsBefore,
  toolsBack,
  touches,
  undoIt,
  wasBehind,
  wayBack,
  whoseAccount,
  type AppCall,
  type Before,
  type Called,
  type Left,
  type Reads,
  type Run,
} from "./receipt-ways.mts";
import { executorSession, scrubber, type SendFileDeps } from "./executor-send-file.mts";
import { MAX_OWN } from "./executor-proxy.mts";
import { withTimeout } from "./timeout.mts";

export const UNDO_MS = 24 * 3_600_000;
/**
 * The most a call waits for what is there before it. A real Google Calendar took 0.5 to 0.7 s for one event or e-mail, 1.2 s for 10 and
 * 1.5 s for 30 (2026-12-25).
 */
export const beforeLimit = (things: number) => (things <= 3 ? 2_000 : 3_000);
/** The most it waits, besides, for a session that isn't open yet. */
const OPEN_MS = 1_000;
/** How long an app that said there were too many requests is left alone. */
const QUIET_MS = 10_000;
/** What Google just took may show only some seconds later: a second look waits this long. */
const LATER_MS = 2_000;
/** For this long what a change left is kept in mind, to tell a read that doesn't show it yet. */
const LEFT_MS = 60_000;
/** A session that let this many limits in a row run out, with nothing said, is taken for dead: a new one takes its place. */
const MAX_SILENT = 2;
/** Whose account it is doesn't change from one line to the next: for this long it isn't asked again. */
const MARK_MS = 60_000;
/** All that is said of a call to Executor that failed: its words, and the app's, may name whose account it is. */
const SILENT = "Executor didn't answer, or refused";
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
  /** Which Executor the bot uses, null for none: each organization may have its own, with accounts of the same names. */
  executor: (slug: string) => string | null;
  may: (slug: string, app: string, tool: string) => Promise<ToolSay>;
  now?: () => number;
  beforeMs?: (things: number) => number;
  quietMs?: number;
  laterMs?: number;
  /** Takes the secrets the gateway knows out of what is kept. */
  mask?: (text: string) => string;
  log?: (line: string) => void;
};
/** `busy`: messages on their way; `heard`: answers that came; `silent`: limits that ran out in a row with none. */
type Session = {
  generation: string;
  open: Promise<ReturnType<typeof executorSession>>;
  timer: ReturnType<typeof setTimeout>;
  busy: number;
  heard: number;
  silent: number;
  over: boolean;
};

/** One call's answer. Only the number the app itself answered says a thing isn't there: "not found" is also said of other things. */
function called(item: unknown): Called {
  if (object(item) && item.ok === true) return { ok: true, value: item.value };
  const error = object(item) && object(item.error) ? item.error : {};
  if (tooLarge(error)) return { ok: true, value: null };
  const why = refusedFor(error);
  if (neverRan(error)) return { ok: false, gone: false, refused: true, ...(why ? { why } : {}) };
  const status = appStatus(error);
  return { ok: false, gone: status === 404 || status === 410, refused: saidNo(error) };
}
/** No place was free, at the gateway or at Executor: nothing was sent, and the session is as good as before. */
const NO_PLACE: Called = { ok: false, gone: false, refused: true };
/** The app answered with what was there before a change that is known. */
const TOO_OLD: Called = { ok: false, gone: false, refused: false };
type Sent = AppCall & { app: string; account: string | null };
type How = { writes?: boolean; ahead?: AbortSignal | undefined };

/** Whether a press does something: not once it is undone, nor while it is being. */
const settled = ({ undo }: StoredLine) =>
  undo?.state === "done" || undo?.state === "gone" || (undo?.state === "partial" && !undo.again);

/** Executor waits for an answer: a yes, or something the tool asks midway. */
const isAsking = (answer: Json) =>
  (answer.status === "approval-required" || answer.status === "input-required") && typeof answer.requestId === "string";

export function createReceiptUndo({
  store,
  request,
  tools: toolsOf,
  generation,
  executor,
  may,
  now = Date.now,
  beforeMs = beforeLimit,
  quietMs = QUIET_MS,
  laterMs = LATER_MS,
  mask = (text) => text,
  log = () => {},
}: UndoDeps) {
  const sessions = new Map<string, Session>();
  const shut = ({ open }: Session) => void open.then((ended) => ended.close()).catch(() => {});
  /** It takes nothing more. Ending it would cut what others still wait for in it, so the last of them does that. */
  function drop(slug: string, one = sessions.get(slug)) {
    if (!one || one.over) return;
    if (sessions.get(slug) === one) sessions.delete(slug);
    one.over = true;
    clearTimeout(one.timer);
    if (!one.busy) shut(one);
  }
  function session(slug: string): Session {
    const kept = sessions.get(slug);
    if (kept?.generation === generation(slug)) {
      kept.timer.refresh();
      return kept;
    }
    drop(slug);
    const made = executorSession(request, slug, { client: "kinbot-undo", callMs: 45_000 });
    const one: Session = {
      generation: generation(slug),
      open: made.open().then(() => made),
      timer: setTimeout(() => drop(slug, one), SESSION_MS),
      busy: 0,
      heard: 0,
      silent: 0,
      over: false,
    };
    one.timer.unref?.();
    sessions.set(slug, one);
    one.open.catch(() => drop(slug, one));
    return one;
  }

  /** Makes the calls in one message, each to its app and account; `ahead`: reads before a call, given up when it says so. */
  async function send(slug: string, calls: readonly Sent[], { writes = false, ahead }: How = {}): Promise<Called[]> {
    const how = { write: writes };
    const scrub = scrubber("", "");
    const given = calls.map(({ app, account, tool, ...input }) => ({
      path: `tools[${JSON.stringify(app)}].${tool}`,
      input: { ...(account ? { accountId: account } : {}), input },
    }));
    // The app's own question before a change: the press answers it, once for each thing it changes. A read isn't worth asking for, and
    // no other question is answered: it is turned down, never left open, for it would hold its place in Executor. That goes on also
    // once nobody waits for what was read.
    let yeses = writes ? calls.length : 0;
    let turnedDown = false;
    let answer: Json;
    const kept = session(slug);
    kept.busy++;
    const heard = (said: Json) => {
      kept.heard++;
      kept.silent = 0;
      return said;
    };
    try {
      const used = await kept.open;
      const first = await used.tool("call", { calls: given }, scrub, {
        ...how,
        ...(ahead ? { signal: ahead, lane: "ahead" as const } : {}),
      });
      answer = heard(first);
      for (let left = calls.length * 2 + 4; isAsking(answer); left--) {
        if (!left) throw new Error("Executor doesn't stop asking.");
        const accept = answer.status === "approval-required" && yeses-- > 0;
        turnedDown ||= !accept;
        const response = accept ? { action: "accept", content: {} } : { action: "decline" };
        answer = heard(await used.tool("resume", { requestId: answer.requestId, response }, scrub, how));
      }
    } catch (error) {
      if ((error as { status?: number }).status === 429) return calls.map(() => NO_PLACE);
      // It may be the session that is no good: the next one starts anew. Not when it was only given up (`before` counts those).
      if (!ahead?.aborted) drop(slug, kept);
      // oxlint-disable-next-line eslint/preserve-caught-error -- its words may name whose account it is
      throw new Error(SILENT);
    } finally {
      if (!--kept.busy && kept.over) shut(kept);
    }
    if (answer.status === "capacity-exceeded") return calls.map(() => NO_PLACE);
    const execution = object(answer.execution) ? answer.execution : {};
    if (answer.status !== "completed" || execution.ok !== true || !Array.isArray(execution.value))
      throw new Error("Executor didn't say how that went.");
    const { value } = execution;
    return calls.map(({ app, account }, index) => {
      const item: unknown = value[index];
      if (object(item) && object(item.error) && isLimited(item.error)) hush(slug, app, account);
      const one = called(item);
      return one.ok === false && turnedDown && writes && !one.gone ? { ...one, why: one.why ?? "approval" } : one;
    });
  }
  /**
   * One app's tools as this bot's Executor has them, for one account. Reads wait for room among all there are of that account, and an
   * event that comes as it was before a change that is known, or that may have been made, is read once more.
   */
  const runner =
    (slug: string, app: string, account: string | null): Run =>
    async (calls, { writes = false } = {}) => {
      const key = keyOf(slug, app, account);
      const go = (some: readonly AppCall[]) =>
        send(
          slug,
          some.map((one) => ({ ...one, app, account })),
          { writes },
        );
      if (writes) {
        const keep = ({ tool, ...input }: AppCall, sure: { answer: unknown } | null) =>
          keepLeft(key, leftBy({ app, tool, input }, sure, null));
        const told = await go(calls).catch((error) => {
          for (const one of calls) keep(one, null); // it may have been made
          throw error;
        });
        for (const [index, one] of told.entries())
          if (one.ok === true) keep(calls[index]!, { answer: one.value });
          else if (!one.refused) keep(calls[index]!, null);
        return told;
      }
      const read = async (some: readonly AppCall[]) => {
        while (taken.has(key) && taken.get(key)! + some.length > MAX_READS)
          await new Promise<void>((resolve) => forRoom.push(resolve));
        hold(key, some.length);
        return go(some).finally(() => hold(key, -some.length));
      };
      const old = ({ tool }: AppCall, one: Called, maybe: boolean) =>
        one.ok &&
        tool.endsWith("calendarEventsGet") &&
        ((maybe && inDoubt(slug, app)) || isBehind(one.value, knownOf(key), maybe));
      const found = await read(calls);
      const late = calls.filter((one, index) => old(one, found[index]!, true));
      if (!late.length) return found;
      await later();
      const again = await read(late);
      return calls.map((one, index) => {
        const at = late.indexOf(one);
        if (at < 0) return found[index]!;
        return old(one, again[at]!, false) ? TOO_OLD : again[at]!;
      });
    };

  /** What the changes just made left, by app, account and thing: Google may still answer with what was there before them. */
  const lefts = new Map<string, { until: number; left: Left }>();
  const knownOf = (key: string) => (thing: string) => {
    const kept = lefts.get(`${key}\n${thing}`);
    return kept && kept.until > Date.now() ? kept.left : undefined;
  };
  function keepLeft(key: string, all: readonly [string, Left][]) {
    for (const [id, { until }] of lefts) if (until <= Date.now()) lefts.delete(id);
    for (const [thing, left] of all) {
      const had = knownOf(key)(thing);
      let both = left;
      if (had && "labels" in had && "labels" in left) both = { labels: { ...had.labels, ...left.labels } };
      if (had && "updated" in had && "updated" in left) {
        if (left.doubt) both = { ...had, doubt: true };
        else if (had.updated > left.updated) continue;
      }
      lefts.set(`${key}\n${thing}`, { until: Date.now() + LEFT_MS, left: both });
    }
  }
  /** Until when anything of an app may have been changed with nobody to say what; "" for every app of an Executor. */
  const doubts = new Map<string, number>();
  const doubtKey = (slug: string, app: string) => `${executorOf(slug)}\n${app}`;
  const doubt = (slug: string, app: string) => void doubts.set(doubtKey(slug, app), Date.now() + LEFT_MS);
  const inDoubt = (slug: string, app: string) =>
    [app, ""].some((one) => (doubts.get(doubtKey(slug, one)) ?? 0) > Date.now());
  /**
   * How a call ended, also one that has no line of its own. What was read before it, or null when that may be of before another change
   * too.
   */
  function saw(slug: string, call: SeenCall, end: CallEnd, was: Before | null): Before | null {
    const nothing =
      end.state === "not-run" || (end.state === "error" && end.refused) || (end.state === "paused" && !end.midway); // it hasn't started
    if (nothing) return null;
    // One that waited while Kinbot restarted: what it was about isn't known any more.
    if (!object(call.input)) {
      if (alters(call.tool)) doubt(slug, call.app);
      return null;
    }
    const key = keyOf(slug, call.app, accountOf(call));
    const sure = end.state === "done" ? { answer: end.value } : null;
    const good = sure && was && !inDoubt(slug, call.app) && !wasBehind(was, knownOf(key)) ? was : null;
    keepLeft(key, leftBy(call, sure, was));
    return good;
  }
  /**
   * A program ran: Executor says which tools it called, never on what, or doesn't say (null). Then it may have been any of the apps
   * connected there: only a bot with no limits runs one, and which app it calls may be made up as it goes.
   */
  function sawProgram(slug: string, tools: readonly string[] | null) {
    for (const name of tools ?? [""]) {
      const found = programTool(name);
      if (found === "") doubt(slug, "");
      else if (found && alters(found.tool)) doubt(slug, found.app);
    }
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

  /** A hash of whose account the app is connected to; null when it has no way to say, or why it can't be had now. */
  async function markOf(
    slug: string,
    app: string,
    account: string | null,
  ): Promise<{ mark: string | null } | { why: UndoRefusal }> {
    const names = await toolsOf(slug, app).catch(() => null);
    if (!names) return { why: "unreachable" };
    const name = names.find((one) => whoseAccount(one));
    if (!name) return { mark: null };
    const say = await may(slug, app, name);
    if (say === "no" || say === "ask") return { why: "account-level" };
    if (say !== "yes") return { why: say === "signed-out" ? "signed-out" : "unreachable" };
    const { call, of } = whoseAccount(name)!;
    const [found] = await runner(slug, app, account)([call]).catch(() => []);
    const who = found?.ok && object(found.value) ? of(found.value) : null;
    return typeof who === "string" && who ? { mark: callHash(who.toLowerCase()) } : { why: "unreachable" };
  }

  const keyOf = (slug: string, app: string, account: string | null) => `${executorOf(slug)}\n${app}\n${account ?? ""}`;
  function executorOf(slug: string): string {
    try {
      return executor(slug) ?? slug;
    } catch {
      return slug;
    }
  }
  /** What is being read of each app's account, over all bots: the app counts them together. */
  const taken = new Map<string, number>();
  /** Reads that wait for others to end. */
  let forRoom: (() => void)[] = [];
  const hold = (key: string, count: number) => {
    const next = (taken.get(key) ?? 0) + count;
    if (next > 0) taken.set(key, next);
    else taken.delete(key);
    if (count > 0) return;
    const waiting = forRoom;
    forRoom = [];
    for (const go of waiting) go();
  };
  const free = (plans: readonly Plan[]) => plans.forEach(({ key, calls }) => hold(key, -calls.length));
  /** Until when each app's account is left alone, because it said there were too many requests. */
  const quiet = new Map<string, number>();
  const hush = (slug: string, app: string, account: string | null) =>
    quiet.set(keyOf(slug, app, account), Date.now() + quietMs);
  const quietFor = (key: string) => Math.max(0, (quiet.get(key) ?? 0) - Date.now());

  /** Kinbot's few places for reading ahead, taken in turn by a bot's calls that go at once. */
  const places = new Map<string, { busy: number; waiting: (() => void)[] }>();
  async function inPlace<T>(slug: string, cut: AbortSignal, job: () => Promise<T>): Promise<T | null> {
    const lane = places.get(slug) ?? { busy: 0, waiting: [] };
    places.set(slug, lane);
    while (lane.busy >= MAX_OWN.ahead) await new Promise<void>((resolve) => lane.waiting.push(resolve));
    lane.busy++;
    try {
      return cut.aborted ? null : await job();
    } finally {
      lane.busy--;
      lane.waiting.shift()?.();
      if (!lane.busy && !lane.waiting.length) places.delete(slug);
    }
  }

  type Plan = Reads & { call: SeenCall; key: string };
  /** What is read for these calls: none for two of the same thing, no more than the app takes at once, and none while it wants quiet. */
  function planned(slug: string, calls: readonly SeenCall[]): Plan[] {
    // Two calls of one message on the same thing: what is there now is before only one of them.
    const times = new Map<string, number>();
    for (const one of calls) for (const id of new Set(touches(one))) times.set(id, (times.get(id) ?? 0) + 1);
    return calls.filter(needsBefore).flatMap((call) => {
      const key = keyOf(slug, call.app, accountOf(call));
      const reads = touches(call).some((id) => times.get(id)! > 1) ? null : readsBefore(call);
      if (!reads || quietFor(key) || (taken.get(key) ?? 0) + reads.calls.length > MAX_READS) return [];
      hold(key, reads.calls.length);
      return [{ ...reads, call, key }];
    });
  }

  /**
   * Whether each call of a message has what it needs read before it goes; within `beforeMs`, whatever happens, and with what came
   * until then. A session that isn't open yet has `OPEN_MS` more, and is mostly open by the time a bot changes something (`warm`).
   */
  async function before(slug: string, calls: readonly SeenCall[]): Promise<Map<SeenCall, Before>> {
    const found = new Map<SeenCall, Before>();
    const plans = planned(slug, calls);
    if (!plans.length) return found;
    const late = "what was there before wasn't read in time";
    const inTime = (work: Promise<unknown>, ms: number) =>
      withTimeout(work, ms, late).then(
        () => true,
        (error: Error) => (log(`[receipts] ${slug}: ${error.message}`), false),
      );
    const kept = session(slug);
    const opened = await inTime(
      kept.open.catch(() => {
        throw new Error(SILENT);
      }),
      OPEN_MS,
    );
    if (!opened) {
      free(plans);
      return found;
    }
    const cut = new AbortController();
    const { heard } = kept;
    let asked = false;
    async function readPart(part: readonly Plan[]) {
      try {
        const allowed = await Promise.all(part.map(({ call }) => allReads(slug, call.app, toolsBack(call)!.reads)));
        const mine = part.filter((_, index) => allowed[index]);
        if (!mine.length) return;
        const things = mine.flatMap(({ call, calls: its }) =>
          its.map((one) => ({ ...one, app: call.app, account: accountOf(call) })),
        );
        const answers = await inPlace(slug, cut.signal, () => {
          asked = true;
          return send(slug, things, { ahead: cut.signal });
        });
        // What comes once the call has gone may be from after it.
        if (!answers || cut.signal.aborted) return;
        let from = 0;
        for (const { call, calls: its, of } of mine)
          try {
            const read = of(answers.slice(from, (from += its.length)));
            if (read) found.set(call, read);
          } catch {
            // One that can't be read is no reason to give up the others.
          }
      } catch {
        // Nor is a message of them that failed.
      } finally {
        free(part);
      }
    }
    // In as many messages as there are places: a slow one keeps only its own from having an Undo.
    const parts = Array.from({ length: Math.min(MAX_OWN.ahead, plans.length) }, () => ({
      size: 0,
      plans: [] as Plan[],
    }));
    for (const plan of plans) {
      const least = parts.reduce((a, b) => (b.size < a.size ? b : a));
      least.plans.push(plan);
      least.size += plan.calls.length;
    }
    const things = plans.reduce((sum, { calls: its }) => sum + its.length, 0);
    const whole = await inTime(Promise.all(parts.map((part) => readPart(part.plans))), beforeMs(things));
    // Nothing goes on being read that nobody will use.
    cut.abort();
    if (!whole && asked && kept.heard === heard && ++kept.silent >= MAX_SILENT) drop(slug, kept);
    return new Map(found);
  }

  /** Looks for the way back of a change that was made, and writes it in its line. */
  const after = (slug: string, line: StoredLine, call: SeenCall, answer: unknown, was: Before | null) =>
    toolsBack(call) ? inLine(slug, () => lookBack(slug, line, call, answer, was)) : Promise.resolve();
  async function lookBack(slug: string, line: StoredLine, call: SeenCall, answer: unknown, was: Before | null) {
    const tools = toolsBack(call);
    if (!tools || !(await allReads(slug, call.app, tools.reads))) return;
    const says = await Promise.all(tools.writes.map((tool) => may(slug, call.app, tool)));
    if (says.some((one) => one !== "yes" && one !== "ask")) return;
    // Nobody waits for this: an app that wants fewer requests gets them later.
    await wait(quietFor(keyOf(slug, call.app, accountOf(call))));
    const known = await knownTools(slug, call.app, tools.writes[0]!);
    const found = await wayBack(call, answer, was, runner(slug, call.app, accountOf(call)), known, later);
    if (!found) return;
    // The words of an e-mail are only shown. What an event gets back is written as it was, or not at all.
    if (found.back.kind === "labels") found.back.mails = masked(found.back.mails, mask);
    else if (JSON.stringify(masked(found.back, mask)) !== JSON.stringify(found.back)) return;
    if (found.what) found.what = masked(found.what, mask);
    const whose = await keptMark(slug, call.app, accountOf(call));
    if ("mark" in whose && whose.mark) found.back.mark = whose.mark;
    await store.change(slug, line.id, (one) => ({
      ...one,
      way: "undo",
      back: found.back,
      ...(found.what ? { what: found.what } : {}),
    }));
  }
  /** `markOf`, asked once for many lines. One kept too long only keeps an undo from being tried. */
  const marks = new Map<string, { until: number; whose: { mark: string | null } }>();
  async function keptMark(slug: string, app: string, account: string | null) {
    const key = `${slug}\n${generation(slug)}\n${keyOf(slug, app, account)}`;
    const kept = marks.get(key);
    if (kept && kept.until > Date.now()) return kept.whose;
    marks.delete(key);
    const whose = await markOf(slug, app, account);
    if ("mark" in whose) marks.set(key, { until: Date.now() + MARK_MS, whose });
    return whose;
  }
  async function knownTools(slug: string, app: string, modify: string) {
    const batch = modify.replace(/MessagesModify$/, "MessagesBatchModify");
    const say = batch === modify ? "no" : await may(slug, app, batch);
    return (tool: string) => tool === batch && (say === "yes" || say === "ask");
  }

  const later = () => wait(laterMs);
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
    const whose = await markOf(slug, app.id, back.account);
    if ("why" in whose) return whose.why;
    // It said whose it was once, and has no way to now.
    if (!whose.mark) return "unreachable";
    return whose.mark === back.mark ? null : "other-account";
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
      const end = await undoIt(back, runner(slug, line.app.id, back.account), seen, later).catch((error: Error) => {
        log(`[receipts] undoing ${slug}'s ${line.tool}: ${error.message}`);
        return { state: "unknown" as const };
      });
      const ended = { ...(end.state === "moved" ? { ...end, now: masked(end.now, mask) } : end), ...stamp(by) };
      // It was done, whether or not the disk takes it: a restart then says it isn't known, and a press looks first.
      const over = (one: StoredLine): StoredLine => {
        if (end.state !== "refused" && end.state !== "approve") return { ...one, undo: ended };
        // It would end the same way every time: what is left is to ask the bot.
        const { back: _back, ...rest } = one;
        return { ...rest, way: "ask", undo: ended };
      };
      return store.change(slug, id, over).catch(() => over(line));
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
    saw,
    sawProgram,
    after,
    press,
    /**
     * Opens what a read before a change needs as soon as a bot's message names an app whose changes Kinbot may know the way back of,
     * also while it only looks for what the app has.
     */
    warm: (slug: string, message: string) => void (/(?:calendarEvents|gmailUsers)[A-Z]/.test(message) && session(slug)),
    /** An app told a bot there were too many requests. */
    limited: (slug: string, call: SeenCall) => hush(slug, call.app, accountOf(call)),
    close: () => [...sessions.keys()].forEach((slug) => drop(slug)),
  };
}
export type ReceiptUndoer = ReturnType<typeof createReceiptUndo>;

const wait = (ms: number) =>
  ms > 0
    ? new Promise<void>((resolve) => {
        setTimeout(resolve, ms).unref?.();
      })
    : Promise.resolve();
const accountOf = (call: SeenCall) =>
  object(call.input) && typeof call.input.accountId === "string" ? call.input.accountId : null;
