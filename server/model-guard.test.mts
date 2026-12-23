// (#71) The model a routine, a chat and a delegate runs on. The pin store (one file, adopted pins follow T3, the
// person's pin wins), the guard (what T3 drops, Kinbot puts back) and the routes over real HTTP.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { cheaperModel, modelVerdict, parseModelSelection, sameModel } from "../shared/model.mts";
import { createModelGuard, createPinStore, createRoutineModelRoutes, MAX_PINS, parsePins } from "./model-guard.mts";

const OPUS = { instanceId: "claude", model: "opus" };
const HAIKU = { instanceId: "claude", model: "haiku" };
const SONNET = { instanceId: "claude", model: "sonnet", options: [{ id: "effort", value: "high" }] };
const SECRET = { instanceId: "claude", model: "secret" };
const providers = [
  {
    instanceId: "claude",
    enabled: true,
    models: [
      { slug: "opus" },
      { slug: "sonnet" },
      { slug: "haiku", name: "Haiku 5.5" },
      { slug: "secret" },
      { slug: "mine", isCustom: true },
    ],
  },
  { instanceId: "off", enabled: false, models: [{ slug: "x" }] },
];
const preferences = { claude: { hiddenModels: ["secret", "mine"] } };

function tempFile(t: TestContext) {
  const dir = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "kinbot-model-guard-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "app", "routine-models.json");
}
const wait = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));
const settle = async () => {
  for (let i = 0; i < 20; i++) await wait(5);
};

test("a model is allowed when its provider is on and T3's picker still shows it; a custom model never hides", () => {
  assert.deepEqual(modelVerdict(OPUS, providers, preferences), { ok: true });
  assert.deepEqual(modelVerdict(SECRET, providers, preferences), { ok: false, reason: "model-hidden" });
  assert.deepEqual(modelVerdict({ instanceId: "claude", model: "mine" }, providers, preferences), { ok: true });
  assert.deepEqual(modelVerdict({ instanceId: "claude", model: "nope" }, providers, preferences), {
    ok: false,
    reason: "model-unknown",
  });
  assert.deepEqual(modelVerdict({ instanceId: "off", model: "x" }, providers, preferences), {
    ok: false,
    reason: "provider-off",
  });
  assert.deepEqual(modelVerdict({ instanceId: "gone", model: "x" }, providers, preferences), {
    ok: false,
    reason: "provider-unknown",
  });
  assert.deepEqual(
    modelVerdict(SECRET, [], preferences),
    { ok: true },
    "no provider list says nothing, so it never refuses",
  );
});

test("a selection is read as T3 writes it, effort included; the same model with another effort is another choice", () => {
  assert.deepEqual(parseModelSelection(SONNET), SONNET);
  assert.equal(parseModelSelection({ instanceId: "a" }), null);
  assert.equal(parseModelSelection({ instanceId: "a", model: "b", options: [{ id: "x", value: 3 }] }), null);
  assert.equal(sameModel(SONNET, { ...SONNET, options: [{ id: "effort", value: "low" }] }), false);
  assert.equal(sameModel(SONNET, { ...SONNET }), true);
});

test("the cheaper-model hint offers a small model of the same provider the person can see, and nothing for a small one", () => {
  assert.deepEqual(cheaperModel(OPUS, providers, preferences), HAIKU);
  assert.equal(cheaperModel(HAIKU, providers, preferences), null);
  assert.equal(
    cheaperModel(OPUS, providers, { claude: { hiddenModels: ["haiku"] } }),
    null,
    "a hidden small model is not offered",
  );
  assert.equal(cheaperModel({ instanceId: "off", model: "x" }, providers, preferences), null);
});

test("a pin file keeps only well-formed pins, at most MAX_PINS", () => {
  const good = { modelSelection: OPUS, pinnedAt: "2026-12-08T00:00:00Z", by: "app" };
  assert.deepEqual(
    Object.keys(parsePins({ a: good, "bad id": good, b: { ...good, modelSelection: { instanceId: "x" } }, c: 5 })),
    ["a"],
  );
  assert.deepEqual(parsePins([good]), {});
  const many = Object.fromEntries(Array.from({ length: MAX_PINS + 5 }, (_, i) => [`t${i}`, good]));
  assert.equal(Object.keys(parsePins(many)).length, MAX_PINS);
});

