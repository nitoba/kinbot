// a machine alert whose answer was lost is retried as the same command, so T3 posts it once.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { ALERT_CONNECT_TIMEOUT_MS, createAlertConnect, createAlertPost } from "./alert-post.mts";
import { createOutageAlerts } from "./machine-alerts.mts";
import type { Machine } from "./machines.mts";
import { T3TimeoutError } from "./t3rpc.mts";

const machine = (status: Machine["status"]): Machine => ({
  environmentId: "m5",
  label: "Air M5",
  local: false,
  status,
  lastSeenAt: null,
  t3Version: null,
  kinbotVersion: null,
  laptop: true,
  route: "linked",
  paired: false,
  lastError: null,
});

const work = async () => [{ slug: "coder", mainThreadId: "main-coder", threads: [{ threadId: "t1", title: "Fix" }] }];

test("a back-online alert whose answer was lost is retried under the same command id, so T3 posts it once", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "alert-post-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  /** What T3 does with a command id it already ran: nothing new. Messages are what reached the thread. */
  const ran = new Set<string>();
  const posted: string[] = [];
  let loseAnswers = 0;
  const client = {
    dispatch: async (command: object) => {
      // The real client's own default, so a command without an id gets a fresh one each time.
      const sent = { commandId: crypto.randomUUID(), ...command } as { commandId: string; type: string; text: string };
      if (!ran.has(sent.commandId)) {
        ran.add(sent.commandId);
        if (sent.type === "message.dispatch") posted.push(sent.text);
      }
      if (loseAnswers > 0) {
        loseAnswers -= 1;
        throw new T3TimeoutError("T3 did not answer orchestration.dispatchCommand in 15000 ms");
      }
      return { sequence: ran.size };
    },
  };
  const post = createAlertPost({
    connect: async () => client,
    bots: async () => [{ slug: "coder", mainThreadId: "main-coder" }],
    withThreadAccess: (_slug, _threadId, send) => send("auto"),
  });
  const alerts = createOutageAlerts({ file: path.join(root, "outages.json"), post });
  await alerts.observe([machine("unreachable")], work);
  await alerts.observe([machine("unreachable")], work); // the outage: coder is told once
  assert.equal(posted.length, 1, "coder was told about the outage");
  loseAnswers = 1; // the "back" alert's answer gets lost
  await alerts.observe([machine("online")], work);
  await alerts.observe([machine("online")], work); // the retry
  const back = posted.filter((text) => text.includes("is back online"));
  assert.equal(back.length, 1, "T3 posted the back-online alert once");
});

test("the alert goes to the machine that holds the bot's thread: the client is asked for that thread", async () => {
  const asked: string[] = [];
  const sent: unknown[] = [];
  const post = createAlertPost({
    connect: async (mainThreadId) => {
      asked.push(mainThreadId);
      return { dispatch: async (command) => sent.push((command as { text: string }).text) };
    },
    bots: async () => [{ slug: "coder", mainThreadId: "main-coder" }],
    withThreadAccess: (_slug, _threadId, send) => send("auto"),
  });
  await post("main-coder", "Air M5 is offline: @~/title");
  assert.deepEqual(asked, ["main-coder"]);
  assert.deepEqual(sent, ["Air M5 is offline: \u2060@~/title"], "a conversation's title in it names no file");
});

test("a message for another conversation of the bot's goes there, at the bot's own mode", async () => {
  const sent: string[] = [];
  const modes: string[] = [];
  const post = createAlertPost({
    connect: async () => ({ dispatch: async (command) => sent.push((command as { threadId: string }).threadId) }),
    bots: async () => [{ slug: "coder", mainThreadId: "main-coder" }],
    withThreadAccess: (slug, threadId, send) => {
      modes.push(`${slug}:${threadId}`);
      return send("auto");
    },
  });
  await post("room-coder", "Approved", undefined, "coder");
  assert.deepEqual([sent, modes], [["room-coder"], ["coder:room-coder"]]);
});

test("the alert's connection is the one of the machine that holds the thread, and it gives up after the bound", async () => {
  assert.equal(ALERT_CONNECT_TIMEOUT_MS, 10_000, "as the gateway always bounded it");
  const calls: string[] = [];
  const connect = createAlertConnect({
    environmentForThread: async (threadId) => (threadId === "main-nas" ? "env-nas" : null),
    connect: async (environmentId) => {
      calls.push(String(environmentId));
      return { env: environmentId };
    },
  });
  assert.deepEqual(await connect("main-nas"), { env: "env-nas" }, "a bot on the NAS: the NAS's T3");
  assert.deepEqual(await connect("main-here"), { env: null }, "a thread no machine claims: this machine's T3");
  assert.deepEqual(calls, ["env-nas", "null"]);
  // A machine that doesn't answer doesn't hold the alert for ever: it fails with T3's own timeout message and is retried.
  const stuck = createAlertConnect({
    environmentForThread: async () => "env-nas",
    connect: () => new Promise<never>(() => {}),
    timeoutMs: 30,
  });
  await assert.rejects(stuck("main-nas"), /T3 timed out/);
});

test("the gateway builds the alert's connection from that helper: the bot's own machine, bounded", async () => {
  // The gateway can't be imported here (it starts a server), so the wiring is read: both calls must stay.
  const source = await readFile(new URL("./gateway.mts", import.meta.url), "utf8");
  assert.match(
    source,
    /createAlertPost\(\{\s*(?:\/\/[^\n]*\s*)*connect:\s*createAlertConnect\(\{\s*environmentForThread,\s*connect:\s*\(environmentId\)\s*=>\s*environmentPool\.connect\(environmentId\)/,
    "the alert post connects through createAlertConnect, to the pool's client for the thread's environment",
  );
  assert.doesNotMatch(
    source,
    /connect:\s*async \(mainThreadId\)\s*=>\s*withTimeout\(environmentPool\.connect\(\)/,
    "never back to this machine's T3 alone",
  );
});
