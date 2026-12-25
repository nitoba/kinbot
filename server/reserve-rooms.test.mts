// The reserve model in a room (#423): an answer its AI plan stopped goes on in the same turn, the message that goes on is
// recorded as that turn's before it is sent, and one that waits is still read as the turn's when it comes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { continueId } from "../shared/reserve.mts";
import { bots, fakeRuntime, roomWith, waitFor } from "./fake-room-runtime.mts";
import type { Reserve } from "./reserve.mts";
import { createRoomEngine } from "./room-turn.mts";
import { createRooms } from "./rooms.mts";
import { resolveMemberLaunch } from "./rooms-threads.mts";
import { buildReplies } from "./room-replies.mts";

const ana = { personId: "ana-id", name: "Ana", serverOwner: false, role: "member" } as const;

async function setup(goOn: (keep: boolean) => Awaited<ReturnType<Reserve["goOn"]>>) {
  const { room, file, done } = await roomWith();
  const runtime = fakeRuntime();
  const rooms = createRooms({ file });
  const seen: { keep: boolean; recorded: string | undefined }[] = [];
  /** The run that stopped, by conversation. */
  const earlier = new Map<string, string>();
  const engine = createRoomEngine({
    rooms,
    rpc: runtime,
    bots: async () => bots,
    defaults: async () => ({}),
    pollMs: 1,
    guestBlockers: async () => [],
    goOn: async (threadId, runId, { mayKeep, record }) => {
      const outcome = goOn(mayKeep);
      if (outcome === "none") return (seen.push({ keep: mayKeep, recorded: undefined }), outcome);
      await record(continueId(runId));
      seen.push({ keep: mayKeep, recorded: (await rooms.get(room.id))!.turns[0]!.runs[0]!.messageId });
      if (outcome === "go") {
        const first = runtime.runs.get(threadId)!;
        first.runId = `${first.runId}-next`;
        first.messageId = continueId(runId);
        first.status = "running";
        earlier.set(threadId, runId);
      }
      return outcome;
    },
  } as Parameters<typeof createRoomEngine>[0]);
  const turn = async () => (await rooms.get(room.id))!.turns[0]!;
  return { room, runtime, engine, turn, seen, earlier, done };
}

test("a stopped member goes on, and its answer is the turn's", async () => {
  const w = await setup(() => "go");
  // The fake keeps one run per conversation: the stopped one stays beside the one that goes on.
  const call = w.runtime.call.bind(w.runtime);
  w.runtime.call = (async (tag: string, payload: { threadId: string }) => {
    const answer = await call(tag, payload);
    const id = w.earlier.get(payload.threadId);
    if (!id || !answer.runs) return answer;
    return {
      ...answer,
      runs: [{ id, status: "failed", userMessageId: w.runtime.dispatched[0].messageId }, ...answer.runs],
    };
  }) as typeof w.runtime.call;
  await w.engine.send(w.room.id, { text: "oi @Alpha" });
  await waitFor(() => w.runtime.dispatched.length === 1, "the dispatch");
  w.runtime.fail("thread-alpha");
  await waitFor(() => w.seen.length === 1, "the stop");
  w.runtime.complete("thread-alpha", "Está tudo certo.");
  await waitFor(async () => (await w.turn()).status === "done", "the turn");
  assert.deepEqual(w.seen, [{ keep: true, recorded: continueId("run-1") }]);
  assert.equal((await w.turn()).runs[0]!.status, "replied");
  assert.equal((await w.turn()).runs[0]!.runId, "run-1-next");
  assert.deepEqual((await w.turn()).runs[0]!.chainRunIds, ["run-1"], "the half that stopped is whose it was too");
  await w.engine.stop(w.room.id);
  await w.done();
});

test("a person's stopped answer isn't kept for later, and fails as before when nothing can go on", async () => {
  const w = await setup((keep) => (keep ? "wait" : "none"));
  await w.engine.send(w.room.id, { text: "oi @Alpha", author: ana });
  await waitFor(() => w.runtime.dispatched.length === 1, "the dispatch");
  w.runtime.fail("thread-alpha");
  await waitFor(async () => (await w.turn()).status !== "running", "the turn");
  assert.deepEqual(w.seen, [{ keep: false, recorded: undefined }]);
  assert.equal((await w.turn()).runs[0]!.status, "failed");
  await w.engine.stop(w.room.id);
  await w.done();
});

test("a room's conversation made while the bot's own is on its reserve starts on the bot's own model", async () => {
  const launched = await resolveMemberLaunch({
    rpc: { call: async () => ({ thread: { modelSelection: { instanceId: "codex", model: "gpt" } } }) } as never,
    bot: { slug: "a", name: "A", mainThreadId: "main" } as never,
    settings: { model: "inherit" } as never,
    defaults: { leftBy: async (id) => (id === "main" ? { instanceId: "claude", model: "opus" } : null) },
  });
  assert.deepEqual(launched.modelSelection, { instanceId: "claude", model: "opus" });
});

test("the note for a model that took over goes on top of the room's message, and is over once it was taken", async () => {
  const { room, file, done } = await roomWith();
  const runtime = fakeRuntime();
  let owed = true;
  const codex = { instanceId: "codex", model: "gpt" };
  const engine = createRoomEngine({
    rooms: createRooms({ file }),
    rpc: runtime,
    bots: async () => bots,
    defaults: async () => ({}),
    pollMs: 1,
    carry: async () =>
      owed
        ? { text: "[Kinbot] sent 42", modelSelection: codex, model: codex, done: async () => void (owed = false) }
        : null,
  } as Parameters<typeof createRoomEngine>[0]);
  await engine.send(room.id, { text: "oi @Alpha ($deploy)" });
  await waitFor(() => runtime.dispatched.length === 1 && !owed, "the dispatch");
  assert.match(String(runtime.dispatched[0].text), /^\[Kinbot\] sent 42\n\n[^]*oi/u);
  assert.deepEqual(runtime.dispatched[0].modelSelection, codex, "the message takes the conversation there");
  assert.doesNotMatch(String(runtime.dispatched[0].text), /\$deploy/u, "and its words are only words for that one");
  await engine.stop(room.id);
  await done();
});

const readReply = (waits?: ReadonlyMap<string, string>, why = "usage_limit") => {
  const runs = [{ slug: "atlas", runId: "r1", status: "failed" }];
  const room = {
    id: "r",
    members: [{ slug: "atlas", threadId: "t1" }],
    formerMembers: [],
    turns: [{ id: "u", at: "2026-12-24T13:00:00Z", status: "failed", runs }],
  };
  const read = {
    runs: [{ id: "r1", status: "failed" }],
    items: [{ id: "e", type: "error", runId: "r1", failure: { class: why } }],
    subagents: [],
  };
  const reads = new Map([["t1", read as never]]);
  const [one] = buildReplies(room as never, reads, new Map(), undefined, 0, waits).get("u")!;
  return [one!.status, one!.why];
};
test("a person reads that a bot waits for its plan, not that it couldn't answer", () => {
  assert.deepEqual(readReply(new Map([["t1", "r1"]])), ["waiting", "plan"]);
  assert.deepEqual(readReply(), ["failed", "plan"]);
  assert.deepEqual(readReply(undefined, "internal"), ["failed", undefined]);
});