test("a pin the person set wins over what T3 holds; an adopted pin follows T3's task; both survive a restart", async (t) => {
  const file = tempFile(t);
  const store = createPinStore({ file, now: () => "2026-12-08T00:00:00Z" });
  assert.equal((await store.adopt("r1", OPUS)).r1.by, "adopted");
  assert.equal(
    (await store.adopt("r1", HAIKU)).r1.modelSelection.model,
    "haiku",
    "T3 moved the task: the adopted pin follows",
  );
  assert.equal((await store.set("r1", SONNET)).r1.by, "app");
  assert.equal(
    (await store.adopt("r1", OPUS)).r1.modelSelection.model,
    "sonnet",
    "T3's value never replaces the person's pin",
  );
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).r1.modelSelection, SONNET);
  assert.deepEqual((await createPinStore({ file }).get()).r1.modelSelection, SONNET, "a new store reads it back");
  assert.deepEqual(Object.keys(await store.remove("r1")), []);
});

type Rig = ReturnType<typeof rig>;
function rig(t: TestContext, overrides: { adopted?: boolean; defaultModel?: unknown } = {}) {
  const dispatched: any[] = [];
  const upserts: any[] = [];
  let now = 1_000_000;
  const runs: Record<string, any[]> = {};
  const store = createPinStore({ file: tempFile(t) });
  let held: Promise<void> = Promise.resolve();
  const guard = createModelGuard({
    pins: store,
    ownsProject: async (projectId) =>
      projectId === "project-a" ? { slug: "atlas", adopted: !!overrides.adopted, mainThreadId: "chat-main" } : null,
    catalog: async () => ({ providers, preferences }),
    dispatch: async (command) => {
      dispatched.push(command);
      await held;
    },
    upsert: async (input) => void upserts.push(input),
    projection: async (threadId) => ({ runs: runs[threadId] ?? [] }),
    now: () => now,
    cooldownMs: 1_000,
  });
  const snapshot = (threads: any[], defaultModelSelection: unknown = overrides.defaultModel ?? OPUS) =>
    guard.noticeShell({
      kind: "snapshot",
      snapshot: {
        projects: [{ id: "project-a", defaultModelSelection }],
        threads: threads.map((thread) => ({ projectId: "project-a", ...thread })),
      },
    });
  /** T3 takes the next commands and answers none until what this gives is called. */
  const hold = () => {
    let answer!: () => void;
    held = new Promise((resolve) => (answer = resolve));
    return answer;
  };
  return { guard, store, dispatched, upserts, runs, snapshot, hold, tick: (ms: number) => (now += ms) };
}
const task = (over: Record<string, unknown> = {}) => ({
  id: "r1",
  projectId: "project-a",
  threadId: "own-1",
  threadMode: "continue",
  title: "Brief",
  prompt: "p",
  enabled: true,
  schedule: { type: "interval", everyMs: 3_600_000 },
  modelSelection: HAIKU,
  lastRunAt: null,
  ...over,
});

test("a routine with a conversation of its own is held on the model it was given: a drift is put back, once", async (t) => {
  const r: Rig = rig(t);
  await r.store.set("r1", HAIKU);
  r.snapshot([
    { id: "chat-main", modelSelection: OPUS },
    { id: "own-1", modelSelection: HAIKU },
  ]);
  await r.guard.noticeTasks([task()]);
  await settle();
  assert.deepEqual(r.dispatched, [], "on its model: nothing to do");
  r.snapshot([
    { id: "chat-main", modelSelection: OPUS },
    { id: "own-1", modelSelection: OPUS },
  ]); // changed in T3 Code
  await settle();
  assert.deepEqual(r.dispatched, [{ type: "thread.model-selection.set", threadId: "own-1", modelSelection: HAIKU }]);
  r.snapshot([
    { id: "chat-main", modelSelection: OPUS },
    { id: "own-1", modelSelection: HAIKU },
  ]); // T3's echo of the fix
  await settle();
  assert.equal(r.dispatched.length, 1, "the echo is not a drift");
});

test("a routine in the bot's chat can't be held: the chat's model is the chat's, so nothing is written to it", async (t) => {
  const r: Rig = rig(t);
  await r.store.set("r1", HAIKU);
  r.snapshot([{ id: "chat-main", modelSelection: OPUS }]);
  await r.guard.noticeTasks([task({ threadId: "chat-main" })]);
  await settle();
  assert.deepEqual(r.dispatched, []);
  assert.deepEqual(r.upserts, []);
});

test("a routine that starts a new thread each run has its task's model put back on the pin; a bound one's task is left alone", async (t) => {
  const r: Rig = rig(t);
  await r.store.set("r1", HAIKU);
  r.snapshot([]);
  await r.guard.noticeTasks([task({ threadId: null, threadMode: "new_thread", modelSelection: OPUS })]);
  assert.equal(r.upserts.length, 1);
  assert.deepEqual(
    [r.upserts[0].id, r.upserts[0].requireExisting, r.upserts[0].modelSelection, r.upserts[0].title],
    ["r1", true, HAIKU, "Brief"],
    "the whole task goes back with only the model changed",
  );
  assert.equal("lastRunAt" in r.upserts[0], false, "what T3 only reads is not sent back");
  await r.guard.noticeTasks([task({ threadId: "own-1", modelSelection: OPUS })]);
  assert.equal(r.upserts.length, 1, "T3 never reads a bound task's model: nothing to put back");
});

