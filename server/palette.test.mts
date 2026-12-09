import assert from "node:assert/strict";
import { test } from "node:test";
import { settlePalette } from "./palette.mts";

test("a new install starts on Kinbot's palette and is marked", () => {
  assert.deepEqual(settlePalette(undefined), { paletteVersion: 1, palette: "kinbot" });
});

test("an install on the old default (AMOLED, or none) moves once", () => {
  assert.deepEqual(settlePalette({ userName: "Sam", palette: "amoled" }), {
    userName: "Sam",
    paletteVersion: 1,
    palette: "kinbot",
  });
  assert.equal(settlePalette({ userName: "Sam" })!.palette, "kinbot");
});

test("a palette picked on purpose stays", () => {
  assert.equal(settlePalette({ palette: "grove" })!.palette, "grove");
  assert.equal(settlePalette({ palette: "grove" })!.paletteVersion, 1);
});

test("once marked, an AMOLED choice sticks", () => {
  assert.equal(settlePalette({ palette: "amoled", paletteVersion: 1 }), null);
  assert.equal(settlePalette({ palette: "kinbot", paletteVersion: 1 }), null);
});
