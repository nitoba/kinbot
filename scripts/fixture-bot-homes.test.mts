// Where a bot lives in T3 is the gateway's (bot-homes.json, #237), against the real gateway and the fake T3: taken from the bot's
// bot.json once and checked, never moved by that file again, answered by the owner, and made again when it can't be read.
import assert from "node:assert/strict";
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { appKeysDir } from "../server/app-keys.mts";
import { T3Client } from "../server/t3rpc.mts";
import { createFixture } from "./fixture.mts";

const until = async (check: () => Promise<boolean>, label: string) => {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`timed out waiting for ${label}`);
};

test(
  "where a bot lives is taken from its bot.json once, checked with T3, and no edit of that file moves its level (#237)",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "per-bot-access" });
    const rpc = new T3Client({ baseUrl: fixture.url + "/t3", token: "fixture-only" });
    const lives = async (slug: string) => {
      const { projectId, mainThreadId, homeProblem } = (await fixture.request(`/api/bots/${slug}`)).body;
      return [projectId, mainThreadId, homeProblem ?? null];
    };
    const botFile = (slug: string) => path.join(fixture.root, "bots", slug, ".bot", "bot.json");
    const edit = async (slug: string, patch: object) =>
      writeFile(botFile(slug), JSON.stringify({ ...JSON.parse(await readFile(botFile(slug), "utf8")), ...patch }));
    const modeOf = async (threadId: string) =>
      (await rpc.call("orchestration.getThreadProjection", { threadId })).thread.runtimeMode;
    try {
      const keys = appKeysDir(path.join(fixture.root, "home"), path.join(fixture.root, "home", ".kinbot"));
      // As an install from before: no list yet, and one bot that points at another's project and conversation.
      await edit("gamma", { projectId: "project-beta", mainThreadId: "thread-beta" });
      await rm(path.join(keys, "bot-homes.json"));
      await rm(path.join(fixture.root, "bots/.botapp/.bot-homes-moved"));
      await fixture.restart();
      await until(async () => (await lives("alpha"))[1] === "thread-alpha", "alpha's conversation to be checked");
      await until(async () => (await lives("gamma"))[2] === "thread", "gamma's to be refused");
      assert.deepEqual(await lives("gamma"), ["project-gamma", null, "thread"]);

      // The bot rewrites its file; its level still reaches the conversation that is its own, and only that one.
      await rpc.connect();
      await edit("beta", {
        projectId: "project-alpha",
        mainThreadId: "thread-alpha",
        activeEnvironmentId: "elsewhere",
      });
      assert.deepEqual(await lives("beta"), ["project-beta", "thread-beta", null]);
      assert.equal(await modeOf("thread-beta"), "full-access");
      const before = await modeOf("thread-alpha");
      const lowered = await fixture.request("/api/bots/beta/access", "PUT", { level: "auto-review" });
      assert.equal(lowered.status, 200);
      assert.deepEqual([await modeOf("thread-beta"), await modeOf("thread-alpha")], ["auto", before]);
      // Nor does the app's own save move it.
      await fixture.request("/api/bots/beta", "PUT", { label: "Mail", projectId: "project-alpha" });
      assert.deepEqual(await lives("beta"), ["project-beta", "thread-beta", null]);
      assert.equal(
        JSON.parse(await readFile(botFile("beta"), "utf8")).mainThreadId,
        "thread-beta",
        "a copy, put right",
      );

      const answer = (choice: unknown, origin = fixture.url) =>
        fetch(`${fixture.url}/api/bots/gamma/home`, {
          method: "POST",
          headers: { "content-type": "application/json", origin },
          body: JSON.stringify({ choice }),
        });
      assert.equal((await answer("new", "https://elsewhere.example")).status, 403);
      assert.equal((await answer("other")).status, 400);
      assert.equal((await answer("keep")).status, 409);
      assert.equal((await answer("new")).status, 200);
      // The provisioner starts it from here (this scenario's T3 launches none).
      assert.deepEqual(await lives("gamma"), ["project-gamma", null, null]);
      await fixture.restart();
      assert.deepEqual(
        await lives("alpha"),
        ["project-alpha", "thread-alpha", null],
        "at once: it was checked already",
      );

      // The list can't be read: the owner has it made again, and confirms each bot's.
      // Not while the gateway writes it: starting gamma's conversation saves the list until T3 has answered that it has none.
      const list = path.join(keys, "bot-homes.json");
      await until(
        async () => JSON.parse(await readFile(list, "utf8")).gamma.provisioningMain?.goneSince !== undefined,
        "gamma's launch to be answered",
      );
      await writeFile(list, "{ damaged");
      assert.deepEqual(await lives("alpha"), [null, null, "unreadable"]);
      const remake = (origin = fixture.url) =>
        fetch(`${fixture.url}/api/bot-homes/remake`, {
          method: "POST",
          headers: { "content-type": "application/json", origin },
          body: "{}",
        });
      assert.equal((await remake("https://elsewhere.example")).status, 403);
      assert.deepEqual(await (await remake()).json(), { remade: true });
      assert.deepEqual(await lives("alpha"), ["project-alpha", null, "confirm"]);
      assert.deepEqual(await (await remake()).json(), { remade: false });
    } finally {
      rpc.close();
      await fixture.close();
    }
  },
);
