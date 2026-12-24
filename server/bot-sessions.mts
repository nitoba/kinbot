// (#160) The bot sessions still running with an isolation setup that isn't the one now, and restarting them. A session keeps the
// mounts it started with, so a change (the switch, a bot's containers, a new wrapper) reaches it only when it starts again.
//   GET  /api/isolation/sessions          -> SessionsAnswer
//   POST /api/isolation/sessions/restart { threads: [{ id, stop? }] } -> { results, ...SessionsAnswer }
// What a session started with is never written down: it is read each time from the kernel's process table (`t3Sessions`), where the
// wrapper's own bubblewrap shows it, out of reach of what runs inside. So a restart of T3 or of Kinbot leaves nothing stale.
// Restarting is T3's own `provider-session.detach`, what T3 does when a thread is settled: the agent's process ends, the conversation
// stays, and the next message starts a process that takes it up. A bot in the middle of work is stopped first, and only with `stop`.
import type { IncomingMessage, ServerResponse } from "node:http";
import { isTaggedBotChat, type BotChatThread } from "../shared/bot-chat.mts";
import { within } from "./adopted-bots.mts";
import type { RestartOutcome, RunningSession, SessionReason, SessionsAnswer } from "../shared/bot-sessions.mts";
import type { WhoseConversation } from "./late-work.mts";
import { sameFiles } from "./people-lock.mts";
import type { T3Session } from "./unsandboxed-sessions.mts";

export type SessionBot = {
  slug: string;
  name: string;
  projectId?: string | null;
  mainThreadId?: string | null;
  adopted?: boolean;
  workspaceRoot?: string;
};
export type SessionThread = BotChatThread & {
  title?: string | null;
  status?: string;
  activityRunStatus?: string | null;
  pendingRuntimeRequest?: unknown;
  pendingBackgroundTasks?: unknown[] | null;
  runningSubagentCount?: number | null;
  modelSelection?: { instanceId?: unknown } | null;
};
export type SessionRoom = { members: RoomMember[]; formerMembers?: RoomMember[] };
type RoomMember = { slug: string; threadId?: string | null };

/** The setup a session that starts now gets. */
export type Setup = {
  /** Isolation is on. */
  on: boolean;
  /** The setups the wrappers on disk start sessions with (`setupOf`). */
  setups: string[];
  /** The Claude instances T3 starts through a wrapper. */
  instances: readonly string[];
  /** The bots the owner lets use Podman and Docker. */
  containers: ReadonlySet<string>;
  /** Somebody besides the owner has an account here. */
  peopleHere?: boolean;
  /** Which files a bot's instructions are, as the wrapper marks them (`filesMark`). */
  files?: (bot: SessionBot) => string | null;
};

const BUSY = new Set(["preparing", "queued", "starting", "running", "waiting"]);

/** What a restart would cut short, or null when the thread is doing nothing. */
export function workOf(thread: SessionThread): RunningSession["work"] {
  const work = {
    turn: BUSY.has(thread.activityRunStatus ?? thread.status ?? ""),
    asking: Boolean(thread.pendingRuntimeRequest),
    background: (thread.pendingBackgroundTasks?.length ?? 0) > 0 || (thread.runningSubagentCount ?? 0) > 0,
  };
  return work.turn || work.asking || work.background ? work : null;
}

/** Whose a thread is, and what kind: a bot's chat, its place in a room, or a helper. Undefined for one of the owner's. */
export function createOwnerOf(bots: SessionBot[], rooms: SessionRoom[], threads: SessionThread[]) {
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const bySlug = new Map(bots.map((bot) => [bot.slug, bot]));
  const inRoom = new Map<string, SessionBot>();
  for (const room of rooms)
    for (const { slug, threadId } of [...(room.formerMembers ?? []), ...room.members]) {
      const bot = bySlug.get(slug);
      if (threadId && bot) inRoom.set(threadId, bot);
    }
  const own = (thread: SessionThread): { bot: SessionBot; kind: RunningSession["kind"] } | undefined => {
    const member = inRoom.get(thread.id);
    if (member) return { bot: member, kind: "room" };
    const bot = bots.find((one) => one.mainThreadId === thread.id || isTaggedBotChat(one, thread));
    return bot && { bot, kind: "chat" };
  };
  return (thread: SessionThread) => {
    const direct = own(thread);
    if (direct) return direct;
    const seen = new Set([thread.id]);
    for (let up = thread.lineage?.parentThreadId; up && !seen.has(up);) {
      seen.add(up);
      const parent = byId.get(up);
      if (!parent) break;
      const found = own(parent);
      if (found) return { bot: found.bot, kind: "helper" as const };
      up = parent.lineage?.parentThreadId;
    }
    // A thread in a bot's own project is the bot's. One in a project a bot was made from may be the owner's, so it is left out.
    const bot = bots.find((one) => !one.adopted && one.projectId && one.projectId === thread.projectId);
    return bot && { bot, kind: (thread.lineage?.parentThreadId ? "helper" : "chat") as RunningSession["kind"] };
  };
}

