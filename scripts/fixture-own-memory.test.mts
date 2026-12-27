// A bot's memory in two parts through the real gateway (server/own-memory.mts): nothing changes while the bot is only the owner's; the
// first person to reach it splits it; from then on no answer of the gateway's to anybody else has a word of the owner's part.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { tokenForBot } from "../server/bot-token.mts";
import { OWN_MEMORY_METHOD } from "../server/isolation-guard.mts";
import { createFixture } from "./fixture.mts";
import { OWNERS, servingAlpha, until } from "./fixture-own-memory-kit.mts";

type Entry = { id: string; text: string; side?: string; status: string };

test(
  "a bot's memory is split when somebody else reaches it, and nobody else is given the owner's part",
  { timeout: 360_000, skip: process.platform !== "linux" && "bots serve people only on Linux" },
  async (t) => {
    process.env.FIXTURE_ACCOUNT = "setup";
    const fixture = await createFixture({ scenario: "rooms" }).finally(() => delete process.env.FIXTURE_ACCOUNT);
    t.after(async () => {
      delete process.env.FIXTURE_CLAUDE_BINARY;
      await fixture.close();
    });
    const { owner, org, room, talk, remembers, join, agents, review, keys, alpha, bin, bots } =
      await servingAlpha(fixture);
    // The room starts over: whoever comes in later can't read what was said before, and what was saved then is no word of theirs.
    await talk("[saves] The PELICAN plan was dropped.");
    assert.ok((await owner.post(`/api/rooms/${room}/reset`, {})).status < 300);
    const { thread } = await talk("[saves] Reports go out as PDF.");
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
      ["mem_guess", "The PELICAN lawyer is Dr. Reis.", thread], // written in the file, and only guessed to be the room's
      ["mem_before", "The PELICAN plan was dropped.", thread],
    ] as const;
    // Long ago in that room: T3's short answer about it doesn't reach back to where the line was saved.
    for (let n = 0; n < 90; n += 1)
      await fetch(`http://127.0.0.1:${fixture.t3Port}/fixture/saves`, {
        method: "POST",
        body: JSON.stringify({ threadId: thread, text: `Something else, ${n}` }),
      });
    remembers(lines);
    await until(() => agents().includes("PELICAN contract"), "the memory in AGENTS.md");

    // Only the owner's.
    const alone = await review();
    assert.equal(alone.split, undefined);
    assert.ok(alone.entries.every((one: object) => !("side" in one) && !("common" in one)));
    assert.ok(!existsSync(path.join(keys, "bot-memory")) && !existsSync(path.join(bin, "kinbot-memory-apart")));
    assert.doesNotMatch(readFileSync(path.join(alpha, ".mcp.json"), "utf8"), /conversation/i);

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
    // T3 doesn't tell about the room when she comes in: the split waits, quickly said, and loses nothing.
    const faults = (times: number) =>
      fetch(`http://127.0.0.1:${fixture.t3Port}/fixture/faults`, {
        method: "POST",
        body: JSON.stringify({ tag: "orchestration.getThreadProjection", threadId: thread, times }),
      });
    await faults(1_000);
    const carla = await join("Carla", { role: "visitor", rooms: [room] });
    await until(async () => (await review()).split?.phase === "failed", "the split that waits", 75_000);
    assert.doesNotMatch(agents(), /PELICAN/);
    assert.equal((await whose(OWNERS, mine)).owner, true);
    assert.equal((await whose(thread, theirs)).owner, false);
    const since = Date.now();
    assert.match(
      await start(mine, OWNERS),
      /PELICAN contract[\s\S]*Reports go out as PDF/,
      "the owner's own chat hears it all",
    );
    assert.equal(await start(theirs, thread), null);
    assert.ok(Date.now() - since < 3_000, "and nobody waits for T3 again");
    // A computer linked now is given instructions all the same, with nothing the bot remembers.
    assert.equal((await owner.get("/api/cluster/status")).status, 200);
    const { clusterToken } = JSON.parse(readFileSync(path.join(bots, ".botapp", "machines", "cluster.json"), "utf8"));
    const offered = await fetch(`${fixture.url}/api/cluster/file?path=alpha%2FAGENTS.md`, {
      headers: { authorization: `Bearer ${clusterToken}` },
    });
    assert.equal(offered.status, 200);
    const instructions = await offered.text();
    assert.match(instructions, /bot:managed:start/);
    assert.doesNotMatch(instructions, /PELICAN|Reports go out|^<memory>/m);
    await faults(0);
    const again = await owner.post("/api/own-memory/alpha/split", { do: "again" });
    assert.equal(again.body.split?.phase, "separate", JSON.stringify(again.body));

    // The first message after she came in: the memory is in two parts before it goes, and the room's context starts over.
    const { given } = await talk("and the second");
    assert.equal(given.freshContext, true, "what the conversation had loaded doesn't go on");
    assert.match(given.text!, /Reports go out as PDF/, "it is told what was said");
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
      { mem_owner: "mine", mem_room: "common", mem_old: "mine", mem_guess: "mine", mem_before: "mine" },
      JSON.stringify(both),
    );
    const { split } = both;
    assert.deepEqual(
      [split.phase, split.card, split.counts, split.alone],
      ["separate", true, { mine: 4, common: 1 }, false],
    );
    assert.deepEqual(split.who, ["Carla"]);
    assert.deepEqual(
      split.readers.map((one: { name: string; rooms: string[] }) => [one.name, one.rooms]),
      [["Carla", ["obra"]]],
    );

    // Whose conversation decides, by the key its session shows.
    assert.equal((await whose(OWNERS, mine)).owner, true);
    assert.equal((await whose(thread, theirs)).owner, false);
    assert.match(await start(mine, OWNERS), /PELICAN contract/);
    for (const [key, id] of [
      [theirs, thread],
      [theirs, OWNERS],
      ["", OWNERS],
      ["c".repeat(64), OWNERS],
    ])
      assert.equal(await start(key!, id!), null);
    // There only what is common is heard: no text, nothing to wait for and no word of another part.
    assert.deepEqual(await whose(ownThread, "d".repeat(64)), { owner: true, common: true });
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
    assert.equal((await talk("and now")).given.freshContext, true, "and out of what the room had loaded");

    // Whoever wrote the file, what it says of the memory is what is common before a message goes, and soon anyway.
    const plain = agents();
    for (const other of [
      plain.replace("- Reports go out", "- The PELICAN is back\n- Reports go out"),
      `${plain}\n<memory>\n- The PELICAN is back\n</memory>\n`,
      `${plain}\n<memory>\n- The PELICAN is back, and cut\n`,
    ]) {
      assert.notEqual(other, plain);
      writeFileSync(path.join(alpha, "AGENTS.md"), other);
      const { given: next } = await talk("anything else?");
      assert.match(next.instructions!, /Reports go out as PDF/);
      assert.doesNotMatch(next.instructions!, /PELICAN/, "already right when the message goes, not only soon after");
    }
    // With no message, by the watcher: at once where the system tells of the change, within the minute anyway.
    writeFileSync(
      path.join(alpha, "AGENTS.md"),
      plain.replace("- Reports go out", "- The PELICAN is back\n- Reports go out"),
    );
    await until(() => !agents().includes("PELICAN"), "the file put right", 75_000);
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
