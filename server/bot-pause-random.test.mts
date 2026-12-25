// What a person writes to a bot that is paused and back, in any order things may happen (section 54): nothing written is lost, and
// nothing is done twice. T3 is a fake as strict as the real one (checked against the installed nightly 0.1.17): a command id it took is
// answered again without a second message, one it refused is refused for ever, a cancelled queued run disappears, and what waits behind a
// run goes when that ends. An answer may be lost after T3 did what was asked, T3 may be away, and the gateway may stop at any await.
// Beside the page there are a chat app, another device straight on T3, the routines, a bot whose files can't be read for a while, and a
// conversation that is put away or deleted; a person may also stop now, remove, answer or leave what waits.
//   PAUSE_SEED=2391 bun run test …      one game, by its number
//   PAUSE_SEEDS=20000 …                 many (ten minutes); PAUSE_FROM=20001 begins there
import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createBotPause } from "./bot-pause.mts";
import { BotPausedError, createPageGate } from "./bot-pause-gate.mts";
import type { Kept, PauseState } from "./bot-pause-store.mts";

/** The same numbers for the same seed: a failure is run again by its own. */
function dice(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  return { next, one: <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)]! };
}
const refusal = (message: string, name = "OrchestratorDispatchError") =>
  Object.assign(new Error(message), { cause: [{ _tag: "Fail", error: { name, message } }] });
const silence = () => Object.assign(new Error("T3 did not answer"), { name: "T3TimeoutError" });
type Run = {
  id: string;
  status: string;
  userMessageId: string;
  requestedAt: string;
  startedAt: string | null;
  queueHeld?: boolean;
  began?: string;
};
/** The message as the person wrote it: one that was stopped as it began goes again under a name of its own. */
const wrote = (id: string) => id.replace(/(:again)+$/u, "");
/** Lets go what runs in the background, without waiting for what a dead T3 or gateway never answers. */
const breathe = async (turns = 12) => {
  for (let i = 0; i < turns; i += 1) await new Promise((resolve) => setImmediate(resolve));
};
const CHATS = ["main", "trip", "zap"];
/** T3 shows a run `starting`, with no `startedAt`, for some 20 ms. */
const ACTIVE = new Set(["starting", "running", "waiting"]);
const ROUTINE = "scheduled-task-message:";

/** Whether what waits has a reason to ask for a person's yes. */
const asks = (kept: Kept) => kept.kind !== "own" || kept.ask === true || kept.state === "failed";

