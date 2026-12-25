// The routines of an organization, for whoever's role has "Routines" (docs/internals.md, "The pages a role opens"). The server's
// owner has theirs through T3; a person never reaches T3, so the gateway reads and changes it for them, and only this much:
//   GET    /api/organizations/<org>/routines                 -> RoleRoutinesView
//   POST   /api/organizations/<org>/routines                 { bot, title, prompt, schedule } -> 201 { routine }
//   PATCH  /api/organizations/<org>/routines/<id>            { title?, prompt?, schedule?, enabled? } -> { routine }
//   DELETE /api/organizations/<org>/routines/<id>            -> { ok }
//   GET    /api/organizations/<org>/routines/<id>/history    -> the runs, and what each answered
//   POST   /api/organizations/<org>/routines/<id>/run        -> { routine }
//
// - Whose a routine is stays with `routine-authors.mts`: one made or changed here runs with that person's rights, asked at each run.
// - A role sees the routines of the bots it reaches: its own, those of other people of the organization, and the owner's only when
//   they answer in a room it reads. Never one in the owner's own conversation or in somebody's private chat, a dashboard card's, or
//   one something other than the clock starts (the owner's mail or calendar, another program). Those are only counted.
// - Changing one that answers in a room takes writing in that room.
// - A new routine answers in a conversation of its own, read in its history: the bot's own chat is the owner's.
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { logEvent, actorRef } from "./action-log.mts";
import { gatePrincipalOf } from "./gate.mts";
import { can } from "./permission-check.mts";
import { inRoom, type Reached, type ReachBot, type ReachRoom, type RoleReach } from "./role-reach.mts";
import { ROLE_ROUTINE, ROLE_ROUTINES } from "./role-route-classes.mts";
import { routineSave, type BoundTask } from "./room-routines.mts";
import type { RoutineAuthors } from "./routine-authors.mts";
import { routinePrompt, routineTitle, routineWordsOf } from "./person-words.mts";
import { SPEND_NOT_CHECKED, type SpendDecision, type TurnAttribution } from "../shared/room-people.mts";
import type { RunMeta } from "../shared/routine-run-state.mts";
import { spendRefusal } from "./spend-refusal.mts";
import {
  MAX_ROUTINE_PROMPT,
  MAX_ROUTINE_TITLE,
  MIN_ROUTINE_EVERY_MS,
  type RoleBot,
  type RoleRoutine,
  type RoleRoutinesView,
  type RoleRunAnswers,
  type RoleSchedule,
} from "../shared/role-routines.mts";
import { continuedRun } from "../shared/reserve.mts";
import { scheduledIn } from "../shared/scheduled-message.mts";

const NO_STORE = { "cache-control": "no-store" };
const MAX_ANSWER = 6_000;

export type T3Task = BoundTask & {
  title?: string;
  prompt?: string;
  projectId?: string | null;
  threadMode?: string;
  schedule?: Record<string, unknown> | null;
  nextRunAt?: string | null;
  lastRunAt?: string | null;
  lastRunStatus?: string | null;
  runCount?: number;
  blockedByPolicy?: string | null;
};
type Projection = {
  runs?: { id?: unknown; userMessageId?: unknown; requestedAt?: unknown }[] | null;
  messages?: { id?: unknown; runId?: unknown; scheduledTaskId?: unknown }[] | null;
  turnItems?: { type?: unknown; runId?: unknown; text?: unknown }[] | null;
} | null;
type Runs = { rows: ReadonlyArray<{ threadId: string | null; runId: string | null; meta?: RunMeta | null }> } & Record<
  string,
  unknown
>;

