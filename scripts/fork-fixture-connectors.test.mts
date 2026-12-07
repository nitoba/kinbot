// fork: Settings › Connectors against the real gateway and a fake Executor Cloud (issue #82, part 1): Test & save with a token,
// that the token is kept in the keys' folder and nowhere the app can read it back, that the bots' tool config follows, that
// a restart keeps the setup, and that Disconnect takes it away. The fake Executor answers over https with its own
// certificate, and Cloud's address points at it: nothing here reaches the real executor.sh.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createFixture } from "./fixture.mts";

type Json = any;
const TOKEN = "fixture-only"; // what the fake Executor accepts

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const executorFile = (root: string) => {
  const keys = path.join(root, "home", ".config", "kinbot", "keys");
  for (const install of readdirSync(keys)) {
    const file = path.join(keys, install, "executor.json");
    if (statSync(file, { throwIfNoEntry: false })) return file;
  }
  return null;
};
const botConfig = (root: string, slug: string): Record<string, any> => {
  try {
    return JSON.parse(readFileSync(path.join(root, "bots", slug, ".mcp.json"), "utf8")).mcpServers ?? {};
  } catch {
    return {};
  }
};
async function until<T>(read: () => T, done: (value: T) => boolean) {
  let value = read();
  for (let attempt = 0; attempt < 40 && !done(value); attempt++) {
    await sleep(250);
    value = read();
  }
  return value;
}

test(
  "Test & save keeps the token private, tells the bots, survives a restart and Disconnect removes it",
  { timeout: 120000 },
  async () => {
    const fixture = await createFixture({ scenario: "connectors" });
    try {
      const nothing = (await fixture.request("/api/executor/settings")).body;
      assert.deepEqual(
        [nothing.source, nothing.configured, nothing.hasToken, nothing.tokenHint],
        ["none", false, false, null],
      );
      assert.equal((await fixture.request("/api/executor")).body.configured, false);

      // The token says its organization, so nobody has to type it.
      const detected = await fixture.request("/api/executor/settings/detect", "POST", {
        backend: "cloud",
        token: TOKEN,
      });
      assert.deepEqual(detected.body, { organization: "acme-home" });

      // A token Executor refuses: plain words, nothing saved, nothing written.
      const refused = await fixture.request("/api/executor/settings", "PUT", {
        backend: "cloud",
        token: "exe_live_not_this_one_0000",
      });
      assert.equal(refused.status, 422);
      assert.equal(refused.body.code, "invalid-token");
      assert.equal(refused.body.title, "That token didn't work");
      assert.equal(executorFile(fixture.root), null);

      const saved = await fixture.request("/api/executor/settings", "PUT", { backend: "cloud", token: TOKEN });
      assert.equal(saved.status, 200, JSON.stringify(saved.body));
      assert.deepEqual(
        [saved.body.source, saved.body.backend, saved.body.organization, saved.body.apps, saved.body.hasToken],
        ["app", "cloud", "acme-home", 5, true],
      );
      // The app reads the end of the token, never the token: this one is short, so it shows none of it.
      assert.equal(saved.body.tokenHint, "••••");
      for (const body of [
        saved.body,
        (await fixture.request("/api/executor/settings")).body,
        (await fixture.request("/api/executor")).body,
        (await fixture.request("/api/config")).body,
      ]) {
        assert.doesNotMatch(JSON.stringify(body), new RegExp(TOKEN));
      }

      // Kept in the keys' folder, private.
      const file = executorFile(fixture.root);
      assert.ok(file, "the token is in the keys' folder");
      assert.equal(JSON.parse(readFileSync(file, "utf8")).token, TOKEN);
      if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o077, 0, "mode 600");

      // The apps Executor lists, through the same configuration.
      const apps = (await fixture.request("/api/executor")).body;
      assert.equal(apps.backend, "cloud");
      assert.deepEqual(
        apps.connections.map(({ name, status }: Json) => [name, status]),
        [
          ["Gmail", "connected"],
          ["Google Calendar", "connected"],
          ["GitHub", "connected"],
          ["Notion", "needs-connection"],
          ["Slack", "needs-connection"],
        ],
      );
      assert.equal(
        apps.connections.find(({ name }: Json) => name === "Notion").requirements[0].accounts[0].signIn,
        "reconnect",
      );

      // Every bot's tool config now has Executor: it follows the save by itself.
      const executor = await until(
        () => botConfig(fixture.root, "alpha").executor,
        (value) => Boolean(value),
      );
      assert.equal(executor?.url, "https://mcp.executor.sh/org/acme-home/mcp");

      // A restart keeps it.
      await fixture.restart();
      const again = (await fixture.request("/api/executor/settings")).body;
      assert.deepEqual([again.source, again.organization, again.tokenHint], ["app", "acme-home", "••••"]);
      assert.equal((await fixture.request("/api/executor")).body.connections.length, 5);

      // Disconnect: the file is gone, the app says nothing is set up, and the bots lose Executor.
      const gone = await fixture.request("/api/executor/settings", "DELETE");
      assert.equal(gone.status, 200);
      assert.deepEqual([gone.body.source, gone.body.configured], ["none", false]);
      assert.equal(executorFile(fixture.root), null);
      assert.equal((await fixture.request("/api/executor")).body.configured, false);
      assert.equal(
        await until(
          () => botConfig(fixture.root, "alpha").executor,
          (value) => value === undefined,
        ),
        undefined,
      );
    } finally {
      await fixture.close();
    }
  },
);
