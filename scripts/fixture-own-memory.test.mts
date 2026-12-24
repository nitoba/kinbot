// A bot's memory in two parts through the real gateway (server/own-memory.mts): nothing changes while the bot is only the owner's; the
// first person to reach it splits it; from then on no answer of the gateway's to anybody else has a word of the owner's part.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ANA, browser } from "../server/account-testkit.mts";
import { tokenForBot } from "../server/bot-token.mts";
import { OWN_MEMORY_METHOD } from "../server/isolation-guard.mts";
import { createFixture } from "./fixture.mts";

const cli = fileURLToPath(new URL("../server/cli.mts", import.meta.url));
const until = async (check: () => Promise<boolean> | boolean, label: string) => {
  for (let waited = 0; waited < 45_000; waited += 100) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`timed out waiting for ${label}`);
};
const OWNERS = "thread-alpha";
const entry = (id: string, text: string, threadId: string | null) => ({
  id,
  text,
  label: null,
  group: null,
  status: "active",
  author: "bot",
  source: { kind: "chat", label: "x", threadId },
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
  runId: null,
});
type Entry = { id: string; text: string; side?: string; status: string };

test(
  "a bot's memory is split when somebody else reaches it, and nobody else is given the owner's part",
  { timeout: 240_000, skip: process.platform !== "linux" && "bots serve people only on Linux" },
  async (t) => {
    process.env.FIXTURE_ACCOUNT = "setup";
    const fixture = await createFixture({ scenario: "rooms" }).finally(() => delete process.env.FIXTURE_ACCOUNT);
    t.after(async () => {
      delete process.env.FIXTURE_CLAUDE_BINARY;
      await fixture.close();
    });
    const home = path.join(fixture.root, "home");
    const bots = path.join(fixture.root, "bots");
    const bin = path.join(home, ".kinbot", "bin");
    const alpha = path.join(bots, "alpha");
    const link = spawnSync(process.execPath, [cli, "setup-link"], {
      env: {
        PATH: process.env.PATH!,
        HOME: home,
        USERPROFILE: home, // os.homedir() on Windows
        BOTS_ROOT: bots,
        PORT: new URL(fixture.url).port,
        TMPDIR: process.env.TMPDIR ?? "/var/tmp",
      },
      encoding: "utf8",
    });
    assert.equal(link.status, 0, link.stderr);
    const owner = browser(fixture.url);
    const token = new URL(link.stdout.trim().split("\n")[0]!).hash.split("=")[1];
    assert.equal((await owner.post("/api/account", { ...ANA, token })).status, 201);
    const org = (await owner.get("/api/organizations")).body.organizations[0].id as string;
    const made = await owner.post("/api/rooms", { name: "obra", members: ["alpha", "beta"] });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const room = made.body.room.id as string;

    mkdirSync(bin, { recursive: true });
    const wrapper = path.join(bin, "kinbot-claude");
    writeFileSync(wrapper, "#!/bin/sh\nBWRAP='/usr/bin/bwrap'\nSETUP='0123456789abcdef'\n");
    writeFileSync(
      path.join(bin, "isolation-state.json"),
      JSON.stringify({
        enabled: true,
        previous: { claudeAgent: null, fixture: null },
        // The fixture's bots run on an account of its own, which here is one of Claude's that Kinbot starts.
        wrappers: { claudeAgent: { wrapper, claude: "/opt/claude" }, fixture: { wrapper, claude: "/opt/claude" } },
      }),
    );
    const keys = path.dirname(
      path.join(
        home,
        readdirSync(home, { recursive: true, encoding: "utf8" }).find((one) => one.endsWith("t3-tools.json"))!,
      ),
    );
    const settings = path.join(keys, "bot-settings.json");
    const saved = JSON.parse(readFileSync(settings, "utf8"));
    writeFileSync(
      settings,
      JSON.stringify({ ...saved, alpha: { model: { instanceId: "claudeAgent", model: "opus" } } }),
    );
    process.env.FIXTURE_CLAUDE_BINARY = wrapper;

    const commands = async () =>
      (
        (await (await fetch(`http://127.0.0.1:${fixture.t3Port}/fixture/commands`)).json()) as {
          commands: { type: string; threadId?: string; freshContext?: boolean; text?: string }[];
        }
      ).commands;
    /** The message T3 was given for Alpha, for one more of the owner's in the room. */
    const talk = async (text: string) => {
      const before = (await commands()).length;
      const sent = await owner.post(`/api/rooms/${room}/messages`, { text: `@Alpha ${text}` });
      assert.equal(sent.status, 202, JSON.stringify(sent.body));
      const now = async () => (await owner.get(`/api/rooms/${room}`)).body.room;
      await until(async () => (await now()).turns.at(-1)?.status === "done", "the turn");
      const thread = (await now()).members[0].threadId as string;
      const given = (await commands()).slice(before).filter((one) => one.type === "message.dispatch");
      return { thread, given: given.find((one) => one.threadId === thread)! };
    };
    const { thread } = await talk("the first thing said here");
    // A room only the owner is in, before and after others come.
    const madeOwn = await owner.post("/api/rooms", { name: "so eu", members: ["alpha", "beta"] });
    const own = madeOwn.body.room.id as string;
    assert.equal((await owner.post(`/api/rooms/${own}/messages`, { text: "@Alpha hello" })).status, 202);
    const ownRoom = async () => (await owner.get(`/api/rooms/${own}`)).body.room;
    await until(async () => (await ownRoom()).turns.at(-1)?.status === "done", "the owner's room");
    const ownThread = (await ownRoom()).members[0].threadId as string;

    const lines = [
      ["mem_owner", "The PELICAN contract ends in March.", OWNERS],
      ["mem_room", "Reports go out as PDF.", thread],
      ["mem_old", "A PELICAN fact from who knows where.", null],
    ] as const;
    mkdirSync(path.join(keys, "memory-ledger"), { recursive: true });
    writeFileSync(
      path.join(keys, "memory-ledger", "alpha.json"),
      JSON.stringify({
        version: 1,
        revision: 1,
        entries: lines.map(([id, text, from]) => entry(id, text, from)),
        blocks: ["heading:# Alpha memory"],
        notes: [],
        threads: {},
      }),
    );
    mkdirSync(path.join(alpha, "memory", "notes"), { recursive: true });
    writeFileSync(path.join(alpha, "memory", "log.md"), "# Work log\n\n- sold the PELICAN\n");
    writeFileSync(path.join(alpha, "memory", "notes", "deal.md"), "# Deal\n\n- PELICAN price: 5\n");
    writeFileSync(
      path.join(alpha, "memory", "MEMORY.md"),
      `# Alpha memory\n\n${lines.map(([, text]) => `- ${text}`).join("\n")}\n`,
    );
    const agents = () => readFileSync(path.join(alpha, "AGENTS.md"), "utf8");
    await until(() => agents().includes("PELICAN contract"), "the memory in AGENTS.md");
    const review = async (page = owner) => (await page.get("/api/bots/alpha/memory/review")).body;

    // Only the owner's.
    const alone = await review();
    assert.equal(alone.split, undefined);
    assert.ok(alone.entries.every((one: object) => !("side" in one) && !("common" in one)));
    assert.ok(!existsSync(path.join(keys, "bot-memory")) && !existsSync(path.join(bin, "kinbot-memory-apart")));
    assert.doesNotMatch(readFileSync(path.join(alpha, ".mcp.json"), "utf8"), /conversation/i);

    const join = async (name: string, asked: object) => {
      const terms = { ...asked, validityMs: 3_600_000, uses: 1 };
      const invite = await owner.post(`/api/organizations/${org}/invites`, terms);
      assert.equal(invite.status, 201, JSON.stringify(invite.body));
      const password = `${name} has a password`;
      const page = browser(fixture.url);
      const joined = await page.post("/api/invites/accept", {
        secret: (invite.body.link as string).split("#invite=")[1]!,
        name,
        email: `${name.toLowerCase()}@example.com`,
        password,
        password2: password,
      });
      assert.equal(joined.status, 201, JSON.stringify(joined.body));
      return page;
    };
    const carla = await join("Carla", { role: "visitor", rooms: [room] });

    // The first message after she came in: the memory is in two parts before it goes, and the room's context starts over.
    const { given } = await talk("and the second");
    assert.equal(given.freshContext, true, "what the conversation had loaded doesn't go on");
    assert.match(given.text!, /the first thing said here/, "it is told what was said");
    assert.doesNotMatch(agents(), /PELICAN/);
    assert.match(agents(), /Reports go out as PDF/);
    const inFolder = readdirSync(path.join(alpha, "memory"), { recursive: true, encoding: "utf8" })
      .filter((name) => name.endsWith(".md"))
      .map((name) => readFileSync(path.join(alpha, "memory", name), "utf8"));
    assert.doesNotMatch(inFolder.join("\n"), /PELICAN/);
    assert.equal((await talk("a third")).given.freshContext, undefined, "once");

    const both = await review();
    assert.deepEqual(
      Object.fromEntries((both.entries as Entry[]).map((one) => [one.id, one.side])),
      { mem_owner: "mine", mem_room: "common", mem_old: "mine" },
      JSON.stringify(both),
    );
    const { split } = both;
    assert.deepEqual(
      [split.phase, split.card, split.counts, split.alone],
      ["separate", true, { mine: 2, common: 1 }, false],
    );
    assert.deepEqual(split.who, ["Carla"]);
    assert.deepEqual(
      split.readers.map((one: { name: string; rooms: string[] }) => [one.name, one.rooms]),
      [["Carla", ["obra"]]],
    );

    // Whose conversation decides, by the key its session shows.
    const relay = JSON.parse(readFileSync(path.join(keys, "t3-tools.json"), "utf8"));
    const whose = async (threadId: string, key: string) =>
      (await (
        await fetch(`${relay.url}/whose`, {
          method: "POST",
          headers: { authorization: `Bearer ${relay.secret}` },
          body: JSON.stringify({ cwd: alpha, threadId, key }),
        })
      ).json()) as { owner?: boolean };
    const [mine, theirs] = ["a".repeat(64), "b".repeat(64)];
    assert.equal((await whose(OWNERS, mine)).owner, true);
    assert.equal((await whose(thread, theirs)).owner, false);
    const rpc = async (method: string, params: object, key = "") =>
      (
        (await (
          await fetch(`${fixture.url}/mcp/bot`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${tokenForBot("fixture-only", "alpha")}`,
              "content-type": "application/json",
              ...(key ? { "x-kinbot-conversation": key } : {}),
            },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
          })
        ).json()) as { result: any }
      ).result;
    const start = async (conversation: string, threadId: string) =>
      (await rpc(OWN_MEMORY_METHOD, { conversation, threadId })).text;
    assert.match(await start(mine, OWNERS), /PELICAN contract/);
    for (const [key, id] of [
      [theirs, thread],
      [theirs, OWNERS],
      ["", OWNERS],
      ["c".repeat(64), OWNERS],
    ])
      assert.equal(await start(key!, id!), null);
    // There only what is common is heard: no text, nothing to wait for and no word of another part.
    assert.equal((await whose(ownThread, "d".repeat(64))).owner, true);
    assert.equal(await start("d".repeat(64), ownThread), "");
    const call = async (name: string, args: object, key = "") =>
      JSON.stringify(await rpc("tools/call", { name, arguments: args }, key));
    assert.match(
      await call("memory_search", { query: "pelican" }, mine),
      /PELICAN contract[\s\S]*sold the PELICAN|sold the PELICAN[\s\S]*PELICAN contract/,
    );
    assert.match(await call("memory_read", { scope: "bot", path: "own/notes/deal.md" }, mine), /price: 5/);
    const junk = await call("memory_read", { scope: "bot", path: "zzz/notes/deal.md" });
    for (const key of ["", theirs]) {
      assert.doesNotMatch(await call("memory_search", { query: "pelican" }, key), /PELICAN|owner/);
      assert.equal(
        await call("memory_read", { scope: "bot", path: "own/notes/deal.md" }, key),
        junk,
        "like any path there isn't",
      );
    }
    assert.match(await call("memory_remember", { text: "The trip is a surprise." }, mine), /Saved|waits/);
    const kept = ((await review()).entries as Entry[]).find((one) => one.text === "The trip is a surprise.")!;
    assert.equal(kept.side, "mine");
    assert.doesNotMatch(agents(), /surprise/);

    // Somebody who manages every bot is let near what is common, and is told of nothing else.
    const maria = await join("Maria", { role: "admin" });
    // What the bot wrote straight in its folder a moment ago: her role opens no note, and the owner's next look moves it.
    mkdirSync(path.join(alpha, "memory", "notes"), { recursive: true });
    writeFileSync(path.join(alpha, "memory", "notes", "deal.md"), "# Deal\n\n- PELICAN price: 7\n");
    for (const at of ["memory/notes/deal.md", "memory/notes", "memory/review", "memory/search?q=pelican", "export"])
      assert.ok((await maria.get(`/api/bots/alpha/${at}`)).status >= 400, at);
    await review();
    assert.ok(!existsSync(path.join(alpha, "memory", "notes", "deal.md")));
    assert.match(await call("memory_read", { scope: "bot", path: "own/notes/deal.md" }, mine), /price: 7/);
    const secret = /PELICAN|surprise|"side"|"split"|own-memory|bot-memory/;
    for (const page of [maria, carla])
      for (const at of [
        "/api/bots/alpha/memory/review",
        "/api/bots/alpha/memory/search?q=pelican",
        "/api/bots/alpha/memory/page?scope=bot&path=memory/log.md",
        "/api/bots/alpha/memory/page?scope=bot&path=own/log.md",
        "/api/bots/alpha/memory/notes",
        "/api/bots/alpha/memory/notes/deal.md",
        `/api/bots/alpha/memory/turn?thread=${OWNERS}`,
        "/api/bots/alpha/export",
        `/api/own-memory/alpha/start?thread=${OWNERS}`,
        `/api/rooms/${room}`,
        "/api/bots",
      ])
        assert.doesNotMatch(JSON.stringify((await page.get(at)).body ?? ""), secret, at);
    const nowhere = await maria.post("/api/own-memoryx/alpha/sides", { ids: ["mem_owner"], to: "common" });
    const refused = await maria.post("/api/own-memory/alpha/sides", { ids: ["mem_owner"], to: "common" });
    assert.deepEqual([refused.status, refused.body], [nowhere.status, nowhere.body]);
    const guessed = await maria.post("/api/bots/alpha/memory/entries/mem_owner/forget", {});
    const unknown = await maria.post("/api/bots/alpha/memory/entries/mem_nothing/forget", {});
    assert.deepEqual([guessed.status, guessed.body], [unknown.status, unknown.body]);

    // What every bot reads isn't given anything of the owner's conversation without their yes, and beta has none of it.
    assert.match(
      await call("memory_remember", { text: "The PELICAN is for all.", everyBot: true }, mine),
      /waits for the user's yes/,
    );
    const shared = path.join(bots, ".botapp", "shared-memory.md");
    assert.doesNotMatch(existsSync(shared) ? readFileSync(shared, "utf8") : "", secret);
    assert.doesNotMatch(readFileSync(path.join(bots, "beta", "AGENTS.md"), "utf8"), secret);
    const waiting = ((await review()).entries as Entry[]).find((one) => one.text === "The PELICAN is for all.")!;
    assert.deepEqual([waiting.status, waiting.side], ["pending", "mine"]);
    assert.doesNotMatch(JSON.stringify((await maria.get("/api/bots/alpha/memory/review")).body), secret);
    assert.equal((await owner.post(`/api/bots/alpha/memory/entries/${waiting.id}/decline`, {})).status, 200);
    assert.doesNotMatch(JSON.stringify((await owner.get(`/api/organizations/${org}/log`)).body), /PELICAN|surprise/);
    assert.doesNotMatch(fixture.logs, /PELICAN|surprise/);

    // In the room, only the owner's page is told what the bot knows with them alone, and the room is as it was.
    const asked = await talk("[unsure] when does the PELICAN contract end, in March?");
    const hint = (await owner.get(`/api/own-memory-hints/${room}`)).body.hint;
    assert.deepEqual([hint.slug, hint.entry.id], ["alpha", "mem_owner"], JSON.stringify(hint));
    for (const page of [maria, carla]) {
      const none = await page.get(`/api/own-memory-hintsx/${room}`);
      const refusal = await page.get(`/api/own-memory-hints/${room}`);
      assert.deepEqual([refusal.status, refusal.body], [none.status, none.body]);
    }
    for (const at of [`/api/rooms/${room}`, "/api/rooms", "/api/needs-dismissed"])
      assert.doesNotMatch(JSON.stringify((await owner.get(at)).body ?? ""), /ends in March/, at);
    assert.equal(asked.given.freshContext, undefined);
    assert.equal((await owner.post(`/api/own-memory-hints/${room}`, { slug: "alpha", id: "mem_owner" })).status, 200);
    assert.notEqual((await owner.get(`/api/own-memory-hints/${room}`)).body.hint?.entry.id, "mem_owner", "not now");

    // The owner makes a line common, and takes that back.
    const move = (ids: string[], to: string) => owner.post("/api/own-memory/alpha/sides", { ids, to });
    assert.deepEqual((await move(["mem_owner"], "common")).body, { moved: ["mem_owner"], already: [] });
    await until(() => agents().includes("PELICAN contract"), "the line in AGENTS.md");
    assert.deepEqual((await move(["mem_owner"], "common")).body, { moved: [], already: ["mem_owner"] });
    assert.equal((await move(["mem_owner"], "mine")).status, 200);
    await until(() => !agents().includes("PELICAN"), "the line out of AGENTS.md");
    const added = await owner.post("/api/bots/alpha/memory/entries", { text: "My flight is on the 28th" });
    assert.equal(added.status, 201);
    assert.equal(((await review()).entries as Entry[]).find((one) => one.id === added.body.entry.id)!.side, "mine");

    // After a restart it is as it was.
    await fixture.restart();
    await until(async () => (await owner.get("/api/organizations")).status === 200, "the gateway again");
    assert.match(await start(mine, OWNERS), /PELICAN contract/);
    assert.doesNotMatch(agents(), /PELICAN|surprise|flight/);

    // Nobody puts it together while somebody else talks to the bot; once they are gone, the owner may.
    const put = () => owner.post("/api/own-memory/alpha/split", { do: "join" });
    assert.equal((await put()).status, 409);
    const { people } = (await owner.get(`/api/organizations/${org}/people`)).body;
    for (const person of people.filter((one: { serverOwner: boolean }) => !one.serverOwner))
      assert.ok((await owner.delete(`/api/organizations/${org}/people/${person.id}`)).status < 300);
    await until(async () => (await review()).split?.alone === true, "nobody left");
    const joined = await put();
    assert.deepEqual([joined.status, joined.body], [200, { split: null }]);
    assert.equal((await review()).split, undefined);
    assert.match(readFileSync(path.join(alpha, "memory", "log.md"), "utf8"), /sold the PELICAN/);
    await until(() => /PELICAN contract[\s\S]*flight/.test(agents()), "all of it in AGENTS.md");
    assert.equal(await start(mine, OWNERS), null);
  },
);
