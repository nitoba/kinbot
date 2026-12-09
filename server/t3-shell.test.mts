import assert from "node:assert/strict";
import { test } from "node:test";
import { realT3 } from "../scripts/t3-methods.mts";
import { createT3Adapter } from "./t3-adapter.mts";
import type { T3Client } from "./t3rpc.mts";
import { firstShellSnapshot } from "./t3-shell.mts";

/** A T3 client that knows only T3 Code's methods; its shell stream sends `items` and then stays open (or ends, with `end`). */
function fakeT3(items: unknown[], { end = false } = {}) {
  const streams: Array<{ tag: string; payload: unknown }> = [];
  let cancels = 0;
  const client = realT3({
    call: async (tag: string) =>
      tag === "orchestration.getArchivedShellSnapshot" ? { projects: [{ id: "old", archivedAt: "2026-01-01" }] } : {},
    stream: (tag: string, payload: unknown, onItem: (item: unknown) => void) => {
      streams.push({ tag, payload });
      queueMicrotask(() => items.forEach(onItem));
      return {
        done: end ? new Promise((resolve) => setTimeout(resolve, 5)) : new Promise(() => {}),
        cancel: () => void cancels++,
      };
    },
  });
  return { client, streams, cancels: () => cancels };
}
const open = (client: { stream: Function }) => (payload: object, onItem: (item: any) => void) =>
  client.stream("orchestration.subscribeShell", payload, onItem);

test("the shell is the first snapshot item of subscribeShell, asked for with no options, and the stream is closed after it", async () => {
  const t3 = fakeT3([
    { kind: "thread.updated" },
    { kind: "snapshot", snapshot: { projects: [{ id: "p1" }] } },
    { kind: "snapshot", snapshot: { projects: [] } },
  ]);
  assert.deepEqual(await firstShellSnapshot(open(t3.client)), { projects: [{ id: "p1" }] });
  assert.deepEqual(t3.streams, [{ tag: "orchestration.subscribeShell", payload: {} }]);
  assert.equal(t3.cancels(), 1);
});

test("a shell stream that ends, fails to open or stays silent is an error, never an empty shell", async () => {
  await assert.rejects(
    firstShellSnapshot(open(fakeT3([], { end: true }).client)),
    /ended the shell stream before its snapshot/,
  );
  await assert.rejects(
    firstShellSnapshot(async () => {
      throw new Error("offline");
    }),
    /offline/,
  );
  const silent = fakeT3([]);
  await assert.rejects(firstShellSnapshot(open(silent.client), 20), /didn't send its shell snapshot in time/);
  assert.equal(silent.cancels(), 1);
});

test("a stream that opens only after the time ran out is closed as soon as it opens", async () => {
  let cancelled = false;
  let opened!: (stream: { done: Promise<unknown>; cancel: () => void }) => void;
  const late = firstShellSnapshot(
    () =>
      new Promise((resolve) => {
        opened = resolve;
      }),
    10,
  );
  await assert.rejects(late, /in time/);
  opened({
    done: new Promise(() => {}),
    cancel: () => {
      cancelled = true;
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(cancelled, true);
});

test("the adapter reads the live shell from subscribeShell and the archived one from getArchivedShellSnapshot (#190)", async () => {
  const t3 = fakeT3([{ kind: "snapshot", snapshot: { projects: [{ id: "p1", workspaceRoot: "/srv/a" }] } }]);
  const adapter = createT3Adapter({
    connect: async () => t3.client as unknown as T3Client,
    descriptor: async () => null,
  });
  assert.deepEqual(await adapter.getShellSnapshot(false), { projects: [{ id: "p1", workspaceRoot: "/srv/a" }] });
  assert.deepEqual(await adapter.getShellSnapshot(true), { projects: [{ id: "old", archivedAt: "2026-01-01" }] });
  assert.equal(t3.cancels(), 1);
  // What the adapter used to ask for: T3 Code has no such method, and the fake refuses it as T3 does.
  await assert.rejects(
    adapter.call("orchestration.getShellSnapshot", {}),
    /Unknown RPC method: orchestration\.getShellSnapshot/,
  );
});
