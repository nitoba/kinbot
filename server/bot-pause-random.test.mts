// What a person writes to a bot that is paused and back, in any order things may happen (section 54): nothing written is lost, and
// nothing is done twice. T3 is a fake as strict as the real one (checked against the installed nightly 0.1.17): a command id it took is
// answered again without a second message, one it refused is refused for ever, a cancelled queued run disappears, and what waits behind a
// run goes when that ends. An answer may be lost after T3 did what was asked, T3 may be away, and the gateway may stop at any await.
import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createBotPause } from "./bot-pause.mts";
import { createPageGate } from "./bot-pause-gate.mts";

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
type Run = { id: string; status: string; userMessageId: string; requestedAt: string };
/** The message as the person wrote it: one that was stopped as it began goes again under a name of its own. */
const wrote = (id: string) => id.replace(/(:again)+$/u, "");
/** Lets go what runs in the background, without waiting for what a dead T3 or gateway never answers. */
const breathe = async (turns = 12) => {
  for (let i = 0; i < turns; i += 1) await new Promise((resolve) => setImmediate(resolve));
};
const CHATS = ["main", "trip"];

async function play(seed: number, steps: number) {
  const { next, one } = dice(seed);
  const dir = await mkdtemp(path.join(tmpdir(), "pause-random-"));
  let now = Date.parse("2026-12-24T17:20:00Z");
  const story: string[] = [];
  const chats = new Map(CHATS.map((id) => [id, { runs: [] as Run[], messages: [] as any[] }]));
  const receipts = new Map<string, "taken" | "refused">();
  /** Every answer a message got to its end, by the message as the person wrote it. */
  const answered: string[] = [];
  let runs = 0;
  let trouble: "none" | "away" | "lost" | "refuse" = "none";
  const begin = (chat: string) => {
    const { runs: line } = chats.get(chat)!;
    if (line.some((run) => run.status === "running")) return;
    const first = line.find((run) => run.status === "queued");
    if (first) first.status = "running";
  };
  const finish = (chat: string) => {
    const run = chats.get(chat)!.runs.find((candidate) => candidate.status === "running");
    if (!run) return;
    run.status = "completed";
    answered.push(wrote(run.userMessageId));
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
    if (command.type === "message.dispatch") {
      if (trouble === "refuse") no("refused");
      chat.runs.push({
        id: `run-${++runs}`,
        status: "queued",
        userMessageId: command.messageId,
        requestedAt: new Date(now).toISOString(),
      });
      chat.messages.push({ ...command, id: command.messageId });
      begin(command.threadId);
    } else if (command.type === "queued-run.cancel") {
      const at = chat.runs.findIndex((run) => run.id === command.runId && run.status === "queued");
      if (at < 0) no("not queued");
      chat.runs.splice(at, 1);
    } else if (command.type === "thread.stop")
      for (const run of chat.runs) if (run.status === "running") run.status = "interrupted";
    if (command.commandId) receipts.set(command.commandId, "taken");
    if (trouble === "lost") throw silence();
    return { sequence: 1 };
  }
  const reads = <T,>(value: () => T): Promise<T> =>
    trouble === "away" ? Promise.reject(new Error("socket not open")) : Promise.resolve(value());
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
      gone: async () => false,
      ownerOf: async () => "atlas",
      environmentOf: async () => null,
      threads: () =>
        alive(() =>
          reads(() =>
            CHATS.map((id) => {
              const active = chats.get(id)!.runs.find((run) => run.status === "running");
              return { id, title: id, status: active?.status ?? "completed", activeRunId: active?.id ?? null };
            }),
          ),
        ),
      tasks: () => alive(() => reads(() => [])),
      tasksOn: () => alive(() => reads(() => [])),
      projection: (_env, id) =>
        alive(() =>
          reads(() =>
            structuredClone({ thread: { id }, runs: chats.get(id)!.runs, messages: chats.get(id)!.messages }),
          ),
        ),
      dispatch: (env, command) => alive(() => dispatch(env, command)),
      setTaskEnabled: async () => {},
      runTask: async () => {},
      mayResume: async () => true,
      withAccess: (_slug, _thread, send) => alive(send),
      answerInRoom: async () => {},
      zone: async () => "UTC",
      words: async () => "Atlas is paused.",
      log: (line) => void story.push(`(${line})`),
      now: () => now,
      sleep: async () => void (now += 500),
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
  const doing: Record<string, () => unknown> = {
    write: () => {
      const id = `m${written.length + 1}`;
      written.push(id);
      outbox.push({
        type: "message.dispatch",
        commandId: id,
        messageId: id,
        threadId: one(CHATS),
        text: id,
        attachments: [],
        createdBy: "user",
      });
      return flush();
    },
    flush,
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
  const names = [...Object.keys(doing), "write", "finish", "pause", "resume", "finish"];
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
    // All well again: T3 answers, the bot is back, every run ends, and the person says yes to what asks.
    trouble = "none";
    await breathe(40);
    for (let round = 0; round < 60; round += 1) {
      now += 6 * 60_000;
      await flush();
      await here.pause.resume("atlas").catch(() => {});
      await here.pause.tick();
      await breathe(20);
      const view = await here.pause.view("atlas");
      for (const kept of view?.kept ?? [])
        if (kept.state !== "going") await here.pause.answer("atlas", kept.id).catch(() => {});
      await here.pause.pump("atlas");
      await breathe(20);
      for (const chat of CHATS) finish(chat);
    }
    const left = (await here.pause.view("atlas"))?.kept ?? [];
    const why = () => `seed ${seed}: ${story.join(" ")}\n${JSON.stringify({ answered, left, outbox: outbox.length })}`;
    assert.deepEqual(answered.toSorted(), written.toSorted(), why());
    assert.deepEqual(left, [], why());
  } finally {
    here.life.dead = true;
    // A gateway that stopped may still be ending a write: the folder goes once that is done.
    await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 20 });
  }
}

test("nothing a person wrote is lost, and nothing is answered twice, in any order", { timeout: 200_000 }, async () => {
  const from = Number(process.env.PAUSE_SEED ?? 1);
  const many = process.env.PAUSE_SEED ? 1 : 250;
  for (let seed = from; seed < from + many; seed += 1) await play(seed, 40);
});
