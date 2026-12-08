// fork: the theme model (issue #118): colour maths and contrast, the ten presets held to the rules, the T3 file round trip,
// and the files that must be refused. Pure functions, so no gateway is started.
import assert from "node:assert/strict";
import { test } from "node:test";
import { contrastOf, nearestReadable, parseColor, toHex, toOklchString } from "../shared/fork-theme-color.mts";
import { blockers, checkRoles, deriveRoles, fixRole, resolveRoles, warnings } from "../shared/fork-theme-derive.mts";
import { PRESET_FACES, PRESET_IDS } from "../shared/fork-theme-presets.mts";
import { ROLES, T3_KEYS } from "../shared/fork-theme-roles.mts";
import {
  exportText,
  exportTheme,
  makeReadable,
  MAX_FILE_BYTES,
  newTheme,
  parseTheme,
  resolveFace,
  saveBlockers,
  themeBytes,
  themeIdFromName,
  themeVars,
  type KinbotTheme,
} from "../shared/fork-theme.mts";

const near = (actual: number, expected: number, delta = 0.02) =>
  assert.ok(Math.abs(actual - expected) <= delta, `${actual} is not within ${delta} of ${expected}`);

test("contrast: black on white is 21:1, and a colour against itself is 1:1", () => {
  near(contrastOf("#000000", "#ffffff") ?? 0, 21, 0.001);
  near(contrastOf("#777777", "#777777") ?? 0, 1, 0.001);
  near(contrastOf("#767676", "#ffffff") ?? 0, 4.54, 0.02);
});

test("oklch converts to sRGB: white, black and a known blue", () => {
  assert.equal(toHex(parseColor("oklch(1 0 0)")!), "#ffffff");
  assert.equal(toHex(parseColor("oklch(0 0 0)")!), "#000000");
  // oklch(0.628 0.2577 29.23) is sRGB red.
  const red = parseColor("oklch(0.628 0.2577 29.23)")!;
  assert.ok(red.r > 250 && red.g < 5 && red.b < 5);
  assert.equal(toOklchString(parseColor("#ffffff")!), "oklch(1 0 0)");
});

test("the colour spellings a theme may use parse; everything else does not", () => {
  assert.deepEqual(parseColor("#fff"), { r: 255, g: 255, b: 255, a: 1 });
  assert.equal(parseColor("rgb(10, 20, 30)")?.g, 20);
  assert.equal(parseColor("rgb(10 20 30 / 50%)")?.a, 0.5);
  assert.equal(toHex(parseColor("hsl(0 100% 50%)")!), "#ff0000");
  for (const bad of [
    "red",
    "var(--x)",
    "url(x)",
    "color-mix(in srgb, red, blue)",
    "#12",
    "rgb(1,2)",
    "oklch(a b c)",
    "",
  ])
    assert.equal(parseColor(bad), null, bad);
});

test("nearestReadable moves a colour the least it takes, toward black or white", () => {
  const bg = parseColor("#15201b")!;
  const fix = nearestReadable(parseColor("#5a6e66")!, [bg], 4.5)!;
  assert.ok((contrastOf(toHex(fix), "#15201b") ?? 0) >= 4.5);
  assert.equal(
    nearestReadable(parseColor("#ffffff")!, [bg], 4.5) && toHex(nearestReadable(parseColor("#ffffff")!, [bg], 4.5)!),
    "#ffffff",
  );
});

test("every preset face has all the roles, and passes every contrast rule", () => {
  for (const id of PRESET_IDS) {
    for (const mode of ["dark", "light"] as const) {
      const roles = PRESET_FACES[id][mode];
      if (!roles) {
        assert.ok(id === "amoled" || id === "graphite", `${id} should have a ${mode} face`);
        continue;
      }
      for (const role of ROLES) assert.ok(parseColor(roles[role.id]), `${id}/${mode}/${role.id}: ${roles[role.id]}`);
      const failing = checkRoles(roles)
        .filter((r) => r.level !== "ok")
        .map((r) => `${r.subject} ${r.ratio.toFixed(2)} against ${r.worst}`);
      assert.deepEqual(failing, [], `${id}/${mode}`);
    }
  }
});

