import assert from "node:assert/strict";
import { test } from "node:test";
import { createTurnItemBatcher, nextFrame } from "../src/store/turnItemBatch.ts";
import { sameEntry } from "../src/lib/sameEntry.ts";
import { defaultUrlTransform } from "../src/lib/safeUrl.ts";

// A frame the test fires by hand.
const frames = () => {
  const waiting: (() => void)[] = [];
  return {
    schedule: (run: () => void) => {
      waiting.push(run);
      return () => {
        waiting.splice(waiting.indexOf(run), 1);
      };
    },
    fire: () => waiting.splice(0).forEach((run) => run()),
    count: () => waiting.length,
  };
};
const item = (id: string, text: string) => ({ id, text }) as never;

test("a burst of chunks reaches the store once per frame, with only the latest text of each item", () => {
  const frame = frames(),
    applied: [string, string[]][] = [];
  const batcher = createTurnItemBatcher(
    (thread, items) => applied.push([thread, items.map((i: any) => `${i.id}:${i.text}`)]),
    frame.schedule,
  );
  for (let i = 1; i <= 50; i++) batcher.queue("t", item("reply", "x".repeat(i)));
  batcher.queue("t", item("tool", "run"));
  assert.equal(applied.length, 0, "nothing is applied before the frame");
  assert.equal(frame.count(), 1, "one frame is asked for, however many chunks arrive");
  frame.fire();
  assert.deepEqual(applied, [["t", [`reply:${"x".repeat(50)}`, "tool:run"]]]);
  frame.fire();
  assert.equal(applied.length, 1, "an empty frame applies nothing");
});

test("the last chunk is never dropped: it waits for its frame or for a flush", () => {
  const frame = frames(),
    applied: string[] = [];
  const batcher = createTurnItemBatcher(
    (_thread, items) => applied.push(...items.map((i: any) => i.text)),
    frame.schedule,
  );
  batcher.queue("t", item("a", "first"));
  frame.fire();
  batcher.queue("t", item("a", "final"));
  batcher.flush("t");
  assert.deepEqual(applied, ["first", "final"]);
  assert.equal(frame.count(), 0, "a flush that empties the queue cancels the frame");
  frame.fire();
  assert.deepEqual(applied, ["first", "final"]);
});

test("flushing one thread leaves the others waiting, and a dropped thread is forgotten", () => {
  const frame = frames(),
    applied: string[] = [];
  const batcher = createTurnItemBatcher((thread) => applied.push(thread), frame.schedule);
  batcher.queue("a", item("1", "x"));
  batcher.queue("b", item("1", "x"));
  batcher.queue("c", item("1", "x"));
  batcher.flush("a");
  batcher.drop("c");
  assert.deepEqual(applied, ["a"]);
  assert.equal(frame.count(), 1, "b still waits for its frame");
  frame.fire();
  assert.deepEqual(applied, ["a", "b"]);
});

test("without animation frames (a worker, a test) items apply at once", () => {
  const applied: string[] = [];
  const batcher = createTurnItemBatcher((_thread, items) => applied.push(...items.map((i: any) => i.text)), null);
  batcher.queue("t", item("a", "now"));
  assert.deepEqual(applied, ["now"]);
});

test("a hidden tab, which paints no frames, still gets its items within a fraction of a second", async () => {
  const real = { raf: globalThis.requestAnimationFrame, caf: globalThis.cancelAnimationFrame };
  globalThis.requestAnimationFrame = (() => 1) as never;
  globalThis.cancelAnimationFrame = (() => {}) as never;
  try {
    const applied: string[] = [];
    const batcher = createTurnItemBatcher(
      (_thread, items) => applied.push(...items.map((i: any) => i.text)),
      nextFrame,
    );
    batcher.queue("t", item("a", "last words"));
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.deepEqual(applied, ["last words"]);
  } finally {
    globalThis.requestAnimationFrame = real.raf;
    globalThis.cancelAnimationFrame = real.caf;
  }
});

test("a row is redrawn only when what it shows changed", () => {
  const attachments = [{ id: "file" }];
  const bot = { kind: "bot", id: "m", text: "hello", at: "t", streaming: true, attachments: [], runId: "r" } as never;
  assert.ok(sameEntry(bot, { ...(bot as object), attachments: [] } as never), "a new empty list is the same row");
  assert.ok(!sameEntry(bot, { ...(bot as object), text: "hello w" } as never), "more text redraws");
  assert.ok(!sameEntry(bot, { ...(bot as object), streaming: false } as never), "and so does the end of the stream");
  assert.ok(
    !sameEntry(
      { ...(bot as object), attachments } as never,
      { ...(bot as object), attachments: [{ id: "file" }] } as never,
    ),
    "a different list is a different row",
  );
  assert.ok(!sameEntry(bot, { kind: "user", id: "m", text: "hello" } as never));
});

test("only relative and safe-protocol addresses are kept in a message", () => {
  for (const url of [
    "https://example.com/a?b=c:d",
    "http://x.co",
    "mailto:a@b.co",
    "/files/a.png",
    "./a:b",
    "#top",
    "?q=a:b",
    "report.pdf",
  ])
    assert.equal(defaultUrlTransform(url), url, url);
  for (const url of [
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "data:text/html;base64,AAAA",
    "vbscript:x",
    "file:///etc/passwd",
    "streamdown:incomplete-image",
  ])
    assert.equal(defaultUrlTransform(url), "", url);
});
