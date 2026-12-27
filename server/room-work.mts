// The long work of a room's bots: a command one left running when it answered (a render, a build). Claude keeps it going after the
// answer, and calls the bot again by itself when it ends; T3 lists it (`pendingBackgroundTasks`) and keeps the new answer as a run of the
// same conversation. This ties the two: the command is written on the part of the turn that started it (`RoomRun.work`), and the answer
// it brings is one of the room's (`RoomEngine.wake`), for whoever that turn was for.
//
// - T3 is the list. It is read again whenever it says something of a conversation of a room, and once a minute for what still runs, so a
//   gateway that was off finds what ended meanwhile.
// - T3 says that a command ended, and how, only in the answer it begins. One that ends while the bot answers something else is told to
//   the bot in that answer and to nobody else (`ended`); one that is gone with no answer at all, as after T3 was switched off, is `lost`.
// - Nothing here starts a command. "Stop" ends one, and only that one.
import type { IncomingMessage, ServerResponse } from "node:http";
import { constants, promises as fs } from "node:fs";
import path from "node:path";
import { goingOn, type LongWork, type WorkEnd, type WorkOutput } from "../shared/long-work.mts";
import { tr } from "./owner-language.mts";
import { RoomsError, type Room, type RoomRun, type RoomsStore, type RoomTurn } from "./rooms.mts";
import type { RoomEngine } from "./room-turn.mts";

type Task = { taskId: string; kind: string; description?: string; itemId?: string; runId?: string };
type Item = {
  id: string;
  type?: string;
  runId?: string | null;
  startedAt?: string | null;
  source?: { kind?: string | null } | null;
  outcome?: string;
  summary?: string;
  output?: unknown;
};
type Run = {
  id: string;
  ordinal?: number;
  status?: string;
  userMessageId?: string;
  requestedAt?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
};
type Seen = {
  runs?: Run[] | null;
  turnItems?: Item[] | null;
  providerThreads?: { pendingBackgroundTasks?: Task[] | null }[] | null;
} | null;
type Shell = { id: string; pendingBackgroundTasks?: unknown[] | null };
type Part = { turn: RoomTurn; run: RoomRun };

const LIVE = new Set(["preparing", "starting", "running", "waiting"]);
const ENDS: Record<string, WorkEnd> = { completed: "done", failed: "failed", cancelled: "stopped" };
/** How long a command that left T3's list may still be told of by the answer it begins. */
const TOLD_IN_MS = 15_000;
const LOOK_AGAIN_MS = 2_000;
const MAX_WHAT = 120;
/** The end of the output that is read, more than what is shown: a secret is hidden by how it begins. */
const TAIL = 64 * 1024;
const MAX_LINES = 40;
/** The end of a private key whose beginning was written before what is read. */
const KEY_END = /^(?:(?!-----BEGIN )[\s\S])*?-----END (?:[A-Z0-9]{1,20} ){0,5}PRIVATE KEY-----/u;

const time = (at: string | null | undefined) => Date.parse(at ?? "") || 0;
const iso = (ms: number) => new Date(ms).toISOString();
const oneLine = (text: string) => {
  const line = text.replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ").trim();
  return line.length > MAX_WHAT ? `${line.slice(0, MAX_WHAT - 1)}…` : line;
};

/** The file Claude said a command writes to, from its own answer to the call that started it. */
export function outputFile(said: unknown, id: string): string | null {
  const file =
    typeof said === "string"
      ? /^Command running in background with ID: (\S+?)\. Output is being written to: ((?:\/|[A-Za-z]:[\\/]).+?\.output)\./u.exec(
          said,
        )
      : null;
  return file?.[1] === id && path.basename(file[2]!) === `${id}.output` ? path.normalize(file[2]!) : null;
}

/** What a terminal would show of the last lines: no colours, a line written over is its last writing, and what is secret hidden. */
export function lastLines(raw: string, whole: boolean, mask: (text: string) => string = (text) => text): WorkOutput {
  const lines = raw
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/gu, "")
    .split("\n")
    .map((line) =>
      line
        .replace(/\r+$/u, "")
        .split("\r")
        .at(-1)!
        .replace(/[^\P{Cc}\t]/gu, "")
        .trimEnd(),
    );
  if (!whole) lines.shift(); // half a line
  while (lines.at(-1) === "") lines.pop();
  const shown = mask(lines.join("\n").replace(KEY_END, "•••")).split("\n");
  return { text: shown.slice(-MAX_LINES).join("\n"), cut: !whole || shown.length > MAX_LINES };
}

