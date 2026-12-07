// fork: a machine alert whose answer was lost is retried as the same command, so T3 posts it once.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createAlertPost } from "./fork-alert-post.mts";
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
  threebotVersion: null,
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
  const post = createAlertPost({
    connect: async (mainThreadId) => {
      asked.push(mainThreadId);
      return { dispatch: async () => ({}) };
    },
    bots: async () => [{ slug: "coder", mainThreadId: "main-coder" }],
    withThreadAccess: (_slug, _threadId, send) => send("auto"),
  });
  await post("main-coder", "Air M5 is offline");
  assert.deepEqual(asked, ["main-coder"]);
});
