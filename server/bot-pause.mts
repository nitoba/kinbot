// Pausing a whole bot (section 54): by an hour, until a day, or until somebody brings it back. While it is paused nothing of it
// starts, and nothing sent to it is lost.
//
// - What Kinbot starts asks first (`guard`, on the gateway's T3 client and on the page's socket: bot-pause-gate.mts). In doubt, no.
// - What T3 starts by itself is its routines, so they are switched off in T3 and read back, as a spend limit does (spend.mts); a run
//   that begins all the same (another program, another bot through T3's own tools) is stopped when it is seen, and its message kept.
// - Work under way is left to finish, or stopped; what waited in a conversation's queue comes out of it and is kept.
// - A kept message is written down before T3 hears of it and erased after T3 took it. Its command id is written before it is sent, so
//   a send whose answer never came is asked again with the same id, which T3 answers without a second message. An id T3 refused is
//   refused for ever: the next try has a new one.
// - Back again, only the owner's own messages in the bot's own chats go out by themselves, one at a time. The rest waits for a person.
// - A routine goes back on only if this pause switched it off and nothing else (a spend limit, its author's access) holds it.
import type { BotPauses, BotPauseView, PauseNotice, PauseRunning } from "../shared/bot-pause.mts";
import { slotTimes } from "../shared/routine-run-state.mts";
import { scheduledIn } from "../shared/scheduled-message.mts";
import { BotPausedError, startOf } from "./bot-pause-gate.mts";
import { createPauseStore, type Kept, type Off, type PauseRecord } from "./bot-pause-store.mts";
import type { BotPauseDeps, Command, Message, PauseTask, PauseThread, Run } from "./bot-pause-types.mts";
import { MEMORY_TIDY_TITLE } from "./memory-tidy.mts";
import { randomUUID } from "node:crypto";
import { isT3Timeout } from "./t3rpc.mts";

const GOING = new Set(["preparing", "starting", "running", "waiting"]);
const BUSY = new Set(["preparing", "starting", "running", "queued"]);
const GONE_KEPT = 500;
const TICK_MS = 15_000;
const CHECK_MS = 30_000;
/** How long one message's answer may hold the next one back. */
const TURN_MS = 30 * 60_000;
const LATE_MS = 60_000;
const TRIES = 3;
/** How long T3 gets to show a run it was asked to start or to stop. */
const SHOW_MS = 2 * 60_000;
const STOP_WAIT_MS = 6_000;
const MAX_KEPT = 500;

const fail = (message: string, status: number) => Object.assign(new Error(message), { status });
const refusedByT3 = (error: unknown) => !isT3Timeout(error) && (error as { cause?: unknown })?.cause !== undefined;

/** The owner's messages on their way out: what is written to that conversation meanwhile goes after them. */
const lined = (one: Kept) => one.state === "go" || one.state === "sending";
/** What a message goes by to T3 once it came back from there: the id it went by before is answered without sending anything. */
const anew = (one: Pick<Kept, "id">) => `${one.id}:kept:${randomUUID()}`;
const goingOut = (command: Command): Command => {
  // It waits its turn in the conversation: what was typed to steer a run that is long over must not steer another.
  const { deliveryIntent: _intent, ...rest } = command;
  return { ...rest, explicitQueue: true, dispatchMode: { type: "queue_after_active" } };
};
const parentOf = (thread: PauseThread) => thread.lineage?.parentThreadId ?? null;
const goes = (thread: PauseThread) =>
  !thread.archivedAt && (GOING.has(thread.activityRunStatus ?? thread.status) || Boolean(thread.activeRunId));
/** The routine a run is of; its message may be out of what T3 gives of a conversation, and its id names it. */
const routineOf = (run: Run, message: Message | undefined) =>
  message ? (message.scheduledTaskId ?? null) : scheduledIn(run.userMessageId);
const continues = (message: Message | undefined) =>
  message?.delegatedCompletion !== undefined ||
  message?.notification !== undefined ||
  (message?.createdBy === "agent" && message.creationSource === "provider");

