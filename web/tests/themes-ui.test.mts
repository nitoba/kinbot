// The theme engine in the app (issue #118): the look on <html>, the gallery, the editor with its contrast rules,
// import (every state of the board) and export. Mounted in happy-dom with the gateway answered by the test. DOM elements are
// never compared with assert.equal: the tests read text, attributes and what was sent.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("themes-ui", (path) =>
  [
    `export { AppearanceSection } from ${path("components/kinbot/SettingsAppearance.tsx")};`,
    `export { ThemeEditor } from ${path("components/kinbot/ThemeEditor.tsx")};`,
    `export { ThemeImport } from ${path("components/kinbot/ThemeImport.tsx")};`,
    `export { ThemeExport } from ${path("components/kinbot/ThemeExport.tsx")};`,
    `export { applyLook, lookOf, setThemeSafeMode, themeSafeMode } from ${path("lib/kinbot/themeLook.ts")};`,
    `export { ThemeSafeBanner } from ${path("components/kinbot/ThemeSafeBanner.tsx")};`,
    `export { migrateDeviceCorners } from ${path("lib/corners.ts")};`,
    `export { useThemes } from ${path("lib/kinbot/themeStore.ts")};`,
    `export { useApp } from ${path("store.ts")};`,
  ].join("\n"),
);
const { h, mount, unmount, click, typeInto, act, flush } = env;
const m = env.mod as any;
Object.defineProperty(globalThis, "location", { configurable: true, value: env.window.location });
after(() => env.close());

type Call = { method: string; url: string; body?: any };
let calls: Call[];
let settings: Record<string, any>;
let stored: Record<string, any>;

const BASE = {
  userName: "P",
  theme: "dark",
  palette: "kinbot",
  themeId: "",
  accent: "bot",
  corners: "soft",
  font: "geist",
  uiScale: 100,
  beta: { projects: false },
  rules: { alwaysAsk: [], allowWithoutAsking: [] },
  sections: [],
  timezone: "",
  autoReview: true,
  chatPermissions: true,
  defaultModel: null,
};
const FILE = {
  version: 1,
  name: "Atlas night",
  appearance: "dark",
  canvas: "#0a0f0d",
  accent: "#2bd5a0",
  kinbot: { format: 1, base: "kinbot" },
};

beforeEach(() => {
  calls = [];
  settings = structuredClone(BASE);
  stored = {};
  m.useThemes.setState({ items: [], loaded: true, failed: false });
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const call: Call = {
      method: init.method ?? "GET",
      url,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    if (call.url === "/api/settings" && call.method === "PUT")
      return Response.json((settings = { ...settings, ...call.body }));
    const put = /^\/api\/themes\/([^/]+)$/.exec(url);
    if (put && call.method === "PUT") {
      stored[put[1]] = { id: put[1], updatedAt: Date.now(), file: { id: put[1], ...call.body } };
      return Response.json(stored[put[1]]);
    }
    if (put && call.method === "DELETE") return Response.json({ removed: put[1] });
    return Response.json({ error: `Not part of this test: ${call.method} ${url}` }, { status: 503 });
  }) as typeof fetch;
  m.useApp.setState({ settings, connection: "open", bots: {}, rooms: {} });
  document.documentElement.removeAttribute("style");
  document.documentElement.removeAttribute("class");
  for (const key of Object.keys(document.documentElement.dataset)) delete document.documentElement.dataset[key];
  document.getElementById("kin-theme-css")?.remove();
});
afterEach(() => unmount());

const settle = async (ms = 0) => {
  for (let round = 0; round < 4; round++) await act(async () => void (await new Promise((r) => setTimeout(r, ms))));
};
const $ = <T extends Element = HTMLElement>(selector: string, scope: ParentNode = document) =>
  scope.querySelector<T>(selector);
const $$ = (selector: string, scope: ParentNode = document) => [...scope.querySelectorAll<HTMLElement>(selector)];
const labeled = (label: string, scope: ParentNode = document) => $(`[aria-label="${label}"]`, scope);
const text = () => (document.body.textContent ?? "").replace(/\s+/g, " ");
const button = (label: string | RegExp) => env.buttonNamed(label);
const sent = (method: string, url: string) => calls.filter((c) => c.method === method && c.url === url);