test("two colours work out a whole face that passes", () => {
  for (const [canvas, accent, mode] of [
    ["#0a0f0d", "#2bd5a0", "dark"],
    ["#ffffff", "#e0607e", "light"],
    ["oklch(0.25 0.02 250)", "oklch(0.7 0.14 40)", "dark"],
    ["#1a1416", "#e0607e", "dark"],
    ["#fbf7f8", "#3b2d8f", "light"],
  ] as const) {
    const roles = deriveRoles(canvas, accent, mode);
    for (const role of ROLES) assert.ok(parseColor(roles[role.id]), `${role.id}: ${roles[role.id]}`);
    assert.deepEqual(blockers(checkRoles(roles)), [], `${canvas} ${accent}`);
    assert.deepEqual(
      warnings(checkRoles(roles)).map((r) => r.subject),
      [],
      `${canvas} ${accent}`,
    );
  }
});

test("a hard-to-read colour is flagged, and Fix makes it pass", () => {
  const roles = { ...PRESET_FACES.kinbot.dark!, textMuted: "#3a3d42" };
  const bad = checkRoles(roles).find((r) => r.subject === "textMuted")!;
  assert.equal(bad.level, "warn");
  const fixed = fixRole(roles, "textMuted")!;
  assert.ok(fixed);
  const after = checkRoles({ ...roles, textMuted: fixed }).find((r) => r.subject === "textMuted")!;
  assert.equal(after.level, "ok");
  assert.equal(fixRole({ ...roles, textMuted: fixed }, "textMuted"), null);
  const blocked = { ...roles, messageActionForeground: roles.messageAction };
  assert.equal(checkRoles(blocked).find((r) => r.subject === "messageActionForeground")!.level, "block");
});

const T3_FILE = {
  version: 1,
  name: "Catppuccin Mocha",
  appearance: "dark",
  canvas: "#1e1e2e",
  accent: "#cba6f7",
  colors: {
    sidebar: "#181825",
    text: "#cdd6f4",
    textMuted: "#6c7086",
    terminalCursor: "#f5e0dc",
    sidebarRowSelected: "#313244",
    toolbarControl: "#313244",
  },
  variants: { light: { canvas: "#eff1f5", accent: "#8839ef", text: "#4c4f69", searchMatchBackground: "#ddb6f2" } },
  css: ".chat-markdown { color: red; }",
};

test("a T3 theme comes in with its colours mapped and the T3-only ones kept", () => {
  const result = parseTheme(JSON.stringify(T3_FILE));
  assert.ok(result.ok);
  if (!result.ok) return;
  assert.equal(result.theme.id, "catppuccin-mocha");
  assert.equal(result.theme.appearance, "dark");
  assert.equal(result.theme.faces.dark?.roles.canvas, "#1e1e2e");
  assert.equal(result.theme.faces.dark?.roles.messageAction, undefined);
  assert.equal(result.theme.faces.dark?.extra.terminalCursor, "#f5e0dc");
  assert.equal(result.theme.faces.light?.extra.searchMatchBackground, "#ddb6f2");
  assert.equal(result.source, "t3");
  assert.ok(result.report.mapped >= 8);
  assert.ok(result.report.kept >= 4);
});

test("round trip T3 -> Kinbot -> T3 keeps every colour key, and the file reads again as the same theme", () => {
  const first = parseTheme(JSON.stringify(T3_FILE));
  assert.ok(first.ok);
  if (!first.ok) return;
  const out = exportTheme(first.theme) as typeof T3_FILE & { kinbot: unknown };
  assert.equal(out.version, 1);
  assert.equal(out.canvas, "#1e1e2e");
  assert.equal(out.accent, "#cba6f7");
  assert.deepEqual(out.colors, T3_FILE.colors);
  assert.deepEqual(out.variants, T3_FILE.variants);
  assert.deepEqual(out.kinbot, { format: 1, base: "kinbot" });
  for (const key of Object.keys(out.colors)) assert.ok(T3_KEYS.includes(key), key);
  const second = parseTheme(JSON.stringify(out));
  assert.ok(second.ok);
  if (second.ok) {
    assert.deepEqual(second.theme.faces, first.theme.faces);
    assert.equal(second.source, "kinbot");
  }
});

test("Kinbot-only colours (success) and unknown keys: the first travel in the file, the second are dropped and listed", () => {
  const result = parseTheme(
    JSON.stringify({ name: "X", colors: { success: "#00ff88", madeUpRole: "#ffffff", text: "#ffffff" } }),
  );
  assert.ok(result.ok);
  if (!result.ok) return;
  assert.equal(result.theme.faces.dark?.roles.success, "#00ff88");
  assert.deepEqual(result.report.dropped, ["madeUpRole"]);
  assert.equal((exportTheme(result.theme).colors as Record<string, string>).success, "#00ff88");
});

