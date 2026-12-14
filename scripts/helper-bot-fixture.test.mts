// a helper bot is made by the gateway, through the bot MCP's `bot_create`, with the validation of the owner's New bot. The
// real gateway (inside the fixture's sandbox) and the fake T3: the bot's own bearer, the shared one, what is refused and leaves no folder
// behind, the folder, the profile, and the bot's place in the sidebar.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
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
      // The default is "Ask me first"; this test is about what happens when the owner lets bots make helpers on their own.
      assert.equal((await fixture.request("/api/settings")).body.helperBots, "ask", "the default is Ask me first");
      assert.equal((await fixture.request("/api/settings", "PUT", { helperBots: "always" })).status, 200);

      const tools = (await rpc(url, alpha, "tools/list")).result.tools.map((tool: Json) => tool.name);
      assert.ok(tools.includes("bot_create") && tools.includes("vault_list"), "served beside the Vault's tools");

      // Refused: the shared bearer (it names no bot, #306), and what the owner's New bot would refuse too. None leaves a folder.
      const shared = await fetch(`${url}/mcp/bot`, {
        method: "POST",
        headers: { authorization: "Bearer fixture-only", "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "bot_create", arguments: { name: "Anonymous" } },
        }),
      });
      assert.equal(shared.status, 401);
      for (const [args, why] of [
        [{ name: "" }, /Enter a name/],
        [{ name: "x".repeat(101) }, /limited to 100/],
        [{ name: "Odd", color: "plaid" }, /Invalid colour/],
        [{ name: "Odd", shape: "triangle" }, /shape must be one of/],
        [{ name: "Odd", label: "y".repeat(61) }, /label is limited to 60/],
        [{ name: "Odd", instructions: "z".repeat(60_000) }, /instructions is limited to 20,000/],
        [{ name: "Odd", instructions: "z".repeat(15_000) }, /Instructions are limited to 12,000/],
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
      assert.match(sixth.text, /already made or asked for 5 helper Bots in the last 24 hours/);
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

test(
  "Bots can make helper bots: Ask me first waits in Needs you until the owner approves or declines; Never refuses; the cap counts what waits",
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
      const waiting = async () => (await fixture.request("/api/helper-requests")).body.requests as Json[];
      const audit = async () =>
        (await fixture.request("/api/audit?bot=alpha&limit=100")).body.entries
          .filter((row: Json) => row.action.startsWith("bot_create"))
          .toReversed()
          .map((row: Json) => [row.action, row.status, row.target]);

      // The setting: Ask me first when nothing is saved; only the three values are accepted.
      assert.equal((await fixture.request("/api/settings")).body.helperBots, "ask");
      assert.equal((await fixture.request("/api/settings", "PUT", { helperBots: "sometimes" })).status, 400);
      assert.equal((await fixture.request("/api/settings")).body.helperBots, "ask");

      // Ask: the tool answers at once, nothing is made, and the request is in Needs you with who asked.
      const asked = await call(url, alpha, "bot_create", {
        name: "Invoices",
        label: "Checks invoices",
        brief: "Start with March",
        instructions: "Check them.",
      });
      assert.equal(asked.error, false, asked.text);
      assert.equal(asked.json().asked, true);
      assert.match(asked.json().note, /you'll get a message in this conversation/);
      assert.deepEqual(folders(), before, "nothing is made until the owner says yes");
      const [request] = await waiting();
      assert.deepEqual(
        {
          creator: request.creator.slug,
          name: request.name,
          label: request.label,
          brief: request.brief,
          instructions: request.instructions,
        },
        {
          creator: "alpha",
          name: "Invoices",
          label: "Checks invoices",
          brief: "Start with March",
          instructions: "Check them.",
        },
      );

      // Approve: the bot is made the owner's way, with its creator named by name and slug, and the request is gone.
      const approved = await fixture.request(`/api/helper-requests/${request.id}/approve`, "POST", {});
      assert.equal(approved.status, 200, JSON.stringify(approved.body));
      assert.equal(approved.body.slug, "invoices");
      assert.deepEqual(folders(), [...before, "invoices"].toSorted());
      const meta = JSON.parse(readFileSync(path.join(botsRoot, "invoices", ".bot", "bot.json"), "utf8"));
      assert.match(meta.createdBy, / \(bot alpha\)$/);
      assert.equal(meta.brief, "Start with March");
      assert.deepEqual(await waiting(), []);
      assert.equal(
        (await fixture.request(`/api/helper-requests/${request.id}/approve`, "POST", {})).status,
        404,
        "answered once",
      );

      // Decline: nothing is made.
      const second = await call(url, alpha, "bot_create", { name: "Second" });
      assert.equal(second.json().asked, true);
      const [again] = await waiting();
      assert.equal((await fixture.request(`/api/helper-requests/${again.id}/decline`, "POST", {})).status, 200);
      assert.ok(!folders().includes("second"));
      assert.deepEqual(await waiting(), []);
      assert.deepEqual(await audit(), [
        ["bot_create_asked", "ok", "Invoices"],
        ["bot_create", "ok", "invoices"],
        ["bot_create_asked", "ok", "Second"],
        ["bot_create_declined", "denied", "Second"],
      ]);

      // The cap counts what waits: one made, so four more may be asked for and the sixth is refused.
      for (let n = 1; n <= 4; n += 1)
        assert.equal((await call(url, alpha, "bot_create", { name: `Wait ${n}` })).json().asked, true);
      const sixth = await call(url, alpha, "bot_create", { name: "One too many" });
      assert.ok(sixth.error);
      assert.match(sixth.text, /already made or asked for 5/);
      assert.equal((await waiting()).length, 4);

      // Never: refused with a clear message, whatever is waiting; the waiting ones can still be answered.
      assert.equal((await fixture.request("/api/settings", "PUT", { helperBots: "never" })).status, 200);
      const never = await call(url, alpha, "bot_create", { name: "Nope" });
      assert.ok(never.error);
      assert.match(never.text, /doesn't let Bots make helper Bots \(Settings › Permissions\)/);
      for (const waitingRequest of await waiting())
        assert.equal(
          (await fixture.request(`/api/helper-requests/${waitingRequest.id}/decline`, "POST", {})).status,
          200,
        );

      // Always: made at once.
      assert.equal((await fixture.request("/api/settings", "PUT", { helperBots: "always" })).status, 200);
      const now = await call(url, alpha, "bot_create", { name: "Right Away" });
      assert.equal(now.error, false, now.text);
      assert.equal(now.json().slug, "right-away");
    } finally {
      await fixture.close();
    }
  },
);

test(
  "with isolation on, a program a bot starts can't change the setting or answer its own request",
  { timeout: 90_000 },
  async () => {
    const fixture = await createFixture();
    try {
      const url = fixture.url;
      const alpha = tokenForBot("fixture-only", "alpha");
      // (#245) The key each session's page keeps, sent with its cookie as the page does.
      const keys = new Map<string, string>();
      const web = async (
        route: string,
        {
          method = "GET",
          body,
          cookie,
          bearer,
        }: { method?: string; body?: unknown; cookie?: string; bearer?: string } = {},
      ) => {
        const key = cookie && keys.get(cookie);
        const response = await fetch(url + route, {
          method,
          signal: AbortSignal.timeout(5000),
          headers: {
            "content-type": "application/json",
            ...(cookie ? { cookie } : {}),
            ...(key ? { "x-kinbot-key": key } : {}),
            ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        const session = response.headers.get("set-cookie")?.split(";")[0];
        const given = response.headers.get("x-kinbot-key");
        if (session && given) keys.set(session, given);
        return { status: response.status, body: await response.text(), cookie: session };
      };
      const set = await web("/api/access/password", { method: "PUT", body: { password: "fixture-password-1" } });
      assert.equal(set.status, 200, set.body);
      const state = path.join(fixture.root, "home", ".kinbot", "bin", "isolation-state.json");
      mkdirSync(path.dirname(state), { recursive: true });
      writeFileSync(state, JSON.stringify({ enabled: true }));
      await fixture.restart();
      const asked = await call(url, alpha, "bot_create", { name: "Invoices" });
      assert.equal(asked.json().asked, true, "the bot's own tool still works: the setting is Ask me first");
      // What a program the bot starts would send: no session, or only the bot's own token.
      for (const bearer of [undefined, alpha, "fixture-only"]) {
        assert.equal(
          (await web("/api/settings", { method: "PUT", body: { helperBots: "always" }, bearer })).status,
          401,
          `settings, bearer ${bearer ? "sent" : "none"}`,
        );
        assert.equal((await web("/api/helper-requests", { bearer })).status, 401);
        assert.equal(
          (await web("/api/helper-requests/anything/approve", { method: "POST", body: {}, bearer })).status,
          401,
        );
      }
      // The owner's signed-in page can.
      const cookie = set.cookie!;
      const [request] = JSON.parse((await web("/api/helper-requests", { cookie })).body).requests;
      assert.equal(request.creator.slug, "alpha");
      assert.equal((await web("/api/settings", { method: "PUT", body: { helperBots: "never" }, cookie })).status, 200);
      assert.equal(JSON.parse((await web("/api/settings", { cookie })).body).helperBots, "never");
      assert.equal(
        (await web(`/api/helper-requests/${request.id}/decline`, { method: "POST", body: {}, cookie })).status,
        200,
      );
    } finally {
      await fixture.close();
    }
  },
);
