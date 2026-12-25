// The whole of a conversation from T3 (#423): its window is never taken for all there is.
import assert from "node:assert/strict";
import { test } from "node:test";
import { threadToTell } from "./reserve-read.mts";

const client = (frames: object[], done: Promise<unknown> = new Promise(() => {})) => {
  const seen = { asked: null as Record<string, unknown> | null, tag: "", cancelled: 0 };
  return {
    seen,
    stream: (tag: string, payload: unknown, onItem: (item: any) => void) => {
      Object.assign(seen, { tag, asked: payload });
      queueMicrotask(() => frames.forEach(onItem));
      return { done, cancel: () => void seen.cancelled++ };
    },
  };
};
const projection = { runs: [{ id: "r1" }], turnItems: [{ type: "user_message" }] };

test("the first frame is the conversation, asked for whole; the stream is let go", async () => {
  const t3 = client([{ kind: "synchronized" }, { kind: "snapshot", projection }]);
  assert.deepEqual(await threadToTell(t3, "t1"), projection);
  assert.equal(t3.seen.tag, "orchestration.subscribeThread");
  assert.notEqual(t3.seen.asked?.acceptBoundedSnapshot, true);
  assert.equal(t3.seen.cancelled, 1);
});

test("one that says it has more is known to be cut", async () => {
  assert.equal((await threadToTell(client([{ kind: "snapshot", projection, hasMoreHistory: true }]), "t1")).cut, true);
});

test("silence, an end and nonsense fail: never an empty conversation", async () => {
  await assert.rejects(threadToTell(client([]), "t1", 5), /in time/u);
  await assert.rejects(threadToTell(client([], Promise.resolve()), "t1"), /ended/u);
  await assert.rejects(threadToTell(client([{ kind: "snapshot", projection: null }]), "t1"), /no conversation/u);
});
