// The one modal system (front 1 of the design audit): a shared footer, 36 px buttons with radius 8, the display face on
// titles, no focus ring on open, and the confirm dialogs on the same footer. The real components are mounted in happy-dom;
// the stylesheet is read as text (happy-dom lays nothing out). No assertion compares a DOM element itself (a failing one once
// used 12 GB): they read text, attributes and counts.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, afterEach, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

type Mod = {
  Modal: unknown;
  Pill: unknown;
  ModalFooter: unknown;
  FullAccessConfirm: unknown;
  DeleteChatsDialog: unknown;
  AccessPerBot: unknown;
  useApp: { setState: (patch: object) => void };
  openingFocus: (elements: HTMLElement[]) => HTMLElement | null;
};
const env = await moduleEnv<Mod>(
  "modal-system",
  (path) => `export { Modal, Pill } from ${path("components/ui.tsx")};
             export { ModalFooter } from ${path("components/kinbot/ModalFooter.tsx")};
             export { FullAccessConfirm, AccessPerBot } from ${path("components/kinbot/AccessLevel.tsx")};
             export { DeleteChatsDialog } from ${path("components/kinbot/DeleteChats.tsx")};
             export { openingFocus } from ${path("lib/kinbot/modalFocus.ts")};
             export { useApp } from ${path("store.ts")};`,
);
const { h, mod } = env;
const css = await readFile(new URL("../src/foundations.css", import.meta.url), "utf8");
const finish = await readFile(new URL("../src/finish.css", import.meta.url), "utf8");
after(async () => {
  await env.close();
});
afterEach(async () => {
  await env.unmount();
});
beforeEach(() => {
  mod.useApp.setState({ bots: {}, settings: { autoReview: true, rules: { alwaysAsk: [] } }, toast: null });
});

/** The declarations of the first rule whose selector is exactly `selector`. */
const rule = (selector: string) => {
  const start = css.indexOf(`\n${selector} {`);
  assert.ok(start >= 0, `${selector} is styled`);
  return css.slice(start, css.indexOf("}", start));
};
const el = (html: string) => {
  const host = document.createElement("div");
  host.innerHTML = html;
  return host.firstElementChild as HTMLElement;
};
const bot = (slug: string, name: string, extra: object = {}) => ({
  slug,
  name,
  projectId: `p-${slug}`,
  mainThreadId: `${slug}-main`,
  shape: "ball",
  color: "green",
  ...extra,
});
const checked = (name: string) =>
  [...group(name).querySelectorAll('[role="radio"]')]
    .filter((radio) => radio.getAttribute("aria-checked") === "true")
    .map((radio) => radio.textContent!.trim());
const group = (name: string) => document.querySelector(`[role="radiogroup"][aria-label="${name}'s access"]`)!;
const names = (name: string) =>
  [...group(name).querySelectorAll('[role="radio"][aria-checked="true"]')].map((radio) =>
    radio.getAttribute("aria-label"),
  );
const dialogs = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')];

test("a button is 36 px with radius 10, not the 32 px round pill", async () => {
  await env.mount(h(mod.Pill, { variant: "soft" }, "Sign in"));
  const classes = document.querySelector("button")!.className.split(/\s+/);
  assert.ok(classes.includes("kf-btn"));
  const look = finish.slice(finish.indexOf("  .kf-btn {"));
  assert.match(look.slice(0, look.indexOf("}")), /height: 36px;[\s\S]*border-radius: 10px;/);
});

test("the footer is one bar: the note on the left, the actions after it, with a hairline above and right-aligned", async () => {
  await env.mount(
    h(
      mod.ModalFooter,
      { note: "Sign-ins stay on this machine" },
      h(mod.Pill, { variant: "soft" }, "Cancel"),
      h(mod.Pill, null, "Save"),
    ),
  );
  const bar = document.querySelector(".kin-modal-foot")!;
  assert.deepEqual(
    [...bar.children].map((child) => child.textContent),
    ["Sign-ins stay on this machine", "Cancel", "Save"],
  );
  assert.ok(bar.children[0].classList.contains("kin-modal-foot-note"));
  const declarations = rule(".kin-modal-foot");
  assert.match(declarations, /border-top: 1px solid var\(--border\)/, "the hairline above");
  assert.match(declarations, /justify-content: flex-end/, "the actions on the right");
  assert.match(declarations, /padding: 13px 20px/);
});

test("a footer with no note is only its actions", async () => {
  await env.mount(h(mod.ModalFooter, null, h(mod.Pill, null, "Done")));
  assert.equal(document.querySelectorAll(".kin-modal-foot-note").length, 0);
  assert.equal(document.querySelector(".kin-modal-foot")!.children.length, 1);
});

