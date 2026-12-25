// The finish (docs/design/FINISH.md): the same depth in every theme, one main button, and loading that never flashes and never
// moves what is under it. The pieces are mounted in happy-dom; colours are worked out from the stylesheets (depth.mts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, afterEach, test } from "node:test";
import { contrastRatio } from "../../shared/theme-color.mts";
import { deriveRoles } from "../../shared/theme-derive.mts";
import { PRESET_FACES, type FaceMode } from "../../shared/theme-presets.mts";
import { ROLE_IDS, type RoleValues } from "../../shared/theme-roles.mts";
import { depthOf } from "./depth.mts";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("finish", (path) =>
  [
    `export * from ${path("components/kinbot/finish/index.ts")};`,
    `export { Pill, Switch } from ${path("components/ui.tsx")};`,
    `export { Segmented } from ${path("components/kinbot/SettingsKit.tsx")};`,
    `export { leadColor } from ${path("lib/kinbot/lead.ts")};`,
  ].join("\n"),
);
const { h, mod, click } = env;
const m = mod as any;
after(() => env.close());
afterEach(() => env.unmount());

const $ = (selector: string) => document.querySelector(selector);
const text = () => document.querySelector("main")?.textContent ?? "";
const sleep = (ms: number) => env.act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
const css = readFileSync(new URL("../src/finish.css", import.meta.url), "utf8");

// ---- Depth ----

type Case = { name: string; roles: RoleValues; dark: boolean; own?: readonly string[] };
const presets: Case[] = Object.entries(PRESET_FACES).flatMap(([id, faces]) =>
  (["dark", "light"] as FaceMode[]).flatMap((mode) => {
    const roles = faces[mode];
    return roles ? [{ name: `${id}, ${mode}`, roles, dark: mode === "dark" }] : [];
  }),
);
// Themes a person makes from two colours: a black page, a deep one, a warm paper, a lilac paper.
const owners: Case[] = (
  [
    ["#000000", "#ffffff", "dark"],
    ["#1a1030", "#ff5bd0", "dark"],
    ["#101810", "#7cff00", "dark"],
    ["#33415c", "#88ffdd", "dark"],
    ["#fff8f0", "#c04000", "light"],
    ["#e8e8ff", "#4040ff", "light"],
  ] as const
).map(([canvas, accent, mode]) => ({
  name: `an owner's theme on ${canvas}`,
  roles: deriveRoles(canvas, accent, mode),
  dark: mode === "dark",
  own: ROLE_IDS,
}));

const step = (what: string, ratio: number, least: number) =>
  assert.ok(ratio >= least, `${what} is ${ratio.toFixed(3)}:1, and has to be ${least}`);

for (const { name, roles, dark, own } of [...presets, ...owners])
  test(`every step can be seen: ${name}`, () => {
    const d = depthOf(roles, dark, own);
    if (dark) step("the card over the page", contrastRatio(d.card, d.ground), 1.05);
    step("a control on the card", contrastRatio(d.control, d.card), 1.06);
    step("a tile on the card", contrastRatio(d.tile, d.card), 1.1);
    step("what is filled on the card", contrastRatio(d.fill2, d.card), 1.06);
    step("a card's edge", contrastRatio(d.edge, d.card), 1.22);
    // A tile is lighter than its card on a dark theme, darker on paper: never the other way, which is how Midnight lost it.
    const brighter = (a: typeof d.tile, b: typeof d.tile) => a.r + a.g + a.b > b.r + b.g + b.b;
    assert.equal(brighter(d.tile, d.card), dark, "a tile steps toward the text");
    assert.equal(brighter(d.fill2, d.card), dark, "and so does a filled piece");
    step("words on a tile", contrastRatio(d.text, d.tile), 4.5);
    step("a row's quiet line", contrastRatio(d.detail, d.card), 4.5);
    step("a quiet line on a control", contrastRatio(d.detail, d.control), 4.2);
  });

