// fork: the Bot map's timed messages: what the gateway saves about when each Bot-to-Bot message arrived.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { botMessages, withRoomThreads } from "./fork-bot-talk.mts";
import { createBotMap, readBotMapThread } from "./bot-map.mts";

const alpha = { slug: "alpha", projectId: "project-a", mainThreadId: "main-a" };
const beta = { slug: "beta", projectId: "project-b", mainThreadId: "main-b" };

test("botMessages lists who sent what to whom, with the time, and leaves out what it can't prove", () => {
  const senders = {
    "chat-a": { id: "chat-a", projectId: "project-a", tags: ["kinbot:chat"] },
    stranger: { id: "stranger", projectId: "project-x" },
  };
  const receivers = {
    "main-a": {
      messages: { m1: "main-b", m2: "main-a", m3: "stranger", m4: "main-b", m5: "main-b" },
      times: {
        m1: "2026-12-05T10:00:00Z",
        m2: "2026-12-05T10:01:00Z",
        m3: "2026-12-05T10:02:00Z",
        m4: "not a time",
        m5: "2026-11-01T00:00:00Z",
      },
    },
    "main-b": { messages: { m6: "chat-a", m7: "main-a" }, times: { m6: "2026-12-05T09:00:00Z" } },
  };
  const since = Date.parse("2026-12-01T00:00:00Z");
  assert.deepEqual(botMessages([alpha, beta], senders, receivers, since), [
    { id: "m6", from: "alpha", to: "beta", at: "2026-12-05T09:00:00.000Z", threadId: "chat-a" },
    { id: "m1", from: "beta", to: "alpha", at: "2026-12-05T10:00:00.000Z", threadId: "main-b" },
  ]);
});

test("botMessages counts a message only from a thread Kinbot knows is the Bot's, never from any thread of its project", () => {
  const at = "2026-12-05T10:00:00Z";
  // A person's own T3 conversation in Alpha's project asked Beta something: that is not Alpha working with Beta.
  const senders = {
    mine: { id: "mine", projectId: "project-a" },
    chat: { id: "chat", projectId: "project-a", tags: ["kinbot:chat"] },
    room: { id: "room", projectId: "project-a" },
    sub: { id: "sub", projectId: "project-a", lineage: { rootThreadId: "main-a", parentThreadId: "main-a" } },
    // A side chat the person opened under Alpha's conversation is theirs, whatever its lineage says.
    side: {
      id: "side",
      projectId: "project-a",
      lineage: { rootThreadId: "main-a", parentThreadId: "main-a", sideChat: true },
    },
  };
  const messages = { m1: "mine", m2: "main-a", m3: "chat", m4: "room", m5: "sub", m6: "side" };
  const times = Object.fromEntries(Object.keys(messages).map((id) => [id, at]));
  const bots = withRoomThreads([alpha, beta], [{ members: [{ slug: "alpha", threadId: "room" }], formerMembers: [] }]);
  const from = botMessages(bots, senders, { "main-b": { messages, times } }).map((message) => message.id);
  assert.deepEqual(from, ["m2", "m3", "m4", "m5"]);
});

test("botMessages skips a receiver saved without times", () => {
  assert.deepEqual(botMessages([alpha, beta], {}, { "main-a": { messages: { m1: "main-b" } } }), []);
});

test("an incremental thread read keeps the time of each message it saw", async () => {
  const message = {
    id: "item",
    messageId: "message",
    type: "user_message",
    senderThreadId: "sender",
    startedAt: "2026-12-05T08:00:00Z",
    updatedAt: "2026-12-05T08:05:00Z",
  };
  const frames = [
    {
      kind: "snapshot",
      snapshotSequence: 3,
      projection: { turnItems: [message, { ...message, messageId: "second", startedAt: undefined }] },
    },
  ];
  const result = await readBotMapThread(
    {
      stream(_tag, _payload, onItem) {
        queueMicrotask(() => frames.forEach(onItem));
        return { done: new Promise(() => {}), cancel: () => {} };
      },
    },
    "receiver",
  );
  assert.deepEqual(result.times, { message: "2026-12-05T08:00:00Z", second: "2026-12-05T08:05:00Z" });
});

test("Bot map saves the times, serves them from talk(), and reads a state saved before times once in full", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "kinbot-talk-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "bot-map.json");
  const now = Date.parse("2026-12-06T12:00:00Z");
  // A state from before times existed: it has the counts but not the clock.
  await writeFile(
    file,
    JSON.stringify({ receivers: { "main-a": { sequence: 4, messages: { old: "main-b" } } }, senders: {} }) + "\n",
  );
  const reads: (number | undefined)[] = [];
  const map = createBotMap({
    file,
    now: () => now,
    bots: async () => [alpha, beta],
    threads: async () => [],
    readThread: async (threadId, afterSequence) => {
      if (threadId === "main-b")
        return { sequence: 1, full: true, messages: {} as Record<string, string>, times: {} as Record<string, string> };
      reads.push(afterSequence);
      return {
        sequence: 6,
        full: true,
        messages: { old: "main-b", fresh: "main-b" },
        times: { old: "2026-12-05T12:00:00Z", fresh: "2026-12-06T11:00:00Z" },
      };
    },
  });
  // Before the first pass the old state has no times: nothing is listed and the Bot is still being counted.
  assert.deepEqual(await map.talk(now), { messages: [], unread: ["alpha", "beta"] });
  await map.refresh();
  assert.deepEqual(reads, [undefined], "the old state is read from the start, not from its cursor");
  assert.deepEqual(await map.talk(now), {
    messages: [
      { id: "old", from: "beta", to: "alpha", at: "2026-12-05T12:00:00.000Z", threadId: "main-b" },
      { id: "fresh", from: "beta", to: "alpha", at: "2026-12-06T11:00:00.000Z", threadId: "main-b" },
    ],
    unread: [],
  });
  // The next pass goes back to the cursor.
  await map.refresh();
  assert.deepEqual(reads, [undefined, 6]);
  // A message older than 31 days is not served.
  assert.deepEqual((await map.talk(now + 40 * 24 * 60 * 60 * 1000)).messages, []);
});

