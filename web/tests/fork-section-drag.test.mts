// fork (#89): dragging a bot between sidebar sections. The rules that need no page: the targets, the keyboard's steps, what a
// drop saves (what "Move to" saves), and the list's edge scroll.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  UNASSIGNED,
  dragEnabled,
  dropTargets,
  edgeScroll,
  groupOf,
  movedLine,
  sectionPatch,
  stepTarget,
} from "../src/lib/fork/sectionDrag.ts";

const bot = (slug: string) => ({ slug });
const groups = [
  { name: "Work", bots: [bot("atlas")] },
  { name: "Home", bots: [] },
  { name: UNASSIGNED, bots: [bot("scout")] },
];

test("the targets are the named sections in the sidebar's order, then Unassigned, even when nobody is there yet", () => {
  assert.deepEqual(dropTargets(groups), ["Work", "Home", UNASSIGNED]);
  assert.deepEqual(dropTargets([{ name: "Work" }, { name: "Home" }]), ["Work", "Home", UNASSIGNED]);
  assert.deepEqual(dropTargets([{ name: "Work" }, { name: UNASSIGNED }]), ["Work", UNASSIGNED]);
});

test("with no section at all there is nothing to drag between", () => {
  assert.deepEqual(dropTargets([{ name: "" }]), [], "the sidebar's unnamed group");
  assert.deepEqual(dropTargets([]), []);
  assert.equal(dragEnabled([{ name: "" }]), false);
  assert.equal(dragEnabled(groups), true);
});

test("a bot's group: its section, Unassigned for the unnamed or the unassigned group, null while it is pinned", () => {
  assert.equal(groupOf(groups, "atlas"), "Work");
  assert.equal(groupOf(groups, "scout"), UNASSIGNED);
  assert.equal(groupOf([{ name: "", bots: [bot("scout")] }], "scout"), UNASSIGNED);
  assert.equal(groupOf(groups, "pinned-one"), null, "a pinned bot is in no group");
});

test("Alt+Down goes to the next section and Alt+Up to the previous one; the ends stay put", () => {
  const targets = dropTargets(groups);
  assert.equal(stepTarget("Work", targets, 1), "Home");
  assert.equal(stepTarget("Home", targets, 1), UNASSIGNED);
  assert.equal(stepTarget(UNASSIGNED, targets, 1), null, "nothing under the last");
  assert.equal(stepTarget(UNASSIGNED, targets, -1), "Home");
  assert.equal(stepTarget("Work", targets, -1), null, "nothing above the first");
  assert.equal(stepTarget(null, targets, 1), "Work", "a pinned bot goes down into the first section");
  assert.equal(stepTarget(null, targets, -1), null, "and nothing is above the pinned ones");
});

test("a drop saves what Move to saves, and Unassigned clears the section", () => {
  assert.deepEqual(sectionPatch("Work"), { section: "Work", pinned: false });
  assert.deepEqual(sectionPatch(UNASSIGNED), { section: null, pinned: false });
  assert.equal(movedLine("Atlas", "Work"), "Atlas moved to Work.");
});

test("near the top or bottom of the list it scrolls toward that edge, faster the closer, and not in the middle", () => {
  assert.equal(edgeScroll(300, 100, 500), 0);
  assert.ok(edgeScroll(110, 100, 500) < 0, "up near the top");
  assert.ok(edgeScroll(490, 100, 500) > 0, "down near the bottom");
  assert.ok(Math.abs(edgeScroll(101, 100, 500)) > Math.abs(edgeScroll(130, 100, 500)), "faster nearer the edge");
  assert.equal(edgeScroll(50, 100, 500), -14, "past the edge it is the top speed");
});
