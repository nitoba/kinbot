// fork: the `context` fixture speaks T3's shapes (#65): usage on the projection, `/compact` as a turn of its own with a
// compaction item, a summary that fails once, and a message that waits for the summary. The web's own reading
// (`readContext`) is run over what it serves, so the fixture and the meter can't drift apart.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readContext, summarizingOf, factsFromProjection } from "../web/src/lib/fork/contextUsage.ts";
import { ANSWER_MS, CONTEXT_SAMPLES, SUMMARY_MS, seedContext } from "./fork-fixture-context.mts";
import type { FixtureItem, FixtureProject, FixtureRun, FixtureThread } from "./fixture-scenarios.mts";

const MODEL = { instanceId: "fixture", model: "fixture-idle" };
function seed() {
  const projects = CONTEXT_SAMPLES.map((bot) => ({ id: `project-${bot.slug}`, title: bot.name }) as FixtureProject);
  const threads = [
    {
      id: "thread-alpha",
      projectId: "project-alpha",
      title: "Atlas",
      tags: [],
      status: "idle",
      modelSelection: MODEL,
      lineage: {},
    } as unknown as FixtureThread,
  ];
  const items = new Map<string, FixtureItem[]>();
  const runs = new Map<string, FixtureRun[]>();
  const fx = seedContext({ threads, items, runs, model: MODEL, projects });
  const read = (id: string) => {
    const projection = fx.usage(id);
    return readContext(factsFromProjection(projection), items.get(id) ?? [], runs.get(id) ?? []);
  };
  const thread = (id: string) => threads.find((entry) => entry.id === id)!;
  return { fx, items, runs, read, thread };
}
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("every chat is in the state it is named for, as the web reads it", () => {
  const { read } = seed();
  assert.deepEqual(read("thread-ctx-prod"), { kind: "ok", used: 168_000, max: 200_000, pct: 84, band: "hot" });
  assert.equal((read("thread-ctx-calm") as { band: string }).band, "calm");
  assert.equal((read("thread-ctx-warm") as { band: string }).band, "warm");
  assert.equal((read("thread-ctx-ninety") as { pct: number }).pct, 92);
  assert.deepEqual(read("thread-ctx-empty"), { kind: "none" });
  assert.deepEqual(read("thread-ctx-unknown"), { kind: "tokens", used: 58_000 });
  assert.deepEqual(read("thread-ctx-missing"), { kind: "unreadable" });
  assert.equal((read("thread-ctx-done") as { pct: number }).pct, 6);
  assert.equal((read("thread-ctx-peer") as { pct: number }).pct, 5);
});

test("/compact runs as a turn of its own and leaves a compaction item with the counts", async () => {
  const { fx, items, runs, read, thread } = seed();
  const published: number[] = [];
  const t = thread("thread-ctx-prod");
  runs.get(t.id)!.push({
    id: "run-c",
    threadId: t.id,
    ordinal: 2,
    status: "running",
    requestedAt: "",
    startedAt: "",
    completedAt: null,
    modelSelection: MODEL,
  } as FixtureRun);
  items.get(t.id)!.push({
    id: "u",
    type: "user_message",
    text: "/compact",
    runId: "run-c",
    ordinal: 9,
    attachments: [],
  } as unknown as FixtureItem);
  assert.equal(fx.isCompact(" /Compact "), true);
  fx.compact(t, "run-c", { publish: () => published.push(1) });
  const during = items.get(t.id)!.find((entry) => entry.type === "compaction")!;
  assert.equal(during.status, "inProgress");
  assert.equal(summarizingOf(items.get(t.id)!, runs.get(t.id)!).state, "running");
  await wait(SUMMARY_MS + 300);
  assert.equal(during.status, "completed");
  assert.deepEqual([during.beforeTokenCount, during.afterTokenCount], [168_000, 11_760]);
  assert.equal(summarizingOf(items.get(t.id)!, runs.get(t.id)!).state, "idle");
  assert.equal((read(t.id) as { pct: number }).pct, 6);
  assert.equal(t.status, "idle");
  assert.equal(published.length, 2);
});

test("a summary can fail once; the chat is as it was; the second try works", async () => {
  const { fx, items, runs, read, thread } = seed();
  const t = thread("thread-ctx-fails");
  const attempt = async (n: number) => {
    runs.get(t.id)!.push({
      id: `run-c${n}`,
      threadId: t.id,
      ordinal: 10 + n,
      status: "running",
      requestedAt: "",
      startedAt: "",
      completedAt: null,
      modelSelection: MODEL,
    } as FixtureRun);
    items.get(t.id)!.push({
      id: `u${n}`,
      type: "user_message",
      text: "/compact",
      runId: `run-c${n}`,
      ordinal: 100 + n,
      attachments: [],
    } as unknown as FixtureItem);
    fx.compact(t, `run-c${n}`, { publish: () => {} });
    await wait(SUMMARY_MS + 300);
  };
  await attempt(1);
  assert.deepEqual(summarizingOf(items.get(t.id)!, runs.get(t.id)!), { state: "failed", runId: "run-c1" });
  assert.equal((read(t.id) as { pct: number }).pct, 84, "nothing was lost");
  await attempt(2);
  assert.equal(summarizingOf(items.get(t.id)!, runs.get(t.id)!).state, "idle");
  assert.equal((read(t.id) as { pct: number }).pct, 6);
});

test("a message sent during a summary waits as a queued run, then is answered", async () => {
  const { fx, items, runs, thread } = seed();
  const t = thread("thread-ctx-calm");
  runs.get(t.id)!.push({
    id: "run-c",
    threadId: t.id,
    ordinal: 5,
    status: "running",
    requestedAt: "",
    startedAt: "",
    completedAt: null,
    modelSelection: MODEL,
  } as FixtureRun);
  fx.queueAfter(t, { messageId: "m-wait", text: "one more thing" }, { publish: () => {} });
  const queued = runs.get(t.id)!.find((entry) => entry.userMessageId === "m-wait")!;
  assert.equal(queued.status, "queued");
  runs.get(t.id)!.find((entry) => entry.id === "run-c")!.status = "completed";
  await wait(400 + ANSWER_MS + 600);
  assert.equal(queued.status, "completed");
  assert.ok(items.get(t.id)!.some((entry) => entry.type === "assistant_message" && entry.runId === queued.id));
});