export function createBotPause(deps: BotPauseDeps) {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? (() => {});
  const wait = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const iso = (at = now()) => new Date(at).toISOString();
  const changed = () => deps.onChange?.();
  const store = createPauseStore(deps.file, log);
  const { load, save } = store;

  /** What is done with T3 for one bot goes one at a time; reading and keeping a message never wait for it. */
  const chains = new Map<string, Promise<unknown>>();
  function work<T>(slug: string, does: () => Promise<T>): Promise<T> {
    const next = (chains.get(slug) ?? Promise.resolve()).then(does, does);
    chains.set(
      slug,
      next.catch(() => {}),
    );
    return next;
  }

  const paused = (slug: string) => {
    const one = store.now()?.bots[slug];
    return one?.phase === "paused" ? one : undefined;
  };
  const anyPaused = () => Object.values(store.now()?.bots ?? {}).some((one) => one.phase === "paused");
  const mine = (slug: string) => (store.now()?.kept ?? []).filter((one) => one.slug === slug);
  const quiet = () => !anyPaused() && store.now()?.kept.some(lined) === false;

  // ---- The gate ----

  /** The commands `pump` is sending now: they are what the gate lets by while the rest of their conversation waits. */
  const releasing = new Set<string>();

  async function heldBy(environmentId: string | null, tag: string, payload: Command): Promise<string | null> {
    await load();
    if (quiet() || releasing.has(String(payload.commandId ?? ""))) return null;
    const start = startOf(tag, payload);
    if (!start) return null;
    const slug = await deps.ownerOf(environmentId, start);
    if (!slug) return null;
    if (paused(slug)) return slug;
    const behind =
      payload.type === "message.dispatch" &&
      payload.createdBy === "user" &&
      mine(slug).some((one) => lined(one) && one.threadId === start.threadId);
    return behind ? slug : null;
  }
  async function guard(environmentId: string | null, tag: string, payload: Command): Promise<void> {
    const slug = await heldBy(environmentId, tag, payload);
    if (slug) throw new BotPausedError(slug, await deps.words(slug, store.now()?.bots[slug]?.until ?? null));
  }

  // ---- Keeping a message ----

  async function put(one: Kept): Promise<void> {
    const s = await load();
    if (s.gone.includes(one.id)) return;
    // Here already: it is said to be kept only once the disk has it, also to who asks while the first is being written.
    if (s.kept.some((kept) => kept.id === one.id)) return save();
    if (s.kept.length >= MAX_KEPT) throw fail("Too many messages are waiting for bots that are paused.", 429);
    s.kept.push(one);
    try {
      await save();
    } catch (error) {
      s.kept = s.kept.filter((kept) => kept !== one);
      throw error;
    }
    changed();
  }
  /** Where a message that comes for a bot now stands: it waits while the bot is paused, and else goes in its turn. */
  const arriving = (slug: string) => (paused(slug) ? ("waiting" as const) : ("go" as const));
  async function drop(one: Kept) {
    const s = await load();
    s.kept = s.kept.filter((kept) => kept !== one);
    s.gone = [...s.gone, one.id].slice(-GONE_KEPT);
    await save();
    changed();
  }

  /** The owner's message from the page, whole. False when it isn't one that can wait. */
  async function keepFromPage(environmentId: string | null, command: Command): Promise<boolean> {
    const { messageId, threadId, text } = command;
    if (typeof messageId !== "string" || typeof threadId !== "string") return false;
    if (typeof text !== "string" || text.trim() === "/compact" || command.createdBy !== "user") return false;
    const slug = await deps.ownerOf(environmentId, { threadId });
    if (!slug) return false;
    await put({
      id: messageId,
      slug,
      kind: "own",
      at: iso(),
      text,
      files: Array.isArray(command.attachments) ? command.attachments.length : 0,
      env: environmentId,
      threadId,
      command,
      commandId: typeof command.commandId === "string" ? command.commandId : messageId,
      state: arriving(slug),
    });
    void pump(slug);
    return true;
  }

  // ---- Making T3 agree ----

  const trouble = new Map<string, NonNullable<BotPauseView["trouble"]>>();
  const finishing = new Map<string, Map<string, string>>();
  /** What was decided of a run, by its id: each is judged once. */
  const allowed = new Set<string>();

  /** Takes a message out of T3's queue and keeps it. Written down first, so a stop in between never loses it. */
  async function takeOut(one: Kept): Promise<void> {
    const runId = one.taking;
    if (!runId) return; // done meanwhile
    const done = async (found: "out" | "ran" | "unsure") => {
      if (found === "ran") {
        const s = await load();
        s.kept = s.kept.filter((kept) => kept !== one);
      } else {
        if (one.room) await deps.heldInRoom?.(one.room.id, one.room.turnId, one.slug);
        delete one.taking;
        if (answering.get(one.slug)?.messageId === one.command?.messageId) answering.delete(one.slug); // nothing answers it now
        one.commandId = anew(one); // T3 let the message go: only a command it hasn't seen brings it back
        if (one.state === "sending") one.state = arriving(one.slug);
        if (found === "unsure") {
          one.ask = true;
          one.state = "waiting";
        }
      }
      await save();
      changed();
    };
    try {
      await deps.dispatch(one.env, { type: "queued-run.cancel", threadId: one.threadId, runId });
      return await done("out");
    } catch (error) {
      if (!refusedByT3(error)) throw error;
    }
    // T3 no longer has it in the queue: it began, or an earlier try took it out and the answer was lost.
    const seen = await deps.projection(one.env, one.threadId!);
    const run = seen?.runs?.find((candidate) => candidate.id === runId);
    if (run?.status === "queued") throw new Error("a message is still in the queue");
    await done(run && run.status !== "cancelled" ? "ran" : "unsure");
  }

  /** The routine's runs that were stopped as they began, so one seen twice is missed once. */
  const stoppedRuns = new Set<string>();
  function noteMissed(slug: string, taskId: string, at: string, count = 1, title = "") {
    const one = store.now()!.bots[slug]!;
    title ||= one.off.find((off) => off.id === taskId)?.title ?? "";
    const known = one.missed.find((missed) => missed.taskId === taskId && missed.state !== "running");
    if (!known) one.missed.push({ taskId, title, at, count, state: "missed" });
    else {
      if (at > known.at) known.at = at;
      known.count += count;
    }
  }

  /** The entry for a message that is already in a conversation of the bot's, by who wrote it; null for one nobody waits for. */
  async function entryFor(
    slug: string,
    env: string | null,
    thread: Pick<PauseThread, "id" | "lineage">,
    message: Message,
    id: string,
  ): Promise<Kept | null> {
    const threadId = thread.id;
    const base = { id, slug, at: iso(), env, state: "waiting" as const };
    const room = await deps.roomTurn?.(thread, message.id);
    if (room === "helper") return null; // the bot's own words to a helper of a room's turn, which is what waits
    if (room)
      return {
        ...base,
        kind: room.private ? "private" : "room",
        text: room.private ? "" : room.text,
        files: 0,
        room: { id: room.id, name: room.name, turnId: room.turnId },
        ...(room.who ? { who: room.who } : {}),
      };
    const sender = message.senderThreadId
      ? await deps.botOfThread?.(message.senderThreadId).catch(() => null)
      : undefined;
    const files = message.attachments ?? [];
    return {
      ...base,
      kind: message.senderThreadId ? "bot" : message.createdBy === "user" ? "own" : "other",
      text: message.text ?? "",
      files: files.length,
      ...(sender ? { who: sender } : {}),
      threadId,
      command: {
        type: "message.dispatch",
        threadId,
        messageId: id,
        text: message.text ?? "",
        attachments: files,
        createdBy: message.createdBy === "user" ? "user" : "agent",
        creationSource: message.createdBy === "user" ? "web" : "server",
        ...(message.senderThreadId ? { senderThreadId: message.senderThreadId } : {}),
      },
      commandId: anew({ id }),
    };
  }
  /** What a message is, once whose it is can be told again. Throws while it can't: nothing of it is shown or sent till then. */
  async function identify(one: Kept): Promise<void> {
    if (!one.from) return;
    const { threadId, messageId } = one.from;
    const seen = await deps.projection(one.env, threadId);
    const message = seen?.messages?.find((candidate) => candidate.id === messageId);
    if (!message) throw new Error("a message that waits can't be read");
    const known = await entryFor(one.slug, one.env, seen?.thread ?? { id: threadId }, message, one.id);
    if (!one.from) return;
    if (!known) return drop(one);
    delete one.from;
    Object.assign(one, known, { at: one.at, state: known.kind === "own" ? arriving(one.slug) : "waiting" });
    await save();
    changed();
  }
  /** Whether the run of a message that was stopped as it began ended without an answer; one that got to its end isn't sent again. */
  async function judge(one: Kept): Promise<void> {
    if (!one.stopped) return;
    const { threadId, runId } = one.stopped;
    const seen = await deps.projection(one.env, threadId);
    const run = seen?.runs?.find((candidate) => candidate.id === runId);
    if (run && (GOING.has(run.status) || run.status === "queued")) throw new Error("what was stopped still goes on");
    if (!one.stopped) return;
    if (run?.status === "completed") return drop(one);
    if (one.room) await deps.heldInRoom?.(one.room.id, one.room.turnId, one.slug);
    delete one.stopped;
    await save();
  }

  /** One conversation of a paused bot with something going on: its queue is taken out, its run is left to finish or stopped. */
  async function lookAt(
    slug: string,
    env: string | null,
    thread: PauseThread,
  ): Promise<"finishing" | "stopped" | null> {
    const seen = await deps.projection(env, thread.id);
    const one = paused(slug);
    if (!one || !seen) return null;
    const messages = new Map((seen.messages ?? []).map((message) => [message.id, message]));
    for (const run of seen.runs ?? []) {
      if (run.status !== "queued" || run.queueHeld) continue;
      const message = messages.get(run.userMessageId ?? "");
      if (continues(message)) continue; // what the work under way asked for comes back to it
      if (message?.createdBy === "agent" && finishing.get(slug)?.has(parentOf(thread) ?? "")) continue; // to its helper
      const routine = routineOf(run, message);
      if (routine) {
        if (!stoppedRuns.has(run.id)) noteMissed(slug, routine, run.requestedAt ?? iso());
        stoppedRuns.add(run.id);
        await save();
        await deps.dispatch(env, { type: "queued-run.cancel", threadId: thread.id, runId: run.id });
        continue;
      }
      if (!message) throw new Error("a queued message can't be read");
      let entry = mine(slug).find((kept) => (kept.command?.messageId ?? kept.id) === message.id);
      if (!entry) {
        const made = await entryFor(slug, env, thread, message, message.id);
        if (!made) {
          await deps.dispatch(env, { type: "queued-run.cancel", threadId: thread.id, runId: run.id });
          continue;
        }
        // It may have waited before, and gone out: in T3's queue it is a message nobody answered yet.
        const s = await load();
        s.gone = s.gone.filter((id) => id !== message.id);
        entry = { ...made, at: run.requestedAt ?? made.at, taking: run.id };
        await put(entry);
      } else {
        entry.taking = run.id;
        await save();
      }
      await takeOut(entry);
    }
    const run = (seen.runs ?? []).findLast((candidate) => GOING.has(candidate.status));
    if (!run) return null;
    const message = messages.get(run.userMessageId ?? "");
    const parent = parentOf(thread);
    const before = Date.parse(run.requestedAt ?? "") <= Date.parse(one.since);
    const ours =
      before ||
      (one.work.includes(thread.id) && continues(message)) ||
      Boolean(parent && finishing.get(slug)?.has(parent) && message?.createdBy !== "user");
    if (ours && one.running === "finish") {
      if (!one.work.includes(thread.id)) {
        one.work.push(thread.id);
        await save();
      }
      allowed.add(run.id);
      return "finishing";
    }
    if (!ours) {
      const routine = routineOf(run, message);
      if (routine) {
        if (!stoppedRuns.has(run.id)) noteMissed(slug, routine, run.requestedAt ?? iso());
        stoppedRuns.add(run.id);
        await save();
      } else if (!message) throw new Error("the message under way can't be read");
      else {
        const id = `${message.id}:again`;
        const entry = await entryFor(slug, env, thread, message, id).catch(
          (error: Error): Kept | null => (
            log(`pause: whose a message is can't be told: ${error.message}`),
            {
              id,
              slug,
              kind: "private",
              at: iso(),
              text: "",
              files: 0,
              env,
              from: { threadId: thread.id, messageId: message.id },
              state: "waiting",
            }
          ),
        );
        if (entry) await put({ ...entry, stopped: { threadId: thread.id, runId: run.id } });
      }
    }
    await deps.dispatch(env, {
      type: "thread.stop",
      threadId: thread.id,
      stopDelegatedTasks: true,
      reason: "The bot is paused",
    });
    return "stopped";
  }

  /** Everything the pause of a bot asks of T3, and what T3 says of it afterwards. Safe to run any time. */
  async function settle(slug: string): Promise<void> {
    if (!paused(slug)) return;
    const found: NonNullable<BotPauseView["trouble"]> = { routines: [], work: 0, unread: false };
    const env = await deps.environmentOf(slug);
    // The routines first: one that fires while the conversations are read is seen there.
    try {
      const on = (await deps.tasks(slug)).filter((task) => task.enabled);
      const one = paused(slug);
      if (!one) return;
      if (on.length) {
        // Written down before T3 is asked: a stop between the two never loses a routine this pause switched off.
        for (const task of on) {
          const entry: Off = {
            id: task.id,
            title: task.title ?? "",
            next: task.nextRunAt ?? null,
            schedule: task.schedule ?? null,
            ...(task.title === MEMORY_TIDY_TITLE ? { quiet: true } : {}),
          };
          const known = one.off.findIndex((off) => off.id === task.id);
          if (known < 0) one.off.push(entry);
          else if (!one.off[known]!.next) one.off[known] = entry;
        }
        one.env = env;
        await save();
        for (const task of on)
          await deps
            .setTaskEnabled(env, task.id, false)
            .catch((error: Error) => log(`pause: couldn't switch off a routine: ${error.message}`));
        const after = await deps.tasks(slug);
        found.routines = after
          .filter((task) => task.enabled)
          .map((task) => ({ id: task.id, title: task.title ?? "", next: task.nextRunAt ?? null }));
      }
    } catch (error) {
      found.unread = true;
      log(`pause: couldn't read ${slug}'s routines: ${(error as Error).message}`);
    }
    try {
      for (const one of mine(slug)) {
        if (one.taking) await takeOut(one);
        if (one.from) await identify(one).catch((error: Error) => log(`pause: ${error.message}`));
      }
      const active = (await deps.threads(slug)).filter(goes);
      // A parent before what it started: whether a helper may finish is its parent's to say.
      active.sort((a, b) => Number(Boolean(parentOf(a))) - Number(Boolean(parentOf(b))));
      finishing.set(slug, new Map());
      const stopped: PauseThread[] = [];
      for (const thread of active)
        try {
          const what = await lookAt(slug, env, thread);
          if (what === "finishing") finishing.get(slug)!.set(thread.id, thread.title ?? "");
          else if (what === "stopped") stopped.push(thread);
        } catch (error) {
          found.work += 1;
          log(`pause: couldn't hold a conversation: ${(error as Error).message}`);
        }
      if (stopped.length) {
        const until = now() + STOP_WAIT_MS;
        let left = stopped.map((thread) => thread.id);
        while (left.length) {
          const threads = await deps.threads(slug);
          left = left.filter((id) => threads.some((thread) => thread.id === id && goes(thread)));
          if (!left.length || now() >= until) break;
          await wait(400);
        }
        found.work += left.length;
      }
      for (const one of mine(slug)) await judge(one).catch((error: Error) => log(`pause: ${error.message}`));
    } catch (error) {
      found.unread = true;
      log(`pause: couldn't read ${slug}'s conversations: ${(error as Error).message}`);
    }
    if (!paused(slug)) return;
    if (found.unread || found.work || found.routines.length) trouble.set(slug, found);
    else trouble.delete(slug);
    checked.set(slug, now());
    changed();
  }
  const checked = new Map<string, number>();
  const asked = new Set<string>();
  /** Looks again, once for however many things say so before it begins. */
  function settleSoon(slug: string) {
    if (asked.has(slug)) return;
    asked.add(slug);
    void work(slug, () => {
      asked.delete(slug);
      return settle(slug);
    }).catch((error: Error) => log(`pause: ${error.message}`));
  }

  // ---- Back again ----

  function countMissed(one: PauseRecord, slug: string, zone: string, end: number) {
    for (const off of one.off) {
      const from = Date.parse(off.next ?? "");
      if (off.quiet || !Number.isFinite(from) || from > end) continue;
      const every = off.schedule?.type === "interval" ? Number(off.schedule.everyMs) : 0;
      const times = off.schedule?.type === "fixed_time" ? slotTimes(off.schedule, zone, from, end) : null;
      const count = every > 0 ? Math.floor((end - from) / every) + 1 : (times?.length ?? 1);
      const last = every > 0 ? from + (count - 1) * every : (times?.at(-1) ?? from);
      noteMissed(slug, off.id, iso(last), Math.max(1, count), off.title);
      off.next = null; // counted: bringing the routine back later counts nothing twice
    }
  }

  async function bringBack(slug: string, byClock: boolean): Promise<void> {
    const zone = await deps.zone().catch(() => "UTC");
    const s = await load();
    const one = paused(slug);
    if (!one) return;
    const due = one.until ? Date.parse(one.until) : NaN;
    one.phase = "back";
    one.endedAt = iso();
    if (byClock && now() - due > LATE_MS) one.late = true;
    countMissed(one, slug, zone, now());
    for (const kept of s.kept) if (kept.slug === slug && kept.kind === "own" && !kept.ask) kept.state = "go";
    await save();
    trouble.delete(slug);
    finishing.delete(slug);
    changed();
    log(`pause: ${slug} is back`);
    await work(slug, () => switchOn(slug)).catch((error: Error) => log(`pause: ${error.message}`));
    void pump(slug);
  }

  /** Switches on again the routines this pause switched off, those nothing else holds. What T3 didn't take stays on the list. */
  async function switchOn(slug: string): Promise<void> {
    const one = store.now()?.bots[slug];
    if (!one || one.phase !== "back") return;
    if (one.off.length) {
      const env = one.gone ? one.gone.env : await deps.environmentOf(slug);
      const tasks = await (one.gone ? deps.tasksOn(env) : deps.tasks(slug));
      for (const off of one.off) {
        if (store.now()?.bots[slug] !== one || one.phase !== "back") return;
        const task = tasks.find((candidate) => candidate.id === off.id);
        // No routines at all is also what T3 says while it starts.
        if (!task && !tasks.length) continue;
        const over = task?.schedule?.type === "once" && !(Date.parse(task.schedule.runAt ?? "") > now());
        if (task && !task.enabled && !over) {
          const may = await deps.mayResume(off.id);
          if (!may) continue;
          try {
            if (may !== "never") await deps.setTaskEnabled(env, off.id, true);
          } catch (error) {
            log(`pause: couldn't switch on a routine: ${(error as Error).message}`);
            continue;
          }
        }
        one.off = one.off.filter((candidate) => candidate !== off);
        await save();
      }
    }
    tidy(slug);
    await save();
    changed();
  }

  /** A pause that is over and has nothing more to do or to show is forgotten. */
  function tidy(slug: string) {
    const one = store.now()?.bots[slug];
    if (one?.phase !== "back" || one.off.length || mine(slug).length) return; // what still goes out may fail, and is shown here then
    if (one.seen || (!one.missed.length && !one.late)) delete store.now()!.bots[slug];
  }

  // ---- What was kept goes out ----

  const answering = new Map<string, { env: string | null; threadId: string; messageId: string; at: number }>();
  const pumping = new Map<string, { done: Promise<void>; again?: Promise<void> }>();

  /** Whether the last message this bot was sent is still being answered. */
  async function answers(slug: string): Promise<boolean> {
    const last = answering.get(slug);
    if (!last) return false;
    if (now() - last.at < TURN_MS) {
      const seen = await deps.projection(last.env, last.threadId).catch(() => undefined);
      const run = seen?.runs?.find((candidate) => candidate.userMessageId === last.messageId);
      // An answer that didn't come isn't "it is done".
      if (seen === undefined || (run ? BUSY.has(run.status) : now() - last.at < 10_000)) return true;
    }
    answering.delete(slug);
    return false;
  }

  async function send(one: Kept): Promise<void> {
    one.commandId ??= one.id;
    const { commandId } = one;
    const command = one.command && { ...goingOut(one.command), commandId };
    /** A pause that came meanwhile took it back from T3: it waits again, whatever became of this try. */
    const takenBack = () => one.taking !== undefined || one.commandId !== commandId;
    one.state = "sending";
    await save(); // before T3 hears of it
    changed();
    let handed = false;
    try {
      if (one.room) await deps.answerInRoom(one.room.id, one.room.turnId, one.slug);
      else {
        releasing.add(command!.commandId);
        try {
          await deps.withAccess(one.slug, one.threadId!, () => {
            handed = true;
            return deps.dispatch(one.env, command!);
          });
        } finally {
          releasing.delete(command!.commandId);
        }
        answering.set(one.slug, {
          env: one.env,
          threadId: one.threadId!,
          messageId: String(one.command!.messageId),
          at: now(),
        });
      }
      if (takenBack()) return;
      return await drop(one);
    } catch (error) {
      if (takenBack()) return;
      if ((error as { status?: number }).status === 423) {
        // Its room is busy with another message: this one's turn hasn't come.
        one.state = "go";
        one.nextAt = now() + 5_000;
        return await save();
      }
      log(`pause: a kept message didn't go: ${(error as Error).message}`);
      one.tries = (one.tries ?? 0) + 1;
      const refused = !handed || refusedByT3(error);
      const seen =
        refused && !one.room ? await deps.projection(one.env, one.threadId!).catch(() => undefined) : undefined;
      if (takenBack()) return;
      if (handed && refused) {
        const { messageId } = one.command!;
        if (seen?.runs?.some((run) => run.userMessageId === messageId)) return drop(one); // it was taken before
        if (seen !== undefined) one.commandId = anew(one);
      }
      // One with no answer keeps its id and its turn: T3 may have it, and the same id is never a second message. One that never
      // left because the bot's machine is away isn't given up either. A refusal is, after a few tries, and at once when its
      // conversation is gone or put away: a person sees it, and the others go on.
      const nowhere = seen === null || Boolean(seen?.thread?.archivedAt ?? seen?.thread?.deletedAt);
      const answered = handed || Boolean(one.room) || seen !== undefined;
      if (refused) one.state = nowhere || (one.tries >= TRIES && answered) ? "failed" : "go";
      const record = store.now()?.bots[one.slug];
      if (one.state === "failed" && record) delete record.seen;
      one.nextAt = now() + Math.min(5 * 60_000, 5_000 * 2 ** (one.tries - 1));
      await save();
      changed();
    }
  }

  /** Sends what has its turn, one message of a bot at a time. */
  function pump(slug: string): Promise<void> {
    const running = pumping.get(slug);
    // What changed since it looked is looked at once more.
    if (running) return (running.again ??= running.done.then(() => pump(slug)));
    const next = (async () => {
      const s = await load();
      for (;;) {
        if (paused(slug) || (await answers(slug))) return;
        const line = mine(slug)
          .filter(lined)
          .toSorted(
            (a, b) => Number(b.state === "sending") - Number(a.state === "sending") || a.at.localeCompare(b.at),
          );
        // In order inside a conversation; one that can't go now doesn't hold the other conversations.
        const heads = new Map(line.toReversed().map((kept) => [kept.room?.id ?? kept.threadId, kept]));
        const one = line.find(
          (kept) => heads.get(kept.room?.id ?? kept.threadId) === kept && (kept.nextAt ?? 0) <= now(),
        );
        if (!one) break;
        if (one.taking || one.stopped) {
          // T3 may still have it, from before the pause: first it is known where it is, or it would be there twice.
          await work(slug, () => (one.taking ? takeOut(one) : judge(one))).catch(async (error: Error) => {
            log(`pause: ${error.message}`);
            one.nextAt = now() + 5_000;
            await save();
          });
          continue;
        }
        await send(one);
      }
      const before = s.bots[slug];
      tidy(slug);
      if (before && !s.bots[slug]) {
        await save();
        changed();
      }
    })()
      .catch((error: Error) => log(`pause: ${error.message}`))
      .finally(() => pumping.delete(slug));
    pumping.set(slug, { done: next });
    return next;
  }

  // ---- What a routine missed ----

  async function runMissed(slug: string, taskId: string): Promise<void> {
    const one = (await load()).bots[slug];
    const missed = one?.missed.find((entry) => entry.taskId === taskId);
    if (!one || !missed) throw fail("Not found", 404);
    if (one.phase !== "back") throw new BotPausedError(slug, await deps.words(slug, one.until));
    if (missed.state === "running") return;
    missed.state = "running";
    missed.startedAt = now();
    await save(); // before T3 hears of it: "Run now" has no id, so a stop here is told by when the routine last ran
    changed();
    try {
      await deps.runTask(slug, taskId);
    } catch (error) {
      if (!refusedByT3(error) && (error as { status?: number }).status === undefined) return; // no answer: `checkRuns` tells
      missed.state = "failed";
      await save();
      changed();
      throw error;
    }
    one.missed = one.missed.filter((entry) => entry !== missed);
    tidy(slug);
    await save();
    changed();
  }

  async function checkRuns(slug: string): Promise<void> {
    const one = store.now()?.bots[slug];
    const waiting = one?.missed.filter((entry) => entry.state === "running") ?? [];
    if (!one || !waiting.length) return;
    const tasks = await deps.tasks(slug);
    for (const missed of waiting) {
      if (now() - (missed.startedAt ?? 0) < 20_000) continue;
      const ran = Date.parse(tasks.find((task) => task.id === missed.taskId)?.lastRunAt ?? "");
      if (ran >= (missed.startedAt ?? 0) - 2_000) one.missed = one.missed.filter((entry) => entry !== missed);
      else if (now() - (missed.startedAt ?? 0) > SHOW_MS) missed.state = "failed";
      else continue;
      tidy(slug);
      await save();
      changed();
    }
  }

  // ---- The clock ----

  let timer: ReturnType<typeof setInterval> | null = null;
  let alarm: ReturnType<typeof setTimeout> | null = null;
  function setAlarm() {
    if (alarm) clearTimeout(alarm);
    alarm = null;
    const next = Math.min(
      ...Object.values(store.now()?.bots ?? {}).map((one) =>
        one.phase === "paused" && one.until ? Date.parse(one.until) : Infinity,
      ),
    );
    if (!timer || !Number.isFinite(next)) return;
    alarm = setTimeout(() => void tick(), Math.min(Math.max(0, next - now()) + 50, 2 ** 31 - 1));
    alarm.unref?.();
  }
  /** The bot is no more: what waited for it goes with it, and the routines this switched off are given back. */
  async function forget(slug: string): Promise<void> {
    const s = await load();
    s.kept = s.kept.filter((one) => one.slug !== slug);
    const one = s.bots[slug];
    if (one) Object.assign(one, { phase: "back", missed: [], seen: true, gone: { env: one.env ?? null } });
    tidy(slug);
    await save();
    changed();
  }
  let ticking: Promise<void> | null = null;
  const tick = () => (ticking ??= round().finally(() => (ticking = null)));
  async function round(): Promise<void> {
    try {
      const s = await load();
      const slugs = new Set([...Object.keys(s.bots), ...s.kept.map((one) => one.slug)]);
      if (!slugs.size) return;
      for (const slug of slugs) {
        if (!s.bots[slug]?.gone && (await deps.gone(slug).catch(() => false))) await forget(slug);
        const one = s.bots[slug];
        if (one?.phase === "paused") {
          if (one.until && Date.parse(one.until) <= now()) await bringBack(slug, true);
          else if (now() - (checked.get(slug) ?? 0) >= CHECK_MS) settleSoon(slug);
          continue;
        }
        if (one?.off.length)
          void work(slug, () => switchOn(slug)).catch((error: Error) => log(`pause: ${error.message}`));
        await checkRuns(slug).catch((error: Error) => log(`pause: ${error.message}`));
        for (const kept of mine(slug))
          if (kept.from) await identify(kept).catch((error: Error) => log(`pause: ${error.message}`));
        void pump(slug);
      }
    } catch (error) {
      log(`pause: ${(error as Error).message}`);
    } finally {
      setAlarm();
    }
  }

  // ---- What the app is shown ----

  const viewOf = (slug: string, one: PauseRecord): BotPauseView => ({
    slug,
    since: one.since,
    until: one.until,
    phase: one.phase,
    finishing: [...(finishing.get(slug) ?? [])].map(([threadId, title]) => ({ threadId, title })),
    trouble: trouble.get(slug) ?? null,
    ...(one.endedAt ? { endedAt: one.endedAt } : {}),
    ...(one.late ? { late: true } : {}),
    kept: keptViews(slug),
    missed: one.missed.map(({ startedAt: _startedAt, ...missed }) => missed),
    held: one.off.map(({ id }) => id),
  });
  const keptViews = (slug: string): BotPauseView["kept"] =>
    mine(slug)
      .toSorted((a, b) => a.at.localeCompare(b.at))
      .map((one) => ({
        id: one.id,
        kind: one.kind,
        at: one.at,
        text: one.kind === "private" ? "" : one.text, // also of one nobody can tell whose it is
        files: one.files,
        ...(one.threadId && one.kind !== "private" ? { threadId: one.threadId } : {}),
        ...(one.room && one.kind !== "private" ? { room: { id: one.room.id, name: one.room.name } } : {}),
        ...(one.who && one.kind !== "private" ? { who: one.who } : {}),
        state: lined(one) ? "going" : one.state === "failed" ? "failed" : "waiting",
      }));

  const keptOf = async (slug: string, id: string) => {
    const one = (await load()).kept.find((kept) => kept.slug === slug && kept.id === id);
    if (!one) throw fail("Not found", 404);
    return one;
  };

  return {
    load,
    quiet,
    guard,
    keepFromPage,
    settle: (slug: string) => work(slug, () => settle(slug)),
    tick,
    pump,
    start() {
      if (timer) return;
      timer = setInterval(() => void tick(), deps.tickMs ?? TICK_MS);
      timer.unref?.();
      void tick();
    },
    close() {
      if (timer) clearInterval(timer);
      if (alarm) clearTimeout(alarm);
      timer = alarm = null;
    },

    /** Whether the bot is paused now, for who asks before it starts something. Throws when the pauses can't be read. */
    async paused(slug: string): Promise<PauseNotice | null> {
      await load();
      const one = paused(slug);
      return one ? { slug, until: one.until } : null;
    },
    /** Whether a routine may run: its bot isn't paused. False when whose it is can't be told while one is. */
    async mayRun(taskId: string): Promise<boolean> {
      await load().catch(() => null);
      const state = store.now();
      if (!state) return false;
      if (!anyPaused()) return true;
      if (Object.values(state.bots).some((one) => one.phase === "paused" && one.off.some((off) => off.id === taskId)))
        return false;
      const slug = await deps.ownerOf(null, { taskId }).catch(() => undefined);
      return slug !== undefined && !(slug && paused(slug));
    },

    /** Pauses a bot, or changes the pause it has (its end, or "stop now"). */
    async pause(slug: string, { until, running }: { until: string | null; running: PauseRunning }) {
      if (until !== null && !(Date.parse(until) > now())) throw fail("Pick a time that is still to come.", 400);
      const s = await load();
      const before = s.bots[slug];
      const next: PauseRecord =
        before?.phase === "paused"
          ? { ...before, until, running }
          : {
              since: iso(),
              until,
              running,
              phase: "paused",
              work: [],
              off: before?.off ?? [],
              missed: before?.missed ?? [],
            };
      s.bots[slug] = next;
      // What was on its way out waits again; one T3 may have goes on being asked about.
      for (const kept of s.kept) if (kept.slug === slug && kept.state === "go") kept.state = "waiting";
      try {
        await save();
      } catch (error) {
        if (before) s.bots[slug] = before;
        else delete s.bots[slug];
        throw error;
      }
      setAlarm();
      changed();
      await work(slug, () => settle(slug));
      return this.view(slug);
    },
    /** Tries again what the pause couldn't do. */
    async retry(slug: string) {
      if (!paused(slug)) throw fail("Not found", 404);
      await work(slug, () => settle(slug));
      return this.view(slug);
    },
    async resume(slug: string) {
      await load();
      if (!paused(slug)) throw fail("The bot isn't paused.", 409);
      await bringBack(slug, false);
      setAlarm();
      return this.view(slug);
    },

    /** A person's message in a room or a private chat, for a member that is paused. */
    keepInRoom: (
      slug: string,
      room: { id: string; name: string; turnId: string; private?: boolean },
      message: { text: string; files: number; who?: string; at: string },
    ) =>
      put({
        id: `room:${room.id}:${room.turnId}:${slug}`,
        slug,
        kind: room.private ? "private" : "room",
        at: message.at,
        text: room.private ? "" : message.text.slice(0, 2_000),
        files: message.files,
        ...(message.who && !room.private ? { who: message.who } : {}),
        env: null,
        room: { id: room.id, name: room.private ? "" : room.name, turnId: room.turnId },
        state: arriving(slug),
      }).then(() => void pump(slug)),
    /** A whole message for one of the bot's conversations: the owner's from a chat app (`who`: which), or one of Kinbot's own. */
    keepCommand: (slug: string, who: string | null, env: string | null, command: Command) =>
      put({
        id: String(command.messageId),
        slug,
        ...(who ? { kind: "channel", who } : { kind: "other" }),
        at: iso(),
        text: String(command.text ?? ""),
        files: Array.isArray(command.attachments) ? command.attachments.length : 0,
        env,
        threadId: String(command.threadId),
        command,
        commandId: String(command.commandId ?? command.messageId),
        state: arriving(slug), // the bot may be back, with older messages still going out: it goes after them
      }).then(() => void pump(slug)),
    /** Where a kept message stands, for who waits for its answer: still here, or taken away by a person. */
    async standing(id: string): Promise<"kept" | "gone" | null> {
      const s = await load();
      return s.kept.some((one) => one.id === id) ? "kept" : s.gone.includes(id) ? "gone" : null;
    },

    async remove(slug: string, id: string) {
      const one = await keptOf(slug, id).catch(() => null);
      // On its way to T3, or already there: taking it back is no longer Kinbot's.
      if (!one || one.state === "sending") throw Object.assign(fail("It was already sent.", 409), { code: "sent" });
      if (one.taking) throw fail("Try again in a moment.", 409);
      await drop(one);
      tidy(slug);
      await save();
      return this.view(slug);
    },
    /** "Answer": this one goes out now, or in its turn. */
    async answer(slug: string, id: string) {
      const one = await keptOf(slug, id);
      if (paused(slug)) throw new BotPausedError(slug, await deps.words(slug, paused(slug)!.until));
      await identify(one).catch(() => {
        throw fail("Whose message this is can't be read right now. Try again in a moment.", 409);
      });
      if (!lined(one)) {
        one.state = "go";
        one.tries = 0;
        delete one.nextAt;
        await save();
        changed();
      }
      void pump(slug);
      return this.view(slug);
    },
    async runMissed(slug: string, taskId: string) {
      await runMissed(slug, taskId);
      return this.view(slug);
    },
    /** "Do it all now": the routines once each, and every message in its turn. */
    async doAll(slug: string) {
      const one = (await load()).bots[slug];
      if (!one || one.phase !== "back") throw fail("Not found", 404);
      for (const kept of mine(slug))
        if (!lined(kept) && !kept.from) Object.assign(kept, { state: "go", tries: 0, nextAt: undefined });
      await save();
      void pump(slug);
      const failed: unknown[] = [];
      for (const { taskId, state: at } of one.missed)
        if (at !== "running") await runMissed(slug, taskId).catch((error) => failed.push(error));
      if (failed.length) log(`pause: ${failed.length} routine(s) didn't start`);
      return this.view(slug);
    },
    /** "Leave it": what was missed and what waited for a yes goes. The owner's own messages still go out. */
    async leave(slug: string) {
      const s = await load();
      const one = s.bots[slug];
      if (!one || one.phase !== "back") throw fail("Not found", 404);
      const dropped = mine(slug).filter((kept) => !lined(kept));
      s.kept = s.kept.filter((kept) => !dropped.includes(kept));
      s.gone = [...s.gone, ...dropped.map((kept) => kept.id)].slice(-GONE_KEPT);
      one.missed = [];
      one.seen = true;
      tidy(slug);
      await save();
      changed();
      return this.view(slug);
    },

    async view(slug: string): Promise<BotPauseView | null> {
      const one = (await load()).bots[slug];
      return one && !(one.phase === "back" && one.seen) ? viewOf(slug, one) : null;
    },
    async views(): Promise<BotPauses> {
      const s = await load();
      return {
        bots: Object.entries(s.bots).flatMap(([slug, one]) =>
          one.phase === "back" && one.seen ? [] : [viewOf(slug, one)],
        ),
      };
    },
    async notices(): Promise<PauseNotice[]> {
      const s = await load();
      return Object.entries(s.bots).flatMap(([slug, one]) =>
        one.phase === "paused" ? [{ slug, until: one.until }] : [],
      );
    },

    /** T3's word on its conversations: a run that began while its bot is paused is looked at now. */
    noticeShell(event: { kind?: string; thread?: PauseThread; snapshot?: { threads?: PauseThread[] } | null }) {
      if (!anyPaused()) return;
      const list = event.kind === "snapshot" ? (event.snapshot?.threads ?? []) : event.thread ? [event.thread] : [];
      for (const thread of list) {
        const ended = [...finishing].find(([, threads]) => threads.has(thread.id));
        if (ended && !goes(thread)) {
          settleSoon(ended[0]); // it finished: what waited behind it, and whether the bot is at rest, is read now
          continue;
        }
        if (!goes(thread) || (thread.activeRunId && allowed.has(thread.activeRunId))) continue;
        void deps
          .ownerOf(null, { threadId: thread.id, projectId: thread.projectId ?? undefined })
          .then((slug) => {
            if (slug && paused(slug)) settleSoon(slug);
          })
          .catch((error: Error) => log(`pause: ${error.message}`));
      }
    },
    /** T3's list of routines: one a paused bot has on (a new one, or one switched on elsewhere) goes off. */
    noticeTasks(tasks: readonly PauseTask[]) {
      if (!anyPaused()) return;
      for (const task of tasks) {
        if (!task.enabled) continue;
        void deps
          .ownerOf(null, { taskId: task.id })
          .then((slug) => {
            if (slug && paused(slug)) settleSoon(slug);
          })
          .catch(() => {});
      }
    },
  };
}
export type BotPause = ReturnType<typeof createBotPause>;
