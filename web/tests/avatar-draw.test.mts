// Avatar editor · Draw (delivery 8, frame "07 · Modal · Avatar editor · Draw"). The real avatar editor mounted in
// happy-dom with the drawing controls the editor is given: "+" opens the Draw view in the same dialog, a description
// starts a drawing, the options are cards (drawing, ready, couldn't), Use this face saves the chosen one, Back returns.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, afterEach, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("avatar-draw", (path) =>
  [
    `export { AvatarEditorDialog } from ${path("components/AvatarEditor.tsx")};`,
    `export { optionCards, pickedOption, readyCount } from ${path("lib/kinbot/avatarDraw.ts")};`,
  ].join("\n"),
);
const { h, click, typeInto, buttonNamed } = env;
const { AvatarEditorDialog, optionCards, pickedOption, readyCount } = env.mod as any;
const css = await readFile(new URL("../src/foundations.css", import.meta.url), "utf8");
after(() => env.close());

const look = (id: string, name: string) => ({
  version: 1,
  id,
  name,
  body: { path: "M50 10 C72 10 88 22 88 38 C88 70 70 90 50 90 C30 90 12 70 12 38 C12 22 28 10 50 10 Z" },
  eyes: { x: 50, y: 50, spacing: 15, scale: 1 },
});
const ready = (id: string, name: string) => ({ status: "ready", thread: { id }, definition: look(id, name) });
const drawing = (thread: string) => ({ status: "drawing", thread: { id: thread } });
const failed = (thread: string) => ({
  status: "failed",
  thread: { id: thread },
  error: "The model finished without an avatar.",
});

let current: any;
let started: string[];
let discarded: number;
let changed: number;
let saved: any[];
const controls = (over: Record<string, unknown> = {}) => ({
  drawing: current,
  start: (text: string) => started.push(text),
  retry() {},
  discard: () => void discarded++,
  model: "GPT-image",
  changeModel: () => void changed++,
  botName: "Casa",
  ...over,
});
beforeEach(() => {
  current = null;
  started = [];
  discarded = 0;
  changed = 0;
  saved = [];
});
afterEach(() => env.unmount());

const initial = { shape: "squircle", color: "cyan", material: "flat", avatarImage: null, avatarDefinition: null };
let save: (draft: unknown) => Promise<void>;
const open = async (over: Record<string, unknown> = {}) => {
  save = async (draft) => void saved.push(draft);
  await env.mount(
    h(AvatarEditorDialog, {
      initial,
      draw: controls(over),
      onSave: (draft: unknown) => save(draft),
      onClose: () => {},
    }),
  );
};
const view = async (over: Record<string, unknown> = {}) => {
  await open(over);
  await click(document.querySelector('[aria-label="Draw a new object"]') ?? buttonNamed("Open"));
};
const dialog = () => document.querySelector<HTMLElement>("[data-bot-modal]")!;
const cards = () => [...document.querySelectorAll<HTMLElement>(".kin-draw-card")];

test("+ opens the Draw view in the same dialog, named for the bot", async () => {
  await open();
  const before = dialog();
  await click(document.querySelector('[aria-label="Draw a new object"]'));
  assert.ok(dialog() === before, "it is the same dialog");
  assert.match(dialog().textContent!, /Draw a face for Casa/);
  assert.match(
    document.querySelector(".kin-modal-note")!.textContent!,
    /Describe it\. A model draws 3 options in Casa's colour; eyes and moods are added for you\./,
  );
  assert.ok(document.querySelector('input[aria-label="Describe the new object"]'));
  assert.ok(buttonNamed("Draw it"));
});

test("before anything is drawn it names the model, with a way to change it", async () => {
  await view();
  assert.ok(document.querySelector(".avatar-draw-model")!.textContent === "Drawn with GPT-image · Change");
  await click(buttonNamed("Change"));
  assert.ok(changed === 1);
  assert.ok(buttonNamed("Use this face")!.disabled, "nothing to use yet");
  assert.ok(!document.querySelector(".kin-draw-options"), "no cards before a drawing");
});

test("a description starts a drawing, and nothing starts without one", async () => {
  await view();
  assert.ok(buttonNamed("Draw it")!.disabled);
  await typeInto(document.querySelector('input[aria-label="Describe the new object"]'), "  a little house  ");
  await click(buttonNamed("Draw it"));
  assert.deepEqual(started, ["a little house"]);
});

