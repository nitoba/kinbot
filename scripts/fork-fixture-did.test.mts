// fork: the `what-i-did` fixture scenario (#64). The fake T3 alone, with the real model reading what it serves: each chat of the
// scenario is the state of the board it is named for, so the screenshots and the tests look at the same data.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { T3Client } from "../server/t3rpc.mts";
import { checkFiles } from "../server/fork-evidence.mts";
import { parseRedo } from "../web/src/lib/fork/redo.ts";
import {
  buildBlock,
  collectEvidence,
  pathsToCheck,
  type FileCheck,
  type WhatIDidBlock,
} from "../web/src/lib/fork/whatIDid.ts";
import { seedDidFiles } from "./fork-fixture-did.mts";
import { startFakeT3 } from "./fixture-t3.mts";

type Json = any;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test(
  "what-i-did scenario: each chat is one state of the board, checked against real files",
  { timeout: 30000 },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), "kinbot-did-"));
    const fake = await startFakeT3("/unused", 0, { scenario: "what-i-did" });
    const rpc = new T3Client({ baseUrl: `http://127.0.0.1:${fake.port}`, token: "fixture-only" });
    try {
      await seedDidFiles(root);
      await Promise.race([
        rpc.connect(),
        wait(5000).then(() => {
          throw new Error("the fake T3 did not answer");
        }),
      ]);
      const bot = path.join(root, "bots", "alpha");
      const block = async (
        threadId: string,
        runId: string,
        over: { machine?: string | null; offline?: boolean } = {},
      ): Promise<WhatIDidBlock | null> => {
        const data = (await rpc.call("orchestration.getThreadProjection", { threadId })) as Json;
        const run = data.runs.find((entry: Json) => entry.id === runId);
        const evidence = collectEvidence(data.turnItems, runId, { workspaceRoot: bot });
        const answer =
          data.turnItems.toReversed().find((item: Json) => item.runId === runId && item.type === "assistant_message")
            ?.text ?? "";
        const asked = pathsToCheck(evidence, answer);
        const checks = new Map<string, FileCheck>(
          (await checkFiles(bot, asked)).map((file) => [file.path, file as FileCheck]),
        );
        return buildBlock({
          evidence,
          answer,
          run,
          botName: "Alpha",
          checks,
          machine: over.machine ?? null,
          offline: over.offline ?? false,
        });
      };

      const prod = (await block("thread-did-prod", "did-prod-1"))!;
      assert.equal(prod.tone, "look");
      assert.equal(prod.summary, "8 things · 3 files, 3 commands, 1 page, 1 message");
      assert.equal(prod.rows.find((row) => row.status === "warn")?.label, "reports/incident-2026-12-08.pdf");
      assert.equal(prod.rows.find((row) => row.label === "docs/runbooks/postgres-pool.md")?.meta, "new · 42 lines");

      assert.equal((await block("thread-did-checked", "did-checked-1"))?.tone, "checked");
      assert.equal((await block("thread-did-one", "did-one-1"))?.summary, "1 file");
      const many = (await block("thread-did-many", "did-many-1"))!;
      assert.equal(many.summary, "60 things · 48 files, 9 commands, 3 pages");
      assert.equal(many.tone, "checked");
      const later = (await block("thread-did-later", "did-later-1"))!;
      assert.equal(later.tone, "unchecked");
      assert.deepEqual(
        later.rows.slice(0, 2).map((row) => row.meta),
        ["deleted later", "+2 −0"],
      );
      assert.equal(later.rows[2]!.meta, "new · 4 lines");
      assert.equal(later.rows[1]!.detail, "outside this bot's folder · couldn't check from here");
      const failed = (await block("thread-did-failed", "did-failed-1"))!;
      assert.equal(failed.summary, "3 things before it stopped");
      assert.equal(await block("thread-did-text", "did-text-1"), null, "text only: no block");
      const redone = (await block("thread-did-redo", "did-redo-1"))!;
      assert.equal(redone.tone, "look", "the first turn's file is still missing");
      assert.equal(
        (await block("thread-did-redo", "did-redo-2"))?.tone,
        "checked",
        "the redo made a different file that is there",
      );
      assert.equal((await block("thread-did-prod", "did-prod-1", { machine: "Mac mini" }))?.tone, "unchecked");
      assert.equal((await block("thread-did-prod", "did-prod-1", { offline: true }))?.tone, "offline");

      // The redo turn carries its reference, and the queued one waits behind the bot's other chat.
      const redo = (await rpc.call("orchestration.getThreadProjection", { threadId: "thread-did-redo" })) as Json;
      const message = redo.turnItems.find((item: Json) => item.runId === "did-redo-2" && item.type === "user_message");
      assert.equal(parseRedo(message.text).redo?.runId, "did-redo-1");
      const queued = (await rpc.call("orchestration.getThreadProjection", { threadId: "thread-did-queued" })) as Json;
      assert.equal(queued.runs.find((run: Json) => run.id === "did-queued-2")?.status, "queued");
      assert.equal(
        parseRedo(queued.messages.find((entry: Json) => entry.id === "did-queued-2-m").text).redo?.runId,
        "did-queued-1",
      );
    } finally {
      rpc.close();
      await fake.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);