async function tail(file: string): Promise<{ raw: string; whole: boolean } | null> {
  // Windows opens what a link leads to whatever the flags say.
  if ((await fs.lstat(file).catch(() => null))?.isFile() !== true) return null;
  const handle = await fs
    .open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    .catch(() => null);
  if (!handle) return null;
  try {
    const info = await handle.stat();
    if (!info.isFile()) return null;
    const from = Math.max(0, info.size - TAIL);
    const buffer = Buffer.alloc(info.size - from);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, from);
    return { raw: buffer.subarray(0, bytesRead).toString("utf8"), whole: from === 0 };
  } finally {
    await handle.close();
  }
}

/** The processes of the command that writes to a file: Claude starts each in a group of its own. Null where that can't be seen. */
async function groupOf(file: string): Promise<number | null> {
  for (const pid of (await fs.readdir("/proc").catch(() => [])).filter((name) => /^\d+$/u.test(name))) {
    if ((await fs.readlink(`/proc/${pid}/fd/1`).catch(() => null)) !== file) continue;
    const stat = await fs.readFile(`/proc/${pid}/stat`, "utf8").catch(() => "");
    // "pid (name) state ppid pgrp": the name may hold anything.
    if (stat.slice(stat.lastIndexOf(")") + 2).split(" ")[2] === pid) return Number(pid);
  }
  return null;
}
export async function endGroup(
  file: string,
  kill: (pid: number, signal: NodeJS.Signals) => unknown = process.kill,
  graceMs = 5_000,
): Promise<boolean> {
  const group = await groupOf(file);
  if (!group) return false;
  kill(-group, "SIGTERM");
  setTimeout(() => {
    void groupOf(file)
      .then((still) => still === group && kill(-group, "SIGKILL"))
      .catch(() => {}); // it ended in between
  }, graceMs).unref();
  return true;
}

