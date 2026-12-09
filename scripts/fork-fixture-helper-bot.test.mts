// fork (#169): a helper bot is made by the gateway, through the bot MCP's `bot_create`, with the validation of the owner's New bot. The
// real gateway (inside the fixture's sandbox) and the fake T3: the bot's own bearer, the shared one, what is refused and leaves no folder
// behind, the folder, the profile, and the bot's place in the sidebar.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { tokenForBot } from "../server/bot-token.mts";
import { createFixture } from "./fixture.mts";

type Json = any;

async function rpc(url: string, token: string, method: string, params: Json = {}) {
  const response = await fetch(`${url}/mcp/bot`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  assert.equal(response.status, 200);
  return (await response.json()) as Json;
}
const call = async (url: string, token: string, name: string, args: Json) => {
  const answer = await rpc(url, token, "tools/call", { name, arguments: args });
  const result = answer.result ?? {};
  const text = result.content?.[0]?.text ?? JSON.stringify(answer.error ?? {});
  return { error: Boolean(result.isError || answer.error), text, json: () => JSON.parse(text) };
};

test(
  "a bot makes a helper bot through the gateway: validated like New bot, in its own folder, in its creator's section, with its brief kept",
  { timeout: 90_000 },
  async () => {
    const fixture = await createFixture();
    try {
      const url = fixture.url;
      const alpha = tokenForBot("fixture-only", "alpha");
      const botsRoot = path.join(fixture.root, "bots");
      const folders = () =>
        readdirSync(botsRoot, { withFileTypes: true })
          .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
          .map((entry) => entry.name)
          .toSorted();
      const before = folders();

      const tools = (await rpc(url, alpha, "tools/list")).result.tools.map((tool: Json) => tool.name);
      assert.ok(tools.includes("bot_create") && tools.includes("vault_list"), "served beside the Vault's tools");

      // Refused: the shared bearer (it names no bot), and what the owner's New bot would refuse too. None leaves a folder.
      const shared = await call(url, "fixture-only", "bot_create", { name: "Anonymous" });
      assert.ok(shared.error);
      assert.match(shared.text, /doesn't name one/);
      for (const [args, why] of [
        [{ name: "" }, /Enter a name/],
        [{ name: "x".repeat(101) }, /limited to 100/],
        [{ name: "Odd", color: "plaid" }, /Invalid colour/],
        [{ name: "Odd", shape: "triangle" }, /shape must be one of/],
        [{ name: "Odd", label: "y".repeat(61) }, /label is limited to 60/],
        [{ name: "Odd", instructions: "z".repeat(60_000) }, /Instructions are limited to/],
      ] as const) {
        const refused = await call(url, alpha, "bot_create", args);
        assert.ok(refused.error, JSON.stringify(args).slice(0, 80));
        assert.match(refused.text, why);
      }
      assert.deepEqual(folders(), before, "a refused bot leaves no folder");

      // Made: the gateway makes the folder; the caller is the bearer's bot, whatever else it says.
      const alphaView = (await fixture.request("/api/bots/alpha")).body;
      const made = await call(url, alpha, "bot_create", {
        name: "Helper One",
        label: "Checks invoices",
        shape: "squircle",
        color: "#3fa7d6",
        instructions: "You check the invoices each Monday.",
        brief: "Start with the March invoices.",
        createdBy: "Somebody else",
      });
      assert.equal(made.error, false, made.text);
      const { slug } = made.json();
      assert.equal(slug, "helper-one");
      assert.deepEqual(folders(), [...before, "helper-one"].toSorted());

      const meta = JSON.parse(readFileSync(path.join(botsRoot, slug, ".bot", "bot.json"), "utf8"));
      assert.equal(meta.name, "Helper One");
      assert.equal(meta.label, "Checks invoices");
      assert.equal(meta.shape, "squircle");
      assert.equal(meta.color, "#3fa7d6");
      assert.equal(
        meta.createdBy,
        `${alphaView.name} (bot alpha)`,
        "made by the bearer's bot, named with its slug, not by the name the call gave",
      );
      assert.equal(meta.section, alphaView.section ?? null, "in its creator's section");
      assert.ok(existsSync(path.join(botsRoot, slug, "memory", "MEMORY.md")));
      assert.match(
        readFileSync(path.join(botsRoot, slug, "AGENTS.md"), "utf8"),
        /You check the invoices each Monday\./,
      );
      assert.equal((await fixture.request(`/api/bots/${slug}`)).status, 200);

      // The brief waits in its profile as the provisioner's first message, "From <creator>: <brief>" (server/provisioner.test.mts); the
      // default scenario's T3 can't start a conversation, so that is as far as it goes here.
      assert.equal(meta.brief, "Start with the March invoices.");
      assert.equal(meta.mainThreadId, null);

      // Each creation is in the audit, and a bot may make five a day: the sixth is refused, and that is in the audit too.
      for (let n = 2; n <= 5; n += 1) {
        const more = await call(url, alpha, "bot_create", { name: `Helper ${n}` });
        assert.equal(more.error, false, more.text);
      }
      const sixth = await call(url, alpha, "bot_create", { name: "Helper 6" });
      assert.ok(sixth.error);
      assert.match(sixth.text, /already made 5 helper Bots in the last 24 hours/);
      assert.ok(!folders().includes("helper-6"), "the refused one has no folder");
      const rows = (await fixture.request("/api/audit?bot=alpha&limit=50")).body.entries.filter(
        (row: Json) => row.action === "bot_create",
      );
      assert.deepEqual(
        rows.toReversed().map((row: Json) => [row.status, row.target]),
        [
          ["ok", "helper-one"],
          ["ok", "helper-2"],
          ["ok", "helper-3"],
          ["ok", "helper-4"],
          ["ok", "helper-5"],
          ["denied", "Helper 6"],
        ],
      );
      // The owner's own New bot has no such limit, and a name that starts with a dash gets a folder name that is valid: nothing is left behind.
      const dashed = await fixture.request("/api/bots", "POST", { name: "- Dash -" });
      assert.equal(dashed.status, 200, JSON.stringify(dashed.body));
      assert.equal(dashed.body.slug, "dash");
      const bare = await fixture.request("/api/bots", "POST", { name: "---" });
      assert.equal(bare.body.slug, "bot");
      assert.ok(
        folders().every((name) => /^[a-z0-9]/.test(name)),
        folders().join(","),
      );
    } finally {
      await fixture.close();
    }
  },
);