/**
 * Whether people read or write a session's conversation (null: nobody can say now, which is no reason to end one), and which files the
 * bot's instructions are now: another is no longer held.
 */
export type Instructions = { people: boolean | null; files: string | null };

/** Why a session isn't what one that starts now would be, or null when it is. */
export function reasonOf(
  session: T3Session,
  bot: Pick<SessionBot, "slug" | "adopted">,
  instance: unknown,
  now: Setup,
  instructions: Instructions = { people: false, files: null },
): SessionReason | null {
  if (!now.on) return session.setup === null ? null : "still-isolated";
  if (session.setup === null)
    return session.program !== "claude" || (typeof instance === "string" && !now.instances.includes(instance))
      ? "never"
      : "open";
  const [setup, kind, containers, hold] = session.setup.split("/");
  if (!setup || !now.setups.includes(setup)) return "older";
  if (kind !== (bot.adopted ? "project" : "bot")) return "unrecognized";
  const held = hold?.startsWith("held.") ? hold.slice("held.".length) : null;
  // "-": it started in no folder of the bot's, so there was none to hold.
  const { people, files } = instructions;
  if (people && held !== "-" && (held === null || files === null || !sameFiles(held, files))) return "writable";
  if (people === false && held !== null) return "read-only";
  const sees = containers !== "hidden";
  if (sees === now.containers.has(bot.slug)) return null;
  return sees ? "containers" : "no-containers";
}

/** The worst first: a thread with two sessions is shown for that one. */
const ORDER: SessionReason[] = [
  "open",
  "never",
  "unrecognized",
  "writable",
  "containers",
  "older",
  "read-only",
  "no-containers",
  "still-isolated",
];

export function listSessions({
  sessions,
  threads,
  bots,
  rooms,
  now,
  whose = new Map(),
}: {
  /** Whose the conversations are. */
  whose?: ReadonlyMap<string, WhoseConversation>;
  sessions: T3Session[];
  threads: SessionThread[];
  bots: SessionBot[];
  rooms: SessionRoom[];
  now: Setup;
}): RunningSession[] {
  const ownerOf = createOwnerOf(bots, rooms, threads);
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const byFolder = (cwd: string) => {
    const bot = bots.find((one) => !one.adopted && one.workspaceRoot && cwd && within(one.workspaceRoot, cwd));
    return bot && { bot, kind: "chat" as const };
  };
  const ofPeople = (bot: SessionBot, id?: string) => {
    if (bot.adopted || !now.peopleHere) return false;
    const answer = id === undefined ? "people" : (whose.get(id) ?? "unknown");
    return answer === "unknown" ? null : answer === "people";
  };
  const rows = new Map<string, RunningSession>();
  for (const session of sessions) {
    const thread = session.threadId ? byId.get(session.threadId) : undefined;
    // With no thread to go by, the folder says whose it is: it is shown, and has no conversation to restart. Never a project's folder.
    const owner = thread ? ownerOf(thread) : byFolder(session.cwd);
    if (!owner) continue;
    const reason = reasonOf(session, owner.bot, thread?.modelSelection?.instanceId, now, {
      people: ofPeople(owner.bot, thread?.id),
      files: now.files?.(owner.bot) ?? null,
    });
    if (!reason) continue;
    const key = thread?.id ?? `${owner.bot.slug}/${session.program}`;
    const had = rows.get(key);
    if (had && ORDER.indexOf(had.reason) <= ORDER.indexOf(reason)) continue;
    rows.set(key, {
      threadId: thread?.id ?? null,
      slug: owner.bot.slug,
      name: owner.bot.name,
      title: thread?.title ?? "",
      kind: owner.kind,
      reason,
      program: session.program,
      work: thread ? workOf(thread) : null,
    });
  }
  return [...rows.values()].toSorted(
    (a, b) =>
      a.name.localeCompare(b.name) ||
      a.title.localeCompare(b.title) ||
      (a.threadId ?? "").localeCompare(b.threadId ?? ""),
  );
}

