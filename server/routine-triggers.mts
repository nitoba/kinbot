// Routines that start when something happens (shared/routine-triggers.mts says how T3 sees them): this keeps what each one watches,
// looks at it, and calls the routine once for each thing that happened.
//
// - Only a person's words count for a silence. What bots say doesn't, nor what a routine sent: so a routine can't set itself off.
// - What is about to run is on disk before T3 is called and leaves when T3 took it. A gateway that stops in between calls again with
//   the same key, and T3 runs one key once.
// - Everything is asked again when it is about to run: whether the routine is on, whether a spending limit or its author's rights
//   hold it, whether the bot is still in the room and that person may still read it.
// - Turned off and on again, a routine starts from then: what happened meanwhile is past.
// - What people wrote goes as the call's data, marked quiet (prompt-words.mts) and short, never in the routine's own words.
// - An app is looked at every five minutes (app-watch.mts): what came since the last look is one run, whatever its number. A look that
//   fails is made again later and later, from where the last one was, and the page says so.
// The file holds ids and times. Of what came in an app, its words are there only until T3 took them; the titles of the last run stay.
//   GET    /api/routine-triggers                 -> { triggers: { <routine id>: TriggerView } }
//   GET    /api/routine-triggers/rooms?bot=      -> { rooms: TriggerRoom[] }
//   POST   /api/routine-triggers/look            { bot, trigger }                 -> TriggerView, of a form not saved yet; with `preview` for an app
//   GET    /api/routine-triggers/accounts?bot=   -> { accounts: WatchableAccount[] }
//   PUT    /api/routine-triggers/<id>            { bot, trigger, answer? }        -> TriggerView
//   DELETE /api/routine-triggers/<id>            -> { ok }
//   POST   /api/routine-triggers/<id>/check      -> TriggerView                   ("Try now": looks at the app now)
//   POST   /api/routine-triggers/<id>/run        -> { ok }                        ("Run now")
import { randomUUID } from "node:crypto";
import { promises as fs, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import {
  causeKind,
  LOOK_EVERY_MIN,
  parseAnswer,
  parseTrigger,
  quietState,
  RUNS_PER_HOUR,
  TRIGGER_SCHEDULE,
  withTriggerTail,
  type AppPreview,
  type AppTrigger,
  type LastWord,
  type QuietTrigger,
  type RoutineTrigger,
  type RunCause,
  type TriggerAnswer,
  type TriggerProblem,
  type TriggerRoom,
  type TriggerView,
} from "../shared/routine-triggers.mts";
import { AppWatchError, itemsText, type AppItem, type AppState, type AppWatch } from "./app-watch.mts";
import type { RoutineHistoryRow, RoutineTask } from "./routine-history.mts";
import { replaceFile } from "./safe-write.mts";

/** A routine as T3 lists it, whole: what is sent back when something of it must change. */
export type TriggerTask = RoutineTask & Record<string, unknown> & { prompt?: string; webhook?: { path?: unknown } };
export type WatchedRoom = {
  id: string;
  name: string;
  people: number;
  /** The bots in it, with the conversation each has there. */
  members: readonly { slug: string; threadId?: string | null }[];
  last: LastWord | null;
};
type Pending = {
  key: string;
  at: number;
  cause: RunCause;
  /** Of a silence: since when. */
  since: number | null;
  tries: number;
  nextAt: number;
  /** Of an app: what came. */
  about?: string;
  titles?: string[];
};
/** Where the looks at an app are. */
type Looking = {
  state: AppState | null;
  lastLook: number | null;
  nextAt: number;
  failed?: { at: number; tries: number };
  last?: { at: number; count: number; titles: string[] };
};
type Stored = {
  bot: string;
  trigger: RoutineTrigger;
  answer: TriggerAnswer | null;
  place: string;
  /** Since when it watches, as it is now. */
  armedAt: number;
  /** T3 has it off. */
  off?: true;
  ran?: { since: number; at: number };
  pending?: Pending;
  app?: Looking;
  /** The runs started, newest last. */
  fires: { at: number; cause: RunCause; /** When its answer came. */ ended?: number }[];
  /** The runs whose answer is in the room already. */
  shown: string[];
};
type State = { version: 1; triggers: Record<string, Stored> };

export type TriggerDeps = {
  file: string;
  /** A room as it is now; null when there is none. Throws when it can't be read. */
  room: (id: string) => Promise<WatchedRoom | null>;
  rooms: () => Promise<readonly WatchedRoom[]>;
  /** The bot's own chat: its conversation and the last thing a person wrote there. */
  chat: (slug: string) => Promise<{ threadId: string | null; last: LastWord | null }>;
  /** What was said in a room after a moment, as lines a bot reads; "" when nothing. */
  said: (roomId: string, since: number) => Promise<string>;
  /** The conversation the bot has in a room, made when it has none yet. */
  roomThread: (roomId: string, slug: string) => Promise<string>;
  /** Text nothing in is acted on when a prompt has it (prompt-words.mts), for this bot. */
  quiet: (slug: string, text: string) => Promise<string>;
  knowsBot: (slug: string) => Promise<boolean>;
  /** T3's routines asked now. */
  freshTasks: () => Promise<readonly TriggerTask[]>;
  upsert: (task: Record<string, unknown>) => Promise<unknown>;
  /** Calls the routine's address at T3 with this body, in the bot's turn on that conversation: the answer's status. */
  call: (task: TriggerTask, slug: string, body: { key: string; about: string }) => Promise<number>;
  mayRun: (id: string) => Promise<boolean>;
  /** The person a routine runs for, null for the server owner's. Throws when it can't be told. */
  author: (id: string) => { personId: string; name: string } | null;
  /** Whether a person may read a room now. Throws when it can't be told. */
  mayRead: (personId: string, roomId: string) => Promise<boolean>;
  /** Looks at the bots' connected apps. */
  watch: Pick<AppWatch, "accounts" | "begin" | "look" | "preview">;
  /** Whether a person may use the owner's apps through this bot. */
  mayUseApps: (personId: string, slug: string) => boolean;
  /** What must not be shown, taken out of a text (secret-mask.mts). */
  mask?: (text: string) => string;
  /** Puts what a run answered in the room. */
  publish: (
    roomId: string,
    run: { slug: string; taskId: string; title: string; runId: string; at: string },
  ) => Promise<void>;
  onChange?: () => void;
  now?: () => number;
  tickMs?: number;
  log?: (line: string) => void;
};

/** The last thing a person typed in each chat, read from T3 only when the conversation changed. */
export function createChatWords({
  shell,
  projection,
}: {
  shell: () => Promise<{ threads?: readonly { id: string; updatedAt?: string | null }[] | null }>;
  projection: (threadId: string) => Promise<unknown>;
}) {
  const read = new Map<string, { stamp: string; last: LastWord | null }>();
  return async (threadId: string): Promise<LastWord | null> => {
    const stamp = (await shell()).threads?.find((thread) => thread.id === threadId)?.updatedAt ?? "";
    const known = read.get(threadId);
    if (known && stamp && known.stamp === stamp) return known.last;
    const last = lastTyped((await projection(threadId)) as TypedThread);
    read.set(threadId, { stamp, last });
    return last;
  };
}
type TypedItem = {
  id?: unknown;
  type?: unknown;
  messageId?: unknown;
  createdBy?: unknown;
  scheduledTaskId?: unknown;
  startedAt?: unknown;
  updatedAt?: unknown;
};
export type TypedThread = { messages?: TypedItem[] | null; turnItems?: TypedItem[] | null } | null;
/** What a person typed last: not a routine's message, nor one a bot or Kinbot sent. */
export function lastTyped(seen: TypedThread): LastWord | null {
  const messages = new Map((seen?.messages ?? []).map((message) => [message.id, message]));
  let last: LastWord | null = null;
  for (const item of seen?.turnItems ?? []) {
    if (item.type !== "user_message") continue;
    const message = messages.get(item.messageId ?? item.id);
    if ((message?.createdBy ?? item.createdBy) !== "user" || message?.scheduledTaskId || item.scheduledTaskId) continue;
    const at = Date.parse(String(item.startedAt ?? item.updatedAt ?? ""));
    if (Number.isFinite(at) && (!last || at > last.at)) last = { id: String(item.messageId ?? item.id), at };
  }
  return last;
}
/** The newest lines that fit in what a routine is handed. */
export function clipLines(lines: readonly string[], max = 6_000): string {
  const kept: string[] = [];
  let size = 0;
  for (const line of lines.toReversed()) {
    size += line.length + 1;
    if (size > max) break;
    kept.unshift(line);
  }
  return kept.join("\n");
}

const HOUR_MS = 3_600_000;
const FIRES_KEPT = 200;
/** A call T3 didn't take is made again after this, twice as long each time, and given up when the silence is past. */
const RETRY_MS = 30_000;
const GIVE_UP_MS = 30 * 60_000;
const LOOK_MS = LOOK_EVERY_MIN * 60_000;
const LOOK_MAX_MS = HOUR_MS;
/** What the account did this long after a run started is the routine's, when nobody said the run was over. */
const RUN_MS = 30 * 60_000;
/** A routine missing from T3's list this long, while others are there, is gone. */
const FORGET_MS = 10 * 60_000;
const ID = /^[\w:%.-]{1,600}$/;
const fail = (message: string, status = 400) => Object.assign(new Error(message), { status });
const triggerIn = (value: unknown): RoutineTrigger => {
  const parsed = parseTrigger(value);
  if (!parsed) throw fail("Send what the routine waits for.");
  return parsed;
};
const same = (one: unknown, other: unknown) => JSON.stringify(one) === JSON.stringify(other);

export function createRoutineTriggers({
  file,
  room,
  rooms,
  chat,
  said,
  roomThread,
  quiet,
  knowsBot,
  freshTasks,
  upsert,
  call,
  mayRun,
  author,
  mayRead,
  publish,
  watch,
  mayUseApps,
  mask = (text) => text,
  onChange = () => {},
  now = Date.now,
  tickMs = 15_000,
  log = () => {},
}: TriggerDeps) {
  let state: State = { version: 1, triggers: {} };
  let broken = false;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as State;
    if (parsed?.version !== 1 || !parsed.triggers || typeof parsed.triggers !== "object")
      throw new Error("not a routine triggers file");
    for (const [id, one] of Object.entries(parsed.triggers)) {
      const trigger = parseTrigger(one?.trigger);
      if (!trigger || typeof one.bot !== "string" || !Number.isFinite(one.armedAt)) continue;
      state.triggers[id] = {
        ...one,
        trigger,
        answer: parseAnswer(one.answer),
        fires: Array.isArray(one.fires) ? one.fires : [],
        shown: Array.isArray(one.shown) ? one.shown : [],
      };
    }
  } catch (error) {
    // Nothing is watched and nothing is written over: the routines stay in T3, and saving one says why it can't.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      broken = true;
      log(`routine triggers: couldn't read (${(error as Error).message})`);
    }
  }
  let writes: Promise<void> = Promise.resolve();
  const save = () => {
    const snapshot = `${JSON.stringify(state, null, 2)}\n`;
    writes = writes
      .catch(() => {})
      .then(async () => {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await replaceFile(file, snapshot, 0o600);
      });
    return writes;
  };

  let tasks: readonly TriggerTask[] = [];
  const missing = new Map<string, number>();
  const views = new Map<string, Pick<TriggerView, "quiet" | "problem">>();
  const NOTHING = { quiet: null, problem: null };
  /** When a last word was first seen here: a clock that jumps back must not hold a silence for hours. */
  const seen = new Map<string, { id: string; at: number }>();
  let timer: ReturnType<typeof setInterval> | null = null;

  const botOf = async (slug: unknown) => {
    if (typeof slug !== "string" || !(await knowsBot(slug))) throw fail("Bot not found", 404);
    return slug;
  };
  const taskOf = (id: string) => tasks.find((task) => task.id === id);
  /** Whether T3 still has it as Kinbot made it: changed to a time of day there, or by its bot, its trigger rests. */
  const watched = (task: TriggerTask | undefined): task is TriggerTask => task?.schedule?.type === "webhook";

  const heard = (key: string, last: LastWord | null): LastWord | null => {
    if (!last) return null;
    const before = seen.get(key);
    if (before?.id !== last.id) seen.set(key, { id: last.id, at: Math.min(last.at, now()) });
    return { id: last.id, at: seen.get(key)!.at };
  };

  /** What it watches as it is now: the last word there, and what is in the way. */
  async function look(
    bot: string,
    { where }: QuietTrigger,
    person: { personId: string; name: string } | null,
  ): Promise<{ last: LastWord | null; problem: TriggerProblem | null; name: string }> {
    if (where.type === "chat") {
      // The bot's own chat is the owner's: nobody else reads it.
      if (person) return { last: null, problem: { why: "no-access", name: person.name }, name: "" };
      const { last } = await chat(bot);
      return { last: heard(`chat:${bot}`, last), problem: null, name: "" };
    }
    const found = await room(where.id);
    if (!found) return { last: null, problem: { why: "gone" }, name: "" };
    if (!found.members.some((member) => member.slug === bot))
      return { last: null, problem: { why: "bot-left" }, name: found.name };
    if (person && !(await mayRead(person.personId, where.id)))
      return { last: null, problem: { why: "no-access", name: person.name }, name: found.name };
    return { last: heard(`room:${where.id}`, found.last), problem: null, name: found.name };
  }

  const show = (id: string, next: Pick<TriggerView, "quiet" | "problem">) => {
    if (same(views.get(id), next)) return;
    views.set(id, next);
    onChange();
  };

  /** The routine in T3 as its trigger needs it: called by Kinbot alone, with the place for the data, answering where it was asked. */
  async function fit(id: string, one: Stored): Promise<TriggerTask> {
    const task = (await freshTasks()).find((candidate) => candidate.id === id);
    if (!task) throw fail("Routine not found", 404);
    const threadId =
      one.answer?.type === "room"
        ? await roomThread(one.answer.id, one.bot)
        : one.answer?.type === "chat"
          ? ((await chat(one.bot)).threadId ?? task.threadId)
          : task.threadId;
    const schedule = task.schedule as Record<string, unknown> | null | undefined;
    if (
      threadId === task.threadId &&
      task.prompt === withTriggerTail(task.prompt ?? "", one.trigger.kind) &&
      schedule?.type === "webhook" &&
      same(schedule.dedupe, TRIGGER_SCHEDULE.dedupe)
    )
      return task;
    const kept = ["title", "projectId", "workspaceStrategy", "modelSelection", "runtimeMode", "interactionMode"];
    await upsert({
      ...Object.fromEntries([...kept, "createdBy", "creationSource", "threadMode"].map((key) => [key, task[key]])),
      id,
      requireExisting: true,
      commandId: randomUUID(),
      enabled: task.enabled === true,
      prompt: withTriggerTail(task.prompt ?? "", one.trigger.kind),
      schedule: TRIGGER_SCHEDULE,
      threadId: threadId ?? null,
      ...(threadId !== task.threadId ? { threadMode: "continue" } : {}),
    });
    const after = (await freshTasks()).find((candidate) => candidate.id === id);
    if (!after) throw fail("Routine not found", 404);
    return after;
  }

  /** Since when a run's data is: the run before, or the start of the day it covers when there was none. */
  const sinceLast = (one: Stored) => one.ran?.at ?? now() - 24 * HOUR_MS;

  async function about(one: Stored, { where }: QuietTrigger): Promise<string> {
    // In its own chat the bot has read all of it.
    const lines = where.type === "room" ? await said(where.id, sinceLast(one)) : "";
    return lines ? quiet(one.bot, lines) : "(nothing to add: it was said in this conversation)";
  }

  const recent = (one: Stored) => one.fires.filter((fire) => now() - fire.at < HOUR_MS && fire.at <= now());
  const note = (one: Stored, cause: RunCause) => {
    one.fires = [...one.fires, { at: now(), cause }].slice(-FIRES_KEPT);
  };

  /** Calls the routine for what is pending. T3 took it, or it stays for later. */
  async function deliver(id: string, one: Stored, pending: Pending) {
    const task = await fit(id, one);
    const words = one.trigger.kind === "quiet" ? await about(one, one.trigger) : (pending.about ?? "");
    const status = await call(task, one.bot, { key: pending.key, about: words });
    if (state.triggers[id] !== one) return;
    if (status >= 200 && status < 300) {
      if (pending.since !== null) one.ran = { since: pending.since, at: now() };
      note(one, pending.cause);
      if (one.app && pending.titles)
        one.app.last = { at: now(), count: pending.cause.count ?? pending.titles.length, titles: pending.titles };
      delete one.pending;
      log(`routine trigger: ${id} started (${pending.cause.kind})`);
    } else if (status === 409)
      delete one.pending; // Turned off meanwhile
    else throw fail(`T3 answered ${status}`, 502);
    await save();
    onChange();
  }
  async function attempt(id: string, one: Stored, pending: Pending) {
    try {
      await deliver(id, one, pending);
    } catch (error) {
      if (one.pending !== pending) return;
      // A silence is past by then. What came in an app waits for as long as it takes.
      if (pending.since !== null && now() - pending.at > GIVE_UP_MS) delete one.pending;
      else {
        pending.nextAt = now() + RETRY_MS * 2 ** Math.min(pending.tries, 5);
        pending.tries += 1;
      }
      log(`routine trigger: couldn't start ${id} (${(error as Error).message})`);
      await save();
    }
  }

  async function step(id: string, one: Stored) {
    const task = taskOf(id);
    if (!watched(task)) return;
    if (one.trigger.kind === "app") return stepApp(id, one, one.trigger, task);
    const { trigger } = one;
    let person: ReturnType<typeof author>;
    let found: Awaited<ReturnType<typeof look>>;
    try {
      person = author(id);
      found = await look(one.bot, trigger, person);
    } catch (error) {
      log(`routine trigger: couldn't look for ${id} (${(error as Error).message})`);
      return show(id, { quiet: null, problem: { why: "unreadable" } });
    }
    if (state.triggers[id] !== one) return;
    if (found.name && found.name !== one.place) {
      one.place = found.name;
      await save();
    }
    if (found.problem) {
      if (one.pending) {
        delete one.pending;
        await save();
      }
      return show(id, { quiet: null, problem: found.problem });
    }
    const at = now();
    const stands = quietState(found.last, { minutes: trigger.minutes, armedAt: one.armedAt, ran: one.ran ?? null }, at);
    // Somebody wrote before T3 took the call: that silence is over.
    if (one.pending && one.pending.since !== found.last?.at) {
      delete one.pending;
      await save();
    }
    show(id, {
      quiet:
        stands.state === "due" ? { state: "counting", since: stands.since, dueAt: new Date(at).toISOString() } : stands,
      problem: null,
    });
    if (task.enabled !== true || task.blockedByPolicy) return;
    if (one.pending) {
      if (at >= one.pending.nextAt && (await mayRun(id))) await attempt(id, one, one.pending);
      return;
    }
    if (stands.state !== "due" || recent(one).length >= RUNS_PER_HOUR || !(await mayRun(id))) return;
    const since = found.last!.at;
    one.pending = { key: `quiet:${since}`, at, cause: { kind: "quiet" }, since, tries: 0, nextAt: at };
    await save();
    await attempt(id, one, one.pending);
  }

  /** What stands in the way of a look at an app, as the page says it. */
  const problemOf = (error: AppWatchError, looking: Looking): TriggerProblem =>
    error.why === "failed"
      ? {
          why: "look-failed",
          at: new Date(looking.failed!.at).toISOString(),
          nextAt: new Date(looking.nextAt).toISOString(),
        }
      : error.why === "signed-out"
        ? { why: "signed-out", since: looking.lastLook ? new Date(looking.lastLook).toISOString() : null }
        : { why: error.why };

  /** An app is looked at when its time comes, and what came is one run. */
  async function stepApp(id: string, one: Stored, trigger: AppTrigger, task: TriggerTask) {
    const person = author(id);
    if (person && !mayUseApps(person.personId, one.bot))
      return show(id, { quiet: null, problem: { why: "app-person", name: person.name } });
    if (task.enabled !== true || task.blockedByPolicy) return show(id, NOTHING);
    if (one.pending) {
      if (now() >= one.pending.nextAt && (await mayRun(id))) await attempt(id, one, one.pending);
      return;
    }
    const looking = (one.app ??= { state: null, lastLook: null, nextAt: 0 });
    // Held, or over its runs for the hour: it isn't looked at, so what comes meanwhile is found by the next look.
    if (now() < looking.nextAt || recent(one).length >= RUNS_PER_HOUR || !(await mayRun(id))) return;
    let items: AppItem[] = [];
    try {
      const from = looking.state ?? (await watch.begin(one.bot, trigger));
      const busy = one.fires.map((fire) => ({
        from: fire.at,
        to: fire.ended ? fire.ended + 60_000 : fire.at + RUN_MS,
      }));
      const found = await watch.look(one.bot, trigger, from, { armedAt: one.armedAt, busy });
      if (state.triggers[id] !== one || one.app !== looking) return; // Changed, or turned off, meanwhile
      items = found.items;
      const at = now();
      looking.state = found.state;
      looking.lastLook = at;
      looking.nextAt = Math.min(at + LOOK_MS, Math.max(found.next ?? Infinity, at + 1_000));
      delete looking.failed;
      if (items.length)
        one.pending = {
          key: `app:${randomUUID()}`,
          at,
          cause: { kind: causeKind(trigger), count: items.length },
          since: null,
          tries: 0,
          nextAt: at,
          about: await quiet(one.bot, mask(itemsText(trigger.source, items, trigger.account))),
          titles: items.slice(0, 20).map((item) => mask(item.title).slice(0, 120)),
        };
      show(id, NOTHING);
    } catch (error) {
      if (state.triggers[id] !== one || one.app !== looking) return;
      const why = error instanceof AppWatchError ? error : new AppWatchError("failed", (error as Error).message);
      const tries = (looking.failed?.tries ?? 0) + 1;
      looking.failed = { at: now(), tries };
      looking.nextAt = now() + Math.min(LOOK_MS * 2 ** (tries - 1), LOOK_MAX_MS);
      log(`routine trigger: couldn't look at ${trigger.app} for ${id} (${why.message})`);
      show(id, { quiet: null, problem: problemOf(why, looking) });
    }
    // Where it left off and what it found are written together: neither is there without the other.
    await save();
    if (one.pending) await attempt(id, one, one.pending);
  }

  const stepping = new Map<RoutineTrigger["kind"], Promise<void>>();
  /** Looks at every trigger of a kind, one at a time. An app that is slow to answer keeps no silence waiting. */
  const round = (kind: RoutineTrigger["kind"]): Promise<void> => {
    const going =
      stepping.get(kind) ??
      (async () => {
        for (const [id, one] of Object.entries(state.triggers))
          if (one.trigger.kind === kind)
            await step(id, one).catch((error: Error) => log(`routine trigger: ${id} failed (${error.message})`));
      })().finally(() => stepping.delete(kind));
    stepping.set(kind, going);
    return going;
  };
  const tick = async () => void (await Promise.all([round("quiet"), round("app")]));

  const view = (id: string, one: Stored): TriggerView => ({
    trigger: one.trigger,
    answer: one.answer,
    place: one.place,
    ...(one.app
      ? {
          app: {
            lastLook: one.app.lastLook ? new Date(one.app.lastLook).toISOString() : null,
            last: one.app.last ? { ...one.app.last, at: new Date(one.app.last.at).toISOString() } : null,
          },
        }
      : {}),
    ...(views.get(id) ?? NOTHING),
  });

  /** What a trigger watches, by name; refused when it can't be watched. */
  async function placeOf(bot: string, trigger: RoutineTrigger): Promise<string> {
    if (trigger.kind === "quiet") {
      const found = await look(bot, trigger, null);
      if (found.problem) throw fail(`That conversation can't be watched (${found.problem.why}).`, 409);
      return found.name;
    }
    const account = (await watch.accounts(bot)).find(
      (one) => one.source === trigger.source && one.app === trigger.app && one.account === trigger.account,
    );
    if (account?.state !== "ok") throw fail(`That app can't be watched (${account?.state ?? "not connected"}).`, 409);
    return account.accountName;
  }

  /** A person's choice for a routine. The same trigger again goes on where it was; another starts now. */
  async function set(id: string, bot: string, trigger: RoutineTrigger, answer: TriggerAnswer | null) {
    if (broken) throw fail("Kinbot can't read what its routines watch.", 503);
    const place = await placeOf(bot, trigger);
    if (answer?.type === "room" && !(await room(answer.id))?.members.some((member) => member.slug === bot))
      throw fail("The bot isn't in the room it would answer in.", 409);
    const before = state.triggers[id];
    const goesOn = before && before.bot === bot && same(before.trigger, trigger);
    const one: Stored = {
      ...(goesOn ? before : { fires: before?.fires ?? [], shown: before?.shown ?? [], armedAt: now() }),
      bot,
      trigger,
      answer,
      place,
    };
    await fit(id, one);
    state.triggers[id] = one;
    views.delete(id);
    await save();
    tasks = [...tasks.filter((task) => task.id !== id), ...(await freshTasks()).filter((task) => task.id === id)];
    await step(id, one);
    onChange();
    return view(id, one);
  }
  /** How a trigger that isn't saved stands: the silence going on, or what the app had in the last seven days. */
  async function lookNow(
    bot: string,
    trigger: RoutineTrigger,
    all: boolean,
  ): Promise<TriggerView & { preview?: AppPreview }> {
    const base = { trigger, answer: null, place: "", ...NOTHING };
    if (trigger.kind === "quiet") {
      const { last, problem, name } = await look(bot, trigger, null);
      const stands = quietState(last, { minutes: trigger.minutes, armedAt: now(), ran: null }, now());
      const at = new Date(now()).toISOString();
      const quietNow = stands.state === "due" ? { state: "counting" as const, since: stands.since, dueAt: at } : stands;
      return { ...base, place: name, quiet: problem ? null : quietNow, problem };
    }
    try {
      const found = await watch.preview(bot, trigger, all ? { all, show: 8 } : {});
      const items = found.items.map((item) => ({ ...item, title: mask(item.title) }));
      return { ...base, preview: { ...found, items } };
    } catch (error) {
      const why = error instanceof AppWatchError ? error : new AppWatchError("failed", (error as Error).message);
      const at = now();
      return {
        ...base,
        problem: problemOf(why, { state: null, lastLook: null, nextAt: at + LOOK_MS, failed: { at, tries: 1 } }),
      };
    }
  }
  async function clear(id: string) {
    if (!state.triggers[id]) return;
    delete state.triggers[id];
    views.delete(id);
    await save();
    onChange();
  }

  /** For a run by hand: what came last in the app, as many as the last run was handed. */
  async function newest(id: string, one: Stored, trigger: AppTrigger): Promise<string> {
    const person = author(id);
    if (person && !mayUseApps(person.personId, one.bot)) throw fail("This routine may not use that app.", 409);
    const since = now() - 7 * 24 * HOUR_MS;
    const { items } = await watch
      .look(one.bot, trigger, { cursor: since, seen: [] }, { armedAt: since, busy: [] })
      .catch(() => {
        throw fail("Couldn't look at the app just now. Try again.", 502);
      });
    const last = items.toSorted((a, b) => a.at - b.at).slice(-(one.app?.last?.count ?? 1));
    return last.length
      ? quiet(one.bot, mask(itemsText(trigger.source, last, trigger.account)))
      : "(nothing new came: somebody pressed Run now)";
  }

  /** "Run now": with what was said since the last run, whatever the silence. It isn't that silence's run. */
  async function runNow(id: string) {
    const one = state.triggers[id];
    const task = taskOf(id);
    if (!one || !watched(task)) throw fail("This routine has no trigger of Kinbot's.", 404);
    if (task.enabled !== true) throw fail("Turn the routine on first.", 409);
    if (!(await mayRun(id))) throw fail("This routine is paused.", 409);
    const words = one.trigger.kind === "quiet" ? await about(one, one.trigger) : await newest(id, one, one.trigger);
    const status = await call(await fit(id, one), one.bot, { key: `hand:${randomUUID()}`, about: words });
    if (status < 200 || status >= 300) throw fail("Couldn't start the routine. Try again.", 502);
    note(one, { kind: causeKind(one.trigger), byHand: true });
    await save();
  }

  return {
    /** Every list of T3's routines: what was turned off and on again starts from now, and a routine that is gone is forgotten. */
    noticeTasks(next: readonly TriggerTask[]) {
      tasks = next;
      if (broken) return;
      let dirty = false;
      for (const [id, one] of Object.entries(state.triggers)) {
        const task = next.find((candidate) => candidate.id === id);
        if (!task) {
          if (!next.length) continue; // An empty list is T3 starting, not everything deleted
          const since = missing.get(id) ?? now();
          missing.set(id, since);
          if (now() - since < FORGET_MS) continue;
          delete state.triggers[id];
          views.delete(id);
          dirty = true;
          continue;
        }
        missing.delete(id);
        if (task.enabled === false && !one.off) {
          one.off = true;
          delete one.pending;
          dirty = true;
        } else if (task.enabled === true && one.off) {
          delete one.off;
          one.armedAt = now();
          if (one.app) one.app = { ...one.app, state: null, nextAt: 0 };
          dirty = true;
        }
      }
      if (dirty) void save().catch((error: Error) => log(`routine triggers: couldn't save (${error.message})`));
    },
    start() {
      if (timer) return;
      timer = setInterval(() => void tick(), tickMs);
      timer.unref?.();
      void tick();
    },
    close() {
      if (timer) clearInterval(timer);
      timer = null;
    },
    tick,
    set,
    clear,
    runNow,
    /** Whether Kinbot itself starts this routine: then its "Run now" is Kinbot's too. */
    has: (id: string) => id in state.triggers,
    views: (): Record<string, TriggerView> =>
      Object.fromEntries(Object.entries(state.triggers).map(([id, one]) => [id, view(id, one)])),
    /** A run answered: in a room it is put where the others read it. The same run again changes nothing. */
    async answered({ taskId, threadId, runId, at }: { taskId: string; threadId: string; runId: string; at: string }) {
      const one = state.triggers[taskId];
      const fire = one?.fires.findLast((each) => each.at <= Date.parse(at) + 5_000);
      if (fire && !fire.ended) {
        fire.ended = now();
        await save();
      }
      if (one?.answer?.type !== "room" || one.shown.includes(runId)) return;
      // Runs from before the trigger were never the room's.
      if (!one.fires.length || Date.parse(at) < one.fires[0]!.at - 60_000) return;
      const target = await room(one.answer.id);
      if (!target?.members.some((member) => member.slug === one.bot && member.threadId === threadId)) return;
      one.shown = [...one.shown, runId].slice(-FIRES_KEPT);
      await save();
      const title = String(taskOf(taskId)?.title ?? "");
      await publish(one.answer.id, { slug: one.bot, taskId, title, runId, at });
    },
    /** What a row of the history adds: what started that run. */
    annotate(row: RoutineHistoryRow): RoutineHistoryRow {
      if (row.trigger !== "webhook") return row;
      const at = Date.parse(row.at);
      // A run starts after its call, later still when the conversation was busy.
      const fire = state.triggers[row.taskId]?.fires.findLast((one) => one.at <= at + 5_000);
      return fire && at - fire.at < 6 * HOUR_MS ? { ...row, meta: { ...row.meta, cause: fire.cause } } : row;
    },
    /** The routes above; the server owner's, behind the gateway's session. */
    async handle(
      req: IncomingMessage,
      res: ServerResponse,
      url: URL,
      readBody: (req: IncomingMessage, limit?: number) => Promise<any>,
    ): Promise<boolean> {
      if (url.pathname !== "/api/routine-triggers" && !url.pathname.startsWith("/api/routine-triggers/")) return false;
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify(body));
        return true;
      };
      try {
        const [first, action, ...more] = url.pathname.slice("/api/routine-triggers/".length).split("/");
        if (!first) {
          if (req.method !== "GET") return send(405, { error: "Use GET" });
          // Somebody is looking: what changed since the last look is told right after (`onChange`).
          void tick();
          return send(200, { triggers: this.views() });
        }
        if (first === "rooms" && action === undefined && req.method === "GET") {
          const slug = await botOf(url.searchParams.get("bot"));
          const found: TriggerRoom[] = (await rooms())
            .filter((one) => one.members.some((member) => member.slug === slug))
            .map(({ id, name, people }) => ({ id, name, people }));
          return send(200, { rooms: found });
        }
        if (first === "accounts" && action === undefined && req.method === "GET") {
          const slug = await botOf(url.searchParams.get("bot"));
          return send(200, { accounts: await watch.accounts(slug) });
        }
        if (first === "look" && action === undefined && req.method === "POST") {
          const body = (await readBody(req, 4 << 10)) ?? {};
          return send(200, await lookNow(await botOf(body.bot), triggerIn(body.trigger), body.all === true));
        }
        const id = decodeURIComponent(first);
        if (!ID.test(id) || more.length) return send(404, { error: "Not found" });
        if (action === "run" && req.method === "POST") {
          await runNow(id);
          return send(200, { ok: true });
        }
        if (action === "check" && req.method === "POST") {
          const one = state.triggers[id];
          if (!one) return send(404, { error: "Not found" });
          if (one.app) one.app.nextAt = 0;
          await step(id, one);
          return send(200, view(id, one));
        }
        if (action !== undefined) return send(404, { error: "Not found" });
        if (req.method === "DELETE") {
          await clear(id);
          return send(200, { ok: true });
        }
        if (req.method !== "PUT") return send(405, { error: "Use PUT or DELETE" });
        const body = (await readBody(req, 4 << 10)) ?? {};
        return send(200, await set(id, await botOf(body.bot), triggerIn(body.trigger), parseAnswer(body.answer)));
      } catch (error) {
        const status = (error as { status?: number }).status;
        if (!status) log(`routine triggers: ${(error as Error).message}`);
        return send(status ?? 502, { error: status ? (error as Error).message : "Kinbot couldn't do that just now." });
      }
    },
  };
}
export type RoutineTriggers = ReturnType<typeof createRoutineTriggers>;