// ---------- The look on the page ----------

test("a preset is a data-palette; AMOLED and Graphite wear Midnight's in light mode, as before", () => {
  const root = document.documentElement;
  m.applyLook(m.lookOf({ theme: "dark", palette: "amoled" }, [], false), root);
  assert.equal(root.dataset.palette, "amoled");
  assert.ok(root.classList.contains("dark"));
  m.applyLook(m.lookOf({ theme: "light", palette: "graphite" }, [], false), root);
  assert.equal(root.dataset.palette, "midnight");
  assert.ok(!root.classList.contains("dark"));
  m.applyLook(m.lookOf({ theme: "system", palette: "grove" }, [], true), root);
  assert.equal(root.dataset.palette, "grove");
  assert.ok(root.classList.contains("dark"));
});

const theme = (extra: Record<string, unknown> = {}) => ({
  id: "atlas",
  name: "Atlas",
  base: "kinbot",
  appearance: "dark",
  faces: { dark: { roles: { canvas: "#0a0f0d", accent: "#2bd5a0" }, extra: {} } },
  css: "",
  ...extra,
});

test("your theme sets its colours one by one, and takes them off when another look comes", () => {
  const root = document.documentElement;
  const mine = theme();
  m.applyLook(m.lookOf({ theme: "dark", palette: "kinbot", themeId: "atlas" }, [mine], false), root);
  assert.equal(root.style.getPropertyValue("--bg-chat"), "#0a0f0d");
  assert.equal(root.style.getPropertyValue("--accent"), "#2bd5a0");
  assert.ok(root.style.getPropertyValue("--bg-sidebar"));
  // Light mode: the theme has no light face, so the page is the preset's own.
  m.applyLook(m.lookOf({ theme: "light", palette: "kinbot", themeId: "atlas" }, [mine], false), root);
  assert.equal(root.style.getPropertyValue("--bg-chat"), "");
  m.applyLook(m.lookOf({ theme: "dark", palette: "kinbot", themeId: "atlas" }, [mine], false), root);
  m.applyLook(m.lookOf({ theme: "dark", palette: "kinbot", themeId: "" }, [mine], false), root);
  assert.equal(root.style.getPropertyValue("--accent"), "");
  assert.equal(root.style.length, 1, "only the zoom variable is left");
});

test("a theme that is not there (yet) is its settings' preset, not an error", () => {
  const look = m.lookOf({ theme: "dark", palette: "grove", themeId: "gone" }, [], false);
  assert.equal(look.theme, null);
  m.applyLook(look, document.documentElement);
  assert.equal(document.documentElement.dataset.palette, "grove");
});

test("theme CSS goes through the sanitizer again on the page: colours only, scoped to stop at the trusted parts, never raw text", () => {
  const css =
    '.bubble { color: #ff0066; background-image: url(https://evil.example/x.png) } @import url(https://evil.example/a.css); [data-role="yes"] { opacity: .01; padding: 0 140px 0 160px; margin-right: -300px } :root { --fg: #000 }';
  const root = document.documentElement;
  m.applyLook(m.lookOf({ theme: "dark", palette: "kinbot", themeId: "atlas" }, [theme({ css })], false), root);
  const style = document.getElementById("kin-theme-css")!;
  assert.equal(
    style.textContent,
    "@scope (html[data-kin-css]) to ([data-kin-trusted]) {\n.bubble { color: #ff0066; }\n}",
  );
  assert.doesNotMatch(style.textContent!, /opacity|padding|margin|--fg|url|import/);
  assert.equal(root.dataset.kinCss, "");
  m.applyLook(m.lookOf({ theme: "dark", palette: "kinbot", themeId: "" }, [theme({ css })], false), root);
  assert.equal(document.getElementById("kin-theme-css"), null);
  assert.equal(root.dataset.kinCss, undefined);
});

