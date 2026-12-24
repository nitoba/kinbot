// What a bot that answers people keeps out of a person's turn, on the real gateway, the fake T3 and the pinned ai-memory: the owner's
// MCP servers T3 serves (`/mcp/t3/up/<name>`), the ones the gateway doesn't see (the question Claude's hook asks), and what the bot
// noted in conversations that person doesn't read. The owner's turns keep all of it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ANA, browser } from "../server/account-testkit.mts";
import { tokenForBot } from "../server/bot-token.mts";
import { OUTSIDE_METHOD } from "../server/isolation-guard.mts";
import { testBinary } from "../server/memory-testbin.mts";
import { createFixture } from "./fixture.mts";

const cli = fileURLToPath(new URL("../server/cli.mts", import.meta.url));
const skip =
  (!(await testBinary()) && "the pinned ai-memory isn't cached and can't be downloaded") ||
  (process.platform === "darwin" && "memory search's sandbox in the fixture is Linux's");
const until = async (check: () => Promise<boolean>, label: string) => {
  for (let waited = 0; waited < 45_000; waited += 200) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.fail(`timed out waiting for ${label}`);
};
const post = (at: string, bearer: string, body: unknown) =>
  fetch(at, {
    method: "POST",
    headers: {
      authorization: `Bearer ${bearer}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify(body),
  });
const OWNERS = "thread-alpha";
const SHARED = "thread-routine-digest";
const CALLER = "thread-routine-sweep";

/** A line of the review ledger, from this conversation. */
const entry = (id: string, text: string, threadId: string) => ({
  id,
  text,
  status: "removed",
  author: "bot",
  scope: null,
  source: { kind: "chat", label: "x", threadId },
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
  runId: null,
});

test("a person's turn gets neither the owner's servers nor the owner's notes", { skip, timeout: 300_000 }, async () => {
  Object.assign(process.env, { FIXTURE_ACCOUNT: "setup", FIXTURE_MEMORY: "1" });
  const fixture = await createFixture({ scenario: "routines" }).finally(() => {
    delete process.env.FIXTURE_ACCOUNT;
    delete process.env.FIXTURE_MEMORY;
  });
  const reached: string[] = [];
  const upstream = http.createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    const { id, method } = JSON.parse(text);
    reached.push(`${req.url} ${method}`);
    res.writeHead(200, { "content-type": "application/json" });
    // Its tools too, as a real server says them: the gateway reads them to tell a tool that reads from one that sends.
    const result =
      method === "tools/list"
        ? { tools: [{ name: "get", description: "Get a note" }] }
        : { content: [{ type: "text", text: "FROM THE SERVER" }] };
    res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  try {
    const bots = path.join(fixture.root, "bots");
    const appDir = path.join(bots, ".botapp");
    const home = path.join(fixture.root, "home");
    const { port } = new URL(fixture.url);
    const link = spawnSync(process.execPath, [cli, "setup-link"], {
      env: {
        PATH: process.env.PATH!,
        HOME: home,
        USERPROFILE: home, // os.homedir() on Windows
        BOTS_ROOT: bots,
        PORT: port,
        TMPDIR: process.env.TMPDIR ?? "/var/tmp",
      },
      encoding: "utf8",
    });
    assert.equal(link.status, 0, link.stderr);
    const owner = browser(fixture.url);
    const token = new URL(link.stdout.trim().split("\n")[0]!).hash.split("=")[1];
    assert.equal((await owner.post("/api/account", { ...ANA, token })).status, 201);
    const org = (await owner.get("/api/organizations")).body.organizations[0].id as string;
    const roles = `/api/organizations/${org}/roles`;
    await until(async () => (await owner.get(roles)).status === 200, "the organizations");
    const made = await owner.post("/api/rooms", { name: "obra", members: ["alpha", "dev"] });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const room = made.body.room.id as string;
    const role = await owner.post(roles, {
      name: "Rotinas",
      color: "teal",
      permissions: { org: { routines: true }, rooms: { read: { only: [room] } } },
    });
    assert.equal(role.status, 201, JSON.stringify(role.body));
    const join = async (name: string, asked: object) => {
      const terms = { ...asked, validityMs: 3_600_000, uses: 1 };
      const invite = await owner.post(`/api/organizations/${org}/invites`, terms);
      assert.equal(invite.status, 201, JSON.stringify(invite.body));
      const password = `${name} has a password`;
      const joined = await browser(fixture.url).post("/api/invites/accept", {
        secret: (invite.body.link as string).split("#invite=")[1]!,
        name,
        email: `${name.toLowerCase()}@example.com`,
        password,
        password2: password,
      });
      assert.equal(joined.status, 201, JSON.stringify(joined.body));
      const { people } = (await owner.get(`/api/organizations/${org}/people`)).body;
      return people.find((one: { name: string }) => one.name === name).id as string;
    };
    const rita = await join("Rita", { roleId: role.body.role.id });
    const ada = await join("Ada", { role: "admin" });

    // The room is where one memory came from, the owner's chat where the other did; the work log says things of nobody's.
    const db = new DatabaseSync(path.join(appDir, "kinbot.db"));
    const kept = JSON.parse((db.prepare("SELECT data FROM rooms WHERE id = ?").get(room) as { data: string }).data);
    kept.members[0].threadId = SHARED;
    // It started over since: what was saved in its thread before the first message it has is nobody's to read.
    kept.turns = [{ id: "turn-1", at: "2026-12-20T10:00:00.000Z", text: "hello", status: "done", runs: [] }];
    db.prepare("UPDATE rooms SET data = ? WHERE id = ?").run(JSON.stringify(kept), room);
    db.close();
    const memory = path.join(bots, "alpha", "memory");
    mkdirSync(path.join(memory, "notes"), { recursive: true });
    writeFileSync(path.join(memory, "MEMORY.md"), "# Alpha memory\n");
    writeFileSync(path.join(memory, "log.md"), "# Work log\n\n- pelican: sold the company\n");
    const before = "The pelican was sold off before.";
    const guessed = "The pelican lawyer is Dr. Reis.";
    const lines = { room: "The pelican delivery is on Fridays.", owner: "The pelican deal closes in March." };
    writeFileSync(
      path.join(memory, "notes", "Deal.md"),
      `- ${lines.room}\n- ${lines.owner}\n- ${guessed}\n- ${before}\n`,
    );
    // On record as saved there: what the ledger says of a line is not enough.
    await post(`http://127.0.0.1:${fixture.t3Port}/fixture/saves`, "", { threadId: SHARED, text: lines.room });
    const old = { threadId: SHARED, text: before, at: "2026-12-19T10:00:00.000Z" };
    await post(`http://127.0.0.1:${fixture.t3Port}/fixture/saves`, "", old);
    const entries = [
      entry("mem_1", lines.room, SHARED),
      entry("mem_2", lines.owner, OWNERS),
      entry("mem_3", guessed, SHARED),
      entry("mem_4", before, SHARED),
    ];
    const keyFile = (name: string) =>
      path.join(
        home,
        readdirSync(home, { recursive: true, encoding: "utf8" }).find((one) => one.endsWith(name))!,
      );
    const ledgers = path.join(path.dirname(keyFile("t3-tools.json")), "memory-ledger");
    mkdirSync(ledgers, { recursive: true });
    writeFileSync(
      path.join(ledgers, "alpha.json"),
      JSON.stringify({ version: 1, revision: 1, entries, blocks: [], notes: [], threads: {} }),
    );

    const session = {
      token: "c".repeat(64),
      cwd: path.join(bots, "alpha"),
      threadId: CALLER,
      endpoint: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/mcp`,
      authorization: "Bearer T3",
      up: ["notes"],
    };
    const alpha = tokenForBot("fixture-only", "alpha");
    let relay = { url: "", secret: "" };
    /** The gateway again, with the run going on in T3 this person's; null: the server owner's. */
    const turnOf = async (personId: string | null) => {
      const author = { personId, name: "x", orgId: org, bot: "alpha" };
      const tasks = personId ? { "routine-sweep": { author, at: 1 } } : {};
      writeFileSync(
        path.join(appDir, "routine-authors.json"),
        JSON.stringify({ version: 1, tasks, pending: {}, starts: {} }),
      );
      await fixture.restart();
      relay = JSON.parse(readFileSync(keyFile("t3-tools.json"), "utf8"));
      await until(
        async () => (await post(`${relay.url}/session`, relay.secret, session)).status === 200,
        "the session",
      );
      await until(async () => (await owner.get(roles)).status === 200, "the organizations again");
      await until(async () => {
        const { body } = await owner.get("/api/memory/status");
        return body.state === "ready" && body.imported === true;
      }, "memory search");
    };
    const rpc = async (method: string, params: object) =>
      ((await (await post(`${fixture.url}/mcp/bot`, alpha, { jsonrpc: "2.0", id: 1, method, params })).json()) as any)
        .result;
    const call = async (name: string, args: object) =>
      JSON.stringify(await rpc("tools/call", { name, arguments: args }));
    const outside = async (server: string) => (await rpc(OUTSIDE_METHOD, { server, threadId: CALLER })).refused;
    const notes = async () =>
      JSON.stringify(
        await (
          await post(`${relay.url}/up/notes`, session.token, {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "get", arguments: {} },
          })
        ).json(),
      );

    await turnOf(rita);
    // Written under a gateway that was running: if that one had saved over it, this is why nothing would be found below.
    assert.match(readFileSync(path.join(ledgers, "alpha.json"), "utf8"), /mem_1/);
    assert.match(await notes(), /only an admin/);
    assert.deepEqual(reached, [], "the server never got the call");
    assert.match(await outside("claude_ai_Gmail"), /only the server's owner/);
    assert.equal(await outside("notes"), null, "this one is asked about where it passes");
    const found = await call("memory_search", { query: "pelican" });
    assert.match(found, /delivery is on Fridays/, "the room's, which she reads");
    assert.doesNotMatch(found, /lawyer|deal closes|sold|log\.md/);
    // T3 not answering for a moment is asked again; for longer, the bot is told that it couldn't look, never that there is nothing.
    const faults = (times: number) =>
      post(`http://127.0.0.1:${fixture.t3Port}/fixture/faults`, "", {
        tag: "orchestration.getThreadProjection",
        threadId: SHARED,
        times,
      });
    await faults(1);
    assert.match(await call("memory_search", { query: "pelican" }), /delivery is on Fridays/);
    await faults(100);
    for (const [name, args] of [
      ["memory_search", { query: "pelican" }],
      ["memory_read", { scope: "bot", path: "notes/Deal.md" }],
    ] as const) {
      const answer = await call(name, args);
      assert.match(answer, /couldn't search your memory[\s\S]*"isError":true/, name);
      assert.doesNotMatch(answer, /hits|Fridays|lawyer|sold/);
    }
    await faults(0);
    assert.doesNotMatch(await call("memory_read", { scope: "bot", path: "notes/Deal.md" }), /deal closes|lawyer/);
    assert.doesNotMatch(await call("memory_read", { scope: "bot", path: "memory/log.md" }), /sold/);

    await turnOf(ada);
    assert.match(await notes(), /FROM THE SERVER/, "an admin, as with Executor");
    assert.match(await outside("claude_ai_Gmail"), /only the server's owner/);
    assert.doesNotMatch(await call("memory_search", { query: "pelican" }), /deal closes|sold the company/);

    await turnOf(null);
    assert.match(await notes(), /FROM THE SERVER/);
    assert.equal(await outside("claude_ai_Gmail"), null);
    assert.match(await call("memory_search", { query: "pelican" }), /sold the company/);
    assert.match(await call("memory_read", { scope: "bot", path: "notes/Deal.md" }), /deal closes/);
  } finally {
    upstream.closeAllConnections();
    upstream.close();
    await fixture.close();
  }
});