test("a dialog opens on its first field, and on the panel when it has none: never on × or the primary button", async () => {
  await env.mount(
    h(mod.Modal, { onClose() {}, title: "What's new" }, h("div", null, h("button", { type: "button" }, "Got it"))),
  );
  const panel = dialogs()[0];
  assert.ok(document.activeElement === panel, "the panel has focus");
  assert.ok(!document.activeElement!.matches("button"), "no button, so no ring");
  await env.unmount();
  await env.mount(
    h(
      mod.Modal,
      { onClose() {}, title: "Rename" },
      h("div", null, h("button", { type: "button" }, "Pick"), h("input", { "aria-label": "Name" })),
    ),
  );
  assert.equal(document.activeElement!.getAttribute("aria-label"), "Name", "the field takes focus");
});

test("openingFocus skips buttons and checkboxes and finds the first text field", () => {
  const button = el("<button>Close</button>");
  const box = el('<input type="checkbox">');
  const text = el('<input type="text">');
  assert.ok(mod.openingFocus([button, box, text]) === text);
  assert.ok(mod.openingFocus([button, box]) === null);
  assert.ok(mod.openingFocus([el("<textarea></textarea>")]) !== null);
});

test("the panel itself draws no focus ring, and a modal title is in the display face at every width", () => {
  assert.match(rule(".kin-modal:focus"), /outline: none/);
  assert.match(rule(".kin-modal > .bot-modal-header > .bot-modal-title"), /Bricolage Grotesque/);
  assert.match(rule(".kin-modal-title"), /Bricolage Grotesque/);
});

test("Full access ends in the shared footer: the note, Cancel outlined, and the amber action with its icon", async () => {
  await env.mount(h(mod.FullAccessConfirm, { bot: { name: "Atlas" }, onClose() {}, onConfirm() {} }));
  const panel = dialogs()[0];
  const bar = panel.querySelector(":scope > .kin-modal-foot")!;
  assert.ok(bar, "the footer is the panel's own last child, not a row inside the body");
  assert.match(bar.querySelector(".kin-modal-foot-note")!.textContent!, /Change anytime in Atlas › Permissions/);
  const buttons = [...bar.querySelectorAll("button")];
  assert.deepEqual(
    buttons.map((button) => button.textContent!.trim()),
    ["Cancel", "Give full access"],
  );
  assert.equal(buttons[0].getAttribute("data-pill"), "soft", "Cancel is the outlined one");
  assert.ok(buttons[1].querySelector("svg"), "the shield icon");
  assert.ok(buttons[1].className.includes("bg-warn"));
});

test("Delete forever ends in the shared footer with its trash icon and 'This can't be undone'", async () => {
  await env.mount(
    h(mod.DeleteChatsDialog, { titles: ["floripa"], botName: "Atlas", onClose() {}, onDelete: async () => {} }),
  );
  const bar = dialogs()[0].querySelector(":scope > .kin-modal-foot")!;
  assert.ok(bar);
  assert.match(bar.querySelector(".kin-modal-foot-note")!.textContent!, /This can't be undone/);
  const remove = env.buttonNamed(/Delete forever/, bar)!;
  assert.equal(remove.getAttribute("data-pill"), "danger");
  assert.ok(remove.querySelector("svg"), "the trash icon");
  assert.equal(env.buttonNamed("Cancel", bar)!.getAttribute("data-pill"), "soft");
});

test("Settings → Permissions: a bot on the default has its effective level selected and marked default", async () => {
  mod.useApp.setState({
    bots: { atlas: bot("atlas", "Atlas"), dev: bot("dev", "Dev", { accessLevel: "full-access" }) },
  });
  await env.mount(h(mod.AccessPerBot));
  // The segment shows the short word; the name a screen reader hears says it is the default, and so does the line under the bot's.
  assert.deepEqual(checked("Atlas"), ["Review"], "the default level is selected");
  assert.match(document.querySelector(".kin-bot-row")!.textContent!, /Default · Auto-review/);
  assert.deepEqual(names("Atlas"), ["Auto-review is the default"]);
  assert.deepEqual(checked("Dev"), ["Full"], "a level of its own is selected and is not 'default'");
  assert.deepEqual(names("Dev"), ["Full access"]);
});

test("a bare dialog adds no head of its own: the caller draws the title and the ×", async () => {
  await env.mount(h(mod.Modal, { onClose() {}, label: "Make a new bot", bare: true }, h("h2", null, "Make a new bot")));
  const panel = dialogs()[0];
  assert.equal(panel.querySelectorAll('button[aria-label="Close"]').length, 0, "no × from the shell");
  assert.equal(panel.querySelectorAll(".bot-mobile-only-header").length, 0);
  await env.unmount();
  await env.mount(h(mod.Modal, { onClose() {}, label: "Make a new bot" }, h("h2", null, "Make a new bot")));
  assert.equal(
    dialogs()[0].querySelectorAll('button[aria-label="Close"]').length,
    1,
    "without bare the shell keeps its own",
  );
});