test("a theme whose css has remote parts keeps only the safe rules, scoped later", () => {
  const css =
    '@import url("https://evil.example/x.css"); @font-face { font-family: X; src: url(https://evil.example/f.woff2) } .a { color: red; background-image: url(https://evil.example/i.png) }';
  const result = parseTheme(JSON.stringify({ ...T3_FILE, css }));
  assert.ok(result.ok);
  if (!result.ok) return;
  assert.equal(result.theme.css, ".a { color: red; }");
  assert.ok(result.report.cssRemoved.includes("a remote font"));
  assert.ok(result.report.cssRemoved.includes("an image"));
});

const refused = (input: string | unknown) => {
  const result = parseTheme(input);
  assert.equal(result.ok, false, JSON.stringify(input)?.slice(0, 120));
  return result.ok ? null : result.error;
};

test("malicious and broken files are refused, in plain words", () => {
  assert.equal(refused('{"name":"x","colors":{"text":"url(https://evil.example/a)"}}')?.code, "bad-colour");
  assert.equal(refused('{"name":"x","colors":{"text":"red}body{display:none"}}')?.code, "bad-colour");
  assert.equal(refused('{"name":"x","colors":{"text":"var(--x)"}}')?.code, "bad-colour");
  assert.equal(refused('{"name":"x","canvas":"#fff;}","colors":{"text":"#fff"}}')?.code, "bad-colour");
  assert.equal(refused('{"__proto__":{"polluted":true},"name":"x","colors":{"text":"#fff"}}')?.code, "unsafe");
  assert.equal(refused({ name: "x", colors: JSON.parse('{"constructor":{"x":1},"text":"#fff"}') })?.code, "unsafe");
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  const big = `{"name":"x","colors":{"text":"#fff"},"pad":"${"a".repeat(10 * 1024 * 1024)}"}`;
  assert.equal(refused(big)?.code, "too-big");
  assert.match(refused(big)?.detail ?? "", /10\.\d MB/);
  assert.equal(refused('{"name":"x"}')?.code, "no-colours");
  assert.equal(refused("not json at all")?.code, "not-json");
  assert.equal(refused("[1,2,3]")?.code, "not-theme");
  assert.equal(refused('{"version":2,"name":"x","colors":{"text":"#fff"}}')?.code, "newer");
  assert.equal(refused('{"name":"x","colors":{"text":"#fff"},"kinbot":{"format":9}}')?.code, "newer");
  assert.equal(MAX_FILE_BYTES, 256 * 1024);
});

test("a colour T3 accepts but Kinbot cannot check (a name) is left out, not refused", () => {
  const result = parseTheme(JSON.stringify({ name: "X", colors: { text: "white", sidebar: "#101010" } }));
  assert.ok(result.ok);
  if (result.ok) assert.deepEqual(result.report.unreadable, ["text"]);
});

test("the browser's own colour parser can veto a colour the shared check let through", () => {
  const result = parseTheme(
    JSON.stringify({ name: "X", colors: { sidebar: "#101010", text: "oklch(0.9 0.02 250)" } }),
    {
      supports: (value) => value !== "oklch(0.9 0.02 250)",
    },
  );
  assert.ok(result.ok);
  if (result.ok) assert.deepEqual(result.report.unreadable, ["text"]);
});

test("names and ids: control characters and newlines go, ids follow T3's rule", () => {
  const result = parseTheme(JSON.stringify({ name: "Rose\nwood\u0000 <b>", colors: { sidebar: "#101010" } }));
  assert.ok(result.ok);
  if (result.ok) assert.equal(result.theme.name, "Rose wood <b>");
  assert.equal(themeIdFromName("Atlas night"), "atlas-night");
  assert.equal(themeIdFromName("Dark"), "dark-theme");
  assert.equal(themeIdFromName("midnight"), "midnight-theme");
  assert.match(themeIdFromName("日本語"), /^theme-[a-z0-9]+$/);
  assert.equal(themeIdFromName("../../etc/passwd"), "etc-passwd");
});

test("a theme with a face that fails is repaired on import and says what changed", () => {
  const result = parseTheme(
    JSON.stringify({
      name: "Dim",
      canvas: "#14201b",
      accent: "#2bd5a0",
      colors: { textMuted: "#3a4540", messageActionForeground: "#2bd5a0" },
    }),
  );
  assert.ok(result.ok);
  if (!result.ok) return;
  assert.ok(saveBlockers(result.theme).length > 0);
  const fixed = makeReadable(result.theme);
  assert.deepEqual(fixed.fixed.toSorted(), ["Muted text", "Text on accent"]);
  assert.deepEqual(saveBlockers(fixed.theme), []);
  assert.deepEqual(warnings(checkRoles(resolveFace(fixed.theme, "dark"))), []);
});

