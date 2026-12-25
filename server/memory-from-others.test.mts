// What another computer is given of a bot's memory when this one doesn't keep all that came (#444).
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { MemoryEntry } from "../shared/memory-review.mts";
import { createMemoryFromOthers } from "./memory-from-others.mts";
import { testDir } from "./testdirs.mts";

const CAME = "# Atlas memory\n\n- One\n- Two\n\n## From there\n";
function setup() {
  const root = testDir("kinbot-from-others-");
  const bot = { slug: "atlas", botDir: path.join(root, "atlas") };
  mkdirSync(path.join(bot.botDir, "memory"), { recursive: true });
  const ledger = { entries: [] as MemoryEntry[], blocks: ["heading:# Atlas memory"] };
  const others = createMemoryFromOthers({
    dir: path.join(root, "keys", "memory-from-others"),
    botOf: async (slug) => (slug === "atlas" ? bot : null),
    ledgerOf: async () => ledger,
  });
  const says = (...entries: [string, MemoryEntry["status"]][]) =>
    (ledger.entries = entries.map(([text, status]) => ({ text, status }) as MemoryEntry));
  return { bot, ledger, others, says };
}

test("what waits here, or isn't taken at all, goes back as it came", async () => {
  const { others, says } = setup();
  const left = "# Atlas memory\n\n";
  assert.equal(await others.given("atlas", left), left, "nothing ever came");
  await others.took("atlas", CAME);
  assert.equal(await others.given("atlas", CAME), CAME);
  says(["One", "pending"]);
  assert.equal(await others.given("atlas", left), CAME, "one waits, and the rest is taken by nobody (memory is off)");
});

test("with lines of its own, the ones that wait are added to them", async () => {
  const { others, says } = setup();
  await others.took("atlas", CAME);
  says(["Mine", "active"], ["One", "active"], ["Two", "pending"]);
  assert.equal(
    await others.given("atlas", "# Atlas memory\n\n- Mine\n- One\n"),
    "# Atlas memory\n\n- Mine\n- One\n- Two\n\n## From there\n",
  );
});

test("one with a no, one taken out here after it was saved, and one removed in the Memory tab aren't sent", async () => {
  const { bot, ledger, others, says } = setup();
  await others.took("atlas", CAME);
  ledger.blocks.push("heading:## From there");
  const left = "# Atlas memory\n";
  for (const status of ["declined", "forgotten", "removed"] as const) {
    says(["One", status], ["Two", status]);
    assert.equal(await others.given("atlas", left), left, status);
  }
  says(["One", "declined"]);
  assert.doesNotMatch(await others.given("atlas", left), /One|From there/);
  assert.match(await others.given("atlas", left), /- Two/);
  writeFileSync(path.join(bot.botDir, "memory", "tombstones.json"), JSON.stringify(["- Two"]));
  assert.equal(await others.given("atlas", left), left);
  says();
  await others.forget("atlas");
  assert.equal(await others.given("atlas", left), left);
});
