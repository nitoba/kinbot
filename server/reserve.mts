// The reserve model (#423): when an AI plan is running out, a bot goes on in another model, in the same conversation, and comes
// back by itself when the plan renews. Off until the server's owner turns it on. The rules are in shared/reserve.mts.
//
// What T3 does, read in its installed server bundle (nightly 0.1.17, 2026-12-17; nothing was run against it):
//  1. It keeps each account's windows in `server.getConfig` (`providers[].usageLimits`) and reads them again when any client
//     asks (`server.refreshProviders { instanceId, limitsOnly: true }`). No page has to be open, so the gateway asks.
//  2. `thread.model-selection.set` moves an idle conversation to another account (a busy one is refused, and so is one with
//     background work going). The next message carries what was said, the commands and the file changes, within the new
//     model's room; not the calls to apps, files that were attached, or what the old model was thinking.
//  3. A conversation stopped by a limit is `failed` in the shell, with `lastErrorClass: "usage_limit"` and, when the provider
//     says it, `usageLimitResetAt`.
//  4. T3's own `fallbackModelSelection` is only for a NEW conversation started with no model named, when the default's plan is
//     at 100%: it never moves one that exists, and Kinbot always names the model. T3 can also send "Continue where you left
//     off." when a limit resets (`autoResumeLimitedThreads`); for a conversation handled here that is switched off run by run
//     (`limitRecovery.autoResume: false`), so only one of the two ever sends.
//
// So a conversation is moved before its next message (`beforeAnswer`, which every message the gateway sends goes through and
// the app asks for before its own), a routine shortly before its time, and a stopped answer goes on under an id made from the
// run it continues, which T3 takes once. A move is on disk before T3 is asked for it, with the exact model it left.
import { randomUUID } from "node:crypto";
import { parseModelSelection, sameModel, type ModelSelection, type ModelVerdict } from "../shared/model.mts";
import {
  choiceFor,
  choiceProblem,
  continueId,
  NOTE_PREFIX,
  nearEnd,
  paidByUse,
  planUnread,
  readPlan,
  renewed,
  sameChoice,
  type BackWhy,
  type Covered,
  type PlanProvider,
  type PlanReading,
  type ReserveChoice,
  type ReserveEvent,
  type ReserveProblem,
  type ReserveSettings,
  type ReserveThread,
  type ReserveView,
  type ReserveWhy,
} from "../shared/reserve.mts";
import {
  continueText,
  MAX_CALLS,
  outputOf,
  hasCalls,
  helpersIn,
  helpersOf,
  noteText,
  routineOf,
  runsToTell,
  stoppedWork,
  timesOn,
  untoldRuns,
  withUndone,
  type HelperWork,
  type StoppedProjection,
  type CutNote,
  type StoppedWork,
} from "./reserve-continue.mts";
import type { Undone } from "./receipts.mts";
import type { StandIn } from "./model-guard.mts";
import type { Followed, ReserveMeter } from "./reserve-meter.mts";
import { causeHas } from "./t3rpc.mts";
import { isBotPaused } from "./bot-pause-gate.mts";
import { fromTheStart } from "./whole-thread.mts";
import { atLimit, roomFor } from "./reserve-spend.mts";
import { addEvent, waitsForBot, type Kept, type Move, type Pending, type ReserveStore } from "./reserve-store.mts";

const CONFIG_FRESH_MS = 5_000;
const LIMITS_EVERY_MS = 5 * 60_000;
const LIMITS_CLOSE_EVERY_MS = 60_000;
/** A routine is moved this long before its time: long enough for one look (every 30 s) to always fall inside. */
const ROUTINE_LEAD_MS = 75_000;
/** The usage ledger reads T3 every 15 minutes: an account's conversations of this last while are read apart from it. */
const LEDGER_LAG_MS = 20 * 60_000;
/** A reserve that can't take over is said again after this long, when nothing else happened in the conversation. */
const TOLD_FOR_MS = 24 * 3_600_000;
const MAX_HELPERS = 50;
const GO_ON_AGAIN_MS = 500;
const RUNNING = new Set(["preparing", "queued", "starting", "running", "waiting"]);

export type ReserveOwner = { slug: string; adopted?: boolean; mainThreadId?: string | null };
type Shell = {
  id: string;
  projectId?: string | null;
  modelSelection?: unknown;
  status?: string;
  activeRunId?: string | null;
  /** T3 has work going for it, also what a run left behind: a helper inside an answer is `idle` with this `running`. */
  activityRunStatus?: string | null;
  latestRunId?: string | null;
  lastErrorClass?: string | null;
  usageLimitResetAt?: string | null;
  latestRunCompletedAt?: string | null;
  updatedAt?: string | null;
  archivedAt?: string | null;
  tags?: readonly string[] | null;
  createdBy?: string | null;
  lineage?: { parentThreadId?: string | null; relationshipToParent?: string | null } | null;
};
type ShellEvent = {
  kind: string;
  snapshot?: { threads?: Shell[] } | null;
  thread?: Shell | null;
  threadId?: string;
};
export type ReserveTask = {
  id: string;
  title?: string;
  projectId?: string | null;
  threadId?: string | null;
  enabled?: boolean;
  modelSelection?: unknown;
  nextRunAt?: string | null;
  lastRunAt?: string | null;
};
/**
 * What an account paid by use cost this month. `next`: what one more step of every answer going now costs, at least; `step`: what the
 * last step there was cost, going or not.
 */
export type PaidUse = { usd: number; unpriced: boolean; next?: number; step?: number };

export type ReserveDeps = {
  store: ReserveStore;
  /** T3's `server.getConfig`: its providers. */
  providers: () => Promise<readonly PlanProvider[]>;
  /** Has T3 ask one account how much of its plan is used. */
  refreshLimits: (instanceId: string) => Promise<unknown>;
  ownerOf: (projectId: string) => Promise<ReserveOwner | null>;
  /** Whether a bot may run on a model: on, not hidden, and of its organization's accounts. */
  verdict: (slug: string, selection: ModelSelection) => Promise<ModelVerdict>;
  covered: () => Covered;
  /** Whether a conversation has anybody in it but the server's owner, or that can't be told. */
  withPeople?: (slug: string, threadId: string) => Promise<boolean>;
  /**
   * Whether a conversation still holds what the ones in it may not hear (a bot's memory from before it was put in two parts,
   * own-memory.mts): it starts over at its next message, so nothing goes on from what was said there.
   */
  startsOver?: (slug: string, threadId: string) => Promise<boolean>;
  dispatch: (command: object) => Promise<unknown>;
  /** T3's `getThreadProjection`: every run, and only a window of the newest items. */
  projection: (threadId: string) => Promise<StoppedProjection | null>;
  /** The whole conversation, or as much as T3 gives of it (`cut`). Slow for a long one: only for what was done in it. */
  whole: (threadId: string) => Promise<StoppedProjection | null>;
  /** T3's `orchestration.getTurnItem`: one item with its output, which a conversation's projection leaves out. */
  turnItem?: (threadId: string, itemId: string) => Promise<{ output?: unknown } | null>;
  /** What a person undid of what a bot did since then in these conversations; `known`: whether they name a thing. */
  undone?: (slug: string, threadIds: string[], since: number, known: (id: string) => boolean) => Promise<Undone[]>;
  /** The model T3 holds for a conversation, and nothing else of it. */
  modelNow?: (threadId: string) => Promise<ModelSelection | null>;
  /** Sends into a bot's conversation with its access level acknowledged first. */
  withAccess: <T>(slug: string, threadId: string, send: () => Promise<T>) => Promise<T>;
  /** Stores a model on a routine that opens a new conversation each run. */
  setTaskModel: (taskId: string, model: ModelSelection) => Promise<unknown>;
  /** The routine's pin (#71). `hold` makes an adopted one the owner's for the move (true: it was adopted). */
  pins: {
    get: (taskId: string) => Promise<ModelSelection | null>;
    hold: (taskId: string, model: ModelSelection) => Promise<boolean>;
    /** Whether a pin isn't the owner's own choice (or there is none), so `hold` would change it. */
    adopted: (taskId: string) => Promise<boolean>;
    /** Undoes `hold`, unless the pin has another model by now. */
    release: (taskId: string, model: ModelSelection) => Promise<unknown>;
  };
  /** What an account paid by use cost this month, with what is running now. */
  paidUse: (instanceId: string, model: string, price?: ReserveChoice["price"]) => Promise<PaidUse>;
  /** Adds up what the answers going now use (reserve-meter.mts). */
  meter?: Pick<ReserveMeter, "follow" | "blind">;
  /** An amount in dollars. */
  usd: (choice: ReserveChoice) => Promise<number>;
  /** Whether a bot is paused: what a person already said goes on waits till it is back, and isn't tried meanwhile. */
  paused?: (slug: string) => Promise<boolean>;
  /** Whether a room's member lives in this conversation: the room's turn goes on by itself (`goOn`). */
  inRoom: (threadId: string) => Promise<boolean>;
  /** Whether a routine is a person's, not the server owner's: what its run may do goes by its message, so no other goes on for it. */
  personsRoutine?: (taskId: string) => boolean;
  /** A person's private chat: it uses the reserve like any conversation, and nobody is shown it or acts on it here. */
  hidden?: (threadId: string) => Promise<boolean>;
  /** Words nothing in is acted on, for a model of this kind (prompt-words.mts). */
  quiet?: (text: string, how: { codex: boolean }) => string;
  changed?: () => void;
  now?: () => number;
  log?: (line: string) => void;
};

const seenKey = (selection: ModelSelection) => `${selection.instanceId}/${selection.model}`;
/** The reserve a conversation of `bot` on `from` has now; null when it is off, never switches, or nobody chose one. */
function ruleFor(settings: ReserveSettings, bot: string, from: ModelSelection): ReserveChoice | null {
  const choice = settings.on ? choiceFor(settings, bot, from.instanceId) : null;
  return choice === "never" ? null : choice;
}

type Usable = { ok: true } | { ok: false; problem: ReserveProblem | "out" };
const firstRun = (seen: StoppedProjection | null) => seen?.runs?.find((run) => run.ordinal === 1);
/** The message isn't sent now: it would be answered past the accepted money, or by a model that wasn't told what was already done. */
const hold = (why: string) => Object.assign(new Error(why), { status: 409, code: "reserve-hold" });
/** A cost that can't be read this many looks in a row stops the answer, as one past the limit. */
const UNREAD_LOOKS = 2;
/** An answer goes on by itself this many times; stopped again, a person says. */
const TIMES_ALONE = 2;
/** The runs of a conversation whose answer about a cut call is remembered. */
const SAID_KEPT = 20;
/** After this many sends T3 didn't take, over at least this long (T3 may only be restarting), a kept message waits for a person instead of being on its way for ever. */
const FAILED_SENDS = 6;
const STUCK_MS = 10 * 60_000;
/** A kept message nobody dealt with: a day after its plan could answer again, or this long in all. */
const EXPIRES_BACK_MS = 24 * 3_600_000;
const EXPIRES_MS = 8 * 24 * 3_600_000;
const REFUSED = ["OrchestratorCommandPreviouslyRejectedError", "OrchestratorCommandIdConflictError"];

