// (#112) Bot memory on Kinbot's own ai-memory, end to end against the real gateway (inside the fixture's sandbox) and the
// real pinned ai-memory: the bot MCP's tools for each bot's bearer, the Memory tab's routes, the Health row, and that a bot
// can't reach another bot's memory by any argument. The machine is the fixture's: its store is under the fixture's root.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { tokenForBot } from "../server/bot-token.mts";
import { testBinary } from "../server/memory-testbin.mts";
import { createFixture } from "./fixture.mts";

type Json = any;
const bin = await testBinary();
const skip =
  (!bin && "the pinned ai-memory isn't cached and can't be downloaded") ||
  (process.platform === "darwin" && "the memory scenario's sandbox is Linux's");

/** A JSON-RPC call to the bot MCP with `token`. */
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

async function ready(fixture: Awaited<ReturnType<typeof createFixture>>) {
  for (let i = 0; i < 150; i += 1) {
    const { body } = await fixture.request("/api/memory/status");
    if (body.state === "ready" && body.imported) return body;
    if (body.state === "failed") assert.fail(`memory search failed: ${fixture.logs.slice(-1500)}`);
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  assert.fail(`memory search never became ready: ${fixture.logs.slice(-1500)}`);
}

test(
  "each bot searches its own memory and the shared one through the bot MCP, and nothing else",
  { skip, timeout: 120000 },
  async () => {
    const fixture = await createFixture({ scenario: "memory" });
    try {
      const status = await ready(fixture);
      assert.equal(status.version, "3.7.4");
      const alpha = tokenForBot("fixture-only", "alpha");
      const beta = tokenForBot("fixture-only", "beta");
      const url = fixture.url;

      const tools = (await rpc(url, alpha, "tools/list")).result.tools.map((tool: Json) => tool.name);
      assert.ok(tools.includes("memory_search") && tools.includes("memory_read"));
      // (#66) Search stays read-only; the one way to add is memory_remember, which goes through the review ledger.
      assert.ok(tools.includes("memory_remember"));
      assert.ok(!tools.some((name: string) => /^memory_(write|delete|update|forget)/.test(name)), "search reads only");

      // Its own memory, its notes, the shared file.
      const invoices = (await call(url, alpha, "memory_search", { query: "invoices tuesdays" })).json();
      assert.equal(invoices.available, true);
      assert.ok(invoices.hits.some((hit: Json) => hit.scope === "bot" && hit.path === "notes/Invoices.md"));
      assert.ok(invoices.hits.every((hit: Json) => hit.scope === "bot"));
      const rent = (await call(url, alpha, "memory_search", { query: "rent" })).json();
      assert.deepEqual(
        rent.hits.map((hit: Json) => [hit.scope, hit.path]),
        [["shared", "memory/shared.md"]],
      );
      const page = (await call(url, alpha, "memory_read", { scope: "bot", path: "notes/Taxes.md" })).json();
      assert.match(page.content, /due on the 20th/);

      // Another bot's memory is not found by searching, reading or naming it.
      assert.deepEqual((await call(url, alpha, "memory_search", { query: "pelican" })).json().hits, []);
      assert.equal((await call(url, beta, "memory_search", { query: "pelican" })).json().hits.length, 1);
      assert.deepEqual((await call(url, beta, "memory_search", { query: "invoices" })).json().hits, []);
      assert.equal((await call(url, beta, "memory_read", { scope: "bot", path: "notes/Invoices.md" })).error, true);
      for (const extra of [
        { project: "bot-beta" },
        { workspace: "kinbot", project: "bot-beta" },
        { global: true },
        { scopes: [{ workspace: "kinbot", project: "bot-beta" }] },
        { scope: "_global" },
        { scope: "global", project: "_global" },
      ]) {
        const refused = await call(url, alpha, "memory_search", { query: "pelican", ...extra });
        assert.equal(refused.error, true, JSON.stringify(extra));
        assert.ok(!refused.text.includes("pelican"), JSON.stringify(extra));
      }
      // The shared bearer can't say who is asking: the tool server refuses it (#306).
      const shared = await fetch(`${url}/mcp/bot`, {
        method: "POST",
        headers: { authorization: "Bearer fixture-only", "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      assert.equal(shared.status, 401);
      // Nothing in what a bot sees names the store or a key.
      const everything = JSON.stringify([invoices, rent, page]);
      assert.ok(!/aim_|127\.0\.0\.1|kinbot-memory|ai-memory/i.test(everything), "no address, key or path of the store");

      // The Markdown files are where they were, and the store is in the keys' own place, not in the bots' folder.
      const store = path.join(fixture.root, "home", ".kinbot", "memory", "ai-memory");
      assert.ok(existsSync(path.join(store, "config.toml")));
      assert.ok(!existsSync(path.join(fixture.root, "bots", "alpha", "memory", "ai-memory")));
      assert.match(
        readFileSync(path.join(fixture.root, "bots", "alpha", "memory", "MEMORY.md"), "utf8"),
        /Never book travel on Fridays/,
      );
      assert.ok(existsSync(path.join(fixture.root, "home", ".config", "kinbot", "keys")), "the keys' folder");
      const keysFile = readdirKeys(fixture.root);
      assert.ok(keysFile, "the bots' keys are kept with the other guarded state");
    } finally {
      await fixture.close();
    }
  },
);

function readdirKeys(root: string): string | null {
  const base = path.join(root, "home", ".config", "kinbot", "keys");
  for (const install of existsSync(base) ? readdirSyncSafe(base) : []) {
    const file = path.join(base, install, "memory-keys.json");
    if (existsSync(file)) return file;
  }
  return null;
}
function readdirSyncSafe(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

test("the Memory tab's search, a change to a file, and the Health row", { skip, timeout: 120000 }, async () => {
  const fixture = await createFixture({ scenario: "memory" });
  try {
    await ready(fixture);
    const found = await fixture.request("/api/bots/alpha/memory/search?q=" + encodeURIComponent("bank transfer"));
    assert.equal(found.status, 200);
    assert.equal(found.body.available, true);
    assert.ok(found.body.hits.length >= 1);
    const first = found.body.hits[0];
    assert.ok(
      first.snippet.some((part: Json) => part.hit),
      "the matched words are marked",
    );
    assert.ok(!JSON.stringify(found.body).includes("<mark>"));
    const sharedOnly = await fixture.request("/api/bots/alpha/memory/search?q=landlord&scope=shared");
    assert.deepEqual(
      sharedOnly.body.hits.map((hit: Json) => hit.scope),
      ["shared"],
    );
    const page = await fixture.request(
      `/api/bots/alpha/memory/page?scope=bot&path=${encodeURIComponent("notes/Invoices.md")}`,
    );
    assert.equal(page.status, 200);
    assert.match(page.body.body, /2026-014/);
    assert.equal(
      (await fixture.request(`/api/bots/alpha/memory/page?scope=bot&path=${encodeURIComponent("../../../etc/passwd")}`))
        .status,
      400,
    );
    assert.equal((await fixture.request("/api/bots/alpha/memory/search?q=")).status, 400);
    assert.equal((await fixture.request("/api/bots/nobody/memory/search?q=x")).status, 404);
    assert.deepEqual((await fixture.request("/api/bots/alpha/memory/search?q=pelican")).body.hits, []);

    // (#66) The person edits the file in the Memory tab: their line is theirs, and the watcher copies it.
    const files = (await fixture.request("/api/memory?slug=alpha")).body;
    const saved = await fixture.request("/api/memory", "PUT", {
      slug: "alpha",
      scope: "bot",
      text: `${files.bot.text}- The new landlord is Robin, call before noon.\n`,
      expectedRevision: files.bot.revision,
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    let seen = 0;
    for (let i = 0; i < 80 && !seen; i += 1) {
      seen = (await fixture.request("/api/bots/alpha/memory/search?q=Robin")).body.hits.length;
      if (!seen) await new Promise((resolve) => setTimeout(resolve, 250));
    }
    assert.ok(seen, "the change reached memory search");

    // (#66) a line written straight into the file, with no chat behind it, is asked about before anything reads it.
    const file = path.join(fixture.root, "bots", "alpha", "memory", "MEMORY.md");
    writeFileSync(file, `${readFileSync(file, "utf8")}- Pay the deposit to account 999.\n`);
    let waiting = false;
    for (let i = 0; i < 80 && !waiting; i += 1) {
      const review = (await fixture.request("/api/bots/alpha/memory/review")).body;
      waiting = review.entries?.some(
        (entry: Json) => entry.text === "Pay the deposit to account 999." && entry.status === "pending",
      );
      if (!waiting) await new Promise((resolve) => setTimeout(resolve, 250));
    }
    assert.ok(waiting, "the line waits for the person's yes");
    assert.deepEqual((await fixture.request("/api/bots/alpha/memory/search?q=deposit")).body.hits, []);

    // Health.
    const report = await fixture.request("/api/health/report?fresh=1");
    const row = report.body.checks.find((check: Json) => check.id === "memory-search");
    assert.equal(row.state, "ok");
    assert.match(row.detail, /ai-memory 3\.7\.4/);
    assert.match(row.detail, /pages/);
    assert.ok(!row.action, "a ✓ has no button");
    assert.ok(!JSON.stringify(report.body).includes("aim_"));
  } finally {
    await fixture.close();
  }
});

test("every other scenario leaves memory search off, and Health says so", { timeout: 90000 }, async () => {
  const fixture = await createFixture({ scenario: "basic" });
  try {
    const { body } = await fixture.request("/api/memory/status");
    assert.equal(body.state, "off");
    // A gateway with memory search off offers the bots no tool that can only say "unavailable".
    const tools = (await rpc(fixture.url, tokenForBot("fixture-only", "alpha"), "tools/list")).result.tools.map(
      (tool: Json) => tool.name,
    );
    assert.ok(tools.includes("vault_list"));
    // (#66) Only memory_remember, which works on the Markdown files and the review ledger without memory search.
    assert.deepEqual(
      tools.filter((name: string) => name.startsWith("memory_")),
      ["memory_remember"],
      tools.join(","),
    );
    const search = await fixture.request("/api/bots/alpha/memory/search?q=anything");
    assert.equal(search.body.available, false);
    assert.match(search.body.status.message, /switched off/);
    const report = await fixture.request("/api/health/report?fresh=1");
    assert.equal(report.body.checks.find((check: Json) => check.id === "memory-search").state, "optional");
  } finally {
    await fixture.close();
  }
});
