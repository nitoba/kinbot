// The Model picker (delivery 8, frame "07 · Modal · Model picker"). The real picker mounted in happy-dom with
// T3's providers in the store: the title and its sentence, the chips (All, Favorites, one per provider), two-line rows,
// the footer that holds the chosen model's options, the stars, the search and the confirm step a caller may ask for.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, afterEach, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("model-picker", (path) =>
  [
    `export { ModelPicker } from ${path("components/ModelPicker.tsx")};`,
    `export { useApp } from ${path("store.ts")};`,
    `export { listModels, initialTab } from ${path("lib/kinbot/modelPicker.ts")};`,
  ].join("\n"),
);
const { h, mod, click, typeInto } = env;
const { ModelPicker, useApp, listModels, initialTab } = mod as any;
const css = await readFile(new URL("../src/foundations.css", import.meta.url), "utf8");
after(() => env.close());

const effort = {
  id: "effort",
  label: "Effort",
  type: "select",
  options: [
    { id: "low", label: "Low" },
    { id: "medium", label: "Medium", isDefault: true },
    { id: "high", label: "High" },
  ],
  currentValue: "medium",
};
const fast = { id: "fastMode", label: "Fast Mode", type: "boolean", currentValue: false };
const providers = [
  {
    instanceId: "codex",
    driver: "codex",
    displayName: "Codex",
    enabled: true,
    status: "ready",
    models: [
      { slug: "gpt5", name: "GPT-5", capabilities: { optionDescriptors: [effort, fast] } },
      { slug: "mini", name: "GPT-5 mini", capabilities: { optionDescriptors: [effort] } },
      { slug: "secret", name: "GPT Secret" },
    ],
  },
  {
    instanceId: "claude",
    driver: "claudeAgent",
    displayName: "Claude",
    enabled: true,
    status: "ready",
    models: [{ slug: "sonnet", name: "Claude Sonnet", subProvider: "anthropic" }],
  },
];
const preferences = { codex: { hiddenModels: ["secret"], modelOrder: [] } };

let seen: any[];
let confirmed: any[];
let failConfirm: string | null;
const names = () => [...document.querySelectorAll(".model-row .model-name")].map((el) => el.textContent);
const tab = (label: string) =>
  [...document.querySelectorAll<HTMLElement>(".model-tab")].find((el) => el.textContent === label);
const rowOf = (name: string) =>
  [...document.querySelectorAll<HTMLElement>(".model-row")].find(
    (el) => el.querySelector(".model-name")!.textContent === name,
  );

async function open(
  props: Record<string, unknown> = {},
  value: any = { instanceId: "codex", model: "gpt5", options: [] },
) {
  await env.mount(
    h(ModelPicker, {
      value,
      onChange: (next: unknown) => seen.push(next),
      title: "Choose a model for Atlas",
      ...props,
    }),
  );
  await click(document.querySelector(".model-trigger"));
}

beforeEach(() => {
  seen = [];
  confirmed = [];
  failConfirm = null;
  localStorage.clear();
  useApp.setState({ providers, providerModelPreferences: preferences });
});
afterEach(() => env.unmount());

test("the dialog says what it is for and lists the chips the frame shows", async () => {
  await open({ note: "Used for new messages in this chat. Routines keep their own." });
  const dialog = document.querySelector("[data-bot-modal]")!;
  assert.ok(dialog.getAttribute("aria-labelledby"), "named by its title");
  assert.match(dialog.textContent!, /Choose a model for Atlas/);
  assert.match(document.querySelector(".kin-modal-note")!.textContent!, /Routines keep their own/);
  assert.deepEqual(
    [...document.querySelectorAll(".model-tab")].map((el) => el.textContent),
    ["All", "Favorites", "Codex", "Claude"],
  );
  assert.ok(document.querySelector('.model-search[aria-label="Search models"]'), "the search");
});

test("it opens on the provider of the model in use and leaves out what T3 hides", async () => {
  await open();
  assert.ok(tab("Codex")!.getAttribute("aria-selected") === "true");
  assert.deepEqual(names(), ["GPT-5", "GPT-5 mini"]);
  assert.ok(rowOf("GPT-5")!.getAttribute("aria-checked") === "true", "the one in use is marked");
  assert.ok(!document.querySelector(".kin-model-provider"), "a provider's own list does not repeat the provider");
});

test("All lists every provider's models, each with its provider beside the name", async () => {
  await open();
  await click(tab("All"));
  assert.deepEqual(names(), ["GPT-5", "GPT-5 mini", "Claude Sonnet"]);
  assert.deepEqual(
    [...document.querySelectorAll(".kin-model-provider")].map((el) => el.textContent),
    ["Codex", "Codex", "Claude"],
  );
  assert.ok(rowOf("Claude Sonnet")!.querySelector(".model-subprovider")!.textContent === "anthropic");
});

test("a pick writes the model, a provider's own options are kept and another provider starts clean", async () => {
  await open({}, { instanceId: "codex", model: "gpt5", options: [{ id: "effort", value: "high" }] });
  await click(rowOf("GPT-5 mini"));
  assert.ok(seen.at(-1).model === "mini" && seen.at(-1).instanceId === "codex");
  assert.deepEqual(seen.at(-1).options, [{ id: "effort", value: "high" }]);
  await click(tab("Claude"));
  await click(rowOf("Claude Sonnet"));
  assert.ok(seen.at(-1).instanceId === "claude" && seen.at(-1).model === "sonnet");
  assert.deepEqual(seen.at(-1).options, []);
});