export function createReserve(deps: ReserveDeps) {
  const { store } = deps;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? (() => {});
  const changed = () => deps.changed?.();
  const threads = new Map<string, Shell>();
  let tasks: readonly ReserveTask[] = [];
  let tasksSeen = false;
  /** Conversations a message of this file is being sent to: its own send isn't looked at again. */
  const sending = new Set<string>();
  const refreshed = new Map<string, number>();
  /** Conversations looked at once for the moved routine that may have opened them (`bornMoved`), by their run. */
  const lookedAt = new Map<string, string>();
  let config: { at: number; value: readonly PlanProvider[] } | null = null;

  const background = new Set<Promise<unknown>>();
  function inBackground<T>(work: Promise<T>) {
    background.add(work);
    return work.finally(() => background.delete(work));
  }

  const queues = new Map<string, Promise<unknown>>();
  /** One change at a time per conversation (or routine). */
  function serial<T>(id: string, work: () => Promise<T>): Promise<T> {
    const next = (queues.get(id) ?? Promise.resolve()).then(work, work);
    const settled = next.catch(() => {});
    queues.set(id, settled);
    void settled.then(() => queues.get(id) === settled && queues.delete(id));
    return next;
  }

  async function providers(): Promise<readonly PlanProvider[]> {
    if (config && now() - config.at < CONFIG_FRESH_MS) return config.value;
    try {
      const value = await deps.providers();
      // T3 restarting answers an empty list for a moment: that isn't every account gone.
      if (!value.length) throw new Error("T3 names no account");
      config = { at: now(), value };
    } catch (error) {
      log(`reserve: couldn't read the plans: ${(error as Error).message}`);
    }
    return config?.value ?? [];
  }

  async function reading(selection: ModelSelection): Promise<PlanReading> {
    const [{ at }, state, all] = [await store.settings(), await store.state(), await providers()];
    const provider = all.find((entry) => entry.instanceId === selection.instanceId);
    return readPlan(provider, selection.model, at, now(), state.seen[seenKey(selection)]);
  }

  /** Whether people would be answered on an account the isolation doesn't cover. With no isolation at all, no bot answers them. */
  const openToPeople = async (bot: string, threadId: string, instanceId: string) =>
    deps.covered()?.includes(instanceId) === false &&
    (await (deps.withPeople?.(bot, threadId) ?? Promise.resolve(false)).catch(() => true));

  async function usable(bot: string, from: ModelSelection, choice: ReserveChoice, threadId?: string): Promise<Usable> {
    if (sameModel(from, choice.model)) return { ok: false, problem: "same-model" };
    const all = await providers();
    if (!all.length) throw new Error("no account can be read now"); // asked again, never taken for one that is gone
    const find = (id: string) => all.find((entry) => entry.instanceId === id);
    const problem = choiceProblem(find(from.instanceId), choice, all, deps.covered());
    if (problem) return { ok: false, problem };
    if (planUnread(find(choice.model.instanceId)!)) throw new Error("the reserve's plan wasn't read yet");
    if (threadId && (await openToPeople(bot, threadId, choice.model.instanceId)))
      return { ok: false, problem: "isolation" };
    if (!(await deps.verdict(bot, choice.model)).ok) return { ok: false, problem: "not-allowed" };
    const plan = await reading(choice.model);
    if (paidByUse(find(choice.model.instanceId)!)) {
      if (plan.out) return { ok: false, problem: "out" }; // the account itself refused a moment ago
      if (!choice.limit) return { ok: false, problem: "needs-limit" };
      const read = await Promise.all([
        deps.paidUse(choice.model.instanceId, choice.model.model, choice.price),
        deps.usd(choice),
      ]).catch((error) => (swallow("what a reserve cost")(error), null));
      if (!read) return { ok: false, problem: "no-cost" };
      const [used, limit] = read;
      if (used.unpriced) return { ok: false, problem: "no-price" };
      return roomFor(used, limit, find(choice.model.instanceId)!.driver) ? { ok: true } : { ok: false, problem: "out" };
    }
    // Another model of the same account shares what is left: worth it only when a window of its own is what ran out.
    const spent = choice.model.instanceId === from.instanceId ? nearEnd(plan, (await store.settings()).at) : plan.out;
    return spent ? { ok: false, problem: "out" } : { ok: true };
  }

  const busy = (thread: Shell) => !!thread.activeRunId || RUNNING.has(thread.status ?? "");
  const recent = (thread: Shell) => now() - Date.parse(thread.updatedAt ?? "") < LEDGER_LAG_MS;
  const ownModel = (thread: Shell, move?: Move) => move?.from ?? parseModelSelection(thread.modelSelection);
  const event = (threadId: string, entry: ReserveEvent) =>
    store.change((state) => addEvent(state, threadId, entry)).then(changed);

  /** The bot whose conversation this is; null for one that isn't Kinbot's (a project a bot adopted holds the person's own). */
  async function ownerOf(thread: Shell): Promise<ReserveOwner | null> {
    const owner = thread.projectId && !thread.archivedAt ? await deps.ownerOf(thread.projectId) : null;
    if (!owner?.adopted) return owner;
    const ours =
      thread.id === owner.mainThreadId ||
      thread.id.startsWith("kinbot-routine:") ||
      !!thread.tags?.includes("kinbot:chat") ||
      (await deps.inRoom(thread.id));
    return ours ? owner : null;
  }

  async function setModel(thread: Shell, model: ModelSelection) {
    await deps.dispatch({ type: "thread.model-selection.set", threadId: thread.id, modelSelection: model });
    const known = threads.get(thread.id);
    if (known) threads.set(thread.id, { ...known, modelSelection: model });
  }
  /** The model T3 holds for a conversation now; null when it can't be asked. */
  const modelNow = async (threadId: string) =>
    deps.modelNow
      ? deps.modelNow(threadId)
      : parseModelSelection((await deps.projection(threadId))?.thread?.modelSelection);
  const heldBy = (threadId: string) => modelNow(threadId).catch(() => null);

  /** Text of others among Kinbot's own words, made to be only words for the model that is about to read it. */
  async function quietFor(threadId: string, text: string, to?: ModelSelection): Promise<string> {
    const model = to ?? (await heldBy(threadId)) ?? parseModelSelection(threads.get(threadId)?.modelSelection);
    const driver = (await providers()).find((entry) => entry.instanceId === model?.instanceId)?.driver;
    // Not known, it is made quiet for both: a mark too many says nothing, one too few starts something.
    return deps.quiet ? deps.quiet(text, { codex: !driver || driver === "codex" }) : text;
  }

  /**
   * Sends a message of Kinbot's. Its own id never changes, so what goes on from a run is known by it; the command's does once T3
   * refused one, since the same would be refused for ever.
   *
   * A move that waits for this message goes with it. T3 lets out the messages queued in a conversation before it takes another command,
   * unless their model is at its limit: on the new model already, they would be answered first, by one that wasn't told anything.
   */
  async function say(threadId: string, messageId: string, text: string) {
    const to = await headed(threadId);
    const attempt = async () => {
      const refused = (await store.state()).refused[messageId] ?? 0;
      await deps.dispatch({
        commandId: refused ? `${messageId}#${refused + 1}` : messageId,
        type: "message.dispatch",
        threadId,
        messageId,
        ...(to ? { modelSelection: to } : {}),
        text: await quietFor(threadId, text, to),
        attachments: [],
        createdBy: "agent",
        creationSource: "server",
        dispatchMode: { type: "queue_after_active" },
      });
    };
    await attempt()
      .catch(async (error) => {
        if (!causeHas(error, REFUSED)) throw error;
        await store.change((state) => void (state.refused[messageId] = (state.refused[messageId] ?? 0) + 1));
        await attempt();
      })
      .catch(async (error) => {
        // The answer may be all that was lost: T3 changes the model only with the message it took.
        if (!to || !sameModel(await heldBy(threadId), to)) throw error;
      });
    if (to) await arrived(threadId, to);
  }
  /** The model the next message of a conversation takes it to; undefined when it is where it should be. */
  async function headed(threadId: string): Promise<ModelSelection | undefined> {
    const move = (await store.state()).moves[threadId];
    return move?.next && (move.next.kind === "go" ? move.to : move.from);
  }
  /** T3 took the message that changed the model: the move is done, and said. */
  async function arrived(threadId: string, model: ModelSelection) {
    const known = threads.get(threadId);
    if (known) threads.set(threadId, { ...known, modelSelection: model });
    const move = (await store.state()).moves[threadId];
    const next = move?.next;
    if (!move || !next) return;
    delete move.next; // before anything is awaited: T3's shell says the same, and it is one arrival
    if (next.kind === "go") return went(threadId, move, next.why, next.runId);
    await isBack(threadId, move, next.why, next.silent);
    if (next.held) await store.change((state) => void (state.held[threadId] = true));
  }
  /** A move whose message never went: the conversation is still where it was. */
  async function stayed(threadId: string) {
    const move = (await store.state()).moves[threadId];
    const to = await headed(threadId);
    if (!move?.next || !to) return;
    // Or its message did go, and only the answer was lost.
    if (sameModel(parseModelSelection(threads.get(threadId)?.modelSelection), to)) return arrived(threadId, to);
    if (move.next.kind === "go" && move.pinned) await deps.pins.release(move.pinned, move.from);
    await store.change((state) => {
      const there = state.moves[threadId];
      if (there?.next?.kind === "go") delete state.moves[threadId];
      else if (there?.next) {
        there.step = "there";
        delete there.next;
      }
    });
  }

  /**
   * Puts an idle conversation on the reserve. The move is saved before T3 hears of it, and undone when T3 refuses. With something to
   * tell the model there (`withMessage`: an answer that goes on; or a note), it goes with that message (`say`).
   */
  async function go(
    thread: Shell,
    bot: string,
    from: ModelSelection,
    { model: to, limit, price }: ReserveChoice,
    why: ReserveWhy,
    plan: PlanReading,
    runId?: string,
    withMessage = false,
  ) {
    const task = tasks.find((entry) => entry.threadId === thread.id && thread.id.startsWith("kinbot-routine:"));
    const pinned = task && (await deps.pins.adopted(task.id)) ? task.id : undefined;
    const since = now();
    const move: Move = {
      bot,
      from,
      to,
      step: "going",
      since,
      renewsAt: plan.renewsAt,
      answers: 0,
      ...(pinned ? { pinned } : {}),
      ...(limit ? { limit } : {}),
      ...(price ? { price } : {}),
    };
    const { owes } = await handover(thread, bot, from, to);
    if (withMessage || owes) move.next = { kind: "go", why, ...(runId ? { runId } : {}) };
    await store.change((state) => {
      state.moves[thread.id] = move;
      delete state.held[thread.id];
      if (owes) state.owed[thread.id] = true;
    });
    if (pinned) await deps.pins.hold(pinned, from); // after the record: a crash in between has something to give it back by
    if (move.next) return true;
    try {
      await setModel(thread, to);
    } catch (error) {
      // The answer may be all that was lost: T3 on the reserve with no record of it would never come back.
      const held = await heldBy(thread.id);
      if (sameModel(held, to)) return went(thread.id, move, why, runId);
      if (pinned) await deps.pins.release(pinned, from);
      await store.change((state) => {
        delete state.moves[thread.id];
        if (owes) delete state.owed[thread.id];
      });
      log(`reserve: ${thread.id} couldn't go to ${to.model}: ${(error as Error).message}`);
      await tellProblem(thread.id, from, to, "refused");
      return false;
    }
    return went(thread.id, move, why, runId);
  }
  async function went(threadId: string, move: Move, why: ReserveWhy, runId?: string) {
    const { from, to, since, renewsAt } = move;
    await store.change((state) => {
      const there = state.moves[threadId] ?? move;
      there.step = "there";
      delete there.next;
      addEvent(state, threadId, {
        id: randomUUID(),
        at: since,
        kind: "switched",
        from,
        to,
        why,
        renewsAt,
        ...(runId ? { runId } : {}),
      });
    });
    log(`reserve: ${threadId} went to ${to.instanceId}/${to.model} (${why.kind})`);
    changed();
    return true;
  }

  /** Puts a conversation back on its own model, exactly as it was. `withMessage`: as in `go`; `now`: not even a note waits. */
  async function comeBack(
    thread: Shell,
    move: Move,
    why: BackWhy,
    { silent = false, held = false, how }: { silent?: boolean; held?: boolean; how?: "with-message" | "now" } = {},
  ) {
    const { owes } = await handover(thread, move.bot, move.to, move.from);
    const waits = how === "with-message" || (owes && how !== "now");
    const next: Pending = { kind: "back", why, ...(silent ? { silent } : {}), ...(held ? { held } : {}) };
    await store.change((state) => {
      const there = state.moves[thread.id]!;
      there.step = "returning";
      if (waits) there.next = next;
      else delete there.next;
      if (owes) state.owed[thread.id] = true;
    });
    if (waits) return;
    try {
      await setModel(thread, move.from);
    } catch (error) {
      if (!sameModel(await heldBy(thread.id), move.from)) {
        await store.change((state) => {
          state.moves[thread.id]!.step = "there";
          if (owes) delete state.owed[thread.id];
        });
        throw error;
      }
    }
    await isBack(thread.id, move, why, silent);
    if (held) await store.change((state) => void (state.held[thread.id] = true));
  }
  async function isBack(threadId: string, move: Move, why: BackWhy, silent = false) {
    if (move.pinned) await deps.pins.release(move.pinned, move.from);
    await store.change((state) => {
      delete state.moves[threadId];
      if (!silent)
        addEvent(state, threadId, {
          id: randomUUID(),
          at: now(),
          kind: "back",
          from: move.to,
          to: move.from,
          answers: Math.max(0, move.answers),
          why,
        });
    });
    changed();
  }

  /** Says once why the plan's reserve didn't take over. */
  async function tellProblem(
    threadId: string,
    from: ModelSelection,
    to: ModelSelection,
    problem: ReserveProblem | "refused",
  ) {
    // Once since the last time it went or came back, also when something else was said meanwhile.
    for (const said of ((await store.state()).events[threadId] ?? []).toReversed()) {
      if (said.kind === "switched" || said.kind === "back" || now() - said.at >= TOLD_FOR_MS) break;
      if (said.kind === "failed" && said.problem === problem && sameModel(said.to, to)) return;
    }
    await event(threadId, { id: randomUUID(), at: now(), kind: "failed", from, to, problem });
  }

  /** What was done in apps in answers that were cut, which the model that takes over isn't told of by T3. */
  async function untold(threadId: string) {
    const { told } = await store.state();
    // A window has only the runs of its items: one that was cut before them is gone from it, and nothing says so.
    const near = await deps.projection(threadId);
    const seen = fromTheStart(near) ? near : await deps.whole(threadId);
    const runIds = untoldRuns(seen, told[threadId]);
    return { work: await workOf(threadId, seen, "", runIds), last: runIds.at(-1) };
  }
  /**
   * Whether a change of provider leaves the next answer owed a note of those calls. It fails when that can't be told, and then nothing
   * changes: the model there was still knows what it did.
   */
  async function handover(thread: Shell, bot: string, from: ModelSelection, to: ModelSelection) {
    if (from.instanceId === to.instanceId) return { owes: false };
    if (!hasCalls((await untold(thread.id)).work)) return { owes: false };
    return { owes: !(await mustStartOver(bot, thread.id)) };
  }
  /** Sends that note on its own, right before a message of somebody's. A room puts it on top of its message (`carry`). */
  async function tellCalls(thread: Shell) {
    const { owed, moves, kept } = await store.state();
    if (busy(thread) || (!owed[thread.id] && !moves[thread.id]?.next) || (await deps.inRoom(thread.id))) return;
    if (!owed[thread.id]) return kept[thread.id]?.going ? undefined : landed(thread.id);
    const { work, last } = await untold(thread.id);
    if (last && hasCalls(work)) await say(thread.id, `${NOTE_PREFIX}${last}`, noteText(await withOutputs(work), true));
    else await landed(thread.id);
    await toldOf(thread.id, last);
  }
  const toldOf = (threadId: string, last: string | undefined) =>
    store.change((state) => {
      delete state.owed[threadId];
      if (last) state.told[threadId] = last;
      const move = state.moves[threadId];
      if (move && last) move.answers -= 1; // the note is no answer
    });
  /** A move that waited for a message there turned out to be none for: it is made by itself. */
  async function landed(threadId: string) {
    const to = await headed(threadId);
    const thread = threads.get(threadId);
    if (!to || !thread) return;
    await setModel(thread, to);
    await arrived(threadId, to);
  }

  /** The window that sent it away renewed and another one is still near its end: the card says when that one does. */
  async function retime(threadId: string, move: Move, plan: PlanReading, at: ReserveSettings["at"]) {
    if (!nearEnd(plan, at) || plan.renewsAt === null || plan.renewsAt === move.renewsAt) return;
    await store.change((state) => {
      const there = state.moves[threadId];
      if (there) there.renewsAt = plan.renewsAt;
      const card = state.events[threadId]?.findLast((entry) => entry.kind === "switched");
      if (card?.kind === "switched") card.renewsAt = plan.renewsAt;
    });
    changed();
  }

  /** The model a conversation answers its next message on: moved, brought back or left as it is. Under its queue. */
  async function settle(thread: Shell): Promise<void> {
    const settings = await store.settings();
    const state = await store.state();
    const move = state.moves[thread.id];
    if ((!settings.on && !move) || busy(thread) || sending.has(thread.id)) return;
    if (move?.next) {
      // The message it waited for never went, and another one comes: it is looked at anew.
      await stayed(thread.id);
      return settle(thread);
    }
    const owner = await ownerOf(thread);
    const from = ownModel(thread, move);
    if (!owner || !from) return;
    const choice = ruleFor(settings, owner.slug, from);
    const plan = await reading(from);
    if (move) {
      const over =
        !choice || !sameChoice({ model: move.to }, choice) || renewed(plan, settings.at, move.renewsAt, now());
      if (over)
        await comeBack(
          thread,
          move,
          choice ? "renewed" : "off",
          // Another reserve was chosen: it goes to that one right after, so nothing waits here.
          choice && !sameChoice({ model: move.to }, choice) ? { silent: true, how: "now" } : {},
        );
      else {
        const still = await usable(owner.slug, from, choice, thread.id);
        if (still.ok) return retime(thread.id, move, plan, settings.at);
        // The reserve ran out (its plan, or the money accepted for it): what is left of the plan is used, never a third model.
        return comeBack(thread, move, still.problem === "out" ? "reserve-out" : still.problem, { held: true });
      }
    }
    if (!choice || !nearEnd(plan, settings.at) || (state.held[thread.id] && !plan.out)) return;
    const can = await usable(owner.slug, from, choice, thread.id);
    if (can.ok)
      await go(
        thread,
        owner.slug,
        from,
        choice,
        plan.out ? { kind: "stopped" } : { kind: "percent", percent: plan.percent! },
        plan,
      );
    else if (can.problem !== "out" && can.problem !== "same-model")
      await tellProblem(thread.id, from, choice.model, can.problem);
  }

  /** A model chosen a moment ago, whose message comes before T3's shell says it here: T3 is asked, so the message isn't told less. */
  async function catchUp(threadId: string) {
    const thread = threads.get(threadId);
    if (!thread || busy(thread) || (!(await store.settings()).on && !(await store.state()).moves[threadId])) return;
    const held = await heldBy(threadId);
    const known = parseModelSelection(thread.modelSelection);
    if (!held || sameModel(held, known)) return noticeChoice(thread).then(() => {});
    const moved = { ...thread, modelSelection: held };
    threads.set(threadId, moved);
    if (!chosen.has(threadId)) chosen.set(threadId, known);
    await noticeChoice(moved);
  }

  /** A conversation made a moment ago gets its first message before T3's shell shows it here: T3's own record says what it is. */
  async function justMade(threadId: string): Promise<Shell | null> {
    if (!(await store.settings()).on) return null;
    const made = await deps.projection(threadId).catch(() => null);
    if (!made?.thread?.projectId || made.runs?.length || threads.has(threadId)) return threads.get(threadId) ?? null;
    const { projectId, modelSelection, tags } = made.thread;
    const thread: Shell = { id: threadId, projectId, modelSelection, tags };
    threads.set(threadId, thread);
    await bornBeside(thread);
    return thread;
  }

  /** Has T3 not send its own "Continue where you left off." for this run. */
  async function takeOverFromT3(thread: Shell, runId: string) {
    if (!thread.usageLimitResetAt) return;
    await deps
      .dispatch({
        type: "thread.metadata.update",
        threadId: thread.id,
        limitRecovery: { runId, resetAt: thread.usageLimitResetAt, autoResume: false, snooze: false },
      })
      .catch(() => {}); // the time passed or T3 has nothing armed: there is nothing to switch off
  }

  /** A message to send once the conversation's queue is free: the bot's own queue may be waiting for it (`beforeAnswer`). */
  type Send = {
    threadId: string;
    bot: string;
    runId: string;
    /** Nobody is waiting for what comes of it: when it doesn't go after all, a card says so. */
    alone?: true;
  };
  /** Under the queue: the message is on disk before it is sent, so one T3 didn't take is sent again (`tick`), under the same id. */
  async function toSend(threadId: string, bot: string, runId: string, cut?: CutNote): Promise<Send> {
    await store.change((state) => {
      state.stopped.push(runId);
      state.took[threadId] = runId;
      if (cut?.said)
        state.said[threadId] = Object.fromEntries(
          [...Object.entries(state.said[threadId] ?? {}), [cut.of ?? runId, cut.said] as const].slice(-SAID_KEPT),
        );
      const before = state.kept[threadId]?.runId === runId ? state.kept[threadId] : null;
      const again = before?.going ? before : null;
      // What the person said stays with it whatever held it: without that the model would be told the opposite.
      const says = cut ?? before?.cut;
      state.kept[threadId] = {
        bot,
        runId,
        since: again?.since ?? now(),
        until: null,
        going: true,
        ...(again?.fails ? { fails: again.fails } : {}),
        ...(says ? { cut: says } : {}),
        ...(says || before?.yes ? { yes: true as const } : {}),
      };
    });
    return { threadId, bot, runId };
  }
  const botPaused = async (slug: string, inDoubt: boolean) => (await deps.paused?.(slug).catch(() => inDoubt)) ?? false;
  const sendOn = async (send: Send) => {
    // Its bot is paused. Back again, only what the owner said goes by itself (bot-pause.mts): for the rest a person says.
    const held = () => asks(send.threadId, send.runId, "paused");
    if (await botPaused(send.bot, false)) return held();
    return sendIt(send).catch(async (error) => {
      if (isBotPaused(error)) return held();
      await missed(send.threadId, send.runId);
      throw error;
    });
  };
  /** False when it isn't sent after all: something came first. */
  async function sendIt({ threadId, bot, runId, alone }: Send): Promise<boolean> {
    const thread = threads.get(threadId);
    if (!thread) return false;
    const projection = await deps.whole(thread.id);
    const work = await workOf(
      thread.id,
      projection,
      runId,
      runsToTell(projection, runId, (await store.state()).told[threadId]),
    );
    const kept = (await store.state()).kept[threadId];
    const text = continueText(await withOutputs(work), !!kept?.yes, kept?.cut);
    const id = continueId(runId);
    // Somebody wrote again, or took it back, while it waited for the bot's queue: it isn't sent after that.
    const overtaken = async () => {
      if ((await store.state()).kept[threadId]?.runId !== runId) return (await stayed(threadId), true);
      const latest = threads.get(threadId)?.latestRunId;
      if (!latest || latest === runId) return false;
      await stayed(threadId);
      if (alone && kept?.yes) await passedBy(threadId, runId);
      else await forget(threadId, runId);
      return true;
    };
    // Also before the conversation's access is changed, which would break the answer that has just begun.
    if (await overtaken()) return false;
    let sent = false;
    sending.add(thread.id);
    try {
      await deps.withAccess(bot, thread.id, async () => {
        if (await overtaken()) return;
        // Kept for hours, it may be read by people who weren't there: what it would go on from isn't theirs to hear.
        if (await mustStartOver(bot, threadId)) return (await stayed(threadId), forget(threadId, runId));
        await say(thread.id, id, text);
        await store.change((state) => {
          delete state.owed[threadId];
          state.told[threadId] = runId;
        });
        sent = true;
      });
    } finally {
      sending.delete(thread.id);
    }
    await store.change((state) => {
      if (state.kept[threadId]?.runId === runId) delete state.kept[threadId];
    });
    changed();
    return sent;
  }
  /** T3 didn't take a message that was on its way: tried again a few times, and then a person is told and asked. */
  const missed = (threadId: string, runId: string) =>
    store
      .change((state) => {
        const kept = state.kept[threadId];
        if (kept?.runId !== runId) return;
        kept.fails = (kept.fails ?? 0) + 1;
      })
      .then(async () => {
        const kept = (await store.state()).kept[threadId];
        if (kept?.runId !== runId || (kept.fails ?? 0) < FAILED_SENDS || now() - kept.since < STUCK_MS)
          return changed();
        await asks(threadId, runId, "stuck");
      })
      .catch(swallow(threadId));
  /** A message that was on its way waits for a person instead, and its card says why. */
  const asks = (threadId: string, runId: string, ask: "stuck" | "paused") =>
    store
      .change((state) => {
        const kept = state.kept[threadId];
        if (kept?.runId !== runId) return;
        delete kept.going;
        kept.ask = ask;
        const model = parseModelSelection(threads.get(threadId)?.modelSelection);
        const from = state.moves[threadId]?.from ?? model;
        if (kept.cut && waitsForBot(kept)) return; // the cut answer's own card says it
        if (from && model)
          addEvent(state, threadId, {
            id: `wait:${runId}`,
            at: now(),
            kind: "waiting",
            from,
            to: model,
            until: null,
            runId,
            ask,
            ...(waitsForBot(kept) ? { yes: true as const } : {}),
          });
      })
      .then(async () => {
        if ((await store.state()).kept[threadId]?.ask === ask) await stayed(threadId);
        changed();
      })
      .catch(swallow(threadId));

  /** What a stopped answer had done, its helpers' work included. */
  async function workOf(
    threadId: string,
    projection: StoppedProjection | null,
    runId: string,
    runIds: readonly string[],
  ): Promise<StoppedWork> {
    const helpers = new Map<string, HelperWork>();
    const left = helpersOf(projection, runIds);
    for (let id = left.shift(); id !== undefined && helpers.size < MAX_HELPERS; id = left.shift()) {
      if (helpers.has(id) || id === threadId) continue;
      const shell = threads.get(id);
      const seen = await deps.whole(id).catch(() => null);
      helpers.set(id, {
        projection: seen,
        working: !!shell && (busy(shell) || RUNNING.has(shell.activityRunStatus ?? "")),
      });
      left.push(...helpersIn(seen));
    }
    const { said } = await store.state();
    const work = stoppedWork(projection, runId, helpers, runIds, threadId, said[threadId]);
    return withUndone(work, await undoneOf(threadId, projection, helpers, runIds));
  }
  /** What a person took back of it: T3's record goes on saying it was done. */
  async function undoneOf(
    threadId: string,
    projection: StoppedProjection | null,
    helpers: ReadonlyMap<string, HelperWork>,
    runIds: readonly string[],
  ): Promise<Undone[]> {
    const projectId = threads.get(threadId)?.projectId ?? projection?.thread?.projectId;
    const bot = projectId && deps.undone ? await deps.ownerOf(projectId).catch(() => null) : null;
    if (!bot) return [];
    const starts = (projection?.runs ?? []).flatMap((run) =>
      runIds.includes(run.id) ? [Date.parse(run.requestedAt ?? "") || 0] : [],
    );
    let told: string | undefined;
    const known = (id: string) =>
      (told ??= JSON.stringify([projection, ...[...helpers.values()].map((one) => one.projection)])).includes(id);
    return deps.undone!(bot.slug, [threadId, ...helpers.keys()], Math.min(...starts, now()), known).catch((error) => {
      log(`reserve: what was undone in ${threadId} couldn't be read: ${(error as Error).message}`);
      return [];
    });
  }
  /** The calls told whole, with what they returned: T3 leaves nearly every output out of a conversation, and gives it one by one. */
  async function withOutputs(work: StoppedWork): Promise<StoppedWork> {
    const calls = [...work.calls];
    const wanted = calls.flatMap((call, at) => (call.from && at >= calls.length - MAX_CALLS ? [at] : []));
    await Promise.all(
      Array.from({ length: 8 }, async () => {
        for (let at = wanted.shift(); at !== undefined; at = wanted.shift()) {
          const { from, ...call } = calls[at]!;
          const item = await deps.turnItem?.(from!.threadId, from!.itemId).catch(() => null);
          calls[at] = item?.output == null ? call : { ...call, output: outputOf(item.output) };
        }
      }),
    );
    return { ...work, calls };
  }
  /** `work` under the conversation's queue, then what it says to send. */
  const thenSend = async (threadId: string, work: () => Promise<Send | null | undefined | void>) => {
    const send = await serial(threadId, work);
    return send ? sendOn(send) : true;
  };

  async function keep(thread: Shell, kept: Kept, from: ModelSelection, to: ModelSelection, stopped: ModelSelection) {
    await store.change((state) => {
      state.stopped.push(kept.runId);
      state.took[thread.id] = kept.runId;
      state.kept[thread.id] = kept;
      addEvent(state, thread.id, {
        id: `wait:${kept.runId}`,
        at: now(),
        kind: "waiting",
        from,
        to,
        until: kept.until,
        runId: kept.runId,
        stopped,
        ...(kept.unsure ? { unsure: kept.unsure } : {}),
        ...(kept.ask ? { ask: kept.ask } : {}),
      });
    });
    changed();
  }

  const mustStartOver = async (slug: string, threadId: string) =>
    (await deps.startsOver?.(slug, threadId).catch(() => true)) ?? false;

  type Outcome = "go" | "wait" | "none";
  /**
   * A plan (or the reserve's) stopped an answer: the conversation is put where it can go on, or its message is kept. Under its
   * queue. The caller sends after a `go`.
   */
  async function handleStop(thread: Shell, runId: string, mayKeep: boolean): Promise<Outcome> {
    const settings = await store.settings();
    const state = await store.state();
    if (!settings.on) return "none";
    const owner = await ownerOf(thread);
    const move = state.moves[thread.id];
    if (move?.next) {
      await stayed(thread.id); // the message it waited for never went
      return handleStop(thread, runId, mayKeep);
    }
    const from = ownModel(thread, move);
    if (!owner || !from) return "none";
    // On which model it ran, as T3 wrote it down: a gateway that stopped right after a switch finds the conversation there already.
    const projection = await deps.whole(thread.id);
    const ran = parseModelSelection(projection?.runs?.find((run) => run.id === runId)?.modelSelection);
    const current = ran ?? move?.to ?? from;
    const already = !!move && sameModel(current, move.from);
    const resetAt = Date.parse(thread.usageLimitResetAt ?? "");
    await store.change((now_) => {
      // A time already past says nothing: believed, plan and reserve would hand the answer to each other without end.
      if (thread.lastErrorClass === "usage_limit")
        now_.seen[seenKey(current)] = { at: now(), until: resetAt > now() ? resetAt : null };
      delete now_.held[thread.id];
    });
    const never = choiceFor(settings, owner.slug, from.instanceId) === "never";
    const choice = ruleFor(settings, owner.slug, from);
    if (!choice && !never) return "none"; // nobody chose anything for this plan: it stops, as it always did
    const routine = routineOf(projection, runId);
    if (routine && deps.personsRoutine?.(routine)) return "none";
    if (await mustStartOver(owner.slug, thread.id)) return "none";
    await takeOverFromT3(thread, runId);
    const work = await workOf(thread.id, projection, runId, runsToTell(projection, runId, state.told[thread.id]));
    const plan = await reading(from);
    const again = timesOn(projection, runId) >= TIMES_ALONE;
    const cut = again || work.unsure.length > 0; // nothing moves until a person says it goes on
    let place: "here" | "none" = "none";
    if (cut) place = "none";
    else if (move && already && choice && (await usable(owner.slug, from, choice, thread.id)).ok) place = "here";
    else if (move && !plan.out) {
      // T3 can refuse for a moment (work in the background): the message is kept, and `release` tries again.
      place = await comeBack(thread, move, "reserve-out", { how: "with-message" }).then(
        () => "here" as const,
        (error) => (swallow(thread.id)(error), "none" as const),
      );
    } else if (!move && choice) {
      const can = await usable(owner.slug, from, choice, thread.id);
      if (can.ok && (await go(thread, owner.slug, from, choice, { kind: "stopped" }, plan, runId, true)))
        place = "here";
      else if (!can.ok && can.problem !== "out" && can.problem !== "same-model")
        await tellProblem(thread.id, from, choice.model, can.problem);
    }
    if (place === "here") return "go";
    if (!mayKeep) return "none";
    const times = [plan.renewsAt, choice ? (await reading(choice.model)).renewsAt : null].filter((at) => at !== null);
    await keep(
      thread,
      {
        bot: owner.slug,
        runId,
        since: now(),
        until: !cut && times.length ? Math.min(...times) : null,
        ...(work.unsure.length ? { unsure: work.unsure } : again ? { ask: "again" as const } : {}),
      },
      from,
      choice?.model ?? from,
      current,
    );
    return "wait";
  }

  /** A kept message that won't be sent any more, and its card. */
  const forget = (threadId: string, runId: string) =>
    store
      .change((saved) => {
        delete saved.kept[threadId];
        saved.events[threadId] = (saved.events[threadId] ?? []).filter((entry) => entry.id !== `wait:${runId}`);
      })
      .then(changed);

  /** The same for one a person had said goes on: something else went first there, and they are told, unless it had gone after all. */
  async function passedBy(threadId: string, runId: string) {
    const seen = await deps.projection(threadId);
    if (!seen) throw new Error("whether it went can't be read");
    await forget(threadId, runId);
    const model = parseModelSelection(threads.get(threadId)?.modelSelection);
    if (!model || seen.runs?.some((run) => run.userMessageId === continueId(runId))) return;
    const card = { id: `wait:${runId}`, at: now(), kind: "expired" as const, runId, overtaken: true as const };
    await event(threadId, { ...card, from: model, to: model });
  }

  /** A kept message is sent when the plan or the reserve can answer it. Under its queue. */
  async function release(threadId: string): Promise<Send | void> {
    const state = await store.state();
    const kept = state.kept[threadId];
    const thread = threads.get(threadId);
    // Put away, nothing begins in it: it waits for the person to open it again.
    if (!kept || !thread || thread.archivedAt || busy(thread)) return;
    if (thread.latestRunId && thread.latestRunId !== kept.runId) {
      // Somebody wrote again, or it already went on: the kept message is part of that conversation now.
      return kept.yes ? passedBy(threadId, kept.runId) : forget(threadId, kept.runId);
    }
    if (waitsForBot(kept)) {
      if (await botPaused(kept.bot, true)) return;
      // As when it is pressed: no plan stopped it. In one step, or a message written between two would pass it (`owing`).
      if (kept.cut) return { ...(await toSend(threadId, kept.bot, kept.runId)), alone: true };
      await store.change((saved) => {
        const waits = saved.kept[threadId];
        if (waits?.runId !== kept.runId) return;
        delete waits.ask;
        delete waits.back;
        waits.since = now(); // however long the bot was away, it is tried from now
        const card = saved.events[threadId]?.find((entry) => entry.id === `wait:${kept.runId}`);
        if (card?.kind !== "waiting") return;
        delete card.ask;
        delete card.yes;
      });
    }
    // It was going with a message that never went: where it goes is looked at anew.
    await stayed(threadId);
    const settings = await store.settings();
    const move = state.moves[threadId];
    const from = ownModel(thread, move);
    if (!from) return;
    if (await expired(threadId, kept, from)) return;
    if (kept.unsure || kept.ask) return; // a person says it goes on
    if (!(await reading(from)).out) {
      if (move) await comeBack(thread, move, "renewed", { how: "with-message" });
    } else {
      const choice = ruleFor(settings, kept.bot, from);
      if (!choice || !(await usable(kept.bot, from, choice, threadId)).ok) return waitsUntil(threadId, from, choice);
      if (
        !move &&
        !(await go(thread, kept.bot, from, choice, { kind: "stopped" }, await reading(from), kept.runId, true))
      )
        return;
    }
    return { ...(await toSend(threadId, kept.bot, kept.runId)), alone: true };
  }

  /** A message nobody dealt with for long is let go: what it asked may be long done by then. Its card says so. */
  async function expired(threadId: string, kept: Kept, from: ModelSelection): Promise<boolean> {
    if (kept.back === undefined && !(await reading(from)).out)
      await store.change((state) => void (state.kept[threadId] && (state.kept[threadId].back = now())));
    const back = (await store.state()).kept[threadId]?.back;
    if (now() - kept.since < EXPIRES_MS && (back === undefined || now() - back < EXPIRES_BACK_MS)) return false;
    await store.change((state) => {
      delete state.kept[threadId];
      const card = state.events[threadId]?.find((entry) => entry.id === `wait:${kept.runId}`);
      const to = card?.to ?? from;
      addEvent(state, threadId, {
        id: `wait:${kept.runId}`,
        at: now(),
        kind: "expired",
        runId: kept.runId,
        from,
        to,
      });
    });
    changed();
    return true;
  }

  /** The time a kept message waits for passed and nothing renewed for it: the card says the new one. */
  async function waitsUntil(threadId: string, from: ModelSelection, choice: ReserveChoice | null) {
    const times = [(await reading(from)).renewsAt, choice ? (await reading(choice.model)).renewsAt : null];
    const until = Math.min(...times.filter((at) => at !== null));
    const kept = (await store.state()).kept[threadId];
    if (!kept || !Number.isFinite(until) || kept.until === until || (kept.until !== null && kept.until > now())) return;
    await store.change((state) => {
      const waits = state.kept[threadId];
      if (waits) waits.until = until;
      const card = state.events[threadId]?.find((entry) => entry.id === `wait:${kept.runId}`);
      if (card?.kind === "waiting") card.until = until;
    });
    changed();
  }

  /** The model of a conversation changed and it wasn't this file: somebody chose it, and it stays theirs. */
  async function chosenByHand(thread: Shell, before: ModelSelection | null): Promise<Send | void> {
    const state = await store.state();
    const move = state.moves[thread.id];
    const current = parseModelSelection(thread.modelSelection);
    if (!current || sameModel(current, before)) return;
    if (move && (sameModel(current, move.to) || (move.step !== "there" && sameModel(current, move.from)))) return;
    const settings = await store.settings();
    if (!move && !settings.on) return;
    // T3's events and its answers come on two roads: an older event can arrive after a move. What T3 holds now decides.
    const held = await modelNow(thread.id);
    if (held && !sameModel(held, current)) return;
    const plan = await reading(current);
    const owner = await ownerOf(thread);
    const { owes } = owner && before ? await handover(thread, owner.slug, before, current) : { owes: false };
    await store.change((saved) => {
      if (owes) saved.owed[thread.id] = true;
      delete saved.moves[thread.id];
      if (nearEnd(plan, settings.at)) saved.held[thread.id] = true;
      else delete saved.held[thread.id];
    });
    if (move?.pinned) await deps.pins.release(move.pinned, move.from);
    changed();
    const kept = state.kept[thread.id];
    if (kept && !kept.unsure && !kept.ask && !plan.out) return toSend(thread.id, kept.bot, kept.runId);
  }

  /** Conversations whose model somebody may have changed, with the one before, until that was dealt with: T3 can fail in between. */
  const chosen = new Map<string, ModelSelection | null>();
  async function noticeChoice(thread: Shell): Promise<Send | void> {
    const was = chosen.get(thread.id);
    if (was === undefined) return;
    const send = await chosenByHand(thread, was);
    chosen.delete(thread.id);
    return send;
  }

  const swallow = (what: string) => (error: unknown) => log(`reserve: ${what}: ${(error as Error)?.message ?? error}`);

  /** Moves the model a new-conversation routine launches with, or puts it back. Under the routine's queue. */
  async function settleTask(task: ReserveTask) {
    const settings = await store.settings();
    const state = await store.state();
    const move = state.tasks[task.id];
    if (!settings.on && !move) return;
    const owner = task.projectId ? await deps.ownerOf(task.projectId) : null;
    const pin = await deps.pins.get(task.id);
    const from = move?.from ?? pin ?? parseModelSelection(task.modelSelection);
    if (!owner || !from) return;
    if (move && pin && !sameModel(pin, move.from))
      return void (await store.change((saved) => void delete saved.tasks[task.id])); // the owner gave it another model meanwhile
    const choice = ruleFor(settings, owner.slug, from);
    const plan = await reading(from);
    const can = choice ? await usable(owner.slug, from, choice) : null;
    if (move) {
      if (can?.ok && sameChoice({ model: move.to }, choice!) && !renewed(plan, settings.at, move.renewsAt, now())) {
        if (move.step === "there") return;
        if (move.adopted) await deps.pins.hold(task.id, move.from);
        await deps.setTaskModel(task.id, move.to); // T3 didn't answer, or the gateway stopped, half way
        await store.change(() => void (move.step = "there"));
        return changed();
      }
      await store.change(() => void (move.step = "returning"));
      await deps.setTaskModel(task.id, move.from);
      if (move.adopted) await deps.pins.release(task.id, move.from);
      await store.change((saved) => void delete saved.tasks[task.id]);
      return changed();
    }
    if (!choice || !can?.ok || !nearEnd(plan, settings.at)) return;
    const adopted = await deps.pins.adopted(task.id);
    await store.change((now_) => {
      now_.tasks[task.id] = {
        from,
        to: choice.model,
        step: "going",
        since: now(),
        renewsAt: plan.renewsAt,
        percent: plan.percent,
        adopted,
        ...(choice.limit ? { limit: choice.limit } : {}),
        ...(choice.price ? { price: choice.price } : {}),
      };
    });
    if (adopted) await deps.pins.hold(task.id, from);
    await deps.setTaskModel(task.id, choice.model);
    await store.change((saved) => void (saved.tasks[task.id]!.step = "there"));
    changed();
  }

  const settleRoutine = (task: ReserveTask) =>
    task.threadId
      ? serial(task.threadId, async () => {
          const thread = threads.get(task.threadId!);
          if (!thread) return;
          // T3 sends a routine's message itself, so in a room nobody could put the note of what was done on top of it.
          if ((await deps.inRoom(thread.id)) && hasCalls((await untold(thread.id)).work)) return;
          await settle(thread);
          await tellCalls(thread);
        })
      : serial(`task:${task.id}`, () => settleTask(task));

  /**
   * A conversation a moved routine just opened was born on the reserve: it has its own model to go back to. T3 may show it before
   * its run, so it is looked at when the run shows too.
   */
  async function bornMoved(thread: Shell) {
    const state = await store.state();
    if (state.moves[thread.id] || state.events[thread.id] || !Object.keys(state.tasks).length) return;
    const looked = thread.latestRunId ?? "";
    if (lookedAt.get(thread.id) === looked) return;
    const current = parseModelSelection(thread.modelSelection);
    const candidates = tasks.filter(
      (task) =>
        task.projectId === thread.projectId && state.tasks[task.id] && sameModel(state.tasks[task.id]!.to, current),
    );
    if (!candidates.length) return;
    const near = await deps.projection(thread.id);
    // T3's window may have dropped it: the gateway was away for a long while.
    const born = firstRun(near) ?? (near?.runs?.length ? firstRun(await deps.whole(thread.id)) : undefined);
    if (near?.runs?.length) lookedAt.set(thread.id, looked);
    const task = candidates.find(
      (entry) =>
        born?.userMessageId?.startsWith(`scheduled-task-message:${entry.id}:`) &&
        !(Date.parse(born.requestedAt ?? "") < state.tasks[entry.id]!.since), // an older one is on this model by hand
    );
    const owner = await ownerOf(thread);
    if (!task || !owner) return;
    const { from, to, since, renewsAt, limit, price } = state.tasks[task.id]!;
    await store.change((saved) => {
      saved.moves[thread.id] = {
        bot: owner.slug,
        from,
        to,
        step: "there",
        since,
        renewsAt,
        answers: 0,
        ...(limit ? { limit } : {}),
        ...(price ? { price } : {}),
      };
    });
    changed();
  }

  /**
   * A conversation made from one that is on its reserve (a side chat, one a bot opened) starts on that model. It belongs to the
   * reserve too: without a record it would stay there for good, and on an account paid by use past its limit.
   */
  async function bornBeside(thread: Shell) {
    const { moves, tasks: away } = await store.state();
    if (moves[thread.id] || thread.lineage?.relationshipToParent === "subagent") return;
    const current = parseModelSelection(thread.modelSelection);
    // Without a parent T3 says only who made it: a person's choice of that same model stays, and what a moved routine may have
    // opened is for `bornMoved`, which knows the routine's own model.
    const routine = tasks.some(
      (task) => task.projectId === thread.projectId && away[task.id] && sameModel(away[task.id]!.to, current),
    );
    const made = thread.createdBy === "agent" && !routine ? Object.values(moves) : [];
    const beside = [moves[thread.lineage?.parentThreadId ?? ""], ...made].filter(
      (move) => !!move && sameModel(move.to, current),
    );
    const owner = beside.length ? await ownerOf(thread) : null;
    const from = beside.find((move) => move!.bot === owner?.slug);
    if (!from) return;
    const { pinned: _its, lastRun: _run, next: _next, ...move } = from;
    await store.change((saved) => void (saved.moves[thread.id] = { ...move, step: "there", answers: 0 }));
    changed();
  }

  /** The same for a routine a bot made while it was on its reserve: T3 gives it the model of the conversation that made it. */
  async function madeBeside(task: ReserveTask) {
    const { moves, tasks: away } = await store.state();
    const stored = parseModelSelection(task.modelSelection);
    const beside = Object.values(moves).filter((move) => sameModel(move.to, stored));
    if (!beside.length || away[task.id] || !task.projectId) return;
    const owner = await deps.ownerOf(task.projectId);
    const move = beside.find((entry) => entry.bot === owner?.slug);
    if (move) await deps.setTaskModel(task.id, move.from);
  }

  async function noticeThread(thread: Shell, before: Shell | undefined, first: boolean): Promise<Send | void> {
    const state = await store.state();
    if (!(await store.settings()).on && !state.moves[thread.id]) return;
    if (!before && !first) await bornBeside(thread);
    if (before) {
      const was = parseModelSelection(before.modelSelection);
      if (!sameModel(was, parseModelSelection(thread.modelSelection)) && !chosen.has(thread.id))
        chosen.set(thread.id, was);
    }
    const send = await noticeChoice(thread);
    if (send) return send;
    // Its first run, or one that began while the gateway was away.
    if (!before?.latestRunId || before.latestRunId === thread.latestRunId) await bornMoved(thread);
    const move = state.moves[thread.id];
    const run = thread.activeRunId;
    if (move?.next && sameModel(parseModelSelection(thread.modelSelection), (await headed(thread.id)) ?? null))
      await stayed(thread.id);
    if (move && run && run !== move.lastRun && sameModel(parseModelSelection(thread.modelSelection), move.to)) {
      await store.change(() => {
        move.lastRun = run;
        move.answers += 1;
      });
      changed();
    }
    return takeStop(thread);
  }

  /** An answer a plan stopped and nobody dealt with yet. T3 failing in the middle leaves it so, and `tick` asks again. */
  const stoppedAnswer = (thread: Shell) =>
    thread.status === "failed" && thread.lastErrorClass === "usage_limit" && !busy(thread) ? thread.latestRunId : null;
  /** Looks at an answer (or a kept message) that failed in a row: T3 doesn't give the conversation, or doesn't change its model. */
  const failing = new Map<string, { runId: string; since: number; times: number }>();
  /** `work`, and after it failed for long a person is told and asked, instead of it being tried in silence for ever. */
  async function patiently<T>(thread: Shell, runId: string, work: () => Promise<T>): Promise<T> {
    try {
      const done = await work();
      failing.delete(thread.id);
      return done;
    } catch (error) {
      const known = failing.get(thread.id);
      const row = known?.runId === runId ? known : { runId, since: now(), times: 0 };
      row.times += 1;
      failing.set(thread.id, row);
      if (row.times >= FAILED_SENDS && now() - row.since >= STUCK_MS) {
        await stuck(thread, runId);
        failing.delete(thread.id);
      }
      throw error;
    }
  }
  async function stuck(thread: Shell, runId: string) {
    const [settings, state] = [await store.settings(), await store.state()];
    const kept = state.kept[thread.id];
    const owner = await ownerOf(thread);
    const from = ownModel(thread, state.moves[thread.id]);
    if (!owner || !from || choiceFor(settings, owner.slug, from.instanceId) === null) return;
    const model = parseModelSelection(thread.modelSelection) ?? from;
    await keep(
      thread,
      kept?.runId === runId
        ? { ...kept, ask: "stuck" }
        : { bot: owner.slug, runId, since: now(), until: null, ask: "stuck", unread: true },
      from,
      model,
      model,
    );
  }

  const takeStop = async (thread: Shell) => {
    const runId = stoppedAnswer(thread);
    return runId ? patiently(thread, runId, () => lookAtStop(thread)) : undefined;
  };
  async function lookAtStop(thread: Shell): Promise<Send | void> {
    const state = await store.state();
    const stoppedRun = stoppedAnswer(thread);
    if (!stoppedRun || !(await store.settings()).on || state.stopped.includes(stoppedRun)) return;
    // Only what stopped since this was turned on, also while the gateway was away: no old conversation wakes up.
    const stoppedAt = Date.parse(thread.latestRunCompletedAt ?? thread.updatedAt ?? "");
    if (!(stoppedAt >= state.onSince)) return;
    // A helper reports to the bot that called it, and a room's turn waits for its own members (`goOn`).
    if (thread.lineage?.relationshipToParent === "subagent" || (await deps.inRoom(thread.id))) return;
    const outcome = await handleStop(thread, stoppedRun, true);
    if (outcome === "go") return toSend(thread.id, (await ownerOf(thread))!.slug, stoppedRun);
    // It stopped for good: a reserve chosen later never wakes it up.
    if (outcome === "none") await store.change((saved) => void saved.stopped.push(stoppedRun));
  }

  /** A stop of the gateway in the middle of a move: what T3 holds says how far it got. */
  async function mend(thread: Shell) {
    const state = await store.state();
    const move = state.moves[thread.id];
    if (!move) return;
    const current = parseModelSelection(thread.modelSelection);
    if (move.next) {
      const [there, left] = move.next.kind === "go" ? [move.to, move.from] : [move.from, move.to];
      // Its message is sent again (`release`), and takes it there.
      if (state.kept[thread.id]?.going && sameModel(current, left)) return;
      if (sameModel(current, there) || sameModel(current, left)) return (await stayed(thread.id), changed());
      delete move.next;
    }
    if (sameModel(current, move.to)) {
      if (move.step === "going") await store.change(() => void (move.step = "there"));
      if (move.step === "returning") {
        if (busy(thread)) await store.change(() => void (move.step = "there"));
        else await comeBack(thread, move, "renewed");
      }
    } else if (move.step === "there" || !sameModel(current, move.from)) {
      // Somebody chose another model while the gateway was away.
      chosen.set(thread.id, move.step === "going" ? move.from : move.to);
    } else {
      // Never got there, or was already back: the record is over.
      if (move.pinned) await deps.pins.release(move.pinned, move.from);
      await store.change((saved) => void delete saved.moves[thread.id]);
      changed();
    }
  }

  async function refreshPlans() {
    const settings = await store.settings();
    const state = await store.state();
    if (!settings.on && !Object.keys(state.moves).length) return;
    const used = new Set<string>(
      Object.values(state.moves).flatMap((move) => [move.from.instanceId, move.to.instanceId]),
    );
    for (const [id, choice] of Object.entries(settings.plans)) used.add(id).add(choice.model.instanceId);
    for (const own of Object.values(settings.bots)) if (own.mode === "own") used.add(own.choice.model.instanceId);
    for (const thread of threads.values()) {
      const id = parseModelSelection(thread.modelSelection)?.instanceId;
      if (id && (busy(thread) || recent(thread))) used.add(id);
    }
    const all = await providers();
    for (const id of used) {
      const provider = all.find((entry) => entry.instanceId === id);
      if (!provider || paidByUse(provider)) continue;
      const top = Math.max(
        0,
        ...(provider.usageLimits?.windows ?? []).map((window) => Number(window.usedPercent) || 0),
      );
      const every = top >= settings.at - 10 ? LIMITS_CLOSE_EVERY_MS : LIMITS_EVERY_MS;
      if (now() - (refreshed.get(id) ?? 0) < every) continue;
      refreshed.set(id, now());
      await deps.refreshLimits(id).catch(swallow(`couldn't refresh ${id}`));
      config = null;
    }
  }

  /** The conversations answering now on a reserve with an accepted limit, and that limit; a helper goes by who called it. */
  async function spenders() {
    const [state, settings] = [await store.state(), await store.settings()];
    const root = (thread: Shell): string => {
      let id = thread.id;
      for (let up = 0; up < 20 && !state.moves[id]; up++) {
        const parent = threads.get(id)?.lineage?.parentThreadId;
        if (!parent) break;
        id = parent;
      }
      return id;
    };
    return [...threads.values()].flatMap((thread) => {
      const top = busy(thread) ? root(thread) : null;
      const move = top && state.moves[top];
      if (!move || parseModelSelection(thread.modelSelection)?.instanceId !== move.to.instanceId) return [];
      const choice = choiceFor(settings, move.bot, move.from.instanceId);
      // A choice changed or taken away in the middle of an answer: the limit it went with still holds.
      const same = choice && choice !== "never" && sameChoice(choice, { model: move.to }) ? choice : null;
      const limit = same?.limit ?? move.limit;
      const price = same?.price ?? move.price;
      const accepted: ReserveChoice = { model: move.to, ...(limit ? { limit } : {}), ...(price ? { price } : {}) };
      return limit ? [{ thread, own: top === thread.id, accepted }] : [];
    });
  }
  async function meterThem() {
    const going = new Map<string, Followed>();
    for (const { thread, accepted } of await spenders()) going.set(thread.id, accepted.model);
    deps.meter?.follow(going);
  }

  const unread = new Map<string, number>();
  /** The money accepted for a reserve is a limit: an answer that reaches it stops there. One that can't be weighed stops too. */
  async function watchPaid() {
    await meterThem();
    const costs = new Map<string, Promise<PaidUse>>();
    const running = await spenders();
    for (const id of unread.keys()) if (!running.some(({ thread }) => thread.id === id)) unread.delete(id);
    // Each by itself: a conversation T3 doesn't stop, or that can't be read, keeps no other from being stopped.
    for (const { thread, own, accepted } of running) {
      const { instanceId, model } = accepted.model;
      const key = `${instanceId}/${model}`;
      try {
        if (!costs.has(key)) costs.set(key, deps.paidUse(instanceId, model, accepted.price));
        const [used, limit] = await Promise.all([costs.get(key)!, deps.usd(accepted)]);
        const driver = (await providers()).find((entry) => entry.instanceId === instanceId)?.driver;
        unread.delete(thread.id);
        if (!used.unpriced && !atLimit(used, limit, driver) && !deps.meter?.blind(thread.id)) continue;
      } catch (error) {
        swallow(`${thread.id}'s cost`)(error);
        const looks = (unread.get(thread.id) ?? 0) + 1;
        unread.set(thread.id, looks);
        if (looks < UNREAD_LOOKS) continue;
      }
      try {
        const runId = thread.activeRunId ?? thread.latestRunId;
        log(`reserve: ${thread.id} reached the money accepted for ${key}; stopped`);
        // Written down first: a gateway that stops here still knows the answer has to go on.
        if (own && runId && (await store.state()).money[thread.id] !== runId)
          await store.change((saved) => void (saved.money[thread.id] = runId)).catch(swallow(`${thread.id}'s stop`)); // it stops all the same
        await deps.dispatch({ type: "thread.stop", threadId: thread.id, stopDelegatedTasks: true });
      } catch (error) {
        swallow(`${thread.id} wasn't stopped`)(error);
      }
    }
  }
  const moneyDone = (threadId: string) => store.change((saved) => void delete saved.money[threadId]);
  /** Answers stopped by `watchPaid` go on (or wait) once T3 says they ended. What fails here is asked again at the next look. */
  async function afterMoney() {
    for (const [threadId, runId] of Object.entries((await store.state()).money)) {
      const thread = threads.get(threadId);
      if (!thread || busy(thread)) continue;
      if (thread.latestRunId !== runId) {
        await moneyDone(threadId); // another run came: it is over
        continue;
      }
      if (await deps.inRoom(threadId)) continue; // a room's turn asks by itself (`goOn`)
      await thenSend(threadId, async () => {
        const outcome = await handleStop(thread, runId, true);
        const send = outcome === "go" ? await toSend(threadId, (await ownerOf(thread))!.slug, runId) : undefined;
        await moneyDone(threadId);
        return send;
      }).catch(swallow(threadId));
    }
  }

  /** Whether a plan (or the money of a reserve) stopped this run; the shell may say so a moment after the run's own record. */
  async function shellSays(threadId: string, runId: string): Promise<boolean> {
    if (!(await store.settings()).on) return false;
    for (let tries = 0; tries < 10; tries++) {
      const thread = threads.get(threadId);
      if (thread?.latestRunId === runId && !busy(thread))
        return thread.lastErrorClass === "usage_limit" || (await store.state()).money[threadId] === runId;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return false;
  }

  async function threadOrThrow(threadId: string): Promise<{ thread: Shell; owner: ReserveOwner }> {
    const thread = threads.get(threadId);
    const owner = thread ? await ownerOf(thread) : null;
    if (!thread || !owner || (await deps.hidden?.(threadId)))
      throw Object.assign(new Error("not found"), { status: 404 });
    return { thread, owner };
  }

  /**
   * Whether what a person already said goes on is still to go out in a conversation, or in any: what is written there meanwhile goes
   * after it. Told at once, by what is in memory (the gateway reads it as it starts).
   */
  function owing(threadId?: string): boolean {
    const kept = store.now()?.kept ?? {};
    return Object.entries(kept).some(([id, one]) => {
      if (threadId !== undefined && id !== threadId) return false;
      if (!one.yes || !(one.going || waitsForBot(one))) return false;
      return threads.size === 0 || (threads.has(id) && !threads.get(id)!.archivedAt);
    });
  }

  return {
    noticeShell(shell: ShellEvent) {
      if (shell.kind === "thread.removed" && shell.threadId) {
        const id = shell.threadId;
        threads.delete(id);
        lookedAt.delete(id);
        void inBackground(
          serial(id, async () => {
            const known = await store.state();
            // Nothing is written for who never used this.
            if (!Object.values(known).some((map) => !Array.isArray(map) && typeof map === "object" && id in map))
              return;
            await store.change((state) => {
              for (const map of [
                state.moves,
                state.kept,
                state.held,
                state.money,
                state.events,
                state.took,
                state.owed,
                state.told,
                state.said,
              ])
                delete map[id];
            });
          }).catch(swallow(id)),
        );
        return;
      }
      const first = shell.kind === "snapshot";
      for (const thread of first ? (shell.snapshot?.threads ?? []) : shell.thread ? [shell.thread] : []) {
        const before = threads.get(thread.id);
        threads.set(thread.id, thread);
        void inBackground(
          thenSend(thread.id, async () => {
            if (!before) await mend(thread);
            return noticeThread(threads.get(thread.id) ?? thread, before, first);
          }).catch(swallow(thread.id)),
        );
        if (busy(thread) && !(before && busy(before))) void inBackground(meterThem().catch(swallow("money")));
      }
    },
    noticeTasks(next: readonly ReserveTask[]) {
      const before = new Map(tasks.map((task) => [task.id, task.lastRunAt]));
      tasks = next;
      const made = tasksSeen ? next.filter((task) => !before.has(task.id) && !task.threadId) : [];
      tasksSeen = true;
      for (const task of made)
        void inBackground(serial(`task:${task.id}`, () => madeBeside(task)).catch(swallow(`routine ${task.id}`)));
      void inBackground(
        (async () => {
          const state = await store.state();
          for (const task of next) {
            if (!before.has(task.id) || !task.lastRunAt || before.get(task.id) === task.lastRunAt) continue;
            const move = task.threadId ? state.moves[task.threadId] : state.tasks[task.id];
            if (!move) continue;
            const switched = state.events[task.threadId ?? ""]?.findLast((entry) => entry.kind === "switched");
            const percent =
              "percent" in move ? move.percent : switched?.why.kind === "percent" ? switched.why.percent : null;
            const at = Date.parse(task.lastRunAt);
            await store.change(
              (saved) => void saved.runs.push({ taskId: task.id, at, from: move.from, to: move.to, percent }),
            );
            changed();
          }
        })().catch(swallow("routines")),
      );
    },
    /** Everything started by what was noticed is done (the tests'). */
    async idle() {
      while (background.size) await Promise.all(background);
    },
    /**
     * Before a message goes to a conversation. It answers on the model it has when this fails, but for two that aren't sent: people's,
     * on a reserve the isolation doesn't cover (it was turned on meanwhile) that couldn't go back, and one on an account paid by use
     * past its limit, or whose cost can't be read, that couldn't either.
     */
    async beforeAnswer(threadId: string) {
      if (sending.has(threadId)) return;
      let failed = false;
      await serial(threadId, async () => {
        await catchUp(threadId);
        const thread = threads.get(threadId) ?? (await justMade(threadId));
        if (thread) await settle(thread);
      }).catch((error) => {
        failed = true;
        swallow(threadId)(error);
      });
      const move = (await store.state()).moves[threadId];
      // On its way back with the message that is about to go, it isn't there any more.
      if (move && move.next?.kind !== "back" && (await openToPeople(move.bot, threadId, move.to.instanceId)))
        throw Object.assign(new Error("This bot can't answer people right now. Try again in a moment."), {
          status: 409,
        });
      if (move?.limit && failed)
        throw hold("This bot is on an account paid by use that reached its limit. Try again in a moment.");
    },
    /**
     * The next step, once the conversation has the bot's access level: a model that took over is told what was done in apps before.
     * It fails when T3 doesn't take that note, and then the message isn't sent.
     */
    async beforeWork(threadId: string) {
      if (sending.has(threadId)) return;
      await serial(threadId, async () => {
        const thread = threads.get(threadId);
        if (!thread) return;
        await noticeChoice(thread); // T3 failed when it was looked at: what it owes isn't known without that
        await tellCalls(thread);
      }).catch((error) => {
        swallow(threadId)(error);
        throw hold("This bot changed models and couldn't be told what was already done. Try again in a moment.");
      });
    },
    /** The same note for a room, which puts it on top of its own message; `done` once T3 took that. */
    async carry(threadId: string): Promise<{
      text: string;
      /** The message takes the conversation to this one. */
      modelSelection?: ModelSelection;
      /** What answers, when it isn't the bot's own: its words are made only words for that one. */
      model?: ModelSelection;
      done: () => Promise<unknown>;
    } | null> {
      const { owed, moves } = await store.state();
      const to = await headed(threadId);
      const model = to ?? moves[threadId]?.to;
      if (!owed[threadId] && !to) return model ? { text: "", model, done: async () => {} } : null;
      const { work, last } = owed[threadId] ? await untold(threadId) : { work: null, last: undefined };
      return {
        ...(to ? { modelSelection: to } : {}),
        ...(model ? { model } : {}),
        text: work && hasCalls(work) ? await quietFor(threadId, noteText(await withOutputs(work), false), to) : "",
        done: async () => {
          if (to) await arrived(threadId, to);
          if (owed[threadId]) await toldOf(threadId, last);
        },
      };
    },
    /** Whether the reserve deals with an answer a plan stopped, so nobody else says it did. */
    async takes(threadId: string, runId: string): Promise<boolean> {
      return serial(threadId, async () => (await store.state()).took[threadId] === runId);
    },
    /** Before a routine starts by hand or by an event. */
    async beforeRoutine(taskId: string) {
      const task = tasks.find((entry) => entry.id === taskId);
      if (task) await settleRoutine(task).catch(swallow(`routine ${taskId}`));
    },
    /** Whether a stopped answer goes on by itself: now (`until` null) or when a plan is back. Null: it failed. */
    async goesOn(threadId: string, runId: string): Promise<{ until: number | null; waiting: boolean } | null> {
      if (!(await shellSays(threadId, runId))) return null;
      return serial(threadId, async () => {
        const kept = (await store.state()).kept[threadId];
        return kept?.runId === runId ? { until: kept.until, waiting: !kept.going } : null;
      });
    },
    /**
     * A room's member stopped at a limit: `record` notes the message that goes on (so the turn, and whose it is, are known
     * before it runs), then it is sent. "wait": it is kept and goes later. "none": it stays failed.
     */
    async goOn(
      threadId: string,
      runId: string,
      { mayKeep, record }: { mayKeep: boolean; record: (messageId: string) => Promise<void> },
    ): Promise<Outcome> {
      let outcome: Outcome = "none";
      if (!(await shellSays(threadId, runId))) return outcome;
      const attempt = () =>
        thenSend(threadId, async () => {
          const thread = threads.get(threadId);
          if (!thread || (await store.state()).stopped.includes(runId)) return;
          outcome = await handleStop(thread, runId, mayKeep);
          if (outcome !== "none") await record(continueId(runId));
          if (outcome === "go") return toSend(threadId, (await ownerOf(thread))!.slug, runId);
        });
      // The turn asks once: T3 failing for a moment doesn't lose the answer.
      for (let tries = 1; ; tries++) {
        try {
          await attempt();
          break;
        } catch (error) {
          swallow(threadId)(error);
          if ((await store.state()).kept[threadId]?.runId === runId) break; // it is written down: `tick` sends it
          outcome = "none";
          if (tries >= 3) break;
          await new Promise((resolve) => setTimeout(resolve, tries * GO_ON_AGAIN_MS));
        }
      }
      await moneyDone(threadId);
      return outcome;
    },
    /** The model a conversation or a routine is on for now, for the model guard to leave alone, and the one it left. */
    async standIn(id: { threadId: string } | { taskId: string }): Promise<StandIn | null> {
      const state = await store.state();
      const move = "threadId" in id ? state.moves[id.threadId] : state.tasks[id.taskId];
      return move ? { on: move.to, from: move.from } : null;
    },
    /** "Go back now": the conversation is on its own model until the plan really stops. */
    goBack: (threadId: string) =>
      serial(threadId, async () => {
        const { thread } = await threadOrThrow(threadId);
        const move = (await store.state()).moves[threadId];
        if (!move) return;
        if (busy(thread)) throw Object.assign(new Error("busy"), { status: 409, code: "busy" });
        // What was queued there is read after the note, which goes with the change. A room has its note on its own message (`carry`).
        await comeBack(thread, move, "asked", (await deps.inRoom(threadId)) ? { how: "now" } : {});
        await tellCalls(thread);
        await store.change((state) => void (state.held[threadId] = true));
        changed();
      }),
    /** "Cancel the message": it isn't sent when the plan is back. */
    cancel: (threadId: string) =>
      serial(threadId, async () => {
        await threadOrThrow(threadId);
        const waits = (await store.state()).kept[threadId];
        if (!waits || waits.going)
          throw Object.assign(new Error("already sent"), { status: 409, code: "already-sent" });
        await store.change((state) => {
          const kept = state.kept[threadId];
          if (!kept) return;
          delete state.kept[threadId];
          if (kept.cut && waitsForBot(kept)) {
            // The person takes back what they said of a cut answer, and is asked again.
            const { [kept.runId]: _said, ...said } = state.said[threadId] ?? {};
            // One of an earlier run is asked about only because "not" had been said of it.
            state.said[threadId] = kept.cut.of ? { ...said, [kept.cut.of]: "not" } : said;
            delete state.took[threadId];
          }
          const waiting = state.events[threadId]?.find((entry) => entry.id === `wait:${kept.runId}`);
          if (waiting)
            addEvent(state, threadId, {
              id: waiting.id,
              at: now(),
              kind: "cancelled",
              runId: kept.runId,
              from: waiting.from,
              to: waiting.to,
            });
        });
        changed();
      }),
    /** Goes on with an answer whose app call nobody knows the end of, or tries a kept one now. */
    resume: (threadId: string) =>
      thenSend(threadId, async () => {
        const { thread } = await threadOrThrow(threadId);
        const kept = (await store.state()).kept[threadId];
        if (!kept) return;
        if (busy(thread) || (thread.latestRunId && thread.latestRunId !== kept.runId))
          throw Object.assign(new Error("busy"), { status: 409, code: "busy" });
        if (kept.unread) {
          await store.change((state) => void (state.kept[threadId] && (state.kept[threadId].yes = true)));
          const outcome = await handleStop(thread, kept.runId, true);
          return outcome === "go" ? toSend(threadId, kept.bot, kept.runId) : undefined;
        }
        const { unsure: _said, ask: _asked, fails: _fails, ...sure } = kept;
        await store.change((state) => {
          state.kept[threadId] = { ...sure, yes: true };
          const waiting = state.events[threadId]?.find((entry) => entry.id === `wait:${kept.runId}`);
          if (waiting?.kind === "waiting") {
            delete waiting.unsure;
            delete waiting.ask;
          }
        });
        changed();
        return release(threadId); // with neither plan able to answer it waits, as any other
      }),
    /** (section 54) What the newest answer of a conversation of the owner's had done; null while one is going, or when this has it. */
    async cutWork(
      threadId: string,
      /** Asked of T3's window, which is quick, before all of a long conversation is read. */
      worth: (window: StoppedProjection, runId: string) => boolean,
    ): Promise<{ projection: StoppedProjection; work: StoppedWork; runId: string; held?: CutNote } | null> {
      const { thread } = await threadOrThrow(threadId);
      const state = await store.state();
      const runId = thread.latestRunId;
      const kept = state.kept[threadId];
      // Already answered, and waiting for the bot to be back: it is still the last answer, with what the person said.
      const held = kept && kept.runId === runId && waitsForBot(kept) ? kept.cut : undefined;
      if (!runId || busy(thread) || (!held && (kept || state.took[threadId] === runId))) return null;
      if (await deps.inRoom(threadId)) return null; // the room's turn is the room's
      const window = await deps.projection(threadId);
      if (!window || !worth(window, runId)) return null;
      const projection = await deps.whole(threadId);
      if (!projection) return null;
      const work = await workOf(threadId, projection, runId, runsToTell(projection, runId, state.told[threadId]));
      return { projection, work, runId, ...(held ? { held } : {}) };
    },
    /**
     * (section 54) What a person said of an answer that is on its way already, sent or still to be taken by T3, or that waits for its
     * bot to be back (`held`); null for none.
     */
    async cutGoing(threadId: string, runId: string): Promise<{ note: CutNote; held: boolean } | null> {
      await threadOrThrow(threadId);
      const kept = (await store.state()).kept[threadId];
      if (kept?.runId !== runId || !kept.cut || !(kept.going || waitsForBot(kept))) return null;
      return { note: kept.cut, held: waitsForBot(kept) };
    },
    /**
     * (section 54) Sends on an answer that was cut, because a person said so: once, like one a plan stopped. "held": its bot is paused,
     * so it is kept, with what the person said, and goes when the bot is back.
     */
    goOnCut: async (threadId: string, runId: string, cut: CutNote): Promise<"sent" | "held"> => {
      const sent = await thenSend(threadId, async () => {
        const { thread, owner } = await threadOrThrow(threadId);
        const { kept: all, took } = await store.state();
        const kept = all[threadId];
        if (kept?.runId === runId && (kept.going || (kept.cut && waitsForBot(kept)))) return; // pressed twice
        if (kept || took[threadId] === runId || busy(thread) || thread.latestRunId !== runId)
          throw Object.assign(new Error("Something came after this answer."), { status: 409, code: "moved" });
        if (await mustStartOver(owner.slug, threadId))
          throw Object.assign(new Error("This conversation starts over at its next message."), { status: 409 });
        return toSend(threadId, owner.slug, runId, cut);
      });
      const waits = (await store.state()).kept[threadId];
      if (waits?.runId === runId && waitsForBot(waits)) return "held";
      // The clock may have sent it while this one was still reading (`tick`): then it went, with what the person said.
      const taken = async () => {
        const seen = await deps.projection(threadId);
        if (!seen) throw new Error("whether it went can't be read");
        return !!seen.runs?.some((run) => run.userMessageId === continueId(runId));
      };
      // Else a message in line went first: what the person said was about an answer that isn't the last one any more.
      if (!sent && !(await taken()))
        throw Object.assign(new Error("Another message went first, so this wasn't sent."), {
          status: 409,
          code: "overtaken",
        });
      return "sent";
    },
    owing,
    /** Bots may be back: what a person had said goes on, and waited for one, goes now. */
    async botsBack() {
      for (const [id, kept] of Object.entries((await store.state()).kept))
        if (waitsForBot(kept) && !(await botPaused(kept.bot, true)))
          await thenSend(id, () => release(id)).catch(swallow(id));
    },
    /**
     * Before a message that a pause kept goes to a conversation: what the person had said goes on there goes first, being of an answer
     * that came before it. Throws 423 ("not its turn") while that one isn't out.
     */
    async beforeKept(threadId: string) {
      await store.state();
      if (!owing(threadId)) return;
      await thenSend(threadId, () => release(threadId)).catch(swallow(threadId));
      if (owing(threadId)) throw Object.assign(new Error("What was said before it goes first."), { status: 423 });
    },
    /** Whether a model can be chosen as `bot`'s or a plan's reserve now, apart from what the owner has to accept. */
    async problemOf(fromInstance: string | null, choice: ReserveChoice): Promise<ReserveProblem | null> {
      const all = await providers();
      const from = all.find((entry) => entry.instanceId === fromInstance);
      return choiceProblem(from, choice, all, deps.covered());
    },
    providers,
    /** The conversations on their reserve now, for who reads a room and doesn't look after Kinbot. */
    async away(): Promise<ReadonlySet<string>> {
      return new Set(Object.keys((await store.state()).moves));
    },
    /** The run each conversation keeps and answers by itself when a plan is back (not one a person has to look at first). */
    async waits(): Promise<ReadonlyMap<string, string>> {
      return new Map(
        Object.entries((await store.state()).kept).flatMap(([id, kept]) =>
          kept.going || kept.unsure || kept.ask ? [] : [[id, kept.runId]],
        ),
      );
    },
    /** The conversations answering on an account now, or that did since the ledger last looked. */
    async recentOn(instanceId: string): Promise<string[]> {
      const { events } = await store.state();
      const on = (thread: Shell) =>
        parseModelSelection(thread.modelSelection)?.instanceId === instanceId ||
        !!events[thread.id]?.some((entry) => entry.to.instanceId === instanceId);
      return [...threads.values()]
        .filter((thread) => (busy(thread) || recent(thread)) && on(thread))
        .map((thread) => thread.id);
    },
    /** The owner changed something: it holds from the next answer. */
    async setSettings(next: ReserveSettings) {
      const before = await store.settings();
      if (next.on && !before.on) await store.change((state) => void (state.onSince = now()));
      await store.setSettings(next);
      changed();
    },
    async view(): Promise<ReserveView> {
      const [settings, state] = [await store.settings(), await store.state()];
      const out: Record<string, ReserveThread> = {};
      for (const id of new Set([
        ...Object.keys(state.moves),
        ...Object.keys(state.kept),
        ...Object.keys(state.events),
        ...Object.keys(state.owed),
      ])) {
        const move = state.moves[id];
        const kept = state.kept[id];
        const thread = threads.get(id);
        const bot = move?.bot ?? kept?.bot ?? (thread && (await ownerOf(thread))?.slug);
        if (!bot || (await deps.hidden?.(id))) continue;
        out[id] = {
          bot,
          events: state.events[id] ?? [],
          ...(state.took[id] ? { took: state.took[id] } : {}),
          ...(state.owed[id] ? { owes: true as const } : {}),
          ...(move && move.next?.kind !== "go"
            ? {
                on: {
                  from: move.from,
                  to: move.to,
                  since: move.since,
                  renewsAt: move.renewsAt,
                  answers: Math.max(0, move.answers),
                },
              }
            : {}),
          ...(kept && !kept.going && !(kept.cut && waitsForBot(kept))
            ? {
                waiting: {
                  until: kept.until,
                  runId: kept.runId,
                  ...(kept.unsure ? { unsure: kept.unsure } : {}),
                  ...(kept.ask ? { ask: kept.ask } : {}),
                  ...(waitsForBot(kept) ? { yes: true as const } : {}),
                },
              }
            : {}),
        };
      }
      const told = [...Object.values(out).flatMap((thread) => thread.events), ...state.runs];
      const names = (told.length ? await providers() : []).flatMap(({ instanceId, displayName, models }) => {
        const said = new Set(
          told
            .flatMap(({ from, to }) => [from, to])
            .flatMap((one) => (one.instanceId === instanceId ? [one.model] : [])),
        );
        return said.size ? [{ instanceId, displayName, models: models?.filter((model) => said.has(model.slug)) }] : [];
      });
      return { settings, covered: deps.covered(), threads: out, runs: state.runs, names };
    },
    /** Every half minute: plans read again, routines near their time moved, kept messages sent. */
    async tick() {
      await refreshPlans().catch(swallow("plans"));
      for (const task of tasks) {
        const state = await store.state();
        const at = Date.parse(task.nextRunAt ?? "");
        const soon = task.enabled !== false && at > now() && at - now() <= ROUTINE_LEAD_MS;
        const left = !task.threadId && state.tasks[task.id]; // a task never keeps the reserve longer than the plan needs
        if (soon || left) await settleRoutine(task).catch(swallow(`routine ${task.id}`));
      }
      for (const id of chosen.keys())
        await thenSend(id, async () => {
          const thread = threads.get(id);
          return thread ? noticeChoice(thread) : void chosen.delete(id);
        }).catch(swallow(id));
      for (const thread of threads.values())
        if (stoppedAnswer(thread)) await thenSend(thread.id, () => takeStop(thread)).catch(swallow(thread.id));
      for (const [id, move] of Object.entries((await store.state()).moves))
        await serial(id, async () => retime(id, move, await reading(move.from), (await store.settings()).at)).catch(
          swallow(id),
        );
      for (const id of Object.keys((await store.state()).kept))
        await thenSend(id, async () => {
          const thread = threads.get(id);
          const runId = (await store.state()).kept[id]?.runId;
          return thread && runId ? patiently(thread, runId, () => release(id)) : undefined;
        }).catch(swallow(id));
    },
    /** Every few seconds: the money. */
    async watch() {
      const { moves, money } = await store.state();
      if (!Object.keys(moves).length && !Object.keys(money).length) return deps.meter?.follow(new Map());
      await watchPaid().catch(swallow("money"));
      await afterMoney().catch(swallow("money"));
    },
  };
}
export type Reserve = ReturnType<typeof createReserve>;