export function createRoomWork({
  rooms,
  rpc,
  engine,
  here,
  mask = (text) => text,
  end = (file) => endGroup(file),
  now = Date.now,
  later = (work, ms) => void setTimeout(work, ms).unref(),
  log = () => {},
}: {
  rooms: RoomsStore;
  rpc: { call(tag: string, payload: object): Promise<unknown>; dispatch(command: object): Promise<unknown> };
  engine: Pick<RoomEngine, "wake" | "takeBack">;
  /** Whether the bot's conversations are on this computer, where what a command writes can be read. */
  here: (slug: string) => Promise<boolean>;
  mask?: (text: string) => string;
  /** Ends the command that writes to this file; false when it can't be found. */
  end?: (file: string) => Promise<boolean>;
  now?: () => number;
  later?: (work: () => void, ms: number) => void;
  log?: (line: string) => void;
}) {
  const bornAt = now();
  /** Since when T3 no longer lists a command nobody told the end of. */
  const missing = new Map<string, number>();
  /** The conversations with a command the rooms still take for running. */
  const following = new Set<string>();
  /** The look at a conversation that is going, and the one after it. */
  type Next = { tries: number; done: Promise<void> };
  const looks = new Map<string, { going: Promise<void>; next?: Next }>();
  const again = new Set<string>();

  const project = (threadId: string) => rpc.call("orchestration.getThreadProjection", { threadId }) as Promise<Seen>;

  /**
   * One look at a conversation at a time, and one more waiting, which sees all that was said meanwhile: each reads all of it. Never
   * throws: the next word of T3's, or the next minute, looks again.
   */
  function look(threadId: string, tries = 0): Promise<void> {
    const at = looks.get(threadId);
    if (at?.next) {
      at.next.tries = Math.min(at.next.tries, tries);
      return at.next.done;
    }
    if (at) {
      const next: Next = { tries, done: at.going.then(() => lookNow(threadId, next.tries)) };
      at.next = next;
      return next.done;
    }
    return lookNow(threadId, tries);
  }
  function lookNow(threadId: string, tries: number): Promise<void> {
    const at: { going: Promise<void>; next?: Next } = {
      going: lookOnce(threadId, tries)
        .catch((error: Error) => log(`[rooms] long work: ${error.message}`))
        .then(() => {
          if (!at.next) looks.delete(threadId);
        }),
    };
    looks.set(threadId, at);
    return at.going;
  }
  function lookAgain(threadId: string, tries: number) {
    if (again.has(threadId)) return;
    again.add(threadId);
    later(() => {
      again.delete(threadId);
      void look(threadId, tries);
    }, LOOK_AGAIN_MS);
  }

  async function lookOnce(threadId: string, tries: number): Promise<void> {
    const mine = (room: Room) => [...room.members, ...room.formerMembers].find((one) => one.threadId === threadId);
    const found = await rooms.find((one) => !!mine(one));
    if (!found) return;
    const seen = await project(threadId);
    // Read after T3 was: a run the room wrote down meanwhile is known.
    const room = await rooms.get(found.id);
    const slug = room && mine(room)?.slug;
    if (!room || !slug || !seen) return;
    const items = seen.turnItems ?? [];
    const runs = seen.runs ?? [];
    const parts: Part[] = room.turns.flatMap((turn) =>
      turn.runs.filter((run) => run.slug === slug).map((run) => ({ turn, run })),
    );
    const partOf = (runId: string | null | undefined) =>
      runId
        ? parts.findLast(({ run }) => [run.runId, run.replyRunId, ...(run.chainRunIds ?? [])].includes(runId))
        : undefined;
    const save = (part: Part, work: LongWork) => {
      part.run.work = [...(part.run.work ?? []).filter((one) => one.id !== work.id), work];
      return rooms.setWork(room.id, part.turn.id, part.run.runId, work);
    };
    const open = () =>
      parts.flatMap((part) =>
        (part.run.work ?? []).filter((work) => !work.end && work.threadId === threadId).map((work) => ({ part, work })),
      );
    const over = async (one: { part: Part; work: LongWork }, how: WorkEnd, at: number) => {
      missing.delete(one.work.id);
      const { stopping, ...work } = one.work;
      await save(one.part, { ...work, end: stopping && how !== "done" ? "stopped" : how, endedAt: iso(at) });
      log(`[rooms] ${room.name}: ${slug}'s long work: ${how}`);
    };

    const listed = (seen.providerThreads ?? [])
      .flatMap((one) => one.pendingBackgroundTasks ?? [])
      .filter((task) => task.kind === "command");
    let unsure = false;
    for (const task of listed) {
      if (parts.some(({ run }) => run.work?.some((work) => work.id === task.taskId))) continue;
      const part = partOf(task.runId);
      // The room may not have written the run down yet; one the owner began in T3 Code never is.
      if (!part) unsure = true;
      else if (task.itemId) {
        const item = items.find((one) => one.id === task.itemId) ?? (await itemOf(threadId, task.itemId));
        await save(part, {
          id: task.taskId,
          item: task.itemId,
          threadId,
          what: oneLine(mask(task.description ?? "")),
          startedAt: item?.startedAt ?? iso(now()),
        });
      }
    }

    const told = items.filter(
      (item) =>
        item.type === "notification" &&
        /^(?:background_)?command$/u.test(item.source?.kind ?? "") &&
        !!ENDS[item.outcome ?? ""] &&
        !!item.runId &&
        !partOf(item.runId),
    );
    for (const item of told) {
      const at = time(item.startedAt);
      const left = open().filter(({ work }) => time(work.startedAt) <= at);
      // One T3 names that isn't known here ended without ever being seen: it is none of those that are.
      const name = /"([\s\S]+)"/u.exec(item.summary ?? "")?.[1];
      const same = left.filter(({ work }) => !!name && work.what === oneLine(mask(name)));
      const maybe = same.length ? same : left.filter(({ work }) => !name || !work.what);
      const gone = maybe.filter(({ work }) => !listed.some((task) => task.taskId === work.id));
      const one = same.length
        ? (gone[0] ?? same[0])
        : gone.length === 1
          ? gone[0]
          : left.length === 1
            ? maybe[0]
            : undefined;
      const run = runs.find((candidate) => candidate.id === item.runId);
      const before = runs
        .filter((candidate) => (candidate.ordinal ?? 0) < (run?.ordinal ?? 0))
        .toSorted((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0));
      // One that was over before it was ever seen: only a new one, and only when the room was the last to speak there.
      const part = one?.part ?? (at >= bornAt ? partOf(before.at(-1)?.id) : undefined);
      if (!part) unsure ||= at >= bornAt;
      if (!part || !run?.userMessageId) continue;
      // The return is written down before the end of the command: a gateway that stops in between finds it, and says the end then.
      // A bot that left the room doesn't come back to it.
      if (!room.members.some((member) => member.slug === slug))
        await rpc.dispatch({ type: "thread.stop", threadId, stopDelegatedTasks: true });
      else
        await engine.wake(room.id, {
          slug,
          threadId,
          runId: run.id,
          messageId: run.userMessageId,
          turnId: part.turn.id,
          work: one?.work.id ?? "",
          at: item.startedAt ?? iso(now()),
        });
      if (one) await over(one, ENDS[item.outcome!]!, at);
      parts.push({ turn: part.turn, run: { slug, runId: run.id } });
    }

    for (const one of open()) {
      const back = items.find(
        (item) => ENDS[item.outcome ?? ""] && partOf(item.runId)?.turn.woke?.work === one.work.id,
      );
      if (back) {
        await over(one, ENDS[back.outcome!]!, time(back.startedAt));
        continue;
      }
      if (listed.some((task) => task.taskId === one.work.id)) {
        missing.delete(one.work.id);
        continue;
      }
      const since = missing.get(one.work.id) ?? now();
      missing.set(one.work.id, since);
      const began = time(one.work.startedAt);
      const stopped = items.findLast((item) => item.type === "run_interrupt_request" && time(item.startedAt) > began);
      if (stopped || one.work.stopping) await over(one, "stopped", time(stopped?.startedAt) || since);
      else if (now() - since < TOLD_IN_MS) unsure = true;
      else {
        const own = partOf(one.part.run.runId)?.run.runId;
        const answered = runs.some(
          (run) =>
            run.id !== own &&
            time(run.startedAt) > began &&
            (LIVE.has(run.status ?? "") || time(run.completedAt) >= began),
        );
        await over(one, answered ? "ended" : "lost", since);
      }
    }
    if (open().length) following.add(threadId);
    else following.delete(threadId);
    if (unsure && tries < 15) lookAgain(threadId, tries + 1);
  }

  const itemOf = async (threadId: string, itemId: string) =>
    ((await rpc.call("orchestration.getTurnItem", { threadId, itemId }).catch(() => null)) as { item?: Item } | null)
      ?.item ?? null;

  /** Everything the rooms still take for running. */
  async function sweep(): Promise<void> {
    const threads = new Set((await rooms.list()).flatMap((room) => goingOn(room.turns).map((work) => work.threadId)));
    await Promise.all([...threads].map((threadId) => look(threadId)));
  }

  async function named(roomId: string, workId: string) {
    const room = await rooms.get(roomId);
    for (const turn of room?.turns ?? [])
      for (const run of turn.runs) {
        const work = run.work?.find((one) => one.id === workId);
        if (work) return { turn, run, work };
      }
    throw new RoomsError(tr("roomWork.gone"), 404);
  }
  async function fileOf({ run, work }: { run: RoomRun; work: LongWork }): Promise<string | null> {
    if (!(await here(run.slug).catch(() => false))) return null;
    return outputFile((await itemOf(work.threadId, work.item))?.output, work.id);
  }

  let known = false;
  return {
    look,
    sweep,
    noticeShell(event: { snapshot?: { threads?: Shell[] } | null; thread?: Shell }) {
      if (event.snapshot && !known) {
        known = true; // T3 answers: what went on while the gateway was off is taken up
        void engine
          .takeBack()
          .then(sweep)
          .catch((error: Error) => log(`[rooms] long work: ${error.message}`));
      }
      for (const thread of event.snapshot?.threads ?? (event.thread ? [event.thread] : []))
        if (thread.pendingBackgroundTasks?.length || following.has(thread.id)) void look(thread.id);
    },

    /** The last lines a command wrote, with what is secret in them hidden. */
    async output(roomId: string, workId: string): Promise<WorkOutput> {
      const file = await fileOf(await named(roomId, workId));
      const read = file && (await tail(file));
      if (!read) return { text: null, cut: false };
      return lastLines(read.raw, read.whole, mask);
    },

    /** Ends one command. The bot isn't called back for it, unless something else of its goes on that has to stay. */
    async stop(roomId: string, workId: string): Promise<void> {
      const one = await named(roomId, workId);
      if (one.work.end) return;
      const { threadId } = one.work;
      const seen = await project(threadId);
      const alone =
        !(seen?.runs ?? []).some((run) => LIVE.has(run.status ?? "") || run.status === "queued") &&
        (seen?.providerThreads ?? [])
          .flatMap((thread) => thread.pendingBackgroundTasks ?? [])
          .every((task) => task.taskId === workId);
      const saved = (work: LongWork) => rooms.setWork(roomId, one.turn.id, one.run.runId, work);
      await saved({ ...one.work, stopping: true });
      try {
        // T3 stops a whole conversation: only when this is all there is in it.
        if (alone) await rpc.dispatch({ type: "thread.stop", threadId, stopDelegatedTasks: true });
        else {
          const file = await fileOf(one);
          if (!file || !(await end(file))) throw new RoomsError(tr("roomWork.notAlone"), 409);
        }
      } catch (error) {
        await saved(one.work);
        throw error;
      }
      void look(threadId);
    },

    /** Ends all that is left running in a room, and with it what its bots are answering there. */
    async stopAll(room: Room): Promise<void> {
      const going = room.turns.flatMap((turn) =>
        turn.runs.flatMap((run) => (run.work ?? []).filter((work) => !work.end).map((work) => ({ turn, run, work }))),
      );
      const save = (stopping: boolean, threadId: string) =>
        Promise.all(
          going
            .filter(({ work }) => work.threadId === threadId)
            .map(({ turn, run, work }) =>
              rooms.setWork(room.id, turn.id, run.runId, stopping ? { ...work, stopping } : work),
            ),
        );
      await Promise.all(
        [...new Set(going.map(({ work }) => work.threadId))].map(async (threadId) => {
          await save(true, threadId);
          await rpc
            .dispatch({ type: "thread.stop", threadId, stopDelegatedTasks: true })
            .catch(() => save(false, threadId));
          void look(threadId);
        }),
      );
    },

    /**
     * The room's folder changed: besides what is left running, the answers T3 still gives here end, those the room no longer waits for
     * too (the gateway was started again, or the bot took longer than its time). They would go on writing in the folder that was.
     */
    async leaveFolder(room: Room): Promise<void> {
      const left = new Set(goingOn(room.turns).map((work) => work.threadId));
      await this.stopAll(room);
      await Promise.all(
        room.members.map(async ({ threadId }) => {
          if (!threadId || left.has(threadId)) return;
          const seen = await project(threadId).catch(() => null);
          if (seen?.runs?.some((run) => LIVE.has(run.status ?? "")))
            await rpc.dispatch({ type: "thread.stop", threadId, stopDelegatedTasks: true }).catch(() => {});
        }),
      );
    },
  };
}
export type RoomWork = ReturnType<typeof createRoomWork>;

