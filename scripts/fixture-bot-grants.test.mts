// (#306 stage 0.3) Through the real gateway: an install from before keeps working (the shared key in an old .mcp.json is
// rewritten with the bot's own at start; the bots there keep every Vault item and Executor), the shared key opens nothing,
// and a bot made now starts with no Vault item, no Executor and every MCP server off in its T3 project.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { appKeysDir } from "../server/app-keys.mts";
import { createFixture } from "./fixture.mts";

type Json = Record<string, any>;
const SHARED = "Bearer fixture-only"; // BOT_MCP_TOKEN in the fixture

async function until<T>(what: string, check: () => Promise<T | false | null | undefined>, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check().catch(() => null);
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((done) => setTimeout(done, 100));
  }
}

test(
  "an old config with the shared key is rewritten at start, the shared key is refused, and a new bot starts with nothing",
  { timeout: 120_000 },
  async () => {
    const fixture = await createFixture({ scenario: "connectors" });
    try {
      const keys = appKeysDir(path.join(fixture.root, "home"), path.join(fixture.root, "home", ".kinbot"));
      const mcpJson = path.join(fixture.root, "bots", "alpha", ".mcp.json");
      const bearer = async () =>
        JSON.parse(await readFile(mcpJson, "utf8")).mcpServers.bot.headers.Authorization as string;
      const own = await until("alpha's .mcp.json", async () => existsSync(mcpJson) && (await bearer()));
      assert.notEqual(own, SHARED);

      // The bots there at the first start keep every Vault item (the gateway wrote the list) and Executor.
      const grants = JSON.parse(await readFile(path.join(keys, "vault-access.json"), "utf8"));
      assert.equal(grants.bots.alpha, "all");
      assert.deepEqual((await fixture.request("/api/bots/alpha/vault")).body, { items: "all" });
      assert.deepEqual((await fixture.request("/api/connectors/bots")).body.executor, { except: [] });

      // What a version from before per-bot keys wrote: the shared key. The next start puts the bot's own back.
      const old = JSON.parse(await readFile(mcpJson, "utf8"));
      old.mcpServers.bot.headers.Authorization = SHARED;
      await writeFile(mcpJson, JSON.stringify(old, null, 2));
      await fixture.restart();
      assert.equal(await until("alpha's own key again", async () => (await bearer()) !== SHARED && bearer()), own);

      const call = (authorization: string) =>
        fetch(fixture.url + "/mcp/bot", {
          method: "POST",
          headers: { authorization, "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        });
      const works = await call(own);
      assert.equal(works.status, 200, "the bot's own key works");
      assert.ok(((await works.json()) as Json).result.tools.some((tool: Json) => tool.name === "vault_list"));
      const shared = await call(SHARED);
      assert.equal(shared.status, 401, "the shared key is no bot's");
      assert.match(((await shared.json()) as Json).error, /shared bot key no longer opens the bot tools/);
      assert.equal(
        grants.bots.alpha,
        JSON.parse(await readFile(path.join(keys, "vault-access.json"), "utf8")).bots.alpha,
      );

      // A bot made now: no Vault item, no Executor, and its T3 project with every MCP server off.
      const made = await fixture.request("/api/bots", "POST", { name: "Nova", shape: "sphere", color: "teal" });
      assert.equal(made.status, 200, JSON.stringify(made.body));
      const slug = made.body.slug as string;
      assert.deepEqual((await fixture.request(`/api/bots/${slug}/vault`)).body, { items: [] });
      assert.ok((await fixture.request("/api/connectors/bots")).body.executor.except.includes(slug));
      const access = await until(
        `${slug}'s access view`,
        async () => (await fixture.request(`/api/bots/${slug}/access`)).body as Json,
      );
      assert.equal(access.executor, false);
      assert.deepEqual(access.vault, { logins: 0, tokens: 0 });
      // Its T3 project, made by the provisioner, has every server of this machine switched off; alpha's keeps what it had.
      const inspect = async () =>
        ((await (await fetch(`http://127.0.0.1:${fixture.t3Port}/fixture/interactions`)).json()) as Json).settings;
      const projectId = await until(
        `${slug}'s project`,
        async () => (await fixture.request(`/api/bots/${slug}`)).body.projectId as string,
      );
      const settings = await until(`${slug}'s servers off`, async () => {
        const now = await inspect();
        return now.projectSettingsOverrides?.[projectId]?.mcpServers?.bot && now;
      });
      const servers = settings.projectSettingsOverrides[projectId].mcpServers as Record<string, Json>;
      const global = Object.keys(settings.mcpServers);
      assert.ok(global.length > 0, "the scenario has servers to switch off");
      for (const name of global) assert.equal(servers[name]?.enabled, false, `${name} off for ${slug}`);
      assert.equal(servers.bot.enabled, true, "its own tools stay");
      assert.deepEqual(
        Object.entries(settings.projectSettingsOverrides["project-alpha"]?.mcpServers ?? {}).filter(
          ([, entry]) => (entry as Json).enabled === false,
        ),
        [],
        "a bot there before keeps its servers",
      );
      // The owner allows one item: the bot sees it from its next call.
      assert.equal((await fixture.request(`/api/bots/${slug}/vault`, "PUT", { items: ["some-id"] })).status, 200);
      assert.deepEqual((await fixture.request(`/api/bots/${slug}/vault`)).body, { items: ["some-id"] });
      assert.equal((await fixture.request(`/api/bots/${slug}/vault`, "PUT", { items: "nope" })).status, 400);
    } finally {
      await fixture.close();
    }
  },
);