test("while it draws the options are placeholders, then cards, with how many are ready", async () => {
  current = { description: "a house", options: [] };
  await view();
  assert.ok(cards().length === 3 && cards().every((card) => card.hasAttribute("data-pending")));
  assert.ok(buttonNamed("Draw again")!.disabled, "it does not start a second drawing over the first");
  assert.ok(buttonNamed("Stop"));
  await env.unmount();
  current = { description: "a house", options: [ready("o1", "House"), drawing("t2"), failed("t3")] };
  await view();
  assert.deepEqual(
    cards().map((card) =>
      card.hasAttribute("data-ready") ? "ready" : card.hasAttribute("data-failed") ? "failed" : "pending",
    ),
    ["ready", "pending", "failed"],
  );
  assert.match(
    document.querySelector(".avatar-draw-model")!.textContent!,
    /Drawn with GPT-image · 1 of 3 ready · Change/,
  );
  assert.match(cards()[2].textContent!, /Couldn't draw it/);
  assert.ok(
    (document.querySelector('input[aria-label="Describe the new object"]') as HTMLInputElement).value === "a house",
  );
});

test("the first ready option is chosen, another can be picked, and Use this face uses it", async () => {
  current = { description: "a house", options: [ready("o1", "House"), ready("o2", "Tower")] };
  await view();
  assert.deepEqual(
    cards().map((card) => card.getAttribute("aria-pressed")),
    ["true", "false"],
  );
  await click(cards()[1]);
  assert.deepEqual(
    cards().map((card) => card.getAttribute("aria-pressed")),
    ["false", "true"],
  );
  await click(buttonNamed("Use this face"));
  assert.ok(saved.length === 1 && saved[0].avatarDefinition.id === "o2" && saved[0].material === "flat");
});

test("Use this face saves the drawing into the avatar and returns to the editor", async () => {
  current = { description: "a house", options: [ready("o1", "House")] };
  await view();
  await click(buttonNamed("Use this face"));
  await env.act(async () => void (await new Promise((resolve) => setTimeout(resolve, 10))));
  assert.ok(saved.length === 1 && saved[0].avatarDefinition.id === "o1", "the choice was saved");
  assert.ok(discarded === 1, "the job is cleared");
  assert.match(dialog().textContent!, /Avatar|Drawn by your Bots/);
  assert.ok(!document.querySelector(".kin-draw-prompt"), "back on the editor");
});

test("a drawing that can't be used says why and stays", async () => {
  current = { description: "a house", options: [ready("o1", "House")] };
  await view();
  save = async () => {
    throw new Error("Avatar storage unavailable");
  };
  await click(buttonNamed("Use this face"));
  assert.match(document.querySelector('[role="alert"]')!.textContent!, /Avatar storage unavailable/);
  assert.ok(document.querySelector(".kin-draw-prompt"));
});

test("when every option failed it says so and offers Draw again", async () => {
  current = { description: "a house", options: [failed("t1"), failed("t2")] };
  await view();
  assert.match(
    document.querySelector('[role="alert"]')!.textContent!,
    /Couldn't draw “a house”: The model finished without an avatar\./,
  );
  assert.ok(!buttonNamed("Draw again")!.disabled);
  assert.ok(buttonNamed("Use this face")!.disabled);
});

test("Back returns to the editor with the drawing still going", async () => {
  current = { description: "a house", options: [drawing("t1"), drawing("t2")] };
  await view();
  await click(buttonNamed("Back", dialog()));
  assert.ok(!document.querySelector(".kin-draw-prompt"));
  assert.ok(discarded === 0, "Back does not throw the drawing away");
  assert.ok(document.querySelector(".avatar-draw-card"), "its card is on the editor");
});

test("a drawing in progress offers Open on the editor's card", async () => {
  current = { description: "a house", options: [drawing("t1")] };
  await open();
  await click(buttonNamed("Open", document.querySelector(".avatar-draw-card")!));
  assert.match(dialog().textContent!, /Draw a face for Casa/);
});

test("which cards a drawing shows follows its options", () => {
  assert.ok(optionCards([], 3).length === 3 && optionCards([], 0).length === 0);
  const options = [drawing("a"), ready("b", "B"), failed("c")];
  assert.deepEqual(
    optionCards(options, 3).map((card: any) => card.kind),
    ["pending", "ready", "failed"],
  );
  assert.ok(readyCount(options) === 1);
  assert.ok(pickedOption(options, 0).thread.id === "b", "the first ready one when the chosen is not ready");
  assert.ok(pickedOption([drawing("a")], 0) === null);
});

test("the stylesheet makes the options cards and the choice a ring", () => {
  for (const rule of [".kin-draw-card", ".kin-draw-options", ".kin-draw-go", '.kin-draw-card[aria-pressed="true"]'])
    assert.ok(css.includes(rule), `${rule} is styled`);
});