test("a theme's page colours are only what differs from its preset", () => {
  const theme: KinbotTheme = {
    id: "t",
    name: "T",
    base: "kinbot",
    appearance: "dark",
    faces: { dark: { roles: { accent: "#2bd5a0" }, extra: {} } },
    css: "",
  };
  const vars = themeVars(theme, "dark");
  assert.equal(vars["--accent"], "#2bd5a0");
  assert.equal(vars["--bg-chat"], undefined);
  assert.deepEqual(themeVars(theme, "light"), {});
  const withBackground: KinbotTheme = {
    ...theme,
    faces: { dark: { roles: { canvas: "#0a0f0d", accent: "#2bd5a0" }, extra: {} } },
  };
  assert.equal(themeVars(withBackground, "dark")["--bg-chat"], "#0a0f0d");
  assert.ok(Object.keys(themeVars(withBackground, "dark")).length > 15);
  assert.equal(resolveRoles(PRESET_FACES.kinbot.dark!, {}, "dark").canvas, PRESET_FACES.kinbot.dark!.canvas);
});

// ---- Review of #118 ----

const lcg = (seed: number) => () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
const hexOf = (rand: () => number) =>
  `#${Math.floor(rand() * 0xffffff)
    .toString(16)
    .padStart(6, "0")}`;

test("M2: the file from the review ends readable: a canvas given means the surfaces follow it, and the text moves", () => {
  const result = parseTheme('{"appearance":"dark","canvas":"#60906a","accent":"#73bfa4"}');
  assert.ok(result.ok);
  if (!result.ok) return;
  assert.deepEqual(saveBlockers(makeReadable(result.theme).theme), []);
});

test("M2: whatever canvas and accent a file gives, and whatever surfaces and texts it sets by hand, makeReadable never leaves a blocker", () => {
  const rand = lcg(118);
  let repaired = 0;
  for (let i = 0; i < 600; i += 1) {
    const mode = rand() < 0.5 ? "dark" : "light";
    const colors: Record<string, string> = {};
    if (rand() < 0.4) colors.surface = hexOf(rand);
    if (rand() < 0.4) colors.sidebar = hexOf(rand);
    if (rand() < 0.3) colors.surfaceOverlay = hexOf(rand);
    if (rand() < 0.5) colors.text = hexOf(rand);
    if (rand() < 0.3) colors.messageSurface = hexOf(rand);
    if (rand() < 0.3) colors.messageAction = hexOf(rand);
    if (rand() < 0.3) colors.messageActionForeground = hexOf(rand);
    const file: Record<string, unknown> = { name: "R", appearance: mode, colors };
    if (rand() < 0.9) file.canvas = hexOf(rand);
    if (rand() < 0.9) file.accent = hexOf(rand);
    if (!file.canvas && !file.accent && !Object.keys(colors).length) continue;
    const parsed = parseTheme(JSON.stringify(file));
    assert.ok(parsed.ok, JSON.stringify(file));
    if (!parsed.ok) continue;
    if (saveBlockers(parsed.theme).length) repaired += 1;
    const out = makeReadable(parsed.theme).theme;
    assert.deepEqual(saveBlockers(out), [], JSON.stringify(file));
    assert.ok(Object.keys(out.faces).length > 0);
  }
  assert.ok(repaired > 100, `the cases did exercise the repair (${repaired})`);
});

test("M2: the derived face reads on every canvas, in the middle too", () => {
  for (let l = 0; l <= 255; l += 5) {
    const grey = `#${l.toString(16).padStart(2, "0").repeat(3)}`;
    for (const accent of ["#73bfa4", "#e0607e", "#3b2d8f"]) {
      const roles = deriveRoles(grey, accent, "dark");
      assert.deepEqual(blockers(checkRoles(roles)), [], `${grey} ${accent}`);
    }
  }
});