async function play(seed: number, steps: number) {
  const { next, one } = dice(seed);
  const dir = await mkdtemp(path.join(tmpdir(), "pause-random-"));
  let now = Date.parse("2026-12-24T17:20:00Z");
  const story: string[] = [];
  const chats = new Map(
    CHATS.map((id) => [id, { runs: [] as Run[], messages: [] as any[], gone: false, archived: false }]),
  );
  const tasks = ["r1", "r2", "r3"].map((id) => ({
    id,
    title: id,
    enabled: true,
    nextRunAt: "2026-12-25T08:00:00Z",
    schedule: { type: "fixed_time", timeOfDay: "08:00" },
  }));
  /** The bots' files can't be read: whose anything is can't be told. */
  let blind = false;
  /** What a person took away or left, and what "Stop now" cut while the bot was at it: these may have no answer. */
  const letGo = new Set<string>();
  const receipts = new Map<string, "taken" | "refused">();
  /** Every answer a message got to its end, by the message as the person wrote it. */
  const answered: string[] = [];
  let runs = 0;
  let trouble: "none" | "away" | "lost" | "refuse" = "none";
  const begin = (chat: string) => {
    const { runs: line } = chats.get(chat)!;
    if (line.some((run) => ACTIVE.has(run.status))) return;
    const first = line.find((run) => run.status === "queued" && !run.queueHeld);
    if (first) Object.assign(first, { status: "starting", began: new Date(now).toISOString() });
  };
  const finish = (chat: string) => {
    const run = chats.get(chat)!.runs.find((candidate) => ACTIVE.has(candidate.status));
    if (!run) return;
    Object.assign(run, { status: "completed", startedAt: run.startedAt ?? new Date(now).toISOString() });
    if (!run.userMessageId.startsWith(ROUTINE)) answered.push(wrote(run.userMessageId));
    begin(chat);
  };
  const arrives = (chat: string, message: { id: string; [key: string]: unknown }) => {
    const { runs: line } = chats.get(chat)!;
    // After a stop T3 holds its queue till a person writes: theirs goes first, and the rest after it.
    const held = line.some((run) => run.queueHeld);
    const releases = message.createdBy === "user";
    if (releases) for (const run of line) delete run.queueHeld;
    const goes = releases && held && !line.some((run) => ACTIVE.has(run.status));
    line.push({
      id: `run-${++runs}`,
      status: goes ? "starting" : "queued",
      userMessageId: message.id,
      requestedAt: new Date(now).toISOString(),
      startedAt: null,
      ...(goes ? { began: new Date(now).toISOString() } : held && !releases ? { queueHeld: true } : {}),
    });
    chats.get(chat)!.messages.push(message);
    begin(chat);
  };
  async function dispatch(_env: string | null, command: any) {
    story.push(`[${command.type} ${command.messageId ?? command.runId ?? ""} ${command.commandId ?? ""}]`);
    if (trouble === "away") throw new Error("socket not open");
    const before = receipts.get(command.commandId);
    if (before === "taken") return { sequence: 1 };
    if (before === "refused") throw refusal("Previously rejected.", "OrchestratorCommandPreviouslyRejectedError");
    const no = (message: string): never => {
      if (command.commandId) receipts.set(command.commandId, "refused");
      throw refusal(message);
    };
    const chat = chats.get(command.threadId)!;
    if (chat.gone) no("no such thread");
    if (command.type === "message.dispatch") {
      if (trouble === "refuse" || chat.archived) no("refused");
      arrives(command.threadId, { ...command, id: command.messageId });
    } else if (command.type === "queued-run.cancel") {
      const at = chat.runs.findIndex((run) => run.id === command.runId && run.status === "queued");
      if (at < 0) no("not queued");
      chat.runs.splice(at, 1);
    } else if (command.type === "thread.stop") {
      for (const run of chat.runs) if (run.status === "queued") run.queueHeld = true;
      const pause = disk()?.bots.atlas;
      const cut = chat.runs.filter(({ status }) => ACTIVE.has(status));
      for (const run of cut)
        if (pause?.running === "stop" && run.began! <= pause.since) letGo.add(wrote(run.userMessageId));
      // T3 answers before the run shows as interrupted.
      void breathe(one([0, 0, 1, 3, 8])).then(() => {
        for (const run of cut) if (ACTIVE.has(run.status)) run.status = "interrupted";
      });
    }
    if (command.commandId) receipts.set(command.commandId, "taken");
    if (trouble === "lost") throw silence();
    return { sequence: 1 };
  }
  const reads = <T,>(value: () => T): Promise<T> =>
    trouble === "away" ? Promise.reject(new Error("socket not open")) : Promise.resolve(value());
  const seeing = async () => {
    if (blind) throw new Error("the bots can't be read");
  };
  let lives = 0;
  const fileOf = (n: number) => path.join(dir, `pauses-${n}.json`);
  /** One life of the gateway: `dead` cuts it at its next word with T3, and what it still writes nobody reads. */
  const boot = () => {
    const life = { dead: false };
    if (lives && existsSync(fileOf(lives))) copyFileSync(fileOf(lives), fileOf(lives + 1));
    lives += 1;
    const alive = <T,>(work: () => Promise<T>): Promise<T> => (life.dead ? new Promise<T>(() => {}) : work());
    const pause = createBotPause({
      file: fileOf(lives),
      gone: async () => (await seeing(), false),
      ownerOf: async () => (await seeing(), "atlas"),
      environmentOf: async () => null,
      threads: () =>
        alive(() =>
          reads(() =>
            CHATS.filter((id) => !chats.get(id)!.gone).map((id) => {
              const { runs: line, archived } = chats.get(id)!;
              const active = line.find((run) => ACTIVE.has(run.status));
              return {
                id,
                title: id,
                status: active?.status ?? "completed",
                activeRunId: active?.id ?? null,
                archivedAt: archived ? "2026-12-24" : null,
              };
            }),
          ),
        ),
      tasks: () => alive(() => reads(() => (blind ? [] : structuredClone(tasks)))),
      tasksOn: () => alive(() => reads(() => structuredClone(tasks))),
      projection: (_env, id) =>
        alive(() =>
          reads(() => {
            const { runs: line, messages, gone, archived } = chats.get(id)!;
            const archivedAt = archived ? "2026-12-24" : null;
            return gone ? null : structuredClone({ thread: { id, archivedAt }, runs: line, messages });
          }),
        ),
      dispatch: (env, command) => alive(() => dispatch(env, command)),
      setTaskEnabled: (_env, id, on) =>
        alive(async () => {
          story.push(`[${id} ${on ? "on" : "off"}]`);
          if (trouble === "away") throw new Error("socket not open");
          if (trouble === "refuse") throw refusal("refused");
          tasks.find((task) => task.id === id)!.enabled = on;
          if (trouble === "lost") throw silence();
        }),
      runTask: async () => {},
      mayResume: async () => true,
      withAccess: (_slug, _thread, send) => alive(send),
      answerInRoom: async () => {},
      zone: async () => "UTC",
      words: async () => "Atlas is paused.",
      log: (line) => void story.push(`(${line})`),
      now: () => now,
      sleep: async () => {
        now += 200;
        await breathe(1);
      },
    });
    return { life, pause, gate: createPageGate({ quiet: pause.quiet, check: pause.guard, keep: pause.keepFromPage }) };
  };
  let here = boot();
  await here.pause.load();
  /** The page keeps what it has no answer for, and sends it again under the same id. */
  const outbox: any[] = [];
  const deliver = async (command: any) => {
    const frame = JSON.stringify({ _tag: "Request", id: "1", tag: "orchestration.dispatchCommand", payload: command });
    const { gate, life } = here;
    const found = await gate(null, frame);
    if (life.dead) throw new Error("the page lost its connection");
    if (found && found.pass === null) {
      const said = JSON.parse(found.answers[0]!).exit;
      if (said["_tag"] !== "Success") throw new Error("not taken");
      return;
    }
    await dispatch(null, command);
  };
  const flush = async () => {
    for (const command of outbox.slice())
      await deliver(command).then(
        () => void (outbox.includes(command) && outbox.splice(outbox.indexOf(command), 1)),
        (error) => {
          // As the page: an id T3 refused is refused for ever, so the same message goes by another.
          if ((error as { cause?: unknown }).cause) command.commandId = `${command.messageId}:page:${next()}`;
        },
      );
  };
  const written: string[] = [];
  const writes = (chat: string) => {
    const id = `m${written.length + 1}`;
    written.push(id);
    return {
      type: "message.dispatch",
      commandId: id,
      messageId: id,
      threadId: chat,
      text: id,
      attachments: [],
      createdBy: "user",
      creationSource: "web",
    };
  };
  /** The chat app's way: the gateway sends it, or keeps it while the bot is paused; what failed is tried again. */
  const inbox: any[] = [];
  const chatApp = async () => {
    for (const command of inbox.slice()) {
      const { pause, life } = here;
      try {
        await pause.guard(null, "orchestration.dispatchCommand", command);
        if (life.dead) return;
        await dispatch(null, command);
      } catch (error) {
        if (!(error instanceof BotPausedError)) {
          if ((error as { cause?: unknown }).cause) command.commandId = `${command.messageId}:app:${next()}`;
          continue;
        }
        await pause.keepCommand("atlas", "telegram", null, command);
        if (life.dead) return;
      }
      if (inbox.includes(command)) inbox.splice(inbox.indexOf(command), 1);
    }
  };
  const disk = (): PauseState | null =>
    existsSync(fileOf(lives)) ? (JSON.parse(readFileSync(fileOf(lives), "utf8")) as PauseState) : null;
  const waits = async () => ((await here.pause.view("atlas"))?.kept ?? []).filter(({ state }) => state !== "going");
  const doing: Record<string, () => unknown> = {
    write: () => {
      outbox.push(writes(one(CHATS)));
      return flush();
    },
    flush,
    twice: () => Promise.all([flush(), flush()]),
    fromApp: () => {
      inbox.push(writes("main"));
      return chatApp();
    },
    chatApp,
    /** Another device, or T3 itself: nothing of Kinbot's is asked. */
    outside: () => {
      const message = writes("main");
      arrives("main", { ...message, id: message.messageId });
    },
    routine: () => {
      const task = one(tasks);
      if (!task.enabled) return;
      arrives("main", {
        id: `${ROUTINE}${task.id}:${now}:scheduled`,
        text: "routine",
        createdBy: "agent",
        creationSource: "server",
        scheduledTaskId: task.id,
      });
    },
    starts: () => {
      for (const { runs: line } of chats.values())
        for (const run of line)
          if (run.status === "starting")
            Object.assign(run, { status: "running", startedAt: new Date(now).toISOString() });
    },
    /** It asks for a yes, and is still at work. */
    asks: () => {
      const run = chats.get(one(CHATS))!.runs.find(({ status }) => status === "running");
      if (run) run.status = "waiting";
    },
    blind: () => (blind = !blind && next() < 0.7),
    archive: () => (chats.get("zap")!.archived = !chats.get("zap")!.archived),
    erase: () => {
      if (next() < 0.15) Object.assign(chats.get("zap")!, { gone: true, runs: [] });
    },
    stopNow: () => here.pause.pause("atlas", { until: null, running: "stop" }),
    until: () => here.pause.pause("atlas", { until: new Date(now + 5 * 60_000).toISOString(), running: "finish" }),
    remove: async () => {
      const kept = (await here.pause.view("atlas"))?.kept ?? [];
      if (!kept.length) return;
      const { id } = one(kept);
      letGo.add(wrote(id));
      await here.pause.remove("atlas", id);
    },
    leave: async () => {
      if (next() > 0.3) return;
      for (const { id } of await waits()) letGo.add(wrote(id));
      await here.pause.leave("atlas");
    },
    say: async () => {
      const kept = await waits();
      if (kept.length) await here.pause.answer("atlas", one(kept).id);
    },
    finish: () => finish(one(CHATS)),
    pause: () => here.pause.pause("atlas", { until: null, running: "finish" }),
    resume: () => here.pause.resume("atlas"),
    tick: () => here.pause.tick(),
    settle: () => here.pause.settle("atlas"),
    pump: () => here.pause.pump("atlas"),
    later: () => (now += one([1_000, 60_000, 10 * 60_000])),
    restart: async () => {
      here.life.dead = true;
      here = boot();
      await here.pause.load();
    },
    trouble: () => (trouble = one(["none", "none", "away", "lost", "refuse"] as const)),
  };
  const names = [...Object.keys(doing), "write", "finish", "pause", "resume", "finish", "starts", "stopNow", "outside"];
  try {
    for (let step = 0; step < steps; step += 1) {
      const name = one(names);
      now += 10;
      story.push(name === "trouble" ? "trouble→" : name);
      void Promise.resolve()
        .then(doing[name])
        .catch(() => {});
      if (name === "trouble") {
        await breathe(1);
        story[story.length - 1] += trouble;
      }
      // Now and then the next thing happens before this one is over.
      await breathe(one([0, 1, 3, 12]));
    }
    // All well again: T3 answers, the bot is back, and every run ends.
    trouble = "none";
    blind = false;
    chats.get("zap")!.archived = false;
    await breathe(40);
    const goesOn = async (saysYes: boolean) => {
      now += 6 * 60_000;
      await flush();
      await chatApp();
      await here.pause.resume("atlas").catch(() => {});
      await here.pause.tick();
      await here.pause.settle("atlas"); // after what it began about the routines, however slow the disk is
      await breathe(20);
      if (saysYes) for (const { id } of await waits()) await here.pause.answer("atlas", id).catch(() => {});
      await here.pause.pump("atlas");
      await breathe(20);
      for (const chat of CHATS) finish(chat);
    };
    const why = (what: string) =>
      `${what}\nseed ${seed}: ${story.join(" ")}\n${JSON.stringify({ written, answered, letGo: [...letGo], kept: disk()?.kept, outbox, inbox, tasks })}`;
    for (let round = 0; round < 40; round += 1) await goesOn(false);
    // The person's own messages went by themselves; what still waits has a reason to ask for, and is there to be seen.
    const waiting = disk()?.kept ?? [];
    assert.deepEqual(
      waiting.filter((kept) => !asks(kept)).map(({ id }) => id),
      [],
      why("waits with no reason"),
    );
    const shown = new Set((await waits()).map(({ id }) => id));
    assert.deepEqual(
      waiting.filter(({ id }) => !shown.has(id)).map(({ id }) => id),
      [],
      why("waits unseen"),
    );
    const stuck = CHATS.flatMap((chat) => chats.get(chat)!.runs.filter(({ status }) => status === "queued"));
    assert.deepEqual(stuck, [], why("held in T3's queue"));
    // And the person says yes to the rest.
    for (let round = 0; round < 40; round += 1) await goesOn(true);
    assert.equal(new Set(answered).size, answered.length, why("answered twice"));
    const lost = chats.get("zap")!.gone
      ? new Set(
          chats
            .get("zap")!
            .messages.map(({ id }) => wrote(id))
            .concat((disk()?.kept ?? []).map(({ id }) => wrote(id))),
        )
      : new Set<string>();
    const without = written.filter(
      (id) =>
        !answered.includes(id) && !letGo.has(id) && !lost.has(id) && !outbox.some((one_) => one_.messageId === id),
    );
    assert.deepEqual(without, [], why("lost"));
    assert.deepEqual(
      tasks.filter(({ enabled }) => !enabled).map(({ id }) => id),
      [],
      why("a routine stayed off"),
    );
  } finally {
    here.life.dead = true;
    // A gateway that stopped may still be ending a write: the folder goes once that is done.
    await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 20 });
  }
}

/** Each lost a message before a run that is only `starting` was taken for one that waits: they are played every time. */
const KNOWN: number[] = [136, 1391, 1447, 1637, 1688, 2353, 2790];
test(
  "nothing a person wrote is lost, and nothing is answered twice, in any order",
  { timeout: 3_000_000 },
  async () => {
    const { PAUSE_SEED, PAUSE_SEEDS, PAUSE_FROM } = process.env;
    const seeds = PAUSE_SEED
      ? [Number(PAUSE_SEED)]
      : [...KNOWN, ...Array.from({ length: Number(PAUSE_SEEDS ?? 400) }, (_, n) => n + Number(PAUSE_FROM ?? 1))];
    const failed: string[] = [];
    for (const seed of seeds) await play(seed, 40).catch((error: Error) => void failed.push(error.message));
    assert.equal(
      failed.length,
      0,
      `${failed.length} of ${seeds.length} games:\n${failed
        .slice(0, 40)
        .map((one) => one.split("\n").slice(0, 2).join(" ").slice(0, 60))
        .join("\n")}\n\n${failed.toSorted((a, b) => a.length - b.length)[0]}`,
    );
  },
);
