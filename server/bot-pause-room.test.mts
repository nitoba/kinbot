// A paused bot in a room, and what the pause's routes tell to whom.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { BotPausedError } from "./bot-pause-gate.mts";
import { createBotPauseRoutes } from "./bot-pause-routes.mts";
import type { BotPause } from "./bot-pause.mts";
import { createRoomEngine } from "./room-turn.mts";
import { createRooms, validateMembers } from "./rooms.mts";

const bots = new Map(
  ["alpha", "beta"].map((slug) => [slug, { slug, name: slug, projectId: `p-${slug}`, mainThreadId: `m-${slug}` }]),
);
const until = async (is: () => Promise<boolean>) => {
  for (let i = 0; i < 200; i += 1) {
    if (await is()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("it never came");
};

async function room(over: { onDispatch?: (threadId: string) => void; hangs?: boolean } = {}) {
  const world = { hangs: over.hangs ?? false };
  const dir = await mkdtemp(path.join(tmpdir(), "pause-room-"));
  const rooms = createRooms({ file: path.join(dir, "rooms.json") });
  const made = await rooms.create({ name: "home", members: validateMembers(["alpha", "beta"], [...bots.values()]) });
  const paused = new Set(["alpha"]);
  const kept: string[] = [];
  const threads = new Map<string, { id: string; userMessageId: string }[]>();
  const sent: string[] = [];
  const engine = createRoomEngine({
    rooms,
    bots: async () => bots as never,
    defaults: async () => ({ runtimeMode: "full-access", model: { instanceId: "x", model: "y" } }) as never,
    pollMs: 1,
    paused: async (_room, turn, slug) => {
      if (!paused.has(slug)) return false;
      kept.push(`${turn.id}:${slug}`);
      return true;
    },
    rpc: {
      dispatch: async (command: any) => {
        if (command.type !== "message.dispatch") return;
        over.onDispatch?.(command.threadId);
        sent.push(command.threadId);
        const runs = threads.get(command.threadId) ?? [];
        runs.push({ id: `run-${sent.length}`, userMessageId: command.messageId });
        threads.set(command.threadId, runs);
      },
      call: async (_tag: string, { threadId }: any) => {
        const runs = threads.get(threadId) ?? [];
        return {
          runs: runs.map((run, ordinal) => ({ ...run, ordinal, status: world.hangs ? "queued" : "completed" })),
          turnItems: (world.hangs ? [] : runs).map((run) => ({
            id: `i-${run.id}`,
            runId: run.id,
            type: "assistant_message",
            status: "completed",
            text: `from ${run.id}`,
            completedAt: new Date().toISOString(),
          })),
        };
      },
    } as never,
  });
  const turnNow = async (id: string) => (await rooms.get(made.id))!.turns.find((turn) => turn.id === id)!;
  return {
    rooms,
    id: made.id,
    world,
    engine,
    paused,
    kept,
    sent,
    turnNow,
    close: () => rm(dir, { recursive: true, force: true }),
  };
}

test("a paused member is skipped, its message kept, and it answers once in the same turn when it is back", async () => {
  const r = await room();
  const { turn } = await r.engine.send(r.id, { text: "wifi?", mentions: ["alpha", "beta"] });
  await until(async () => (await r.turnNow(turn.id)).status === "done");
  const first = await r.turnNow(turn.id);
  assert.deepEqual(first.skipped, [{ slug: "alpha", reasons: ["paused"] }]);
  assert.deepEqual(
    first.runs.map(({ slug, status }) => [slug, status]),
    [["beta", "replied"]],
  );
  assert.deepEqual(r.kept, [`${turn.id}:alpha`]);

  r.paused.clear();
  await until(async () => !r.engine.isBusy(r.id));
  await r.engine.answerLate(r.id, turn.id, "alpha");
  await until(async () => !r.engine.isBusy(r.id) && (await r.turnNow(turn.id)).status === "done");
  const second = await r.turnNow(turn.id);
  assert.deepEqual(second.skipped, []);
  assert.deepEqual(
    second.runs.map(({ slug, status }) => [slug, status]),
    [
      ["beta", "replied"],
      ["alpha", "replied"],
    ],
  );
  await r.engine.answerLate(r.id, turn.id, "alpha");
  assert.equal(r.sent.length, 2, "asked again, it answers nothing twice");
  await r.close();
});

test("paused while its message was on its way: kept the same, not failed", async () => {
  const r = await room({
    onDispatch: () => {
      r.paused.add("beta");
      throw new BotPausedError("beta", "beta is paused");
    },
  });
  r.paused.clear();
  const { turn } = await r.engine.send(r.id, { text: "hi", mentions: ["beta"] });
  await until(async () => !r.engine.isBusy(r.id) && (await r.turnNow(turn.id)).status !== "running");
  assert.deepEqual((await r.turnNow(turn.id)).skipped, [{ slug: "beta", reasons: ["paused"] }]);
  assert.deepEqual(r.kept, [`${turn.id}:beta`]);
  await r.close();
});

test("taken back from T3's queue: the turn stops waiting, and it is answered later, once", async () => {
  const r = await room({ hangs: true });
  r.paused.clear();
  const { turn } = await r.engine.send(r.id, { text: "wifi?", mentions: ["alpha"] });
  await until(async () => r.sent.length === 1);
  await r.engine.heldBack(r.id, turn.id, "alpha");
  await until(async () => !r.engine.isBusy(r.id));
  assert.deepEqual((await r.turnNow(turn.id)).skipped, [{ slug: "alpha", reasons: ["paused"] }]);
  r.world.hangs = false;
  await r.engine.answerLate(r.id, turn.id, "alpha");
  await until(async () => !r.engine.isBusy(r.id));
  assert.equal((await r.turnNow(turn.id)).runs.at(-1)!.status, "replied");
  await r.engine.answerLate(r.id, turn.id, "alpha");
  assert.equal(r.sent.length, 2);
  await r.close();
});

test("a stop between taking the note off and sending: asked again, it is still answered", async () => {
  const r = await room();
  const { turn } = await r.engine.send(r.id, { text: "wifi?", mentions: ["alpha"] });
  await until(async () => !r.engine.isBusy(r.id));
  r.paused.clear();
  // As the gateway would leave it: the note is off, and nothing was sent.
  await r.rooms.patchTurn(r.id, turn.id, { skipped: [], runs: [] });
  await r.engine.answerLate(r.id, turn.id, "alpha");
  await until(async () => !r.engine.isBusy(r.id));
  assert.equal(r.sent.length, 1);
  await r.close();
});

test("whether it is paused can't be told: it doesn't run", async () => {
  const r = await room();
  const engine = createRoomEngine({
    rooms: r.rooms,
    bots: async () => bots as never,
    defaults: async () => ({}) as never,
    pollMs: 1,
    paused: async () => {
      throw new Error("the pauses can't be read");
    },
    rpc: { call: async () => null, dispatch: async () => assert.fail("nothing may be sent") } as never,
  });
  const { turn } = await engine.send(r.id, { text: "hi", mentions: ["beta"] });
  await until(async () => !engine.isBusy(r.id));
  assert.deepEqual((await r.turnNow(turn.id)).skipped, [{ slug: "beta", reasons: ["not-checked"] }]);
  await r.close();
});

test("the routes: a person hears that a bot is paused and until when; a manager may pause, and reads nothing", async () => {
  const view = {
    slug: "atlas",
    since: "",
    until: null,
    phase: "paused",
    finishing: [{ threadId: "secret-thread", title: "Secret title" }],
    trouble: null,
    kept: [{ id: "k", kind: "own", at: "", text: "secret words", files: 0, state: "waiting" }],
    missed: [],
    held: ["r"],
  };
  const calls: string[] = [];
  const act = (name: string) => async () => (calls.push(name), view);
  const pause = {
    view: async () => view,
    views: async () => ({ bots: [view] }),
    notices: async () => [
      { slug: "atlas", until: null },
      { slug: "other", until: null },
    ],
    pause: act("pause"),
    resume: act("resume"),
    retry: act("retry"),
    doAll: act("all"),
    leave: act("leave"),
    answer: act("answer"),
    remove: act("remove"),
    runMissed: act("run"),
  } as unknown as BotPause;
  let person = true;
  const handle = createBotPauseRoutes({
    pause,
    send: (res, status, body) => void Object.assign(res, { status, body }),
    readBody: async () => ({ until: null, running: "finish" }),
    checkOrigin: () => true,
    botExists: async (slug) => slug === "atlas",
    personSees: async () => (person ? (slug) => slug === "atlas" : null),
  });
  const ask = async (method: string, url: string) => {
    const res = {} as ServerResponse & { status: number; body: any };
    assert.equal(await handle({ method } as IncomingMessage, res, new URL(url, "http://x")), true);
    return res;
  };
  assert.deepEqual((await ask("GET", "/api/bot-pauses")).body, { notices: [{ slug: "atlas", until: null }] });
  for (const [method, url] of [
    ["GET", "/api/bots/atlas/pause"],
    ["POST", "/api/bots/atlas/pause"],
    ["DELETE", "/api/bots/atlas/pause"],
    ["POST", "/api/bots/atlas/pause/retry"],
  ] as const) {
    const { status, body } = await ask(method, url);
    assert.equal(status, 200);
    assert.doesNotMatch(JSON.stringify(body), /secret/i);
  }
  for (const [method, url] of [
    ["POST", "/api/bots/atlas/pause/all"],
    ["POST", "/api/bots/atlas/pause/leave"],
    ["POST", "/api/bots/atlas/pause/kept/k"],
    ["DELETE", "/api/bots/atlas/pause/kept/k"],
    ["POST", "/api/bots/atlas/pause/missed/r"],
  ] as const)
    assert.equal((await ask(method, url)).status, 404);
  assert.deepEqual(calls, ["pause", "resume", "retry"]);
  person = false;
  assert.equal((await ask("DELETE", "/api/bots/atlas/pause/kept/k")).status, 200);
  assert.equal((await ask("DELETE", "/api/bots/atlas/pause/missed/r")).status, 405);
  assert.equal((await ask("POST", "/api/bots/nobody/pause")).status, 404);
  assert.match(JSON.stringify((await ask("GET", "/api/bot-pauses")).body), /secret words/);
});