const UNSURE =
  "Kinbot can't tell right now whether people read this conversation, and the bot may have work running in it. Try again in a moment, or stop that work first.";

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** One call for everyone who asks before it starts, so each gets an answer no older than its question. */
function joined<T>(call: () => Promise<T>): () => Promise<T> {
  let next: Promise<T> | null = null;
  return () =>
    (next ??= new Promise<void>((resolve) => setImmediate(resolve)).then(() => {
      next = null;
      return call();
    }));
}

/** Whether one of these threads, or one above it, isn't among them. */
function lacks(threads: SessionThread[], ids: string[]): boolean {
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  return ids.some((id) => {
    const seen = new Set<string>();
    for (let at: string | null | undefined = id; at && !seen.has(at); at = byId.get(at)?.lineage?.parentThreadId) {
      if (!byId.has(at)) return true;
      seen.add(at);
    }
    return false;
  });
}

export function createBotSessions({
  supported,
  sessions: readSessions,
  threads: readThreads,
  archived: readArchived,
  bots,
  rooms,
  setup,
  whose = async () => new Map(),
  t3,
  stopMs = 10_000,
  endMs = 15_000,
  stepMs = 500,
  log = () => {},
}: {
  /** Isolation can run here (Linux): elsewhere nothing is ever listed. */
  supported: () => boolean;
  /** Every agent session T3 runs, from the process table. */
  sessions: () => Promise<T3Session[]>;
  /** Every thread T3 has, subagents' too, but the archived ones. */
  threads: () => Promise<SessionThread[]>;
  /** Those, which as a rule have no session: asked for only when one's thread, or one above it, isn't among the others. */
  archived: () => Promise<SessionThread[]>;
  bots: () => Promise<SessionBot[]>;
  rooms: () => Promise<SessionRoom[]>;
  setup: () => Promise<Setup>;
  /** Whose each of these conversations of a bot is. */
  whose?: (slug: string, threadIds: readonly string[]) => Promise<ReadonlyMap<string, WhoseConversation>>;
  t3: {
    dispatch: (command: object) => Promise<unknown>;
    /** T3's own sessions of a thread. */
    providerSessions: (threadId: string) => Promise<{ id: string; status?: string }[]>;
  };
  /** How long a bot that is working may take to stop, and an ended session to go. */
  stopMs?: number;
  endMs?: number;
  stepMs?: number;
  log?: (line: string) => void;
}) {
  const sessions = joined(readSessions);
  const unarchived = joined(readThreads);
  const archived = joined(readArchived);
  async function threads(ids: string[]): Promise<SessionThread[]> {
    const all = await unarchived();
    return lacks(all, ids) ? [...(await archived()), ...all] : all;
  }

  let said = "";
  /** `opening`: a conversation a message is about to go to, which counts as people's whatever is said of it. */
  async function list(opening?: string): Promise<SessionsAnswer> {
    if (!supported()) return { checked: true, sessions: [] };
    try {
      const now = await setup();
      const running = await sessions();
      const [all, known, places] = await Promise.all([
        threads(running.flatMap(({ threadId }) => threadId ?? [])),
        bots(),
        rooms(),
      ]);
      const ownerOf = createOwnerOf(known, places, all);
      const asked = new Map<string, string[]>();
      if (now.on && now.peopleHere)
        for (const thread of all.filter(({ id }) => running.some((one) => one.threadId === id))) {
          const bot = ownerOf(thread)?.bot;
          if (bot && !bot.adopted) asked.set(bot.slug, [...(asked.get(bot.slug) ?? []), thread.id]);
        }
      const theirs = await Promise.all([...asked].map(([slug, ids]) => whose(slug, ids)));
      said = "";
      return {
        checked: true,
        sessions: listSessions({
          sessions: running,
          threads: all,
          bots: known,
          rooms: places,
          now,
          whose: new Map([
            ...theirs.flatMap((answers) => [...answers]),
            ...(opening === undefined ? [] : [[opening, "people"] as const]),
          ]),
        }),
      };
    } catch (error) {
      const line = `couldn't read the running sessions: ${error instanceof Error ? error.message : error}`;
      if (line !== said) log(line); // a page open asks every few seconds
      said = line;
      return { checked: false, sessions: [] };
    }
  }

  // The bots being restarted wait together, so a look at T3 or at the process table is one for all of them.
  let waiting: Promise<void> | null = null;
  const tick = () => (waiting ??= pause(stepMs).finally(() => (waiting = null)));
  async function until(done: () => Promise<boolean>, ms: number): Promise<boolean> {
    for (const end = Date.now() + ms; ;) {
      if (await done().catch(() => false)) return true;
      if (Date.now() >= end) return false;
      await tick();
    }
  }
  const working = async (id: string) => {
    const thread = (await threads([id])).find((one) => one.id === id);
    return thread ? workOf(thread) : null;
  };

  /** Ends T3's sessions of a thread. Whether there was any. */
  async function detach(threadId: string): Promise<boolean> {
    const live = (await t3.providerSessions(threadId)).filter((one) => one.status !== "stopped");
    for (const { id } of live)
      await t3.dispatch({
        type: "provider-session.detach",
        threadId,
        providerSessionId: id,
        reason: "Restarted in Kinbot for the settings in use now.",
      });
    return live.length > 0;
  }

  async function restart(answer: SessionsAnswer, threadId: string, stop: boolean): Promise<RestartOutcome> {
    if (!answer.checked) return "failed";
    const row = answer.sessions.find((one) => one.threadId === threadId);
    if (!row) return "gone";
    if (row.reason === "never") return "failed";
    const before = new Set((await sessions()).filter((one) => one.threadId === threadId).map(({ pid }) => pid));
    if (await working(threadId)) {
      if (!stop) return "busy";
      // Its helpers are other sessions: they go on, and are in the list themselves if they need it.
      await t3.dispatch({ type: "thread.stop", threadId, stopDelegatedTasks: false, reason: "Restarting the session" });
      await until(async () => !(await working(threadId))?.turn, stopMs);
    }
    if (!stop && (await working(threadId))) return "busy"; // a message came in meanwhile
    if (!(await detach(threadId))) return "failed";
    const ended = await until(async () => !(await sessions()).some(({ pid }) => before.has(pid)), endMs);
    return ended ? "ended" : "ending";
  }

  // One run at a time for each bot: two pages pressing the button would each stop what the other just let start. The other bots' messages
  // don't wait for it (ending a session takes up to 25 s).
  const queues = new Map<string, Promise<unknown>>();
  function inTurn<T>(slug: string, work: () => Promise<T>): Promise<T> {
    const run = (queues.get(slug) ?? Promise.resolve()).then(work);
    const last = run.catch(() => {}).then(() => void (queues.get(slug) === last && queues.delete(slug)));
    queues.set(slug, last);
    return run;
  }
  async function restartAll(wanted: { id: string; stop: boolean }[]) {
    const now = await list();
    const slugOf = new Map(now.sessions.map(({ threadId, slug }) => [threadId, slug]));
    const bySlug = new Map<string | undefined, typeof wanted>();
    for (const one of wanted) bySlug.set(slugOf.get(one.id), [...(bySlug.get(slugOf.get(one.id)) ?? []), one]);
    const all = await Promise.all(
      [...bySlug].map(async ([slug, of]): Promise<Record<string, RestartOutcome>> => {
        // A thread that isn't a bot's with an old session is never touched.
        if (slug === undefined) return Object.fromEntries(of.map(({ id }) => [id, now.checked ? "gone" : "failed"]));
        return restartOf(slug, of);
      }),
    );
    return Object.assign({}, ...all) as Record<string, RestartOutcome>;
  }
  function restartOf(slug: string, wanted: { id: string; stop: boolean }[]) {
    return inTurn(slug, async () => {
      const results: Record<string, RestartOutcome> = {};
      // Looked at again now: another run of this bot's may have ended it.
      const answer = await list();
      await Promise.all(
        wanted.map(async ({ id, stop }) => {
          results[id] = await restart(answer, id, stop).catch((error) => {
            log(`couldn't restart ${id}: ${error instanceof Error ? error.message : error}`);
            return "failed" as const;
          });
        }),
      );
      return results;
    });
  }

  /**
   * Before a message goes to a conversation people read or write: a session it has that isn't what one started now would be (from before
   * somebody joined, from an earlier version, or whose instructions were replaced under it) ends first, and the message opens another. What
   * such a session was still running goes with it. Throws when one may be left. Where the process table can't be read, every session ends.
   * `unsure`: nobody can say now whose the conversation is, so it may be the owner's alone. What it is running isn't ended for that, nor
   * does the message go to it: it throws, and goes when it is sent again and T3 answers.
   */
  function settle(slug: string, threadId: string, unsure = false): Promise<void> {
    return inTurn(slug, async () => {
      const answer = await list(threadId);
      if (!answer.checked) {
        if (unsure && (await working(threadId).catch(() => true))) throw new Error(UNSURE);
        return void (await detach(threadId));
      }
      const row = answer.sessions.find((one) => one.threadId === threadId);
      if (!row || ["never", "no-containers", "read-only"].includes(row.reason)) return;
      if (unsure && row.work) throw new Error(UNSURE);
      const outcome = await restart(answer, threadId, true);
      if (outcome === "ended" || outcome === "gone") return;
      throw new Error(
        "This bot's session couldn't be restarted for a conversation with people. Try again in a moment.",
      );
    });
  }
  /**
   * The same for the ones no message of Kinbot's goes to first (a person's routine in an open conversation of the owner's). An answer on
   * its way is left to end; a command in the background isn't. One nobody can say whose it is (T3 didn't answer) is left for the next time.
   */
  async function sweep() {
    const answer = await list();
    const left = answer.sessions.filter(({ reason, threadId }) => reason === "writable" && threadId !== null);
    if (left.length)
      await restartAll(left.map(({ threadId, work }) => ({ id: threadId!, stop: !work?.turn && !work?.asking })));
  }
  /** The bot's conversations with a session now. Throws when that can't be read. */
  async function open(slug: string): Promise<string[]> {
    const running = (await sessions()).flatMap(({ threadId }) => threadId ?? []);
    const [all, known, places] = await Promise.all([threads(running), bots(), rooms()]);
    const ownerOf = createOwnerOf(known, places, all);
    return all
      .filter((thread) => running.includes(thread.id) && ownerOf(thread)?.bot.slug === slug)
      .map(({ id }) => id);
  }
  /** Ends a conversation's session while it does nothing, so the next message opens another. Whether it has none now. */
  function rest(slug: string, threadId: string): Promise<boolean> {
    return inTurn(slug, async () => {
      if (await working(threadId)) return false;
      await detach(threadId);
      return true;
    });
  }
  return { list: () => list(), restart: restartAll, settle, sweep, open, rest };
}