export type RoleRoutinesDeps = {
  reach: RoleReach;
  authors: Pick<RoutineAuthors, "calling" | "authorOf" | "view" | "author" | "whoseRun" | "aloneOf" | "ownersToDelete">;
  /** T3's routines as last heard, and asked now. */
  tasks: () => readonly T3Task[];
  freshTasks: () => Promise<readonly T3Task[]>;
  zone: () => string | null;
  /** The bot a routine is of; null when that can't be told. */
  botOf: (task: T3Task) => Promise<string | null>;
  /** Whether it refreshes a card of the owner's dashboard. */
  dashboards: (taskId: string) => Promise<boolean>;
  /** The private chats' conversations, each with the person whose it is. */
  privateThreads: () => Promise<ReadonlyMap<string, string>>;
  /** Why a bot can't work for people (it isn't isolated); empty when it can. */
  blockers: (slug: string) => Promise<readonly string[]>;
  /** What T3 is told a routine of this bot runs as: its model and level. */
  runsAs: (slug: string) => Promise<{ modelSelection: unknown; runtimeMode: string }>;
  call: (tag: string, input: Record<string, unknown>) => Promise<unknown>;
  /** A routine was made here: whose bot it is, and that the owner isn't told of each run. */
  made: (taskId: string, slug: string) => Promise<unknown>;
  runs: (taskId: string) => Promise<Runs | null>;
  dots: (ids: string[]) => Promise<Record<string, unknown>>;
  projection: (threadId: string) => Promise<Projection>;
  /** Whether nothing else (a spending cap) holds the routine. */
  mayRun: (taskId: string) => Promise<boolean>;
  spend: { check: (attribution: TurnAttribution) => Promise<SpendDecision> };
  nameOf: (req: IncomingMessage) => Promise<string | null>;
  mask: <T>(value: T) => T;
  /** Puts back what `mask` hid, where `original` holds it. */
  restore: <T>(value: T, original: unknown) => T;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  log?: (line: string) => void;
};

class Refusal extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const ownerPaused = () =>
  new Refusal(403, "owner-paused", "The server owner paused this routine. Only they turn it on again.");
const notFound = () => new Refusal(404, "not-found", "not found");

export const roleBot = (bot: ReachBot): RoleBot => ({
  slug: bot.slug,
  name: bot.name,
  color: bot.color ?? null,
  shape: bot.shape ?? null,
  material: bot.material ?? null,
  avatarImage: bot.avatarImage ?? null,
});

const badSchedule = () => new Refusal(400, "bad-schedule", "Pick when it runs.");
/** A schedule on the clock, or why it is refused. What another program or an app starts has none here. */
export function roleSchedule(value: unknown): RoleSchedule {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw badSchedule();
  const given = value as Record<string, unknown>;
  if (given.type === "fixed_time") {
    const { timeOfDay, weekdays } = given;
    if (typeof timeOfDay !== "string" || !/^([01]?\d|2[0-3]):[0-5]\d$/.test(timeOfDay)) throw badSchedule();
    if (weekdays === undefined) return { type: "fixed_time", timeOfDay };
    if (!Array.isArray(weekdays) || !weekdays.every((day) => Number.isInteger(day) && day >= 0 && day <= 6))
      throw badSchedule();
    return { type: "fixed_time", timeOfDay, weekdays: [...new Set(weekdays as number[])].toSorted((a, b) => a - b) };
  }
  if (given.type === "interval") {
    const { everyMs } = given;
    if (!Number.isSafeInteger(everyMs)) throw badSchedule();
    if ((everyMs as number) < MIN_ROUTINE_EVERY_MS)
      throw new Refusal(400, "too-often", "A routine runs every 15 minutes at most.");
    return { type: "interval", everyMs: everyMs as number };
  }
  if (given.type === "once") {
    const { runAt } = given;
    if (typeof runAt !== "string" || !/(Z|[+-]\d{2}:\d{2})$/.test(runAt) || !(Date.parse(runAt) > 0))
      throw badSchedule();
    return { type: "once", runAt };
  }
  throw badSchedule();
}
function words(value: unknown, most: number, what: string): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text || text.length > most)
    throw new Refusal(400, `bad-${what}`, `Write a ${what} of up to ${most} characters.`);
  return text;
}
const onClock = (task: T3Task) => ["fixed_time", "interval", "once"].includes(String(task.schedule?.type));

const taskIn = (value: unknown): T3Task => {
  const task = (value as { task?: T3Task } | null)?.task;
  if (!task || typeof task.id !== "string") throw new Error("T3 didn't say what it saved");
  return task;
};
const saved = (value: unknown) => ({ structuredContent: { task: { id: taskIn(value).id } } });