test("a refresh drops the times older than the longest range and keeps every message for the all-time counts", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "kinbot-talk-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "bot-map.json");
  const now = Date.parse("2026-12-06T12:00:00Z");
  const times = { old: "2026-10-01T00:00:00Z", fresh: "2026-12-06T11:00:00Z" };
  const receivers = { "main-a": { sequence: 6, messages: { old: "main-b", fresh: "main-b" }, times } };
  await writeFile(file, JSON.stringify({ receivers, senders: {}, version: 2 }) + "\n");
  const map = createBotMap({
    file,
    now: () => now,
    bots: async () => [alpha, beta],
    threads: async () => [],
    // Nothing new arrived in either thread since the last pass.
    readThread: async (_threadId, afterSequence) => ({ sequence: afterSequence ?? 0, full: false, messages: {} }),
  });
  await map.refresh();
  const saved = JSON.parse(await readFile(file, "utf8"));
  assert.deepEqual(saved.receivers["main-a"].times, { fresh: "2026-12-06T11:00:00Z" });
  assert.deepEqual(saved.receivers["main-a"].messages, { old: "main-b", fresh: "main-b" });
  assert.deepEqual((await map.read()).edges, [{ from: "beta", to: "alpha", count: 2 }]);
});

test("a full read that keeps failing waits longer each time instead of scanning again on every refresh", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "kinbot-talk-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "bot-map.json");
  await writeFile(file, JSON.stringify({ receivers: { "main-b": { sequence: 5, messages: {} } }, senders: {} }) + "\n");
  let clock = Date.parse("2026-12-06T12:00:00Z");
  let failing = true;
  const reads: string[] = [];
  const map = createBotMap({
    file,
    now: () => clock,
    bots: async () => [beta],
    threads: async () => [],
    readThread: async (threadId: string) => {
      reads.push(threadId);
      if (failing) throw new Error("T3 timed out");
      return { sequence: 7, full: true, messages: {}, times: {} };
    },
  });
  await map.refresh();
  await map.refresh();
  assert.equal(reads.length, 1, "the second refresh, right after the failure, doesn't scan again");
  clock += 10 * 60_000;
  await map.refresh();
  assert.equal(reads.length, 2, "after the wait it tries again");
  await map.refresh();
  assert.equal(reads.length, 2, "and waits longer after a second failure");
  failing = false;
  clock += 24 * 60 * 60_000;
  await map.refresh();
  await map.refresh();
  assert.equal(reads.length, 4, "once it succeeds, the thread is read on every refresh again");
});

test("a receiver whose full read failed during the move to times is read in full again after a restart", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "kinbot-talk-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "bot-map.json");
  const now = Date.parse("2026-12-06T12:00:00Z");
  // Both Bots were saved before times existed.
  const receivers = {
    "main-a": { sequence: 4, messages: { toA: "main-b" } },
    "main-b": { sequence: 5, messages: { toB: "main-a" } },
  };
  await writeFile(file, JSON.stringify({ receivers, senders: {} }) + "\n");
  const timed = {
    "main-a": { sequence: 6, full: true, messages: { toA: "main-b" }, times: { toA: "2026-12-06T10:00:00Z" } },
    "main-b": { sequence: 7, full: true, messages: { toB: "main-a" }, times: { toB: "2026-12-06T11:00:00Z" } },
  };
  const reads: [string, number | undefined][] = [];
  const options = (failing?: string) => ({
    file,
    now: () => now,
    bots: async () => [alpha, beta],
    threads: async () => [],
    readThread: async (threadId: string, afterSequence?: number) => {
      reads.push([threadId, afterSequence]);
      if (threadId === failing) throw new Error("T3 timed out");
      return timed[threadId as keyof typeof timed];
    },
  });
  await createBotMap(options("main-b")).refresh();
  // The gateway restarts and reloads the saved file.
  const restarted = createBotMap(options());
  assert.deepEqual((await restarted.talk(now)).unread, ["beta"], "beta is still being counted");
  await restarted.refresh();
  assert.deepEqual(
    reads.slice(2),
    [
      ["main-a", 6],
      ["main-b", undefined],
    ],
    "beta is read from the start, not its cursor",
  );
  assert.deepEqual(await restarted.talk(now), {
    messages: [
      { id: "toA", from: "beta", to: "alpha", at: "2026-12-06T10:00:00.000Z", threadId: "main-b" },
      { id: "toB", from: "alpha", to: "beta", at: "2026-12-06T11:00:00.000Z", threadId: "main-a" },
    ],
    unread: [],
  });
});
