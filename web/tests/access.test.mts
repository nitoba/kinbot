// The access level table, its resolver, and the modes new threads and confirmations are decided with.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ACCESS_LEVELS,
  ACCESS_RUNTIME_MODE,
  botsOnDefault,
  effectiveAccessLevel,
  effectiveRuntimeMode,
  globalRuntimeMode,
  levelOfRuntimeMode,
  levelsAbove,
  parseAccessLevel,
  raisesDefaultToFull,
} from "../../shared/access-level.mts";
import { botOfProject, needsFullAccessConfirm } from "../src/lib/kinbot/access.ts";

test("each level maps to one T3 runtime mode", () => {
  assert.deepEqual(ACCESS_RUNTIME_MODE, {
    "ask-first": "approval-required",
    "auto-review": "auto",
    "full-access": "full-access",
  });
  assert.equal(new Set(Object.values(ACCESS_RUNTIME_MODE)).size, ACCESS_LEVELS.length, "no two levels share a mode");
  for (const level of ACCESS_LEVELS) assert.equal(levelOfRuntimeMode(ACCESS_RUNTIME_MODE[level]), level);
  assert.equal(levelOfRuntimeMode("auto-accept-edits"), undefined);
});

test("only the three known strings are a level", () => {
  assert.equal(parseAccessLevel("ask-first"), "ask-first");
  for (const bad of ["Ask first", "", "full", null, undefined, 1, {}, ["full-access"]]) {
    assert.equal(parseAccessLevel(bad), undefined);
  }
});

test("the bot's level wins; with none the global default applies", () => {
  assert.equal(effectiveRuntimeMode("ask-first", "full-access"), "approval-required");
  assert.equal(effectiveRuntimeMode("full-access", "auto"), "full-access");
  assert.equal(effectiveRuntimeMode(undefined, "auto"), "auto");
  assert.equal(effectiveRuntimeMode(null, "full-access"), "full-access");
  assert.equal(effectiveRuntimeMode("nonsense", "auto"), "auto", "a bad stored value follows the default");
});

test("the global setting still means auto or full access, as before levels", () => {
  assert.equal(globalRuntimeMode({ autoReview: true }), "auto");
  assert.equal(globalRuntimeMode({}), "auto");
  assert.equal(globalRuntimeMode(null), "auto");
  assert.equal(globalRuntimeMode({ autoReview: false }), "full-access");
  assert.equal(effectiveAccessLevel(undefined, "full-access"), "full-access");
  assert.equal(effectiveAccessLevel("ask-first", "full-access"), "ask-first");
});

test("the menu on an approval can only raise the level", () => {
  assert.deepEqual(levelsAbove("ask-first"), ["auto-review", "full-access"]);
  assert.deepEqual(levelsAbove("auto-review"), ["full-access"]);
  assert.deepEqual(levelsAbove("full-access"), []);
});

const bot = { projectId: "p-atlas", mainThreadId: "main" };

test("full access asks for confirmation whenever it is where the choice ends and the bot isn't there yet", () => {
  assert.equal(needsFullAccessConfirm("auto-review", "full-access", "auto-review"), true);
  assert.equal(
    needsFullAccessConfirm("ask-first", null, "full-access"),
    true,
    "Use default, with Full access as the default",
  );
  assert.equal(needsFullAccessConfirm("auto-review", null, "auto-review"), false);
  assert.equal(needsFullAccessConfirm("full-access", "full-access", "auto-review"), false, "already there");
  assert.equal(needsFullAccessConfirm("full-access", null, "full-access"), false);
  assert.equal(needsFullAccessConfirm("full-access", "ask-first", "full-access"), false, "lowering never asks");
});

test("a thread's bot is the one whose project it is in", () => {
  const atlas = { ...bot, slug: "atlas", projectId: "p-atlas" } as never;
  const dev = { ...bot, slug: "dev", projectId: "p-dev" } as never;
  const bots = { atlas, dev };
  assert.equal(botOfProject(bots, "p-dev"), dev);
  assert.equal(botOfProject(bots, "p-none"), undefined);
  assert.equal(botOfProject(bots, undefined), undefined);
});

test("Full access as the default is a raise only when it wasn't already, and it reaches the bots with no level of their own (#224)", () => {
  const auto = { autoReview: true };
  const full = { autoReview: false };
  assert.equal(raisesDefaultToFull(auto, full), true);
  assert.equal(raisesDefaultToFull({}, full), true, "never saved: the default is Auto-review");
  assert.equal(raisesDefaultToFull(null, full), true);
  assert.equal(raisesDefaultToFull(full, full), false, "already there");
  assert.equal(raisesDefaultToFull(full, auto), false, "lowering never asks");
  assert.equal(raisesDefaultToFull(auto, auto), false);
  const bots = [{ slug: "a" }, { slug: "b", accessLevel: "ask-first" }, { slug: "c", accessLevel: "nonsense" }];
  assert.deepEqual(
    botsOnDefault(bots).map(({ slug }) => slug),
    ["a", "c"],
  );
});