export function createRoleRoutines(deps: RoleRoutinesDeps) {
  const log = deps.log ?? (() => {});
  type Asker = { personId: string; orgId: string };
  type Seen = { task: T3Task; bot: ReachBot; room: ReachRoom | null; author: ReturnType<RoutineAuthors["authorOf"]> };

  async function reached({ personId, orgId }: Asker): Promise<Reached> {
    const reach = await deps.reach(personId, orgId);
    if (!reach || !can(reach.held, "org.routines")) throw notFound();
    return reach;
  }

  /** The routine as this role sees it, or null when it isn't theirs to know of. */
  async function seen(
    task: T3Task,
    asker: Asker,
    reach: Reached,
    privates: ReadonlyMap<string, string>,
  ): Promise<Seen | null> {
    const slug = await deps.botOf(task);
    const bot = slug ? reach.bots.find((one) => one.slug === slug) : undefined;
    if (!bot || !onClock(task) || (await deps.dashboards(task.id))) return null;
    const author = deps.authors.authorOf(task.id);
    if (author && author.orgId !== asker.orgId) return null;
    const alone = deps.authors.aloneOf(task.id) ?? privates.get(task.threadId ?? "") ?? null;
    if (alone !== null && (alone !== asker.personId || author?.personId !== alone)) return null;
    const threadId = task.threadId ?? null;
    if (threadId && threadId === bot.mainThreadId) return null;
    const room = threadId
      ? (reach.rooms.find((one) =>
          [...one.members, ...(one.formerMembers ?? [])].some((member) => member.threadId === threadId),
        ) ?? null)
      : null;
    if (room && !inRoom(reach.held, room)) return null;
    if (author?.personId === asker.personId) return { task, bot, room, author };
    // The owner's words, unless they were for a room this role reads.
    return author || room ? { task, bot, room, author } : null;
  }
  const mayChange = ({ room }: Pick<Seen, "room">, reach: Reached) => !room || inRoom(reach.held, room, "rooms.post");

  function shown(one: Seen, asker: Asker, reach: Reached): RoleRoutine {
    const { task, bot, room, author } = one;
    const paused = author ? (deps.authors.view()[task.id]?.paused ?? null) : null;
    const channel = room?.parentId ? reach.rooms.find((other) => other.id === room.parentId) : room;
    return deps.mask({
      id: task.id,
      bot: bot.slug,
      title: routineWordsOf(String(task.title ?? "")),
      prompt: routineWordsOf(String(task.prompt ?? "")),
      enabled: task.enabled === true,
      schedule: task.schedule as unknown as RoleSchedule,
      nextRunAt: task.nextRunAt ?? null,
      lastRunAt: task.lastRunAt ?? null,
      lastRunStatus: task.lastRunStatus ?? null,
      runCount: task.runCount ?? 0,
      author: author && { name: author.name, you: author.personId === asker.personId, paused },
      room: channel ? { id: channel.id, name: channel.name } : null,
      mayChange: mayChange(one, reach),
      mayDelete: mayChange(one, reach) && !deps.authors.ownersToDelete(task.id),
      ownerPaused: !author && task.enabled !== true,
    });
  }

  async function list(asker: Asker): Promise<RoleRoutinesView> {
    const reach = await reached(asker);
    const privates = await deps.privateThreads();
    const found: Seen[] = [];
    let hidden = 0;
    for (const task of deps.tasks()) {
      const one = await seen(task, asker, reach, privates);
      if (one) found.push(one);
      else {
        const slug = await deps.botOf(task);
        if (slug && reach.orgBots.some((bot) => bot.slug === slug)) hidden++;
      }
    }
    const open = await Promise.all(reach.bots.map(async (bot) => (await deps.blockers(bot.slug)).length === 0));
    const faces = new Map(found.map(({ bot }) => [bot.slug, roleBot(bot)]));
    return {
      zone: deps.zone(),
      routines: found.map((one) => shown(one, asker, reach)),
      bots: reach.bots.filter((bot, index) => open[index] && bot.projectId).map(roleBot),
      faces: [...faces.values()],
      hidden,
      health: found.length ? await deps.dots(found.map(({ task }) => task.id)).catch(() => ({})) : {},
    };
  }

  /** The routine a request names, as T3 has it now and as the role sees it now. */
  async function named(asker: Asker, id: string, change: boolean) {
    const task = (await deps.freshTasks()).find((one) => one.id === id);
    const privates = await deps.privateThreads();
    const reach = await reached(asker);
    const one = task ? await seen(task, asker, reach, privates) : null;
    if (!one) throw notFound();
    if (change && !mayChange(one, reach))
      throw new Refusal(403, "room-read-only", "This routine answers in a room you only read.");
    return { one, reach };
  }
  async function works(slug: string) {
    if ((await deps.blockers(slug)).length)
      throw new Refusal(409, "not-shareable", "This bot can't work for people yet. An admin can say why.");
  }
  /** A bot's organization and person are within their limits, or the work doesn't start. */
  async function affords({ personId, orgId }: Asker, room: ReachRoom | null) {
    const decision = await deps.spend
      .check({ orgId, roomId: room ? (room.parentId ?? room.id) : null, personId, privateChat: false })
      .catch(() => SPEND_NOT_CHECKED);
    return decision.ok === false ? spendRefusal(decision) : null;
  }

  /** One of T3's calls, with whose the routine is written down around it (`routine-authors.mts` `calling`). */
  async function through<T>(
    tool: string,
    args: Record<string, unknown>,
    author: NonNullable<ReturnType<RoutineAuthors["author"]>>,
    work: () => Promise<T>,
    asResult: (value: T) => unknown = () => ({ structuredContent: {} }),
  ): Promise<T> {
    const asked = await deps.authors.calling(tool, args, author);
    if (asked && "refused" in asked) throw new Refusal(409, "paused", asked.refused);
    try {
      const value = await work();
      await asked?.answered(asResult(value));
      return value;
    } catch (error) {
      await asked?.answered({ isError: true });
      throw error;
    }
  }

  async function handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    const whole = ROLE_ROUTINES.exec(url.pathname);
    const each = whole ? null : ROLE_ROUTINE.exec(url.pathname);
    if (!whole && !each) return false;
    const reply = (status: number, body: unknown) => (deps.send(res, status, body, NO_STORE), true);
    const principal = gatePrincipalOf(req);
    // The server's owner has T3 for this.
    if (principal?.kind !== "person") return reply(404, { error: "not found" });
    const orgId = (whole ?? each)![1]!;
    const asker: Asker = { personId: principal.personId, orgId };
    const method = req.method ?? "GET";
    const body = async () => {
      deps.requireJson(req);
      const read: unknown = await deps.readBody(req, 64 << 10);
      return (read && typeof read === "object" && !Array.isArray(read) ? read : {}) as Record<string, unknown>;
    };
    const authorFor = async (slug: string) => {
      const author = deps.authors.author(asker.personId, (await deps.nameOf(req)) ?? "", slug);
      if (!author || author.orgId !== orgId) throw notFound();
      return author;
    };
    const note = (kind: "routine.created" | "routine.changed" | "routine.deleted", bot: ReachBot, on?: boolean) =>
      logEvent({
        orgId,
        actor: actorRef(principal),
        kind,
        details: { bot: bot.name, ...(on === undefined ? {} : { on }) },
      });
    const answer = async (status: number, id: string) => {
      const { one, reach } = await named(asker, id, false);
      return reply(status, { routine: shown(one, asker, reach) });
    };
    try {
      if (whole) {
        if (method === "GET") return reply(200, await list(asker));
        if (method !== "POST") return reply(405, { error: "Use GET or POST" });
        const given = await body();
        const title = words(given.title, MAX_ROUTINE_TITLE, "title");
        const prompt = words(given.prompt, MAX_ROUTINE_PROMPT, "prompt");
        const schedule = roleSchedule(given.schedule);
        const slug = typeof given.bot === "string" ? given.bot : "";
        await works(slug).catch(async (error) => {
          // A bot they don't reach isn't there for them, whatever else is wrong with it.
          if (!(await reached(asker)).bots.some((bot) => bot.slug === slug)) throw notFound();
          throw error;
        });
        const author = await authorFor(slug);
        const runsAs = await deps.runsAs(slug);
        const held = await affords(asker, null);
        if (held) return reply(429, held);
        const bot = (await reached(asker)).bots.find((one) => one.slug === slug);
        if (!bot?.projectId) throw notFound();
        const made = await through(
          "schedule_task",
          { prompt, schedule, title },
          author,
          () =>
            deps.call("scheduledTasks.upsert", {
              commandId: randomUUID(),
              title: routineTitle(title, runsAs.modelSelection),
              prompt: routinePrompt(prompt, author.name, runsAs.modelSelection),
              schedule,
              enabled: true,
              projectId: bot.projectId,
              threadId: null,
              threadMode: "new_thread",
              workspaceStrategy: { type: "root" },
              interactionMode: "default",
              createdBy: "agent",
              creationSource: "server",
              ...runsAs,
            }),
          saved,
        );
        const { id } = taskIn(made);
        await deps.made(id, slug).catch((error: Error) => log(`role routines: ${error.message}`));
        note("routine.created", bot);
        return await answer(201, id);
      }

      const id = each![2]!;
      const action = each![3];
      if (action === "history") {
        if (method !== "GET") return reply(405, { error: "Use GET" });
        const { one } = await named(asker, id, false);
        return reply(200, await historyOf(one, asker));
      }
      if (action === "run") {
        if (method !== "POST") return reply(405, { error: "Use POST" });
        const first = await named(asker, id, true);
        await works(first.one.bot.slug);
        const over = await affords(asker, first.one.room);
        if (over) return reply(429, over);
        if (!(await deps.mayRun(id)))
          throw new Refusal(409, "limit", "A spending limit of the bot's holds this routine.");
        const { one } = await named(asker, id, true);
        if (!one.author && one.task.enabled !== true) throw ownerPaused();
        await through("run_scheduled_task_now", { taskId: id }, await authorFor(one.bot.slug), () =>
          deps.call("scheduledTasks.runNow", { id }),
        );
        return await answer(200, id);
      }
      if (method === "DELETE") {
        const { one } = await named(asker, id, true);
        if (deps.authors.ownersToDelete(id))
          throw new Refusal(403, "owners", "The server owner made this routine. Only they delete it.");
        await through("delete_scheduled_task", { scheduledTaskId: id }, await authorFor(one.bot.slug), () =>
          deps.call("scheduledTasks.delete", { id }),
        );
        note("routine.deleted", one.bot);
        return reply(200, { ok: true });
      }
      if (method !== "PATCH") return reply(405, { error: "Use PATCH or DELETE" });
      const given = await body();
      const asked: { title?: string; prompt?: string; schedule?: RoleSchedule } = {
        ...(given.title === undefined ? {} : { title: words(given.title, MAX_ROUTINE_TITLE, "title") }),
        ...(given.prompt === undefined ? {} : { prompt: words(given.prompt, MAX_ROUTINE_PROMPT, "prompt") }),
        ...(given.schedule === undefined ? {} : { schedule: roleSchedule(given.schedule) }),
      };
      const enabled = typeof given.enabled === "boolean" ? given.enabled : undefined;
      const { one: before, reach } = await named(asker, id, true);
      const read = shown(before, asker, reach);
      for (const key of ["title", "prompt"] as const) {
        if (asked[key] === read[key]) delete asked[key];
        if (!asked[key]?.includes("⟦")) continue;
        // A password in the text is shown as a mark. Whoever wrote it may keep it; to anybody else it would hand it over.
        if (before.author?.personId === asker.personId)
          asked[key] = deps.restore(asked[key], routineWordsOf(String(before.task[key] ?? "")));
        if (asked[key]!.includes("⟦"))
          throw new Refusal(
            409,
            "hidden-secret",
            "This text has a password you can't see. Take its mark out, or leave the text as it is.",
          );
      }
      const does = asked.prompt !== undefined || asked.schedule !== undefined;
      if (does || enabled) await works(before.bot.slug);
      if (enabled && !(await deps.mayRun(id)))
        throw new Refusal(409, "limit", "A spending limit of the bot's holds this routine.");
      const runsAs = Object.keys(asked).length ? await deps.runsAs(before.bot.slug) : null;
      const { one } = await named(asker, id, true);
      if (enabled && !does && !one.author) throw ownerPaused();
      if (!Object.keys(asked).length && enabled === undefined) return await answer(200, id);
      const author = await authorFor(one.bot.slug);
      await through(
        "schedule_task",
        { scheduledTaskId: id, ...asked, ...(enabled === undefined ? {} : { enabled }) },
        author,
        async () => {
          if (!Object.keys(asked).length) return deps.call("scheduledTasks.setEnabled", { id, enabled });
          return deps.call(
            "scheduledTasks.upsert",
            routineSave(one.task, {
              ...asked,
              ...(asked.title === undefined ? {} : { title: routineTitle(asked.title, runsAs?.modelSelection) }),
              ...(asked.prompt === undefined
                ? {}
                : { prompt: routinePrompt(asked.prompt, author.name, runsAs?.modelSelection) }),
              // What it may do is the bot's level now, not what whoever made it gave it.
              ...(runsAs && does ? { runtimeMode: runsAs.runtimeMode } : {}),
              ...(enabled === undefined ? {} : { enabled }),
            }),
          );
        },
      );
      note("routine.changed", one.bot, Object.keys(asked).length ? undefined : enabled);
      return await answer(200, id);
    } catch (error) {
      if (error instanceof Refusal) return reply(error.status, { error: error.message, code: error.code });
      const status = (error as { status?: number }).status;
      if (status && status < 500) return reply(status, { error: (error as Error).message });
      log(`role routines: ${(error as Error).message}`);
      return reply(502, { error: "Kinbot couldn't do that just now. Try again." });
    }
  }

  /**
   * The runs, with what each answered. Only a run fired for a person of the organization, or in the room: one the owner fired in a
   * conversation of theirs, before the routine changed hands, keeps its words.
   */
  async function historyOf({ task, bot, room }: Seen, { personId }: Asker) {
    const found = await deps.runs(task.id);
    if (!found) throw notFound();
    const answers: RoleRunAnswers = {};
    const threads = [...new Set(found.rows.flatMap((row) => (row.runId && row.threadId ? [row.threadId] : [])))];
    const privates = await deps.privateThreads();
    // A private chat's words are its person's, whatever the routine is now.
    const readable = threads.filter((one) => one !== bot.mainThreadId && (privates.get(one) ?? personId) === personId);
    for (const threadId of readable.slice(0, 8)) {
      const read = await deps.projection(threadId).catch(() => null);
      for (const run of read?.runs ?? []) {
        // T3 leaves older messages out: the id says whose it is.
        const sent = (read?.messages ?? []).find((one) => one.id === run.userMessageId) ?? {
          id: run.userMessageId,
          scheduledTaskId: scheduledIn(run.userMessageId),
        };
        const last = continuedRun(read?.runs ?? [], String(run.id)); // (#423)
        if (typeof run.id !== "string" || sent?.scheduledTaskId !== task.id) continue;
        const inThatRoom = room?.members.some((member) => member.threadId === threadId) ?? false;
        const fired = { messageId: typeof sent.id === "string" ? sent.id : null, requestedAt: run.requestedAt };
        if (!inThatRoom && !deps.authors.whoseRun(task.id, fired, bot.slug).length) continue;
        const said = (read?.turnItems ?? []).findLast(
          (item) => item.type === "assistant_message" && item.runId === last && typeof item.text === "string",
        );
        if (said) answers[run.id] = (said.text as string).slice(0, MAX_ANSWER);
      }
    }
    // Which conversation it ran in is T3's business: nothing here opens one. What the owner's computer was doing then (off, asleep,
    // offline) is the owner's.
    const rows = found.rows.map(({ meta, ...row }) => {
      const { why: _why, late: _late, ...rest } = meta ?? {};
      return { ...row, threadId: null, ...(meta ? { meta: rest } : {}) };
    });
    return { ...found, rows, answers: deps.mask(answers) };
  }
  return { handle, list };
}
export type RoleRoutines = ReturnType<typeof createRoleRoutines>;
