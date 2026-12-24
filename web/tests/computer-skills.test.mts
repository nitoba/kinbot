// (section 51) "From your computer", on the page: what the filter and the search show, and what a yes would copy: never one that was
// left out, one the bot already has, or one whose name is taken and nobody has decided about.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { ReviewedSkill } from "../../shared/skills-computer.mts";
import { buildOnce, entryChunk } from "./support.mts";

const entry = fileURLToPath(new URL("../src/lib/kinbot/computerSkills.ts", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  ssr: { noExternal: true },
  build: { ssr: entry, write: false },
});
const { bringPrograms, matching, runsAnything, toCopy } = await import(
  `data:text/javascript;base64,${Buffer.from(entryChunk(bundle).code).toString("base64")}`
);

const skill = (name: string, apps: ("claude" | "codex")[], description = "") => ({
  id: name,
  name,
  description,
  apps,
  files: 1,
  runs: false,
  big: false,
  problem: null,
});
const quiet = {
  scripts: [],
  programs: 0,
  inline: [],
  hooks: false,
  allowedTools: null,
  network: false,
  partial: false,
  unread: { files: [], many: false },
};
const reviewed = (id: string, has: ReviewedSkill["has"] = null): ReviewedSkill => ({
  id,
  name: id,
  hash: `hash-${id}`,
  as: id,
  files: [],
  count: 1,
  runs: quiet,
  has,
});

test("a skill in both apps counts for each, and the search ignores accents", () => {
  const all = [
    skill("Revisão", ["claude", "codex"]),
    skill("Notas", ["claude"], "Emite notas"),
    skill("Texto", ["codex"]),
  ];
  assert.equal(matching(all, "claude", "").length, 2);
  assert.equal(matching(all, "codex", "").length, 2);
  assert.deepEqual(
    matching(all, "all", "revisao").map((one: { name: string }) => one.name),
    ["Revisão"],
  );
  assert.deepEqual(
    matching(all, "all", "EMITE").map((one: { name: string }) => one.name),
    ["Notas"],
  );
});

test("a yes copies only what was decided, under the name that was shown", () => {
  const taken = { same: false, origin: "hand" as const, update: false, both: "sheet-2" };
  const ready = [
    reviewed("new"),
    reviewed("left"),
    reviewed("same", { ...taken, same: true }),
    reviewed("sheet", taken),
    reviewed("mine", { ...taken, origin: "computer", update: true }),
  ];
  const names = (choices: Record<string, string>) => toCopy(ready, choices).map((one: { as: string }) => one.as);
  assert.deepEqual(names({ left: "leave" }), ["new", "mine"], "a taken name waits for an answer");
  assert.deepEqual(names({ left: "leave", sheet: "both" }), ["new", "sheet-2", "mine"]);
  assert.equal(toCopy(ready, {})[0]!.hash, "hash-new");
});

test("anything it could run, or that wasn't looked at, needs the stronger yes", () => {
  assert.equal(runsAnything(quiet), false);
  for (const one of [
    { programs: 1 },
    { inline: ["SKILL.md"] },
    { hooks: true },
    { allowedTools: "Bash" },
    { partial: true },
  ])
    assert.equal(runsAnything({ ...quiet, ...one }), true);
});

test("programs are said to run only when the bot uses the skill when that is true of all of them", () => {
  const program = { ...quiet, programs: 2 };
  assert.deepEqual(bringPrograms([quiet, program, { ...quiet, partial: true }]), { count: 1, whenUsed: true });
  assert.deepEqual(bringPrograms([program, { ...quiet, inline: ["SKILL.md"] }]), { count: 2, whenUsed: false });
  assert.deepEqual(bringPrograms([{ ...program, partial: true }]), { count: 1, whenUsed: false });
  assert.deepEqual(bringPrograms([{ ...program, hooks: true }]), { count: 1, whenUsed: false });
});
