// fork: the theme editor's logic (issue #118) without a screen: what a row's badge says, what Simple lets go, what Fix does.
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkRoles } from "../../shared/fork-theme-derive.mts";
import { resolveFace, newTheme } from "../../shared/fork-theme.mts";
import {
  badgeFor,
  duplicate,
  isDirty,
  makeAllReadable,
  problems,
  resetFace,
  resetRole,
  setRole,
  setSeed,
  startTheme,
} from "../src/lib/fork/themeEditor.ts";

const taken = (id: string) => ["my-theme", "my-theme-2"].includes(id);
const base = () => newTheme("Mine", "kinbot", "dark", "mine");
const check = (theme = base()) => checkRoles(resolveFace(theme, "dark"));

test("a preset reads: every badge is ok, and the background rows quote the text on them", () => {
  const results = check();
  assert.equal(problems(results).count, 0);
  for (const role of ["canvas", "sidebar", "surface", "text", "textMuted", "messageActionForeground"] as const)
    assert.equal(badgeFor(results, role)?.level, "ok", role);
  assert.match(badgeFor(results, "canvas")!.text, /^AAA? \d+\.\d$/);
  assert.equal(badgeFor(results, "border"), null, "a line has no reading contrast");
});

test("Simple sets a background and an accent and lets go of what was set by hand", () => {
  const hand = setRole(base(), "dark", "border", "#334455");
  const { theme, letGo } = setSeed(hand, "dark", "canvas", "#101820");
  assert.equal(letGo, 1);
  assert.deepEqual(Object.keys(theme.faces.dark!.roles).toSorted(), ["accent", "canvas"]);
  assert.equal(resolveFace(theme, "dark").canvas, "#101820");
  assert.equal(setSeed(base(), "dark", "accent", "#2bd5a0").letGo, 0);
});

test("a colour that cannot be read is red and names what Fix would change; a hard-to-read one is amber", () => {
  const blocked = setRole(base(), "dark", "messageActionForeground", "#edeef0");
  const badge = badgeFor(check(blocked), "messageActionForeground")!;
  assert.equal(badge.level, "block");
  assert.match(badge.text, /can't save$/);
  assert.deepEqual(badge.fixes, ["messageActionForeground"]);
  assert.equal(badgeFor(check(blocked), "messageAction")!.level, "block", "its background row says so too");
  const amber = setRole(base(), "dark", "textMuted", "#3a3d42");
  assert.equal(badgeFor(check(amber), "textMuted")!.level, "warn");
  assert.match(badgeFor(check(amber), "textMuted")!.reason, /reads at \d\.\d:1\. 4\.5:1 is easy to read\./);
});

test("make-all-readable repairs every failing colour in the face and nothing else", () => {
  let theme = setRole(base(), "dark", "textMuted", "#3a3d42");
  theme = setRole(theme, "dark", "messageActionForeground", "#edeef0");
  assert.ok(problems(check(theme)).count >= 2);
  const fixed = makeAllReadable(theme, "dark");
  assert.equal(problems(check(fixed)).count, 0);
  assert.equal(fixed.faces.dark!.roles.canvas, undefined);
});

test("reset a role, reset the face, dirty, new and duplicate", () => {
  const theme = setRole(setRole(base(), "dark", "accent", "#2bd5a0"), "dark", "border", "#334455");
  assert.deepEqual(Object.keys(resetRole(theme, "dark", "accent").faces.dark!.roles), ["border"]);
  assert.deepEqual(resetFace(theme, "dark").faces.dark!.roles, {});
  assert.equal(isDirty(theme, theme), false);
  assert.equal(isDirty(setRole(theme, "dark", "accent", "#fff"), theme), true);
  assert.equal(isDirty(base(), null), true);
  assert.equal(startTheme("kinbot", "dark", taken).id, "my-theme-3");
  assert.equal(startTheme("kinbot", "dark", taken).name, "My theme 3");
  assert.equal(duplicate(theme, (id) => id === "mine-copy").id, "mine-copy-2");
  assert.equal(duplicate(theme, () => false).name, "Mine copy");
});
