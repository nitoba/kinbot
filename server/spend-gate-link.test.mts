// (organizations stage 3) The link to the spend gate: found when its file is part of this version, "nothing is limited" when it isn't,
// and a gate that breaks refuses the turn (fails closed). Plus the join that names a private chat's runs by person, never by word.
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { runAttributions } from "./room-author.mts";
import { loadSpendGate } from "./spend-gate-link.mts";
import { testDir } from "./testdirs.mts";

const attribution = { orgId: "org_aaaaaaaaaaaa", roomId: null, personId: "ana", privateChat: true } as const;

test("without a spend gate nothing is limited", async () => {
  const allows = await loadSpendGate(() => {}, pathToFileURL(path.join(testDir("gate-"), "none.mts")).href);
  assert.deepEqual(allows(attribution), { ok: true });
});

test("with one, its answer is the turn's", async () => {
  const file = path.join(testDir("gate-"), "spend-gate.mts");
  await fs.writeFile(
    file,
    `export const spendGate = { allows: (a) => a.personId === "ana" ? { ok: false, reason: "person-limit", resetsAt: "2027-01-01T00:00:00.000Z" } : { ok: true } };\n`,
  );
  const allows = await loadSpendGate(() => {}, pathToFileURL(file).href);
  assert.deepEqual(allows(attribution), { ok: false, reason: "person-limit", resetsAt: "2027-01-01T00:00:00.000Z" });
  assert.deepEqual(allows({ ...attribution, personId: "bia" }), { ok: true });
});

test("security: a gate that throws refuses (it reaches the caller); a module that has none lets the turn through", async () => {
  const dir = testDir("gate-");
  const lines: string[] = [];
  await fs.writeFile(
    path.join(dir, "broken.mts"),
    `export const spendGate = { allows: () => { throw new Error("db"); } };\n`,
  );
  const broken = await loadSpendGate((line) => lines.push(line), pathToFileURL(path.join(dir, "broken.mts")).href);
  assert.throws(() => broken(attribution), /db/);
  assert.throws(() => broken(attribution), /db/);
  assert.equal(lines.length, 1, "said once");
  await fs.writeFile(path.join(dir, "other.mts"), `export const spendGate = 3;\n`);
  assert.deepEqual((await loadSpendGate(() => {}, pathToFileURL(path.join(dir, "other.mts")).href))(attribution), {
    ok: true,
  });
});

test("a private chat's runs are attributed to their person, a room's are not", () => {
  const map = runAttributions([
    {
      turns: [
        { attribution, runs: [{ runId: "r1", replyRunId: "w1" }, { runId: null }] },
        { runs: [{ runId: "r2" }] }, // a room's turn: no attribution
        { attribution: { ...attribution, privateChat: false } as never, runs: [{ runId: "r3" }] },
      ],
    },
  ]);
  assert.deepEqual([...map.keys()].toSorted(), ["r1", "w1"]);
  assert.deepEqual(map.get("r1"), attribution);
});