test("a routine nobody pinned is pinned to what T3 stored when it first showed up (a bot's schedule_task), and that is only a record", async (t) => {
  const r: Rig = rig(t);
  r.snapshot([{ id: "own-1", modelSelection: SONNET }]);
  await r.guard.noticeTasks([task({ modelSelection: OPUS })]);
  assert.deepEqual((await r.store.get()).r1, {
    modelSelection: OPUS,
    pinnedAt: (await r.store.get()).r1.pinnedAt,
    by: "adopted",
  });
  await settle();
  assert.deepEqual(r.dispatched, [], "an adopted pin is never forced on a thread");
  assert.deepEqual(r.upserts, []);
});

test("a run of a pinned routine is read back: the model T3 recorded on it against the pin", async (t) => {
  const r: Rig = rig(t);
  await r.store.set("r1", HAIKU);
  r.snapshot([{ id: "chat-main", modelSelection: OPUS }]);
  const chat = task({ threadId: "chat-main", lastRunAt: "2026-12-08T07:00:00Z" });
  await r.guard.noticeTasks([chat]);
  assert.deepEqual(r.guard.status(), {}, "the first snapshot only says what was there");
  r.runs["chat-main"] = [
    {
      id: "run-1",
      userMessageId: "scheduled-task-message:r1:1:scheduled",
      requestedAt: "2026-12-08T08:00:00Z",
      modelSelection: OPUS,
    },
    {
      id: "run-x",
      userMessageId: "scheduled-task-message:other:1:scheduled",
      requestedAt: "2026-12-08T09:00:00Z",
      modelSelection: HAIKU,
    },
  ];
  await r.guard.noticeTasks([{ ...chat, lastRunAt: "2026-12-08T08:00:00Z" }]);
  assert.deepEqual(r.guard.status().r1, { at: "2026-12-08T08:00:00Z", ranOn: OPUS, pinned: HAIKU, matches: false });
  r.runs["chat-main"].push({
    id: "run-2",
    userMessageId: "scheduled-task-message:r1:2:scheduled",
    requestedAt: "2026-12-09T08:00:00Z",
    modelSelection: HAIKU,
  });
  await r.guard.noticeTasks([{ ...chat, lastRunAt: "2026-12-09T08:00:00Z" }]);
  assert.equal(r.guard.status().r1.matches, true);
});

test("a delegate (or any thread of the bot) on a hidden model is put on the bot's default", async (t) => {
  const r: Rig = rig(t);
  r.snapshot([
    { id: "delegate-1", modelSelection: SECRET },
    { id: "fine", modelSelection: SONNET },
  ]);
  await settle();
  assert.deepEqual(r.dispatched, [
    { type: "thread.model-selection.set", threadId: "delegate-1", modelSelection: OPUS },
  ]);
  r.snapshot([
    { id: "delegate-1", modelSelection: OPUS },
    { id: "fine", modelSelection: SONNET },
  ]);
  await settle();
  assert.equal(r.dispatched.length, 1);
});

test("a correction T3 hasn't answered yet isn't sent again, and doesn't use up the ones a real change needs", async (t) => {
  const r: Rig = rig(t);
  const own = (modelSelection: unknown) => r.snapshot([{ id: "own-1", modelSelection }]);
  own(OPUS);
  await r.store.set("r1", HAIKU);
  const answer = r.hold();
  // The tasks' stream says the same again and again while T3 works on the first.
  const said = [1, 2, 3, 4, 5, 6].map(() => r.guard.noticeTasks([task()]));
  await settle();
  assert.equal(r.dispatched.length, 1);
  answer();
  await Promise.all(said);
  own(HAIKU);
  await settle();
  own(OPUS); // changed in T3 Code right after
  await settle();
  assert.deepEqual(
    r.dispatched.map((command) => command.modelSelection),
    [HAIKU, HAIKU],
  );
});

test("a change back that T3 tells as one with the correction is put back too", async (t) => {
  const r: Rig = rig(t);
  r.snapshot([{ id: "own-1", modelSelection: OPUS }]);
  await r.store.set("r1", HAIKU);
  await r.guard.noticeTasks([task()]);
  await settle();
  assert.equal(r.dispatched.length, 1);
  r.snapshot([{ id: "own-1", modelSelection: OPUS }]); // never said to be on HAIKU in between
  await settle();
  assert.equal(r.dispatched.length, 2);
});

