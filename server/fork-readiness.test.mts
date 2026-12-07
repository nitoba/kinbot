import assert from "node:assert/strict";
import { test } from "node:test";
import { checkReadiness } from "./fork-readiness.mts";

const bots = async () => [{ slug: "fran", projectId: "p1" }];
const threads = async () => [
  { id: "t1", projectId: "p1", status: "idle" },
  { id: "t2", projectId: "other", status: "idle" },
];
const t3Config = async () => ({ environment: { serverVersion: "0.1.14" } });

test("a gateway that reaches T3 and lists a Bot's threads is ready", async () => {
  const r = await checkReadiness({ version: "1.2.0", t3Config, threads, bots });
  assert.deepEqual(r, {
    ok: true,
    version: "1.2.0",
    t3: { connected: true, version: "0.1.14" },
    bots: { total: 1, checked: "fran", listed: 1 },
    problems: [],
  });
});

test("with no Bots yet, T3 answering and listing threads is enough", async () => {
  const r = await checkReadiness({ version: "1.2.0", t3Config, threads, bots: async () => [] });
  assert.ok(r.ok && r.bots.checked === null);
});

test("a T3 that doesn't answer is not ready, and the thread list isn't even tried", async () => {
  let asked = false;
  const r = await checkReadiness({
    version: "1.2.0",
    t3Config: async () => {
      throw new Error("T3 timed out");
    },
    threads: async () => {
      asked = true;
      return [];
    },
    bots,
  });
  assert.ok(!r.ok && !r.t3.connected && /can't reach T3 Code \(T3 timed out\)/.test(r.problems[0]));
  assert.ok(!asked);
});

test("T3 up but the Bot's threads can't be listed is not ready, and names the Bot", async () => {
  const r = await checkReadiness({
    version: "1.2.0",
    t3Config,
    threads: async () => {
      throw new Error("bad shape");
    },
    bots,
  });
  assert.ok(!r.ok && r.t3.connected && /fran can't list its threads \(bad shape\)/.test(r.problems[0]));
});

test("Bots that can't be read are not ready", async () => {
  const r = await checkReadiness({
    version: "1.2.0",
    t3Config,
    threads,
    bots: async () => {
      throw new Error("bots.json is broken");
    },
  });
  assert.ok(!r.ok && /can't read the Bots/.test(r.problems[0]));
});
