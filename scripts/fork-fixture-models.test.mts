// fork (#71): the model a routine, a chat and a delegate runs on, through the real gateway and the fake T3. The fake T3 does
// what T3's installed server bundle does (nightly 0.1.16, read, not run): a routine bound to a thread runs on the thread's
// model, one that starts a thread each run launches on its task's model, and a model named outright is accepted when the
// provider advertises it, hidden or not. Kinbot's side: the pin per routine, a run read back, a new chat on the bot's
// default, and a hidden model put on the default.
import assert from "node:assert/strict";
import { test } from "node:test";
import { T3Client } from "../server/t3rpc.mts";
import { createFixture } from "./fixture.mts";

type Json = any;
const DEFAULT = { instanceId: "fixture", model: "fixture-idle" };
const SMALL = { instanceId: "fixture", model: "fixture-small" };
const HIDDEN = { instanceId: "fixture", model: "fixture-hidden" };
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async <T,>(read: () => Promise<T> | T, done: (value: T) => boolean, what: string, ms = 8000) => {
  let value = await read();
  for (let waited = 0; waited < ms && !done(value); waited += 50) {
    await wait(50);
    value = await read();
  }
  assert.ok(done(value), `timed out: ${what} (last: ${JSON.stringify(value)})`);
  return value;
};

test(
  "T3 drops a routine's model on a bound run; Kinbot pins it, puts it back, reads each run back, and keeps new chats and delegates on allowed models",
  { timeout: 90000 },
  async () => {
    const fixture = await createFixture({ scenario: "routines" });
    const rpc = new T3Client({ baseUrl: fixture.url + "/t3", token: "fixture-only" });
    const first = (tag: string, payload: unknown) =>
      new Promise<Json>((resolve) => {
        const handle = rpc.stream(tag, payload, (value) => {
          handle.cancel();
          resolve(value);
        });
      });
    const thread = async (id: string) =>
      (await first("orchestration.subscribeShell", {})).snapshot.threads.find((entry: Json) => entry.id === id) as
        Json | undefined;
    const task = async (id: string) =>
      (await first("scheduledTasks.subscribe", {})).tasks.find((entry: Json) => entry.id === id) as Json;
    const calls = async () =>
      ((await (await fetch(`http://127.0.0.1:${fixture.t3Port}/fixture/interactions`)).json()) as Json).calls as Json[];
    const setModel = (threadId: string, modelSelection: unknown) =>
      rpc.dispatch({ type: "thread.model-selection.set", threadId, modelSelection });
    const models = async () => (await fixture.request("/api/routine-models")).body as Json;
    try {
      await rpc.connect();

      // 1. What T3 does (the fake mirrors the bundle). The daily brief is bound to Atlas's chat. Its task says DEFAULT, the chat
      // has been put on SMALL, and the run is on SMALL: the task's model is stored and never used for a bound run.
      assert.deepEqual((await task("routine-brief")).modelSelection, DEFAULT);
      await setModel("thread-alpha", SMALL);
      await rpc.call("scheduledTasks.runNow", { id: "routine-brief" });
      assert.deepEqual(
        (await calls()).findLast((call) => call.tag === "scheduledTasks.runNow")?.ranOn,
        SMALL,
        "a bound run follows the thread (T3 #16833)",
      );
      // The same task starting a thread each run is launched on its own model.
      await rpc.call("scheduledTasks.runNow", { id: "routine-backups" });
      assert.deepEqual(
        (await calls()).findLast((call) => call.tag === "scheduledTasks.runNow")?.ranOn,
        DEFAULT,
        "a new-thread run uses the task's model",
      );

      // 2. A routine nobody pinned is pinned to what T3 stored, by the gateway, as soon as it shows up.
      const adopted = await until(models, (body) => Object.keys(body.pins).length >= 7, "every routine has a pin");
      assert.deepEqual(adopted.pins["routine-brief"], DEFAULT);

      // 3. The run is read back. The brief is pinned to DEFAULT, the chat ran it on SMALL: the gateway says so.
      await fixture.request("/api/routine-models/routine-brief", "PUT", { modelSelection: DEFAULT });
      await rpc.call("scheduledTasks.runNow", { id: "routine-brief" });
      const read = await until(models, (body) => body.runs["routine-brief"]?.matches === false, "the run is read back");
      assert.deepEqual([read.runs["routine-brief"].ranOn, read.runs["routine-brief"].pinned], [SMALL, DEFAULT]);

      // 4. A routine with its own conversation is held on its pin. The sweep's conversation is on DEFAULT; pinning SMALL moves
      // it, and a change made in T3 Code is put back.
      assert.deepEqual((await thread("thread-routine-sweep"))?.modelSelection, DEFAULT);
      assert.equal(
        (await fixture.request("/api/routine-models/routine-sweep", "PUT", { modelSelection: SMALL })).status,
        200,
      );
      await until(
        () => thread("thread-routine-sweep"),
        (t) => t?.modelSelection?.model === "fixture-small",
        "the sweep's conversation moves to its pin",
      );
      await setModel("thread-routine-sweep", DEFAULT);
      await until(
        () => thread("thread-routine-sweep"),
        (t) => t?.modelSelection?.model === "fixture-small",
        "a drift is put back",
      );

      // 5. A pin must be a model the bot may use.
      const refused = await fixture.request("/api/routine-models/routine-sweep", "PUT", { modelSelection: HIDDEN });
      assert.deepEqual([refused.status, refused.body.code], [422, "model-not-allowed"]);
      assert.deepEqual((await models()).pins["routine-sweep"], SMALL, "the refused pin changed nothing");

      // 6. A new chat starts on the bot's default, not on what the main chat is using now (SMALL), and not on a model it asks for.
      const atlas = (await fixture.request("/api/bots")).body.bots.find((bot: Json) => bot.name === "Atlas");
      assert.deepEqual((await thread("thread-alpha"))?.modelSelection, SMALL);
      const chat = await fixture.request(`/api/bots/${atlas.slug}/chats`, "POST", { modelSelection: SMALL });
      assert.equal(chat.status, 201);
      assert.deepEqual(
        (await thread(chat.body.threadId))?.modelSelection,
        DEFAULT,
        "the chat starts on the bot's default",
      );

      // 7. A delegate on a hidden model (T3 accepts it, #15992) is put on the bot's default.
      await rpc.dispatch({
        type: "thread.create",
        commandId: "delegate-1",
        threadId: "delegate-hidden",
        projectId: "project-alpha",
        title: "Delegated task",
        modelSelection: HIDDEN,
        runtimeMode: "approval-required",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      await until(
        () => thread("delegate-hidden"),
        (t) => t?.modelSelection?.model === "fixture-idle",
        "the hidden model is replaced by the bot's default",
      );
      await rpc.dispatch({
        type: "thread.create",
        commandId: "delegate-2",
        threadId: "delegate-small",
        projectId: "project-alpha",
        title: "Another task",
        modelSelection: SMALL,
        runtimeMode: "approval-required",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      await wait(600);
      assert.deepEqual(
        (await thread("delegate-small"))?.modelSelection,
        SMALL,
        "a model the bot may use is left alone",
      );
    } finally {
      rpc.close();
      await fixture.close();
    }
  },
);
