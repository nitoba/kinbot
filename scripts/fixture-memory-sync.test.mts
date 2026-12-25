// Two computers with the same bot and its memory whole, syncing for real (#444): a line that waits for a yes on one is never taken from the
// other, where it is saved. Only a no to that line does it.
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createFixture } from "./fixture.mts";
import { OWNERS, servingAlpha, until } from "./fixture-own-memory-kit.mts";

const SAVED = ["The contract ends in March.", "Reports go out as PDF.", "The office closes at 6."];

test(
  "a line that waits on one computer stays on the one it came from, until somebody says no to it",
  { timeout: 300_000, skip: process.platform !== "linux" && "the bot's kit is Linux's" },
  async (t) => {
    process.env.FIXTURE_ACCOUNT = "setup";
    t.after(() => {
      delete process.env.FIXTURE_ACCOUNT;
      delete process.env.FIXTURE_CLAUDE_BINARY;
    });
    const open = async () => {
      const fixture = await createFixture({ scenario: "rooms" });
      t.after(() => fixture.close());
      return { fixture, ...(await servingAlpha(fixture)) };
    };
    const b = await open();
    const a = await open();
    const typed = await b.owner.post("/api/bots/alpha/memory/entries", { text: "Typed on the other" });
    assert.equal(typed.status, 201, JSON.stringify(typed.body));
    // With its gateway off: a running one may save its own ledger over the one written here.
    await a.fixture.stop();
    a.remembers(SAVED.map((text, n) => [`mem_${n}`, text, n ? null : OWNERS] as const));
    await a.fixture.restart();
    await until(async () => (await a.owner.get("/api/bots/alpha/memory/review")).status === 200, "the gateway again");
    await until(() => SAVED.every((line) => a.agents().includes(line)), "the memory in AGENTS.md");

    const { code } = (await a.owner.post("/api/cluster/join-code", {})).body;
    const joined = await b.owner.post("/api/cluster/join", { peerUrl: a.fixture.url, code });
    assert.equal(joined.status, 200, JSON.stringify(joined.body));
    await b.signIn();
    const rounds = async (times: number) => {
      for (let round = 0; round < times; round += 1) {
        for (const one of [a, b]) assert.equal((await one.owner.post("/api/cluster/sync", {})).status, 200);
        await new Promise((resolve) => setTimeout(resolve, 2_000)); // the watcher's tick, and what it writes
      }
    };
    const file = (one: typeof a) => path.join(one.alpha, "memory", "MEMORY.md");
    const memory = (one: typeof a) => (existsSync(file(one)) ? readFileSync(file(one), "utf8") : "");
    const texts = async (one: typeof a, status: string) =>
      ((await one.review()).entries as { id: string; text: string; status: string }[])
        .filter((entry) => entry.status === status)
        .map((entry) => entry.text)
        .toSorted();
    await rounds(3);

    assert.deepEqual(await texts(b, "pending"), SAVED.toSorted(), "there they wait");
    for (const line of SAVED) assert.ok(memory(a).includes(line), `${line}\n${memory(a)}`);
    const active = await texts(a, "active");
    for (const line of SAVED) assert.ok(active.includes(line), line);
    for (const line of SAVED) assert.ok(a.agents().includes(line), `its sessions still read it: ${line}`);

    // What each bot is told it remembers is its own computer's, whoever wrote its instructions last.
    const told = (text: string) => SAVED.filter((line) => text.includes(line));
    assert.deepEqual(told(b.agents()), [], "there it isn't told of what waits");
    assert.match(b.agents(), /Typed on the other/);
    assert.doesNotMatch(a.agents(), /Typed on the other/);

    // Nothing goes back and forth for ever.
    const marks = () =>
      [a, b].flatMap((one) => [file(one), path.join(one.alpha, "AGENTS.md")].map((name) => statSync(name).mtimeMs));
    const before = marks();
    await rounds(3);
    assert.deepEqual(marks(), before);

    // A yes to one and a no to another: only the one refused goes.
    const waiting = (await b.review()).entries as { id: string; text: string; status: string }[];
    const answer = async (text: string, how: string) => {
      const id = waiting.find((entry) => entry.text === text)!.id;
      assert.equal((await b.owner.post(`/api/bots/alpha/memory/entries/${id}/${how}`, {})).status, 200);
    };
    await answer(SAVED[1]!, "keep");
    await rounds(3);
    assert.deepEqual([told(a.agents()), told(b.agents())], [SAVED, [SAVED[1]]], "and each its own after a yes");
    for (const line of SAVED) assert.ok(memory(a).includes(line), `after a yes: ${line}\n${memory(a)}`);
    await answer(SAVED[2]!, "decline");
    await rounds(3);
    assert.ok(memory(a).includes(SAVED[0]!) && memory(a).includes(SAVED[1]!), memory(a));
    assert.ok(!memory(a).includes(SAVED[2]!), "the one with a no");
  },
);