test("a thread something else keeps putting back is corrected a few times, then left, so the two never fight", async (t) => {
  const r: Rig = rig(t);
  for (let i = 0; i < 8; i++) {
    r.snapshot([
      {
        id: "delegate-1",
        modelSelection: { instanceId: "claude", model: "secret", options: [{ id: "n", value: String(i) }] },
      },
    ]);
    await settle();
  }
  assert.equal(r.dispatched.length, 4);
  r.tick(61_000);
  r.snapshot([
    {
      id: "delegate-1",
      modelSelection: { instanceId: "claude", model: "secret", options: [{ id: "n", value: "99" }] },
    },
  ]);
  await settle();
  assert.equal(r.dispatched.length, 5, "a minute later it is corrected again");
});

test("a thread with a bot's default itself hidden is left on what it has, with a log line", async (t) => {
  const r: Rig = rig(t, { defaultModel: SECRET });
  r.snapshot([{ id: "delegate-1", modelSelection: SECRET }]);
  await settle();
  assert.deepEqual(r.dispatched, []);
});

test("an adopted bot's own T3 conversations are never touched; its chats and main thread are", async (t) => {
  const r: Rig = rig(t, { adopted: true });
  r.snapshot([
    { id: "theirs", modelSelection: SECRET },
    { id: "chat-main", modelSelection: SECRET },
    { id: "chat-2", modelSelection: SECRET, tags: ["kinbot:chat"] },
  ]);
  await settle();
  assert.deepEqual(r.dispatched.map((command) => command.threadId).toSorted(), ["chat-2", "chat-main"]);
});

test("a project that is no bot's is left alone", async (t) => {
  const r: Rig = rig(t);
  r.guard.noticeShell({
    kind: "snapshot",
    snapshot: { projects: [], threads: [{ id: "x", projectId: "project-other", modelSelection: SECRET }] },
  });
  await settle();
  assert.deepEqual(r.dispatched, []);
});

test("a new chat starts on the bot's default and effort, whatever was asked; with no default, an allowed ask stands", async (t) => {
  const r: Rig = rig(t, { defaultModel: SONNET });
  r.snapshot([]);
  assert.deepEqual(
    await r.guard.chatModel("project-a", OPUS),
    SONNET,
    "the default wins over a main chat's current model",
  );
  const none: Rig = rig(t, { defaultModel: SECRET });
  none.snapshot([]);
  assert.deepEqual(await none.guard.chatModel("project-a", HAIKU), HAIKU);
  assert.equal(await none.guard.chatModel("project-a", SECRET), null, "a hidden model is never asked of T3");
  assert.equal(await none.guard.chatModel("project-a", "nonsense"), null);
});

function serve(handler: (req: http.IncomingMessage, res: http.ServerResponse) => unknown, t: TestContext) {
  const server = http.createServer(
    (req, res) => void Promise.resolve(handler(req, res)).catch((e) => (res.writeHead(500), res.end(String(e)))),
  );
  return new Promise<string>((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      t.after(() => void server.close());
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    }),
  );
}

test("the routes: GET lists the pins and the runs read back, PUT pins an allowed model and refuses a hidden one, DELETE forgets", async (t) => {
  const r: Rig = rig(t);
  let origin = true;
  const routes = createRoutineModelRoutes({
    pins: r.store,
    guard: r.guard,
    send: (res, status, body, headers) => (
      res.writeHead(status, { "content-type": "application/json", ...headers }),
      res.end(JSON.stringify(body))
    ),
    readBody: async (req) => {
      let text = "";
      for await (const chunk of req) text += chunk;
      return JSON.parse(text || "null");
    },
    requireJson: () => {},
    checkOrigin: () => origin,
  });
  const base = await serve(async (req, res) => {
    if (await routes.handle(req, res, new URL(req.url ?? "/", "http://x"))) return;
    res.writeHead(404);
    res.end();
  }, t);
  const put = (id: string, body: unknown) =>
    fetch(`${base}/api/routine-models/${id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  const ok = await put("r1", { modelSelection: SONNET });
  assert.equal(ok.status, 200);
  assert.deepEqual((await (await fetch(`${base}/api/routine-models`)).json()).pins, { r1: SONNET });
  const hidden = await put("r1", { modelSelection: SECRET });
  assert.deepEqual([hidden.status, (await hidden.json()).code], [422, "model-not-allowed"]);
  assert.equal((await put("r1", { modelSelection: { instanceId: "claude" } })).status, 400);
  assert.equal((await put("bad id", { modelSelection: OPUS })).status, 400, "a routine id with a space is no id");
  origin = false;
  assert.equal((await put("r1", { modelSelection: OPUS })).status, 403, "a foreign origin changes nothing");
  assert.equal((await fetch(`${base}/api/routine-models/r1`, { method: "DELETE" })).status, 403);
  origin = true;
  assert.equal((await fetch(`${base}/api/routine-models/r1`, { method: "DELETE" })).status, 200);
  assert.deepEqual((await (await fetch(`${base}/api/routine-models`)).json()).pins, {});
});
