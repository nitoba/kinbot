// fork: the preset data in shared/fork-theme-presets.mts is a copy of what index.css paints. This reads the stylesheet as text
// (happy-dom runs no CSS) and checks every colour the CSS writes out literally against the copy, so the two cannot drift.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseColor, toHex } from "../../shared/fork-theme-color.mts";
import { PRESET_FACES, type FaceMode, type PresetId } from "../../shared/fork-theme-presets.mts";
import { ROLES } from "../../shared/fork-theme-roles.mts";

const css = readFileSync(fileURLToPath(new URL("../src/index.css", import.meta.url)), "utf8");

/** The `--name: value` pairs of every rule whose selector is exactly `selector` (later ones win), or {} when there is none. */
function block(selector: string): Record<string, string> {
  // At the start of a line, so the shared rule of the tinted presets (a list of selectors) never answers for one of them.
  const pattern = new RegExp(`^${selector.replace(/[[\]().*+?^$|\\]/g, "\\$&")} \\{`, "gm");
  const out: Record<string, string> = {};
  for (const match of css.matchAll(pattern)) {
    const start = match.index;
    const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
    for (const m of body.matchAll(/(--[\w-]+):\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  }
  return out;
}

const same = (a: string, b: string) => {
  const [x, y] = [parseColor(a), parseColor(b)];
  assert.ok(x && y, `${a} / ${b}`);
  assert.equal(toHex(x), toHex(y));
};

const SELECTORS: Partial<Record<PresetId, Record<FaceMode, string>>> = {
  kinbot: { light: ':root[data-palette="kinbot"]', dark: '.dark[data-palette="kinbot"]' },
  amoled: { light: "", dark: '.dark[data-palette="amoled"]' },
  graphite: { light: "", dark: '.dark[data-palette="graphite"]' },
  t3: { light: '[data-palette="t3"]', dark: '.dark[data-palette="t3"]' },
};

test("the hand-written presets' literal colours equal the stylesheet's", () => {
  for (const [id, selectors] of Object.entries(SELECTORS) as [PresetId, Record<FaceMode, string>][]) {
    for (const mode of ["dark", "light"] as const) {
      const roles = PRESET_FACES[id][mode];
      if (!selectors[mode]) continue;
      assert.ok(roles, `${id}/${mode}`);
      const vars = block(selectors[mode]);
      assert.ok(Object.keys(vars).length > 10, `${id}/${mode} has a block`);
      for (const role of ROLES) {
        // The first var of a role is the one the stylesheet writes; the rest follow it.
        // Placeholder is the exception: its first var is the stylesheet's faint text, the role is the placeholder text.
        if (role.id === "placeholder") continue;
        const name = role.vars[0];
        const written = vars[name];
        if (written && !written.startsWith("var(") && !written.startsWith("color-mix(")) same(roles[role.id], written);
      }
    }
  }
});

test("the tinted presets' --p-* variables equal the copy", () => {
  for (const id of ["t3-chat", "grove", "ocean", "ember", "iris"] as const) {
    for (const mode of ["dark", "light"] as const) {
      const vars = block(mode === "dark" ? `.dark[data-palette="${id}"]` : `[data-palette="${id}"]`);
      const roles = PRESET_FACES[id][mode]!;
      same(roles.canvas, vars["--p-canvas"]);
      same(roles.sidebar, vars["--p-sidebar"]);
      same(roles.text, vars["--p-text"]);
      same(roles.textMuted, vars["--p-muted"]);
      same(roles.border, vars["--p-border"]);
      same(roles.input, vars["--p-input"]);
      same(roles.accent, vars["--p-accent"]);
      same(roles.surfaceRaised, vars["--p-raised"]);
    }
  }
});

test("Midnight's own colours match, and AMOLED and Graphite have no light face", () => {
  const dark = block('.dark[data-palette="midnight"]');
  same(PRESET_FACES.midnight.dark!.canvas, dark["--bg-chat"]);
  same(PRESET_FACES.midnight.dark!.messageSurface, dark["--bubble-user"]);
  const light = block('[data-palette="midnight"]');
  same(PRESET_FACES.midnight.light!.accent, light["--accent"]);
  same(PRESET_FACES.midnight.light!.messageAction, light["--pill"]);
  assert.equal(PRESET_FACES.amoled.light, undefined);
  assert.equal(PRESET_FACES.graphite.light, undefined);
});
