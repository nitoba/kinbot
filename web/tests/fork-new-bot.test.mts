// fork: "New bot in 2 steps" (delivery 8), the form's data shape: what the name needs, what a role writes, what the
// instructions suggest, when the form counts as typed-in, and what the gateway is sent.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CUSTOM_ROLE,
  NAME_MAX,
  ROLES,
  SHAPES_MORE,
  SHAPES_SHOWN,
  SWATCHES,
  applyBundle,
  createInput,
  initialDraft,
  instructionsExample,
  instructionsTooLong,
  isDirty,
  isPlainShape,
  nameError,
  roleLabel,
} from "../src/lib/fork/newBot.ts";
import type { PortableBotBundle } from "../src/lib/botTemplates.ts";

const model = { instanceId: "claudeAgent", model: "claude-opus-5-5" };
const fresh = () => initialDraft(model);
const atlas = { name: "Atlas" };

test("a new bot starts as a squircle in teal, on Auto-review and the default model", () => {
  const draft = fresh();
  assert.deepEqual([draft.avatar.shape, draft.avatar.color, draft.access], ["squircle", "cyan", "auto-review"]);
  assert.deepEqual(draft.model, model);
  assert.equal(draft.name, "");
  assert.equal(draft.role, null);
});

test("the shape row is five shapes and the rest of the engine's, the colours are the palette without black", () => {
  assert.equal(SHAPES_SHOWN.length, 5);
  assert.equal(SHAPES_MORE.length, 12);
  assert.ok(!SHAPES_MORE.some((shape) => (SHAPES_SHOWN as readonly string[]).includes(shape)));
  assert.deepEqual(
    SWATCHES.map((swatch) => swatch.id),
    ["green", "cyan", "blue", "violet", "magenta", "red", "orange", "yellow", "brown", "gray"],
  );
  assert.equal(SWATCHES.length, 10);
  assert.ok(!SWATCHES.some((swatch) => swatch.id === "black"));
});

test("the name is required, short, and not another bot's (accents, case and spaces aside)", () => {
  const bots = { atlas };
  // An empty name isn't flagged while the person is still typing, only once they try to go on.
  assert.equal(nameError("", bots, false), "");
  assert.equal(nameError("   ", bots, true), "Give it a name.");
  assert.equal(nameError("Casa", bots, true), "");
  assert.equal(nameError("x".repeat(NAME_MAX), bots, true), "");
  assert.match(nameError("x".repeat(NAME_MAX + 1), bots, false), /40 characters/);
  assert.match(nameError("  atlas ", bots, false), /Another bot is already called Atlas/);
  assert.match(nameError("ÁTLAS", bots, false), /already called Atlas/);
  assert.equal(nameError("Atlas 2", bots, true), "");
});

test("a role is the bot's job: a preset's name, or what the person typed for Custom", () => {
  assert.equal(roleLabel({ role: null, customRole: "ignored" }), "");
  assert.deepEqual(
    ROLES.map((role) => role.label),
    ["Home and devices", "Personal assistant", "Code", "Research", "Money"],
  );
  assert.equal(roleLabel({ role: "code", customRole: "" }), "Code");
  assert.equal(roleLabel({ role: CUSTOM_ROLE, customRole: "  Garden and plants " }), "Garden and plants");
  assert.equal(roleLabel({ role: CUSTOM_ROLE, customRole: "  " }), "");
});

test("the instructions field suggests the role's example, else a general one", () => {
  assert.match(instructionsExample({ role: "home" }), /Turn off lights at midnight/);
  assert.match(instructionsExample({ role: "money" }), /subscriptions/);
  assert.match(instructionsExample({ role: null }), /^e\.g\. /);
  assert.equal(instructionsExample({ role: CUSTOM_ROLE }), instructionsExample({ role: null }));
});

test("the form counts as typed-in once anything was picked, and a face from the editor is not a plain shape", () => {
  const initial = fresh();
  assert.equal(isDirty(fresh(), initial), false);
  assert.equal(isDirty({ ...fresh(), name: "Casa" }, initial), true);
  assert.equal(isDirty({ ...fresh(), name: "  " }, initial), false);
  assert.equal(isDirty({ ...fresh(), role: "code" }, initial), true);
  assert.equal(isDirty({ ...fresh(), instructions: "Be brief" }, initial), true);
  assert.equal(isDirty({ ...fresh(), access: "ask-first" }, initial), true);
  assert.equal(isDirty({ ...fresh(), avatar: { ...initial.avatar, color: "blue" } }, initial), true);
  assert.equal(isDirty({ ...fresh(), avatar: { ...initial.avatar, shape: "hex" } }, initial), true);
  assert.equal(isDirty({ ...fresh(), model: { instanceId: "codex", model: "gpt-6.1-sol" } }, initial), true);
  assert.equal(isPlainShape(initial.avatar), true);
  assert.equal(isPlainShape({ ...initial.avatar, avatarImage: "data:image/png;base64,AAAA" }), false);
  assert.equal(isPlainShape({ ...initial.avatar, shape: "t3" }), false);
});

test("what the gateway is sent: the name, the job, the instructions, the face and the model (no section, no access)", () => {
  const draft = {
    ...fresh(),
    name: "  Casa ",
    role: "home",
    instructions: " Lights off at midnight. ",
    access: "ask-first" as const,
  };
  const input = createInput(draft, false);
  assert.equal(input.name, "Casa");
  assert.equal(input.label, "Home and devices");
  assert.equal(input.instructions, "Lights off at midnight.");
  assert.equal(input.shape, "squircle");
  assert.equal(input.color, "cyan");
  assert.deepEqual(input.model, model);
  assert.equal(input.section, null);
  assert.equal(input.primary, false);
  assert.ok(!("access" in input), "the level is set after the bot exists, through its own route");
  assert.equal(createInput(draft, true).primary, true);
});

test("instructions past the limit are flagged", () => {
  assert.equal(instructionsTooLong({ instructions: "x".repeat(12_000) }), false);
  assert.equal(instructionsTooLong({ instructions: "x".repeat(12_001) }), true);
});

test("a Bot file fills the name, face, job and instructions, and keeps what the form already holds for the rest", () => {
  const bundle: PortableBotBundle = {
    format: "threebot-bot-v1",
    name: "Reviewer",
    label: "Reviews diffs",
    shape: "gem",
    color: "blue",
    does: "Review diffs.",
    doesNot: "Never push.",
  };
  const filled = applyBundle({ ...fresh(), access: "ask-first" }, bundle);
  assert.equal(filled.name, "Reviewer");
  assert.deepEqual([filled.avatar.shape, filled.avatar.color], ["gem", "blue"]);
  assert.equal(roleLabel(filled), "Reviews diffs");
  assert.match(filled.instructions, /## What this Bot does\nReview diffs\./);
  assert.match(filled.instructions, /Never push\./);
  assert.equal(filled.access, "ask-first");
  assert.equal(applyBundle(fresh(), { ...bundle, label: "", instructions: "Plain." }).role, null);
  assert.equal(applyBundle(fresh(), { ...bundle, instructions: "Plain." }).instructions, "Plain.");
});