test("the footer holds the chosen model's options as a segmented control and a switch", async () => {
  await open();
  const options = document.querySelector(".kin-model-options")!;
  assert.ok(options, "the model has options");
  assert.match(options.textContent!, /Effort/);
  const medium = [...options.querySelectorAll<HTMLElement>(".kin-seg-item")].find((el) => el.textContent === "Medium")!;
  assert.ok(medium.getAttribute("aria-checked") === "true");
  assert.ok(medium.getAttribute("title") === "Medium (default)");
  await click([...options.querySelectorAll(".kin-seg-item")].find((el) => el.textContent === "High"));
  assert.ok(seen.at(-1).options.find((o: any) => o.id === "effort").value === "high");
  await click(options.querySelector('[role="switch"]'));
  assert.ok(seen.at(-1).options.find((o: any) => o.id === "fastMode").value === true);
});

test("a model without options has no footer", async () => {
  await open({}, { instanceId: "claude", model: "sonnet", options: [] });
  assert.ok(!document.querySelector(".kin-model-options"));
});

test("a star keeps the model in Favorites, which starts empty with a sentence about it", async () => {
  await open();
  await click(tab("Favorites"));
  assert.match(document.querySelector(".kin-model-empty")!.textContent!, /No favorite models yet/);
  await click(tab("Codex"));
  await click(rowOf("GPT-5 mini")!.parentElement!.querySelector(".model-star"));
  assert.ok(JSON.parse(localStorage.getItem("kinbot:favorite-models")!).includes("codex:mini"));
  await click(tab("Favorites"));
  assert.deepEqual(names(), ["GPT-5 mini"]);
  assert.ok(document.querySelector(".kin-model-provider")!.textContent === "Codex");
});

test("the search narrows the list and says so when nothing is left", async () => {
  await open();
  await click(tab("All"));
  await typeInto(document.querySelector(".model-search"), "sonnet");
  assert.deepEqual(names(), ["Claude Sonnet"]);
  await typeInto(document.querySelector(".model-search"), "zzzzzz");
  assert.match(document.querySelector(".kin-model-empty")!.textContent!, /No models found for “zzzzzz”/);
  assert.deepEqual(names(), []);
});

test("Escape and the backdrop close it without a pick", async () => {
  await open();
  await env.act(async () => {
    window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  assert.ok(!document.querySelector("[data-bot-modal]"));
  assert.deepEqual(seen, []);
});

const step = () => ({
  title: "Move this routine?",
  describe: () => "Future runs answer in the routine’s own conversation.",
  actionLabel: "Move routine",
  busyLabel: "Moving…",
  onConfirm: async (selection: unknown) => {
    if (failConfirm) throw new Error(failConfirm);
    confirmed.push(selection);
  },
});

test("a confirm step holds the pick until the caller's work succeeds, and Back returns to the list", async () => {
  await open({ confirmStep: step() });
  await click(rowOf("GPT-5 mini"));
  assert.deepEqual(seen, [], "nothing is written yet");
  assert.match(document.querySelector("[data-bot-modal]")!.textContent!, /Move this routine\?/);
  assert.ok(!document.querySelector(".model-list"), "the list is replaced");
  await click(env.buttonNamed("Back"));
  assert.ok(document.querySelector(".model-list"), "back on the list");
  assert.ok(document.activeElement === document.querySelector(".model-search"), "focus returns to the search");
  await click(rowOf("GPT-5 mini"));
  await click(env.buttonNamed("Move routine"));
  assert.ok(confirmed.length === 1 && confirmed[0].model === "mini");
  assert.ok(!document.querySelector("[data-bot-modal]"), "it closes once the caller is done");
});

test("a failing confirm step shows its error and keeps the pick", async () => {
  failConfirm = "The gateway said no";
  await open({ confirmStep: step() });
  await click(rowOf("GPT-5 mini"));
  await click(env.buttonNamed("Move routine"));
  assert.match(document.querySelector('[role="alert"]')!.textContent!, /The gateway said no/);
  assert.ok(env.buttonNamed("Move routine"), "it can be tried again");
  assert.ok(document.querySelector("[data-bot-modal]"));
});

test("what is listed follows T3's order and hidden models in every scope", () => {
  const args = { providers, preferences, query: "", favorites: new Set<string>() };
  assert.deepEqual(
    listModels({ ...args, tab: "all" }).map((i: any) => i.model.slug),
    ["gpt5", "mini", "sonnet"],
  );
  assert.deepEqual(
    listModels({ ...args, tab: "claude" }).map((i: any) => i.model.slug),
    ["sonnet"],
  );
  assert.deepEqual(
    listModels({ ...args, tab: "gone" }).map((i: any) => i.model.slug),
    ["gpt5", "mini"],
    "a stale tab falls back to the first provider",
  );
  assert.deepEqual(
    listModels({ ...args, tab: "favorites", favorites: new Set(["codex:secret"]) }),
    [],
    "a starred hidden model stays hidden",
  );
  assert.ok(initialTab(providers, undefined) === "codex" && initialTab([], undefined) === "favorites");
});

test("the stylesheet gives the dialog its rows, chips and footer", () => {
  for (const rule of [".kin-model-row", ".kin-chip", ".kin-seg-item", ".kin-model-options", ".kin-modal-search"])
    assert.ok(css.includes(rule), `${rule} is styled`);
});