/** `/api/rooms/:id/work/:work` (GET, its last lines) and `/stop`; `/api/rooms/:id/turns/:turn/resume`. The server owner's alone (gate.mts). */
const ROUTE = /^\/api\/rooms\/([^/]{1,80})\/(?:work\/([\w-]{1,80})(\/stop)?|turns\/([\w-]{1,80})\/resume)$/u;
export function createRoomWorkRoutes({
  work,
  engine,
  send,
  requireJson,
  checkOrigin,
  log = () => {},
}: {
  work: Pick<RoomWork, "output" | "stop">;
  engine: Pick<RoomEngine, "resume">;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
  log?: (line: string) => void;
}) {
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      const route = ROUTE.exec(url.pathname);
      if (!route) return false;
      const [, roomId, workId, stops, turnId] = route;
      const allow = stops || turnId ? "POST" : "GET";
      if (req.method !== allow) return (send(res, 405, { error: `Use ${allow}` }, { allow }), true);
      try {
        if (allow === "GET")
          return (send(res, 200, await work.output(roomId!, workId!), { "cache-control": "no-store" }), true);
        requireJson(req);
        if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
        await (turnId ? engine.resume(roomId!, turnId) : work.stop(roomId!, workId!));
        send(res, 200, { ok: true });
      } catch (error) {
        const { status = 500, message } = error as Error & { status?: number };
        if (status === 500) log(`[rooms] ${url.pathname}: ${message}`);
        send(res, status, { error: status === 500 ? tr("roomWork.failedRequest") : message });
      }
      return true;
    },
  };
}