test("the finish writes no colour of its own: only the theme's, black and white", () => {
  const rules = css.replaceAll(/\/\*[\s\S]*?\*\//g, "");
  const literal = [...rules.matchAll(/#[0-9a-f]{3,8}\b/gi)]
    .map(([hex]) => hex)
    .filter((hex) => !/^#(?:000|fff)$/.test(hex));
  assert.deepEqual(literal, []);
});

// ---- One main button ----

test("the app's main button wears the main bot's colour, and the theme's when the accent is neutral", () => {
  const bots = { a: { primary: false, color: "orange" }, b: { primary: true, color: "#123456" } };
  assert.equal(m.leadColor(bots, "bot"), "#123456");
  assert.equal(m.leadColor(bots, undefined), "#123456");
  assert.equal(m.leadColor(bots, "black"), null);
  assert.equal(m.leadColor({}, "bot"), null);
  assert.match(css, /--action: var\(--lead, var\(--pill\)\)/);
});

test("a button's look is one class and its kind, so a kind has one look everywhere", async () => {
  await env.mount(
    h(
      "div",
      null,
      ...["primary", "soft", "tonal", "ghost", "danger"].map((variant) =>
        h(m.Pill, { key: variant, variant }, variant),
      ),
    ),
  );
  const buttons = [...document.querySelectorAll("button")];
  assert.deepEqual(
    buttons.map((button) => [button.className.trim(), button.dataset.pill]),
    ["primary", "soft", "tonal", "ghost", "danger"].map((variant) => ["kf-btn", variant]),
  );
  for (const button of buttons) assert.ok(css.includes(`.kf-btn[data-pill="${button.dataset.pill}"]`));
});

// ---- The pieces ----

test("a card says what it is in, and only one that does something is a button", async () => {
  let pressed = 0;
  await env.mount(
    h(
      "div",
      null,
      h(m.Card, { id: "plain" }, "a"),
      h(m.Card, { id: "app", tint: "#ff0000", tone: "warn" }, "b"),
      h(m.Card, { id: "choice", selected: true, onClick: () => pressed++ }, "c"),
    ),
  );
  assert.equal($("#plain")!.tagName, "DIV");
  assert.ok(!$("#plain")!.hasAttribute("data-press"));
  const app = $("#app") as HTMLElement;
  assert.equal(app.style.getPropertyValue("--tint"), "#ff0000");
  assert.ok(app.hasAttribute("data-glow"));
  assert.equal(app.dataset.tone, "warn");
  const choice = $("#choice") as HTMLElement;
  assert.equal(choice.tagName, "BUTTON");
  assert.equal(choice.getAttribute("type"), "button");
  assert.ok(choice.hasAttribute("data-selected"));
  await click(choice);
  assert.equal(pressed, 1);
});

test("a row with something to open is one button with a chevron; a row with a control is not", async () => {
  let opened = 0;
  await env.mount(
    h(
      m.Rows,
      null,
      h(m.Row, { id: "open", title: "Filesystem", detail: "On this computer", onClick: () => opened++ }),
      h(m.Row, { id: "plain", title: "Language", end: h("select", null) }),
    ),
  );
  assert.equal($("#open")!.tagName, "BUTTON");
  assert.equal(document.querySelectorAll("#open .kf-row-chevron").length, 1);
  await click($("#open"));
  assert.equal(opened, 1);
  assert.equal($("#plain")!.tagName, "DIV");
  assert.equal(document.querySelectorAll("#plain .kf-row-chevron").length, 0);
  assert.equal(document.querySelectorAll("#plain > .kf-row-end > select").length, 1);
});

test("a meter reads as a meter, and stays between 0 and 100", async () => {
  await env.mount(h(m.Meter, { value: 140, name: "Claude's plan", label: "100% left", tone: "warn" }));
  const meter = $('[role="meter"]')!;
  assert.equal(meter.getAttribute("aria-valuenow"), "100");
  assert.equal(meter.getAttribute("aria-label"), "Claude's plan");
  assert.match(text(), /100% left/);
});

test("the arrows move in a segmented control and go round", async () => {
  const picked: string[] = [];
  await env.mount(
    h(m.Segmented, {
      label: "Level",
      value: "full",
      options: [
        ["ask", "Ask"],
        ["full", "Full"],
      ],
      onChange: (id: string) => picked.push(id),
    }),
  );
  const group = $('[role="radiogroup"]')!;
  for (const key of ["ArrowRight", "ArrowLeft"])
    await env.act(async () => {
      group.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    });
  assert.deepEqual(picked, ["ask", "ask"]);
});

test("an error says what to do, out loud, with a way to try again", async () => {
  let tries = 0;
  await env.mount(
    h(m.ErrorNote, { title: "Couldn't read it", onRetry: () => tries++ }, "Kinbot's engine didn't answer."),
  );
  assert.equal($('[role="alert"]')!.querySelectorAll("button").length, 1);
  await click($('[role="alert"] button'));
  assert.equal(tries, 1);
});

// ---- Loading ----

const shapes = () => document.querySelector("#shapes")?.parentElement ?? null;
const gate = (loading: boolean) =>
  h(m.Loading, { loading, skeleton: h("i", { id: "shapes" }) }, () => h("b", { id: "real" }, "Atlas"));

test("what comes at once is drawn at once, with no shapes", async () => {
  await env.mount(gate(false));
  assert.ok(!shapes());
  assert.equal($("#real")!.textContent, "Atlas");
  assert.ok(!$("#real")!.parentElement!.hasAttribute("data-arriving"), "nothing to fade from");
});

test("what comes within 150 ms shows no shapes either; their room is held meanwhile", async () => {
  await env.mount(gate(true));
  assert.ok(shapes()!.hasAttribute("data-waiting"), "held, unseen");
  assert.ok(!$("#real"));
  await sleep(40);
  await env.render(gate(false));
  assert.ok(!shapes());
  assert.equal($("#real")!.textContent, "Atlas");
});

test("slower than that, the shapes show, stay a moment, and give way to the real thing", async () => {
  await env.mount(gate(true));
  await sleep(190);
  assert.ok(shapes()!.hasAttribute("data-shown"));
  assert.equal(shapes()!.getAttribute("role"), "status");
  assert.ok(shapes()!.getAttribute("aria-label"), "a screen reader hears that it loads");
  await env.render(gate(false));
  assert.ok(shapes()!.hasAttribute("data-shown"), "shown for a moment at least");
  assert.ok(!$("#real"));
  await sleep(320);
  assert.ok(shapes()!.hasAttribute("data-leaving"), "then both cross");
  assert.ok($("#real")!.parentElement!.hasAttribute("data-arriving"));
  await sleep(220);
  assert.ok(!shapes());
  assert.equal($("#real")!.textContent, "Atlas");
});

test("the shapes of a list are as many as last time, and only the number is kept", async () => {
  localStorage.setItem("kinbot.shape.test.apps", "4");
  const Probe = ({ value }: { value?: number }) => h("p", null, String(m.useRemembered("test.apps", value, 2)));
  await env.mount(h(Probe, {}));
  assert.equal(text(), "4");
  await env.render(h(Probe, { value: 6 }));
  assert.equal(text(), "6");
  assert.equal(localStorage.getItem("kinbot.shape.test.apps"), "6");
  localStorage.setItem("kinbot.shape.test.apps", "nonsense");
  await env.unmount();
  await env.mount(h(Probe, {}));
  assert.equal(text(), "2", "a number nobody can read is a guess");
});

test("a late block's room is closed at first and opens; one that is there from the start just is", async () => {
  await env.mount(h(m.Slot, { open: true }, "Needs you"));
  assert.ok(!$(".kf-slot")!.hasAttribute("data-closed"));
  await env.unmount();
  await env.mount(h(m.Slot, { open: false }, "Needs you"));
  assert.ok(!$(".kf-slot"), "nothing there, nothing drawn");
  await env.render(h(m.Slot, { open: true }, "Needs you"));
  assert.ok($(".kf-slot")!.hasAttribute("data-closed"));
  await sleep(80);
  assert.ok(!$(".kf-slot")!.hasAttribute("data-closed"), "then it opens");
  assert.match(text(), /Needs you/);
  await env.render(h(m.Slot, { open: false }, "Needs you"));
  assert.ok($(".kf-slot")!.hasAttribute("inert"), "out of reach while it closes");
  await sleep(320);
  assert.ok(!$(".kf-slot"));
});

test("with less motion asked for, nothing here moves", () => {
  // The fade at a pane's edge is drawn by how far it is scrolled, not by time: nothing in it moves by itself.
  const timed = css.replace(/@supports \(animation-timeline: scroll\(self\)\) \{[\s\S]*?\n  \}\n/, "");
  assert.ok(timed.length < css.length);
  const moving = timed.slice(timed.indexOf("/* ---- 14. Motion"));
  const before = timed.slice(0, timed.indexOf("/* ---- 14. Motion"));
  assert.ok(!/\banimation(?:-name)?:/.test(before), "every animation is in the motion part");
  const allowed = moving.indexOf("@media (prefers-reduced-motion: no-preference)");
  assert.ok(allowed >= 0);
  assert.ok(!/^\s*animation:/m.test(moving.slice(0, allowed)), "and behind the person's choice");
});

test("a group of rows is no size container: Chrome leaves one at no height when a shape in it is replaced", () => {
  const group = css.slice(css.indexOf("  .kf-rows {"), css.indexOf("  .kf-rows > * {"));
  assert.ok(group.includes("display: grid"), "the rule is here");
  assert.ok(!/container(?:-type)?:/.test(group));
  assert.match(css, /\.kf-narrow \{\s*container:/, "what scrolls is the one to measure");
});
