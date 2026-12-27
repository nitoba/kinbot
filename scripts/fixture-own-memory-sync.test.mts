// Two computers with the same bot, syncing for real (server/node-sync.mts), and somebody comes in on one of them: its memory is put in two
// parts there, and from then on nothing of it goes between them. None is lost on either, none is shown, and neither writes over the other.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createFixture } from "./fixture.mts";
import { OWNERS, servingAlpha, until } from "./fixture-own-memory-kit.mts";

test(
  "a bot on two computers: split on one, it is whole on the other, and nothing of its memory goes between them",
  { timeout: 300_000, skip: process.platform !== "linux" && "bots serve people only on Linux" },
  async (t) => {
    let watching: NodeJS.Timeout | undefined;
    t.after(() => clearInterval(watching)); // first of all: the fixtures' folders go after it
    process.env.FIXTURE_ACCOUNT = "setup";
    const open = async () => {
      const fixture = await createFixture({ scenario: "rooms" });
      t.after(() => fixture.close());
      return { fixture, ...(await servingAlpha(fixture)) };
    };
    t.after(() => {
      delete process.env.FIXTURE_ACCOUNT;
      delete process.env.FIXTURE_CLAUDE_BINARY;
    });
    const b = await open();
    const a = await open(); // last: T3 runs its Claude by Kinbot's wrapper on this one, so people can talk to the bot
    const { thread } = await a.talk("[saves] Reports go out as PDF.");
    const lines = [
      ["mem_owner", "The PELICAN contract ends in March.", OWNERS],
      ["mem_room", "Reports go out as PDF.", thread],
      ["mem_old", "A PELICAN fact from who knows where.", null],
    ] as const;
    for (const one of [a, b]) one.remembers(lines);
    for (const one of [a, b]) await until(() => one.agents().includes("PELICAN contract"), "the memory in AGENTS.md");

    const { code } = (await a.owner.post("/api/cluster/join-code", {})).body;
    const joined = await b.owner.post("/api/cluster/join", { peerUrl: a.fixture.url, code });
    assert.equal(joined.status, 200, JSON.stringify(joined.body));
    await b.signIn();
    const sync = async () => {
      for (const one of [a, b]) {
        const { status, body } = await one.owner.post("/api/cluster/sync", {});
        assert.equal(status, 200, JSON.stringify(body));
        assert.deepEqual(
          body.results.map((result: { error?: string }) => result.error),
          [undefined],
        );
      }
    };
    await sync();
    const memory = (one: typeof a) => readFileSync(path.join(one.alpha, "memory", "MEMORY.md"), "utf8");
    assert.match(memory(b), /PELICAN contract[\s\S]*PELICAN fact/);

    // Somebody comes in on the first; meanwhile the owner writes one more on the second.
    const shown: string[] = [];
    watching = setInterval(() => {
      if (split && /PELICAN/.test(a.agents())) shown.push(a.agents());
    }, 50);
    let split = false;
    await a.join("Carla", { role: "visitor", rooms: [a.room] });
    await a.talk("hello");
    split = true;
    const typed = await b.owner.post("/api/bots/alpha/memory/entries", { text: "The PELICAN is typed here" });
    assert.equal(typed.status, 201, JSON.stringify(typed.body));
    mkdirSync(path.join(b.alpha, "library"), { recursive: true });
    writeFileSync(path.join(b.alpha, "library", "report.md"), "still goes over\n");
    for (let times = 0; times < 3; times++) {
      await sync();
      await new Promise((resolve) => setTimeout(resolve, 3_000));
    }
    assert.doesNotMatch(memory(a), /PELICAN/);
    assert.match(memory(a), /Reports go out as PDF/);
    const whole = /PELICAN contract[\s\S]*Reports go out as PDF[\s\S]*PELICAN fact[\s\S]*PELICAN is typed here/;
    assert.match(memory(b), whole);
    assert.match(b.agents(), whole);
    assert.equal(readFileSync(path.join(a.alpha, "library", "report.md"), "utf8"), "still goes over\n");
    const kept = JSON.parse(readFileSync(path.join(a.keys, "bot-memory-ledger", "alpha.json"), "utf8"));
    assert.deepEqual(kept.entries.map((one: { id: string }) => one.id).toSorted(), ["mem_old", "mem_owner"]);

    // Neither writes the other's again, however long they go on.
    const marks = () =>
      [a, b].flatMap(({ alpha }) =>
        ["AGENTS.md", "memory/MEMORY.md", "memory/log.md"].map((name) => statSync(path.join(alpha, name)).mtimeMs),
      );
    const before = marks();
    for (let times = 0; times < 4; times++) {
      await sync();
      await new Promise((resolve) => setTimeout(resolve, 3_000));
    }
    assert.deepEqual(marks(), before);
    assert.deepEqual(shown, []);

    // One linked now has none of the bot's instructions, and may have them as everybody's conversations read them.
    const cluster = JSON.parse(readFileSync(path.join(a.bots, ".botapp", "machines", "cluster.json"), "utf8"));
    const asked = async (at: string) =>
      fetch(`${a.fixture.url}/api/cluster/${at}`, { headers: { authorization: `Bearer ${cluster.clusterToken}` } });
    const listed = await (await asked("manifest")).json();
    assert.deepEqual(
      listed.offers.map((one: { path: string }) => one.path),
      ["alpha/AGENTS.md"],
    );
    assert.doesNotMatch(JSON.stringify(listed.files), /alpha\/(AGENTS|memory)/);
    const given = await (await asked("file?path=alpha%2FAGENTS.md")).text();
    assert.match(given, /Reports go out as PDF/);
    assert.doesNotMatch(given, /PELICAN/);
    assert.equal((await asked("file?path=alpha%2Fmemory%2FMEMORY.md")).status, 404);
    const instructions = async (one: typeof a) => (await one.owner.get("/api/instructions?slug=alpha")).body.elsewhere;
    assert.equal((await instructions(b))?.length, 1);
    assert.equal(await instructions(a), undefined);

    // Each owner is told what they need: the second, where it is kept separately; the first has the two parts.
    const there = await b.review();
    assert.equal(there.elsewhere?.length, 1, JSON.stringify(there.elsewhere));
    assert.equal(there.split, undefined);
    assert.equal((await a.review()).elsewhere, undefined);
    assert.equal((await a.review()).onlyHere, undefined, "its two parts say it");
    assert.equal(there.onlyHere, undefined);

    // Put together again, it still doesn't sync, and only the page of the one that had it in two can say so.
    const { people } = (await a.owner.get(`/api/organizations/${a.org}/people`)).body;
    for (const one of people.filter((each: { name: string }) => each.name === "Carla"))
      assert.equal((await a.owner.delete(`/api/organizations/${a.org}/people/${one.id}`)).status, 200);
    const together = await a.owner.post("/api/own-memory/alpha/split", { do: "join" });
    assert.equal(together.status, 200, JSON.stringify(together.body));
    const again = await a.review();
    assert.deepEqual([again.split, again.onlyHere], [undefined, true]);
    assert.equal((await b.review()).onlyHere, undefined);
  },
);