const MAX_THREADS = 200;

export function createBotSessionRoutes({
  control,
  send,
  readBody,
  requireJson,
  checkOrigin,
}: {
  control: ReturnType<typeof createBotSessions>;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string | string[]>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
}) {
  const noStore = { "cache-control": "no-store" };
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      if (url.pathname === "/api/isolation/sessions") {
        if (req.method !== "GET") return (send(res, 405, { error: "Method not allowed" }), true);
        return (send(res, 200, await control.list(), noStore), true);
      }
      if (url.pathname !== "/api/isolation/sessions/restart") return false;
      if (req.method !== "POST") return (send(res, 405, { error: "Method not allowed" }), true);
      if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
      requireJson(req);
      const body = await readBody(req);
      const threads: unknown = body?.threads;
      const valid =
        Array.isArray(threads) &&
        threads.length > 0 &&
        threads.length <= MAX_THREADS &&
        threads.every((one) => typeof one?.id === "string" && one.id && (one.stop === undefined || one.stop === true));
      if (!valid) return (send(res, 400, { error: "threads must be a list of { id, stop? }" }), true);
      const wanted = new Map((threads as { id: string; stop?: true }[]).map(({ id, stop }) => [id, stop === true]));
      const results = await control.restart([...wanted].map(([id, stop]) => ({ id, stop })));
      return (send(res, 200, { results, ...(await control.list()) }, noStore), true);
    },
  };
}