test("M4: custom properties in a theme's CSS are role colours, held to the contrast rules like any other", () => {
  const css = ":root{--fg:#000;--bg-app:#000;--bg-chat:#000;--made-up:#fff} .a{color:red}";
  const result = parseTheme(JSON.stringify({ name: "Css", appearance: "dark", canvas: "#101214", css }));
  assert.ok(result.ok);
  if (!result.ok) return;
  assert.equal(result.theme.faces.dark?.roles.text, "#000", "the colour became the text role");
  assert.equal(result.theme.faces.dark?.roles.canvas, "#101214", "a colour the file set itself wins");
  assert.equal(result.theme.faces.dark?.roles.app, "#000");
  assert.equal(result.theme.css, ".a { color: red; }", "and it is not in the sheet");
  assert.ok(saveBlockers(result.theme).length > 0, "black text on that canvas blocks Save");
  assert.ok(result.report.cssRemoved.includes("1 setting"), "the made-up name was dropped");
  assert.deepEqual(saveBlockers(makeReadable(result.theme).theme), []);
  const hostile = parseTheme(
    JSON.stringify({ name: "Css", colors: { text: "#fff" }, css: ":root{--fg:url(x);--bg-app:var(--x)}" }),
  );
  assert.ok(hostile.ok);
  if (hostile.ok) assert.equal(hostile.theme.faces.dark?.roles.app, undefined);
});

test("a name has no direction overrides or invisible marks, and the cap counts bytes", () => {
  const result = parseTheme(JSON.stringify({ name: "Safe‮exe.txt⁦x​‏y؜", colors: { text: "#fff" } }));
  assert.ok(result.ok);
  if (result.ok) assert.equal(result.theme.name, "Safeexe.txtxy");
  const wide: KinbotTheme = { ...newTheme("\u{1F600}".repeat(48), "kinbot", "dark", "wide"), css: "" };
  assert.equal(themeBytes(wide), new TextEncoder().encode(exportText(wide)).length);
  assert.ok(themeBytes(wide) > exportText(wide).length, "an emoji is four bytes and two characters");
});

test("M1: a 256 KB file of adversarial text is read in well under 200 ms, in every way it can be bad", () => {
  const cases: Record<string, string> = {
    commas: `{"name":"x","colors":{"text":"#fff"},"a":[${"1,".repeat(120_000)}]`,
    commasSpaced: `{"name":"x","colors":{"text":"#fff"},"a":[${"1 ,\n".repeat(60_000)}]`,
    atRulesInCss: JSON.stringify({ name: "x", colors: { text: "#fff" }, css: "@a;".repeat(33_000) }),
    importantInCss: JSON.stringify({
      name: "x",
      colors: { text: "#fff" },
      css: `a{color:red${" ".repeat(90_000)}!important x}`,
    }),
    selectorsInCss: JSON.stringify({ name: "x", colors: { text: "#fff" }, css: `${"a,".repeat(49_000)}a{color:red}` }),
    manyKeys: JSON.stringify({
      name: "x",
      colors: { text: "#fff", ...Object.fromEntries(Array.from({ length: 9_000 }, (_, i) => [`k${i}`, "#fff"])) },
    }),
    deep: `{"name":"x","colors":{"text":"#fff"},"a":${"[".repeat(5_000)}${"]".repeat(5_000)}}`,
  };
  for (const [name, text] of Object.entries(cases)) {
    const input = text.slice(0, MAX_FILE_BYTES);
    const start = performance.now();
    parseTheme(input);
    const took = performance.now() - start;
    assert.ok(took < 200, `${name} took ${took.toFixed(0)} ms`);
  }
});

test("a see-through background or fill is made opaque, over the canvas it sits on, before anything is checked or drawn", () => {
  const file = {
    name: "Ghost",
    appearance: "dark",
    colors: {
      surface: "rgba(0,0,0,0)",
      surfaceOverlay: "#ffffff00",
      warning: "oklch(0.7 0.1 80 / 0)",
      sidebar: "hsl(0 0% 0% / 0)",
      messageAction: "#ff000000",
      text: "#ffffff",
    },
  };
  const parsed = parseTheme(JSON.stringify(file));
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  const roles = resolveFace(parsed.theme, "dark");
  for (const key of ["surface", "surfaceRaised", "warning", "sidebar", "messageAction"] as const)
    assert.equal(parseColor(roles[key])!.a, 1, key);
  assert.equal(roles.surface, PRESET_FACES.kinbot.dark!.canvas, "a transparent surface is the canvas under it");
  const vars = themeVars(parsed.theme, "dark");
  for (const name of ["--bg-card", "--bg-elevated", "--warn", "--bg-sidebar", "--pill"])
    assert.equal(vars[name] === undefined || parseColor(vars[name])!.a === 1, true, name);
  assert.deepEqual(saveBlockers(makeReadable(parsed.theme).theme), []);
  const faded = parseTheme(JSON.stringify({ name: "Faded", canvas: "rgba(255,255,255,0)", colors: { text: "#fff" } }));
  assert.ok(faded.ok);
  if (faded.ok) assert.equal(parseColor(resolveFace(faded.theme, "dark").canvas)!.a, 1);
});