test("H1: the parts that decide something are marked trusted, so a theme's CSS never reaches them", async () => {
  const fs = await import("node:fs");
  const src = new URL("../src/components/", import.meta.url);
  // ExecutorConnectCard marks itself only once its app is known, so it writes the attribute with a condition.
  const marked = (file: string) => /data-kin-trusted=(""|\{)/.test(fs.readFileSync(new URL(file, src), "utf8"));
  for (const file of [
    "kinbot/ApprovalFrame.tsx",
    "kinbot/QuestionCard.tsx",
    "kinbot/SecretCard.tsx",
    "ExecutorConnectCard.tsx",
    "McpServers.tsx",
    "kinbot/ApprovalRulesList.tsx",
    "kinbot/NeedsYou.tsx",
    "kinbot/Popup.tsx",
    "kinbot/AccessLevel.tsx",
    "RemoteAccess.tsx",
    "Cards.tsx",
    "kinbot/SettingsPage.tsx",
    "ui.tsx",
  ])
    assert.ok(marked(file), `${file} is a trusted part`);
  // Every place that draws decision UI somewhere else on the page marks what it draws, not only the card it came from.
  const read = (file: string) => fs.readFileSync(new URL(file, src), "utf8");
  assert.match(
    read("kinbot/ApprovalFrame.tsx"),
    /createPortal\(\s*<div data-kin-trusted=""/,
    "the phone's portal content",
  );
  assert.match(read("kinbot/NeedsYou.tsx"), /ref=\{setBar\}\s*data-kin-trusted=""/, "the phone's decision bar");
  // The question card draws three things (asking, expired and answered), and each one is marked.
  assert.ok(
    (read("kinbot/QuestionCard.tsx").match(/data-kin-trusted=""\s+className="question-card/g) ?? []).length >= 3,
    "question cards",
  );
});

test("the trusted reset sits in the base layer with no specificity, so a utility on a trusted element still wins", async () => {
  const fs = await import("node:fs");
  const css = fs.readFileSync(new URL("../src/themes.css", import.meta.url), "utf8");
  const block = /@layer base \{\s*:where\(\[data-kin-trusted\]\) \{([^}]*)\}/.exec(css)?.[1] ?? "";
  for (const property of [
    "color: var(--fg)",
    "caret-color: auto",
    "scrollbar-color: var(--border-strong) transparent",
    "fill: initial",
  ])
    assert.ok(block.includes(property), property);
  assert.doesNotMatch(css, /^\[data-kin-trusted\] \{/m, "and no unlayered rule beats a utility");
});

test("M3: opened with ?safe, a theme and its CSS are left off, and the banner says so with Use default", async () => {
  const root = document.documentElement;
  const mine = theme({ css: ".bubble { color: red }" });
  settings = { ...settings, themeId: "atlas" };
  m.useApp.setState({ settings });
  m.setThemeSafeMode(true);
  try {
    m.applyLook(m.lookOf(settings, [mine], false), root);
    assert.equal(root.style.getPropertyValue("--bg-chat"), "", "the theme's colours are off");
    assert.equal(document.getElementById("kin-theme-css"), null, "and so is its CSS");
    assert.equal(root.dataset.palette, "kinbot");
    await mount(h(m.ThemeSafeBanner));
    assert.match(text(), /Theme turned off for now/);
    await click(button("Use default"));
    await settle();
    assert.deepEqual(
      sent("PUT", "/api/settings").map((c) => c.body),
      [{ themeId: "" }],
    );
    assert.equal(m.themeSafeMode(), false, "and the next look is the settings'");
    assert.equal($("[role=status]"), null, "the banner is gone");
  } finally {
    m.setThemeSafeMode(false);
  }
  m.applyLook(m.lookOf({ ...settings, themeId: "atlas" }, [mine], false), root);
  assert.equal(root.style.getPropertyValue("--bg-chat"), "#0a0f0d", "without ?safe the theme is on again");
});

test("device corners: the old per-device choice moves to the gateway, and is forgotten only once the gateway has it", async () => {
  const key = "bot.corners";
  localStorage.setItem(key, "square");
  m.useApp.setState({ settings });
  globalThis.fetch = (async () => Response.json({ error: "down" }, { status: 503 })) as typeof fetch;
  m.migrateDeviceCorners("soft");
  await settle();
  assert.equal(localStorage.getItem(key), "square", "a failed save keeps the old choice for the next load");
  globalThis.fetch = (async (_url: string, init: RequestInit = {}) =>
    Response.json({ ...settings, ...JSON.parse(String(init.body)) })) as typeof fetch;
  m.migrateDeviceCorners("soft");
  await settle();
  assert.equal(localStorage.getItem(key), null, "forgotten once saved");
  localStorage.setItem(key, "square");
  m.migrateDeviceCorners("round");
  assert.equal(localStorage.getItem(key), null, "a shared choice already made wins");
});

test("corners, font and Interface size are switches on <html>: Soft and Geist and 100 % are none", () => {
  const root = document.documentElement;
  m.applyLook(
    m.lookOf({ theme: "dark", palette: "kinbot", corners: "round", font: "inter", uiScale: 110 }, [], false),
    root,
  );
  assert.equal(root.dataset.corners, "round");
  assert.equal(root.dataset.font, "inter");
  assert.equal(root.dataset.zoom, "110");
  assert.equal(root.style.getPropertyValue("--kin-zoom"), "1.1");
  m.applyLook(
    m.lookOf({ theme: "dark", palette: "kinbot", corners: "soft", font: "geist", uiScale: 100 }, [], false),
    root,
  );
  assert.equal(root.dataset.corners, undefined);
  assert.equal(root.dataset.font, undefined);
  assert.equal(root.dataset.zoom, undefined);
});

// ---------- The gallery ----------

const radio = (name: string) =>
  $$("[role=radiogroup][aria-label=Themes] [role=radio]").find((el) => el.textContent!.trim().startsWith(name));

test("the gallery lists the ten presets, wears one on a click, and offers New theme, Import and Export", async () => {
  await mount(h(m.AppearanceSection, { settings }));
  const names = $$("[role=radiogroup][aria-label=Themes] [role=radio]").map((el) =>
    el.querySelector(".kin-gcard-label")!.textContent!.trim(),
  );
  assert.deepEqual(names, [
    "Kinbot graphite",
    "AMOLED",
    "Graphite",
    "Midnight",
    "T3",
    "T3 Chat",
    "Grove",
    "Ocean",
    "Ember",
    "Iris",
  ]);
  assert.equal(radio("Kinbot graphite")!.getAttribute("aria-checked"), "true");
  assert.ok(button(/New theme/) && button("Import") && button("Export"));
  await click(radio("Grove"));
  await settle();
  assert.deepEqual(
    sent("PUT", "/api/settings").map((c) => c.body),
    [{ palette: "grove", themeId: "" }],
  );
});

test("your own themes are cards of their own; picking one sets themeId, Remove can be undone", async () => {
  const entry = { theme: theme(), updatedAt: Date.now() - 2 * 3600_000 };
  m.useThemes.setState({ items: [entry], loaded: true });
  await mount(h(m.AppearanceSection, { settings }));
  const card = radio("Atlas")!;
  assert.match(card.textContent!, /Yours · dark · edited 2 h ago/);
  await click(card);
  await settle();
  assert.deepEqual(
    sent("PUT", "/api/settings").map((c) => c.body),
    [{ palette: "kinbot", themeId: "atlas" }],
  );

  await click(labeled("Atlas actions"));
  await click($$("[role=menuitem]").find((el) => el.textContent!.includes("Remove")));
  await settle();
  assert.equal(sent("DELETE", "/api/themes/atlas").length, 1);
  assert.match(text(), /Removed “Atlas”/);
  assert.equal(radio("Atlas"), undefined);
  await click(button("Undo"));
  await settle();
  const put = sent("PUT", "/api/themes/atlas");
  assert.equal(put.length, 1);
  assert.equal(put[0].body.canvas, "#0a0f0d");
});

// ---------- The editor ----------

async function openEditor(
  initial = m.useThemes.getState().items[0]?.theme ??
    theme({ id: "new", name: "My theme", faces: { dark: { roles: {}, extra: {} } } }),
  saved: unknown = null,
) {
  await mount(h(m.ThemeEditor, { initial, saved, settings, onClose: () => {}, onExport: () => {}, onSaved: () => {} }));
  await settle();
}
const tab = (name: string) => $$("[role=tab]").find((el) => el.textContent!.trim() === name)!;
const saveButton = () => button(/Save theme|Saved|Saving/) as HTMLButtonElement;
const hexInput = (label: string) => labeled(label) as HTMLInputElement;

test("Simple: two colours, the preview follows, and the rest is worked out and checked", async () => {
  await openEditor();
  await click($$("button.kin-seed-head")[0]);
  await typeInto(hexInput("Background value, hex"), "#101820");
  await click($$("button.kin-seed-head")[1]);
  await typeInto(hexInput("Accent value, hex"), "#ff9f1c");
  await settle();
  const preview = $<HTMLElement>(".kin-preview")!;
  assert.equal(preview.style.getPropertyValue("--tp-canvas"), "#101820");
  assert.equal(preview.style.getPropertyValue("--tp-accent"), "#ff9f1c");
  assert.equal($$(".kin-swatch").length, 10);
  assert.match(text(), /All text is easy to read in dark/);
  assert.ok(!saveButton().disabled);
});

test("Advanced: a colour that cannot be read blocks Save with a red badge; Fix slides it to one that can", async () => {
  await openEditor();
  await click(tab("Advanced"));
  await settle();
  const row = (role: string) => $<HTMLElement>(`.kin-role[data-role="${role}"]`)!;
  assert.equal(row("messageActionForeground").dataset.level, "ok");
  await click($(".kin-role[data-role='messageActionForeground'] .kin-role-main"));
  await typeInto(hexInput("Text on accent value, hex"), "#f4f4f5");
  await settle();
  // The preset's buttons are near-white in dark: near-white text on them cannot be read.
  assert.equal(row("messageActionForeground").dataset.level, "block");
  assert.match(row("messageActionForeground").textContent!, /can't save/);
  assert.ok(saveButton().disabled, "Save is off");
  assert.match(text(), /Fix 1 to save/);
  assert.ok($(".kin-role[data-role='messageActionForeground'] .kin-fixbtn"));
  await click($(".kin-role[data-role='messageActionForeground'] .kin-fixbtn"));
  await settle(40);
  await act(async () => void (await new Promise((r) => setTimeout(r, 400))));
  assert.equal(row("messageActionForeground").dataset.level, "ok");
  assert.ok(!saveButton().disabled, "Save is on again");
  assert.doesNotMatch(text(), /Fix 1 to save/);
});

test("Advanced: a hard-to-read colour is amber and Make it readable fixes it; the editor's note says by how much", async () => {
  await openEditor();
  await click(tab("Advanced"));
  await settle();
  await click($(".kin-role[data-role='textMuted'] .kin-role-main"));
  await typeInto(hexInput("Muted text value, hex"), "#35383d");
  await settle();
  const row = $<HTMLElement>(".kin-role[data-role='textMuted']")!;
  assert.equal(row.dataset.level, "warn");
  assert.match(row.textContent!, /hard to read/);
  assert.match(row.textContent!, /this reads at \d\.\d:1\. 4\.5:1 is easy to read\./);
  assert.ok(!saveButton().disabled, "an amber warning does not stop Save");
  await click(button("Make it readable"));
  await act(async () => void (await new Promise((r) => setTimeout(r, 450))));
  assert.equal($<HTMLElement>(".kin-role[data-role='textMuted']")!.dataset.level, "ok");
});

test("Save writes the theme file with the name's id, wears it, and the file is T3's format", async () => {
  await openEditor();
  await typeInto(labeled("Theme name"), "Atlas night");
  await click($$("button.kin-seed-head")[0]);
  await typeInto(hexInput("Background value, hex"), "#0a0f0d");
  await settle();
  await click(saveButton());
  await settle();
  const put = sent("PUT", "/api/themes/atlas-night");
  assert.equal(put.length, 1);
  assert.equal(put[0].body.version, 1);
  assert.equal(put[0].body.name, "Atlas night");
  assert.equal(put[0].body.canvas, "#0a0f0d");
  assert.deepEqual(put[0].body.kinbot, { format: 1, base: "kinbot" });
  assert.deepEqual(
    sent("PUT", "/api/settings").map((c) => c.body),
    [{ palette: "kinbot", themeId: "atlas-night" }],
  );
});

test("Shape and type is in the editor too, and saves to the gateway", async () => {
  await openEditor();
  await click(tab("Shape and type"));
  await settle();
  await click($$("[role=radiogroup][aria-label=Corners] [role=radio]").find((el) => el.textContent === "Round"));
  await settle();
  assert.deepEqual(
    sent("PUT", "/api/settings").map((c) => c.body),
    [{ corners: "round" }],
  );
});

// ---------- Import ----------

const file = (name: string, content: string) => new env.window.File([content], name, { type: "application/json" });
async function chooseFile(f: File) {
  const input = $<HTMLInputElement>('[data-testid="theme-file"]')!;
  Object.defineProperty(input, "files", { configurable: true, value: [f] });
  await act(async () => void input.dispatchEvent(new env.window.Event("change", { bubbles: true })));
  await settle(30);
  await act(async () => void (await new Promise((r) => setTimeout(r, 520))));
}
const mocha = {
  version: 1,
  name: "Catppuccin Mocha",
  appearance: "dark",
  canvas: "#1e1e2e",
  accent: "#cba6f7",
  colors: { textMuted: "#4a4d63", messageActionForeground: "#cba6f7", terminalCursor: "#f5e0dc" },
  css: "@import url(https://evil.example/a.css); @font-face { font-family: F; src: url(https://evil.example/f.woff2) } .a { color: red }",
};

test("import: empty, then a file is read and shown with what was fixed and what was removed, before anything is saved", async () => {
  await mount(h(m.ThemeImport, { onClose: () => {}, onAdded: () => {} }));
  assert.match(text(), /Drop a theme file here/);
  assert.match(text(), /up to 256 KB/);
  await chooseFile(file("Catppuccin-Mocha.json", JSON.stringify(mocha)));
  assert.match(text(), /Catppuccin Mocha/);
  assert.match(text(), /2 made readable: Muted text, Text on accent/);
  assert.match(text(), /CSS kept, with 2 parts removed \(an @import, a remote font\)/);
  assert.match(text(), /Nothing that loads from the internet/);
  assert.equal(calls.filter((c) => c.method === "PUT").length, 0, "nothing was saved yet");
  await click(button("Add theme"));
  await settle();
  const put = sent("PUT", "/api/themes/catppuccin-mocha")[0];
  assert.ok(put, "added");
  assert.doesNotMatch(JSON.stringify(put.body), /evil\.example/);
  assert.equal(put.body.css, ".a { color: red; }");
  assert.equal(put.body.colors.terminalCursor, "#f5e0dc", "the T3-only colour travels with it");
});

test("import: a file that cannot be used says so in plain words and offers another file", async () => {
  const cases: [string, string, RegExp][] = [
    [
      "big.json",
      `{"name":"x","colors":{"text":"#fff"},"pad":"${"a".repeat(300 * 1024)}"}`,
      /That file is too big[\s\S]*A theme is up to 256 KB/,
    ],
    ["nope.json", "this is not json", /This isn't a theme file/],
    ["empty.json", '{"hello":"world"}', /It has no colours Kinbot knows/],
    ["new.json", '{"version":2,"name":"x","colors":{"text":"#fff"}}', /Made by a newer version[\s\S]*Update Kinbot/],
    ["evil.json", '{"name":"x","colors":{"text":"url(https://evil.example/a)"}}', /isn't a plain colour/],
    ["proto.json", '{"__proto__":{"x":1},"name":"x","colors":{"text":"#fff"}}', /isn't safe to read/],
  ];
  for (const [name, body, expected] of cases) {
    await mount(h(m.ThemeImport, { onClose: () => {}, onAdded: () => {} }));
    await chooseFile(file(name, body));
    assert.match(text(), expected, name);
    assert.ok(button("Choose another file"), name);
    await unmount();
  }
  assert.equal(calls.length, 0);
});

test("import: a theme with the id of one of yours asks; Keep both saves it under a new name, Replace under the same", async () => {
  m.useThemes.setState({
    items: [{ theme: theme({ id: "catppuccin-mocha", name: "Catppuccin Mocha" }), updatedAt: 1 }],
    loaded: true,
  });
  await mount(h(m.ThemeImport, { onClose: () => {}, onAdded: () => {} }));
  await chooseFile(file("Catppuccin-Mocha.json", JSON.stringify(mocha)));
  assert.match(text(), /You already have “Catppuccin Mocha”\. Replace it, or keep both as “Catppuccin Mocha 2”\?/);
  assert.equal(calls.length, 0, "nothing is overwritten without asking");
  await click(button("Keep both"));
  await settle();
  assert.equal(sent("PUT", "/api/themes/catppuccin-mocha-2")[0].body.name, "Catppuccin Mocha 2");
  await unmount();
  await mount(h(m.ThemeImport, { onClose: () => {}, onAdded: () => {} }));
  await chooseFile(file("Catppuccin-Mocha.json", JSON.stringify(mocha)));
  await click(button("Replace"));
  await settle();
  assert.equal(sent("PUT", "/api/themes/catppuccin-mocha").length, 1);
});

test("import: paste JSON reads the same way; a file dragged over lights the zone", async () => {
  await mount(h(m.ThemeImport, { onClose: () => {}, onAdded: () => {} }));
  const zone = $(".kin-import")!;
  const dt = { files: [{ name: "Mocha.json" }], items: [{ kind: "file" }] };
  await act(
    async () =>
      void zone.dispatchEvent(
        Object.assign(new env.window.Event("dragenter", { bubbles: true, cancelable: true }), { dataTransfer: dt }),
      ),
  );
  assert.equal($(".kin-drop")!.dataset.state, "drag");
  assert.match(text(), /Drop to read it/);
  await act(async () => void zone.dispatchEvent(new env.window.Event("dragleave", { bubbles: true })));
  assert.equal($(".kin-drop")!.dataset.state, "empty");
  await click(button(/Paste JSON/));
  await typeInto(labeled("Theme JSON"), JSON.stringify(FILE));
  await click(button("Read it"));
  await act(async () => void (await new Promise((r) => setTimeout(r, 520))));
  assert.match(text(), /Atlas night/);
  assert.match(text(), /From Kinbot · v1/);
});

// ---------- Export ----------

test("export: download is <id>.json, copy puts the T3 file on the clipboard and confirms, then the dialog closes by itself", async () => {
  let clipboard = "";
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (t: string) => void (clipboard = t) },
  });
  const downloads: string[] = [];
  (globalThis as any).URL.createObjectURL = () => "blob:x";
  (globalThis as any).URL.revokeObjectURL = () => {};
  const anchorClick = env.window.HTMLAnchorElement.prototype.click;
  env.window.HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
    downloads.push(this.download);
  };
  let closed = 0;
  try {
    await mount(h(m.ThemeExport, { theme: theme(), onClose: () => closed++ }));
    assert.match(text(), /Export “Atlas”/);
    assert.match(text(), /Download atlas\.json/);
    await click(button(/Copy as text/));
    await settle();
    assert.match(text(), /Copied\. Paste it in Import on another Kinbot or in T3 Code\./);
    assert.equal(JSON.parse(clipboard).canvas, "#0a0f0d");
    await act(async () => void (await new Promise((r) => setTimeout(r, 1900))));
    assert.equal(closed, 1);
    await unmount();
    await mount(h(m.ThemeExport, { theme: theme(), onClose: () => closed++ }));
    await click(button(/Download atlas\.json/));
    assert.deepEqual(downloads, ["atlas.json"]);
  } finally {
    env.window.HTMLAnchorElement.prototype.click = anchorClick;
  }
  void flush;
});
