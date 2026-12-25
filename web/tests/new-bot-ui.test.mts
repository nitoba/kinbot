// "New bot in 2 steps" (delivery 8), driven the way a person does: the dialog mounted for real in happy-dom,
// the gateway and Kinbot's engine answered by the test. Step 1 (face and name), step 2 (role, model, access, instructions), Enter
// and Esc, a failed create that keeps the form, the access level set after the bot exists, and the Full access question.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, afterEach, beforeEach, test } from "node:test";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { buildOnce, domWindow, entryChunk } from "./support.mts";

const channels = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
};
const window = domWindow(new Window({ url: "http://new-bot.test", width: 1440, height: 900 }));
for (const key of [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "Element",
  "Node",
  "Event",
  "MouseEvent",
  "KeyboardEvent",
  "File",
  "localStorage",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "ResizeObserver",
  "IntersectionObserver",
]) {
  Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
}
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.HTMLElement.prototype.getClientRects = function (this: HTMLElement) {
  return (this.hidden ? [] : [{ width: 32, height: 32 }]) as unknown as DOMRectList;
};

const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [
    {
      name: "new-bot-entry",
      resolveId: (id) => (id.endsWith("virtual:new-bot") ? "\0new-bot" : undefined),
      load: (id) =>
        id === "\0new-bot"
          ? `export { createElement, act } from "react";
             export { createRoot } from "react-dom/client";
             export { NewBot } from ${JSON.stringify(`${src}components/kinbot/NewBot.tsx`)};
             export { useApp } from ${JSON.stringify(`${src}store.ts`)};
             export { t3 } from ${JSON.stringify(`${src}lib/t3.ts`)};
             export { botColor } from ${JSON.stringify(`${src}lib/character.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:new-bot", write: false },
});
const testDir = await mkdtemp(join(tmpdir(), "new-bot-"));
const testEntry = join(testDir, "components.mjs");
await writeFile(testEntry, entryChunk(bundle).code);
const { createElement: h, act, createRoot, NewBot, useApp, t3, botColor } = await import(pathToFileURL(testEntry).href);
after(async () => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  await window.happyDOM.close();
  await rm(testDir, { recursive: true });
});

const botOf = (slug: string, name: string, extra: Record<string, unknown> = {}) => ({
  slug,
  name,
  label: "",
  projectId: `p-${slug}`,
  mainThreadId: `${slug}-main`,
  color: "green",
  shape: "ball",
  hidden: false,
  primary: slug === "atlas",
  pinned: false,
  section: null,
  workspaceRoot: `/bots/${slug}`,
  ...extra,
});
const providers = [
  {
    instanceId: "claudeAgent",
    driver: "claudeAgent",
    displayName: "Claude",
    models: [
      { slug: "claude-opus-5-5", name: "Claude Opus 5.5", isDefault: true },
      { slug: "claude-haiku-5-5", name: "Claude Haiku 5.5" },
    ],
  },
  { instanceId: "codex", driver: "codex", displayName: "Codex", models: [{ slug: "gpt-5-mini", name: "GPT-5 mini" }] },
];

type Call = { method: string; path: string; body: any };
let gateway: {
  calls: Call[];
  bots: Record<string, any>;
  failCreate: string | null;
  noConversation: boolean;
  /** The bot is made, then the answer never reaches the page. */
  loseAnswer: boolean;
  /** What the gateway already made for each requestId. */
  made: Record<string, string>;
  /** Runs before the gateway makes the bot (another device making one, say). */
  beforeCreate: (() => void) | null;
  access: { status: number; body: Record<string, unknown> } | null;
};
const json = (value: unknown, status = 200) => Response.json(value, { status });
const answer = async (path: string, init: RequestInit = {}) => {
  const method = init.method ?? "GET";
  const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
  gateway.calls.push({ method, path, body });
  if (path === "/api/bots" && method === "POST") {
    if (gateway.failCreate) return json({ error: gateway.failCreate }, 500);
    const known = gateway.made[body.requestId];
    if (known) return json(gateway.bots[known]);
    gateway.beforeCreate?.();
    const base = String(body.name).toLowerCase().replace(/\W+/g, "-");
    let slug = base;
    for (let n = 2; gateway.bots[slug]; n++) slug = `${base}-${n}`;
    gateway.bots[slug] = botOf(slug, body.name, {
      label: body.label,
      shape: body.shape,
      color: body.color,
      primary: body.primary,
    });
    if (body.requestId) gateway.made[body.requestId] = slug;
    // T3 that never started the bot's conversation: the gateway made the bot, `createBot` throws afterwards.
    if (gateway.noConversation) gateway.bots[slug].mainThreadId = null;
    if (gateway.loseAnswer) throw new TypeError("Failed to fetch");
    return json(gateway.bots[slug]);
  }
  if (path === "/api/bots/import/preview" && method === "POST")
    return json({
      name: "Imported Atlas",
      label: "Helper",
      shape: "sphere",
      color: "teal",
      instructions: "Be kind.",
      memory: "- likes tea",
      skills: [],
      routines: [
        {
          title: "Morning brief",
          prompt: "Read my calendar and tell me the day.",
          schedule: { type: "fixed_time", timeOfDay: "08:00", weekdays: [1, 2, 3, 4, 5] },
        },
      ],
      report: { included: ["routines.json"], excluded: [], redacted: [], warnings: [] },
    });
  if (path === "/api/bots") return json({ bots: Object.values(gateway.bots) });
  if (path === "/api/bot-identities") return json({ bots: [] });
  const access = /^\/api\/bots\/([^/]+)\/access$/.exec(path);
  if (access && method === "PUT") {
    if (gateway.access) return json(gateway.access.body, gateway.access.status);
    gateway.bots[access[1]] = { ...gateway.bots[access[1]], accessLevel: body.level };
    return json({ ok: true });
  }
  const save = /^\/api\/bots\/([^/]+)$/.exec(path);
  if (save && method === "PUT") return json({ ...gateway.bots[save[1]], ...body });
  return json({});
};
const callsTo = (method: string, pattern: RegExp) =>
  gateway.calls.filter((call) => call.method === method && pattern.test(call.path));
const created = () => callsTo("POST", /^\/api\/bots$/);
const accessCalls = () => callsTo("PUT", /\/access$/);

let root, host;
const existing = () => ({ atlas: botOf("atlas", "Atlas") });
beforeEach(() => {
  gateway = {
    calls: [],
    bots: existing(),
    failCreate: null,
    noConversation: false,
    loseAnswer: false,
    made: {},
    beforeCreate: null,
    access: null,
  };
  localStorage.clear();
  t3.call = async () => ({});
  t3.dispatch = async () => ({ sequence: 1 });
  t3.stream = () => ({ cancel() {}, done: Promise.resolve(), live: () => false });
  globalThis.fetch = answer;
  useApp.setState({
    bots: existing(),
    historicalBots: {},
    providers,
    settings: { userName: "Person", sections: [], theme: "system", autoReview: true, defaultModel: null },
    threads: {},
    threadData: {},
    projects: {},
    selected: null,
    selectedThreadId: null,
    dialog: "new-bot",
    toast: null,
  });
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
// The dialog opens on its templates (issue #287); these tests are about the two steps "From scratch" opens.
const render = async () => {
  await act(async () => {
    root.render(h(NewBot));
    await flush();
  });
  const scratch = document.querySelector<HTMLElement>('.kin-new-bot [role="tab"][data-id="scratch"]');
  if (scratch)
    await act(async () => {
      scratch.click();
      await flush();
    });
};
const sheet = () => {
  const el = document.querySelector<HTMLElement>(".kin-new-bot");
  assert.ok(el, "the dialog is open");
  return el;
};
const open = () => !!document.querySelector(".kin-new-bot");
const buttons = (scope: ParentNode = document) => [...scope.querySelectorAll<HTMLButtonElement>("button")];
const byText = (text: string | RegExp, scope: ParentNode = document) =>
  buttons(scope).find((el) =>
    typeof text === "string" ? el.textContent!.trim() === text : text.test(el.textContent!),
  );
const click = async (el: Element | null | undefined) => {
  assert.ok(el, "the control exists");
  await act(async () => {
    (el as HTMLElement).click();
    await flush();
  });
};
const clickText = (text: string | RegExp, scope?: ParentNode) => click(byText(text, scope));
const typeInto = async (el: HTMLInputElement | HTMLTextAreaElement | null, text: string) => {
  assert.ok(el, "the field exists");
  const proto = el instanceof window.HTMLTextAreaElement ? window.HTMLTextAreaElement : window.HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!.call(el, text);
    el.dispatchEvent(new window.Event("input", { bubbles: true }));
    await flush();
  });
};
const key = async (target: Element | Document | null, name: string, extra: Record<string, unknown> = {}) => {
  assert.ok(target, "something has the focus");
  await act(async () => {
    target.dispatchEvent(new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...extra }));
    await flush();
  });
};
const nameField = () => document.querySelector<HTMLInputElement>("#kin-new-bot-name");
const text = () => sheet().textContent!;
const tokens = () => sheet().querySelector<HTMLElement>('[style*="--bot-fill"]')!;
const role = (id: string) => sheet().querySelector<HTMLButtonElement>(`[data-role="${id}"]`);
const instructions = () => document.querySelector<HTMLTextAreaElement>("#kin-new-bot-instructions");
const accessButton = (label: string) =>
  [...sheet().querySelectorAll<HTMLButtonElement>('[role="radiogroup"] [role="radio"]')].find(
    (el) => el.textContent === label,
  );
const pressed = (el: Element | null | undefined) => el?.getAttribute("aria-pressed") === "true";
const colourButton = (name: string) =>
  sheet().querySelector<HTMLButtonElement>(`[role="group"][aria-label="Colour"] [aria-label="${name}"]`);
const shapeButton = (name: string) => sheet().querySelector<HTMLButtonElement>(`[data-shape="${name}"]`);
const previewBody = () => sheet().querySelector('[aria-label="Preview"] svg path')?.getAttribute("d");
const trigger = () => sheet().querySelector<HTMLButtonElement>(".model-trigger")!;
const goToStepTwo = async (name = "Casa") => {
  await typeInto(nameField(), name);
  await clickText("Next");
  assert.match(text(), /Step 2 of 2/);
};

test("step 1 is the face and the name, and the name field has the focus", async () => {
  await render();
  assert.match(text(), /Step 1 of 2/);
  assert.match(text(), /Make a new bot/);
  assert.match(text(), /Pick a face\. You can change everything later\./);
  assert.match(text(), /Short and friendly\. It's how you'll @mention it\./);
  assert.equal(document.activeElement, nameField());
  assert.equal(sheet().querySelectorAll("[data-shape]").length, 5);
  assert.ok(byText("+12"), "the other twelve shapes are behind +12");
  assert.equal(sheet().querySelectorAll('[role="group"][aria-label="Colour"] button').length, 10);
  assert.ok(!colourButton("black"), "black is not in the palette (it turns white in dark mode)");
  assert.ok(byText(/Draw a custom face/));
  assert.ok(byText(/Use an existing project/));
  assert.ok(byText("Cancel"));
  const moods = [...sheet().querySelectorAll("[data-mood]")].map((el) => el.getAttribute("data-mood"));
  assert.deepEqual(moods, ["work", "asks", "rests"]);
  assert.match(text(), /Your bot/, "the preview waits for a name");
});

test("the dialog has one head: one title and one Close, not the sheet's own on top of the step's (phone)", async () => {
  await render();
  const closes = sheet().querySelectorAll('button[aria-label="Close"]');
  assert.equal(closes.length, 1, "one ×");
  assert.equal(sheet().querySelectorAll(".bot-modal-title, .bot-mobile-only-header").length, 0, "no second title");
  assert.equal(sheet().querySelectorAll("h2.kin-modal-title").length, 1, "one title, in the display face");
});

test("the preview follows the name, the shape and the colour as they are picked", async () => {
  await render();
  const before = previewBody();
  assert.ok(before, "the preview draws a face");
  await typeInto(nameField(), "Casa");
  assert.match(sheet().querySelector('[aria-label="Preview"]')!.textContent!, /Casa/);
  assert.equal(tokens().style.getPropertyValue("--bot-fill"), botColor("cyan"));
  await click(colourButton("red"));
  assert.equal(tokens().style.getPropertyValue("--bot-fill"), botColor("red"));
  assert.ok(pressed(colourButton("red")));
  assert.ok(!pressed(colourButton("cyan")));
  assert.ok(pressed(shapeButton("squircle")));
  await click(shapeButton("hex"));
  assert.ok(pressed(shapeButton("hex")));
  assert.ok(!pressed(shapeButton("squircle")));
  // The big face morphs to the new shape over a moment.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 900));
  });
  assert.notEqual(previewBody(), before, "the big face changed shape");
  await click(byText("+12"));
  assert.equal(sheet().querySelectorAll("[data-shape]").length, 17);
  await click(shapeButton("star"));
  assert.ok(pressed(shapeButton("star")));
  assert.ok(!pressed(shapeButton("hex")));
});

test("the name is required, short and not another bot's, and Next says why", async () => {
  await render();
  await clickText("Next");
  assert.match(text(), /Give it a name\./);
  assert.match(text(), /Step 1 of 2/, "still on step 1");
  assert.equal(document.activeElement, nameField(), "the focus goes back to the name");
  await typeInto(nameField(), "atlas");
  assert.match(text(), /Another bot is already called Atlas/);
  await clickText("Next");
  assert.match(text(), /Step 1 of 2/);
  await typeInto(nameField(), "x".repeat(41));
  assert.match(text(), /40 characters or fewer/);
  await clickText("Next");
  assert.match(text(), /Step 1 of 2/);
  await typeInto(nameField(), "Casa");
  assert.ok(!sheet().querySelector('[role="alert"]'));
  await clickText("Next");
  assert.match(text(), /Step 2 of 2/);
});

test("step 2 asks what the bot should do, and the first role has the focus", async () => {
  await render();
  await goToStepTwo("Casa");
  assert.match(text(), /What should Casa do\?/);
  assert.match(text(), /A role and a model are enough to start\. Instructions are optional\./);
  assert.equal(document.activeElement, role("home"));
  const roles = [...sheet().querySelectorAll("[data-role]")].map((el) => el.textContent);
  assert.deepEqual(roles, ["Home and devices", "Personal assistant", "Code", "Research", "Money", "Custom…"]);
  assert.match(text(), /Create Casa/);
  assert.ok(byText("Back"));
});

test("a role chip fills the preview and suggests what to write; Custom lets the person type one", async () => {
  await render();
  await goToStepTwo("Casa");
  assert.match(sheet().querySelector('[aria-label="Preview"]')!.textContent!, /No role yet/);
  assert.match(instructions()!.placeholder, /^e\.g\. “Keep answers short/);
  await click(role("home"));
  assert.ok(pressed(role("home")));
  assert.match(sheet().querySelector('[aria-label="Preview"]')!.textContent!, /Home and devices/);
  assert.match(
    instructions()!.placeholder,
    /Turn off lights at midnight\. Never unlock the front door without asking\./,
  );
  await click(role("code"));
  assert.ok(!pressed(role("home")));
  assert.match(instructions()!.placeholder, /Review my pull requests/);
  await click(role("custom"));
  const job = document.querySelector<HTMLInputElement>('input[aria-label="Its job"]');
  assert.ok(job, "Custom… opens a field for the job");
  assert.equal(document.activeElement, job);
  await typeInto(job, "Garden and plants");
  assert.match(sheet().querySelector('[aria-label="Preview"]')!.textContent!, /Garden and plants/);
  await click(role("custom"));
  assert.ok(!document.querySelector('input[aria-label="Its job"]'), "picking it again clears the role");
  assert.match(sheet().querySelector('[aria-label="Preview"]')!.textContent!, /No role yet/);
});

test("Back and Next keep everything the person picked and typed", async () => {
  await render();
  await typeInto(nameField(), "Casa");
  await click(colourButton("blue"));
  await click(shapeButton("hex"));
  await clickText("Next");
  await click(role("research"));
  await typeInto(instructions(), "Read what I send.");
  await clickText("Back");
  assert.match(text(), /Step 1 of 2/);
  assert.equal(nameField()!.value, "Casa");
  assert.ok(pressed(colourButton("blue")));
  assert.ok(pressed(shapeButton("hex")));
  assert.equal(document.activeElement, nameField(), "each step opens on its first field");
  await clickText("Next");
  assert.ok(pressed(role("research")));
  assert.equal(instructions()!.value, "Read what I send.");
  assert.equal(document.activeElement, role("research"), "the picked role has the focus");
});

test("creating sends the name, job, instructions, face and model, then sets the access level on the bot", async () => {
  await render();
  await typeInto(nameField(), "Casa");
  await click(colourButton("green"));
  await click(shapeButton("drop"));
  await clickText("Next");
  await click(role("home"));
  await typeInto(instructions(), "Lights off at midnight.");
  await clickText(/Create Casa/);
  assert.equal(created().length, 1);
  const body = created()[0].body;
  assert.equal(body.name, "Casa");
  assert.equal(body.label, "Home and devices");
  assert.equal(body.instructions, "Lights off at midnight.");
  assert.equal(body.shape, "drop");
  assert.equal(body.color, "green");
  assert.equal(body.section, null);
  assert.deepEqual(body.model, {
    instanceId: "claudeAgent",
    model: "claude-opus-5-5",
    options: [{ id: "effort", value: "medium" }],
  });
  assert.equal(body.primary, false, "Atlas is the main bot already");
  // The access level is the next call, on the bot just made, and defaults to Auto-review.
  assert.deepEqual(
    accessCalls().map((call) => [call.path, call.body]),
    [["/api/bots/casa/access", { level: "auto-review" }]],
  );
  const order = gateway.calls.map((call) => `${call.method} ${call.path}`);
  assert.ok(order.indexOf("POST /api/bots") < order.indexOf("PUT /api/bots/casa/access"));
  assert.equal(useApp.getState().dialog, null, "the dialog closes");
  assert.equal(useApp.getState().selected, "casa", "the new bot is open");
});

test("the model is picked in Kinbot's own picker and sent as the bot's model", async () => {
  await render();
  await goToStepTwo("Casa");
  assert.match(trigger().textContent!, /Opus 5\.5/);
  await click(trigger());
  const picker = document.querySelector('[aria-label="Models"]');
  assert.ok(picker, "the model sheet opens");
  const haiku = [...picker!.querySelectorAll("button")].find((el) => /Haiku/.test(el.textContent!));
  await click(haiku);
  await key(document.activeElement ?? document.body, "Escape");
  assert.ok(!document.querySelector('[aria-label="Models"]'), "Esc closes the picker, not the form");
  assert.ok(open());
  assert.match(trigger().textContent!, /Haiku 5\.5/);
  await clickText(/Create Casa/);
  assert.equal(created()[0].body.model.instanceId, "claudeAgent");
  assert.equal(created()[0].body.model.model, "claude-haiku-5-5");
});

test("Access starts on Auto-review, says what each level means, and Ask first is saved on the new bot", async () => {
  await render();
  await goToStepTwo("Casa");
  assert.equal(accessButton("Auto-review")!.getAttribute("aria-checked"), "true");
  assert.match(text(), /A reviewer model lets safe actions through and asks about risky ones\./);
  await click(accessButton("Ask first"));
  assert.equal(accessButton("Ask first")!.getAttribute("aria-checked"), "true");
  assert.match(text(), /Asks before commands, file changes and sending anything\./);
  await clickText(/Create Casa/);
  assert.deepEqual(
    accessCalls().map((call) => call.body),
    [{ level: "ask-first" }],
  );
});

test("Full access asks first; cancelling keeps the level, confirming sends the confirmation with the level", async () => {
  await render();
  await goToStepTwo("Casa");
  await click(accessButton("Full access"));
  assert.ok(document.querySelector('[role="dialog"][aria-labelledby]'), "a confirmation opened");
  assert.match(document.body.textContent!, /Give Casa full access\?/);
  assert.equal(accessButton("Auto-review")!.getAttribute("aria-checked"), "true", "nothing changed yet");
  await clickText("Cancel");
  assert.ok(!/Give Casa full access/.test(document.body.textContent!));
  assert.equal(accessButton("Auto-review")!.getAttribute("aria-checked"), "true");
  await click(accessButton("Full access"));
  await clickText("Give full access");
  assert.equal(accessButton("Full access")!.getAttribute("aria-checked"), "true");
  assert.equal(created().length, 0, "nothing is made until Create");
  await clickText(/Create Casa/);
  assert.deepEqual(
    accessCalls().map((call) => call.body),
    [{ level: "full-access", confirmFullAccess: true }],
  );
});

test("leaving Full access and coming back asks again", async () => {
  await render();
  await goToStepTwo("Casa");
  await click(accessButton("Full access"));
  await clickText("Give full access");
  await click(accessButton("Ask first"));
  await click(accessButton("Full access"));
  assert.match(document.body.textContent!, /Give Casa full access\?/);
});

test("when the global default already is Full access the pick isn't questioned again", async () => {
  useApp.setState({
    settings: { userName: "Person", sections: [], theme: "system", autoReview: false, defaultModel: null },
  });
  await render();
  await goToStepTwo("Casa");
  await click(accessButton("Full access"));
  assert.ok(!/Give Casa full access/.test(document.body.textContent!));
  assert.equal(accessButton("Full access")!.getAttribute("aria-checked"), "true");
});

test("Enter on step 1 goes on, Enter on step 2 creates", async () => {
  await render();
  await typeInto(nameField(), "Casa");
  await key(nameField(), "Enter");
  assert.match(text(), /Step 2 of 2/);
  assert.equal(created().length, 0);
  await click(role("money"));
  await key(document.activeElement, "Enter");
  assert.equal(created().length, 1, "Enter made the bot, with the role just picked");
  assert.equal(created()[0].body.label, "Money");
  assert.equal(useApp.getState().dialog, null);
});

test("Enter keeps its own meaning in the instructions and on the buttons that act", async () => {
  await render();
  await key(nameField(), "Enter");
  assert.match(text(), /Step 1 of 2/, "no name yet: Enter says why and stays");
  assert.match(text(), /Give it a name\./);
  await goToStepTwo("Casa");
  await key(instructions(), "Enter");
  assert.equal(created().length, 0, "a new line in the instructions");
  await key(byText("Back"), "Enter");
  assert.equal(created().length, 0, "Back isn't Create");
  await key(instructions(), "Enter", { ctrlKey: true });
  assert.equal(created().length, 1, "Ctrl+Enter in the instructions creates");
});

test("Esc closes a form nobody touched, and asks before throwing away what was typed", async () => {
  await render();
  await key(document.activeElement, "Escape");
  assert.equal(useApp.getState().dialog, null);
  // Mounted again with something typed.
  useApp.setState({ dialog: "new-bot" });
  await act(async () => root.unmount());
  root = createRoot(host);
  await render();
  await typeInto(nameField(), "Casa");
  await key(document.activeElement, "Escape");
  assert.equal(useApp.getState().dialog, "new-bot", "still open");
  assert.match(document.body.textContent!, /Discard Casa\?/);
  assert.equal((document.activeElement as HTMLElement).textContent, "Keep editing", "the safe choice has the focus");
  await key(document.activeElement, "Escape");
  assert.ok(!/Discard Casa/.test(document.body.textContent!), "Esc on the question keeps editing");
  assert.equal(nameField()!.value, "Casa");
  await clickText("Cancel");
  await clickText("Discard");
  assert.equal(useApp.getState().dialog, null);
  assert.equal(created().length, 0);
});

test("a change of face or role alone counts as typed, and the close button asks the same way", async () => {
  await render();
  await click(colourButton("red"));
  await click(sheet().querySelector('button[aria-label="Close"]'));
  assert.match(document.body.textContent!, /Discard this bot\?/);
});

test("a failed create keeps the form, says why, and a retry makes the bot once", async () => {
  gateway.failCreate = "T3 is not answering";
  await render();
  await goToStepTwo("Casa");
  await click(role("code"));
  await typeInto(instructions(), "Review my PRs.");
  await click(accessButton("Ask first"));
  await clickText(/Create Casa/);
  assert.equal(useApp.getState().dialog, "new-bot");
  assert.match(sheet().querySelector('[role="alert"]')!.textContent!, /T3 is not answering/);
  assert.match(text(), /Step 2 of 2/);
  assert.ok(pressed(role("code")));
  assert.equal(instructions()!.value, "Review my PRs.");
  assert.equal(accessButton("Ask first")!.getAttribute("aria-checked"), "true");
  assert.equal(accessCalls().length, 0, "no access call for a bot that wasn't made");
  assert.ok(!byText(/Create Casa/)!.disabled, "the form can be tried again");
  gateway.failCreate = null;
  await clickText(/Create Casa/);
  assert.equal(Object.keys(gateway.bots).length, 2);
  assert.equal(useApp.getState().dialog, null);
  assert.deepEqual(
    accessCalls().map((call) => call.body),
    [{ level: "ask-first" }],
  );
});

test("when the bot is made but its access can't be saved, the form says so and a retry only sets the access", async () => {
  gateway.access = { status: 500, body: { error: "T3 didn't take the mode" } };
  await render();
  await goToStepTwo("Casa");
  await click(accessButton("Ask first"));
  await clickText(/Create Casa/);
  assert.equal(useApp.getState().dialog, "new-bot");
  assert.match(
    sheet().querySelector('[role="alert"]')!.textContent!,
    /Casa is made, but its access isn't set: T3 didn't take the mode/,
  );
  assert.equal(created().length, 1);
  assert.ok(accessButton("Ask first")!.disabled, "the choices are locked: the bot already exists");
  gateway.access = null;
  await clickText(/^Set access/);
  assert.equal(created().length, 1, "no second bot");
  assert.equal(accessCalls().length, 2);
  assert.equal(useApp.getState().dialog, null);
  assert.equal(gateway.bots.casa.accessLevel, "ask-first");
});

test("a gateway that wants the Full access answer asks it, then sets the level with the confirmation", async () => {
  useApp.setState({
    settings: { userName: "Person", sections: [], theme: "system", autoReview: false, defaultModel: null },
  });
  gateway.access = { status: 409, body: { error: "Confirm full access", code: "confirm-full-access" } };
  await render();
  await goToStepTwo("Casa");
  await click(accessButton("Full access"));
  await clickText(/Create Casa/);
  assert.match(document.body.textContent!, /Give Casa full access\?/);
  gateway.access = null;
  await clickText("Give full access");
  assert.equal(created().length, 1);
  assert.deepEqual(accessCalls().at(-1)!.body, { level: "full-access", confirmFullAccess: true });
  assert.equal(useApp.getState().dialog, null);
});

test("a bot made without its conversation isn't made twice: its level is set and the problem is told", async () => {
  gateway.noConversation = true;
  await render();
  await goToStepTwo("Casa");
  await click(accessButton("Ask first"));
  await clickText(/Create Casa/);
  assert.equal(created().length, 1);
  assert.deepEqual(
    accessCalls().map((call) => [call.path, call.body]),
    [["/api/bots/casa/access", { level: "ask-first" }]],
  );
  assert.equal(useApp.getState().dialog, null, "the bot is there, so the form goes");
  assert.equal(useApp.getState().selected, "casa");
  assert.match(useApp.getState().toast!, /The Bot was created but Kinbot's engine didn't start its conversation/);
});

test("a create whose answer was lost is retried under the same key, and the gateway's one bot is the form's", async () => {
  gateway.loseAnswer = true;
  await render();
  await goToStepTwo("Casa");
  await click(accessButton("Ask first"));
  await clickText(/Create Casa/);
  assert.equal(useApp.getState().dialog, "new-bot");
  assert.match(sheet().querySelector('[role="alert"]')!.textContent!, /Failed to fetch/);
  assert.ok(!byText(/Create Casa/)!.disabled, "the form can be tried again");
  gateway.loseAnswer = false;
  await clickText(/Create Casa/);
  assert.deepEqual(Object.keys(gateway.bots).toSorted(), ["atlas", "casa"], "one bot made");
  const [first, retry] = created().map((call) => call.body.requestId);
  assert.ok(first, "the create carries a key");
  assert.equal(retry, first, "the retry carries the same key");
  assert.deepEqual(
    accessCalls().map((call) => [call.path, call.body]),
    [["/api/bots/casa/access", { level: "ask-first" }]],
  );
  assert.equal(useApp.getState().dialog, null);
  assert.equal(useApp.getState().selected, "casa");
});

test("a bot made without its conversation is found by its slug, never by a bot of the same name", async () => {
  gateway.noConversation = true;
  // Another device makes a "Casa" while this form's create runs: it isn't the form's bot.
  gateway.beforeCreate = () => {
    gateway.bots.casa = botOf("casa", "Casa");
  };
  await render();
  await goToStepTwo("Casa");
  await click(accessButton("Ask first"));
  await clickText(/Create Casa/);
  assert.equal(created().length, 1);
  assert.deepEqual(
    accessCalls().map((call) => [call.path, call.body]),
    [["/api/bots/casa-2/access", { level: "ask-first" }]],
  );
  assert.equal(useApp.getState().selected, "casa-2");
  assert.equal(useApp.getState().dialog, null);
});

test("a new form is a new key", async () => {
  await render();
  await goToStepTwo("Casa");
  await clickText(/Create Casa/);
  await act(async () => root.unmount());
  root = createRoot(host);
  useApp.setState({ dialog: "new-bot" });
  await render();
  await goToStepTwo("Lar");
  await clickText(/Create Lar/);
  const keys = created().map((call) => call.body.requestId);
  assert.equal(new Set(keys).size, 2);
  assert.deepEqual(Object.keys(gateway.bots).toSorted(), ["atlas", "casa", "lar"]);
});

test("the first bot is the main bot and is pinned", async () => {
  gateway.bots = {};
  useApp.setState({ bots: {} });
  await render();
  await goToStepTwo("Casa");
  await clickText(/Create Casa/);
  assert.equal(created()[0].body.primary, true);
  assert.deepEqual(
    callsTo("PUT", /^\/api\/bots\/casa$/).map((call) => call.body),
    [{ pinned: true }],
  );
});

test("Draw a custom face opens the avatar editor, and what it saves is the bot's face", async () => {
  await render();
  await click(byText(/Draw a custom face/));
  const editor = [...document.querySelectorAll('[role="dialog"]')].find((el) => /Avatar/.test(el.textContent!));
  assert.ok(editor, "the avatar editor opened");
  const object = editor!.querySelector<HTMLButtonElement>(".avatar-objects button");
  await click(object);
  await click(byText("Done", editor!));
  assert.ok(!document.querySelector(".avatar-editor-sheet"), "the editor closed");
  assert.match(text(), /A custom face is picked/);
  assert.ok(![...sheet().querySelectorAll("[data-shape]")].some(pressed), "no plain shape is marked");
  await typeInto(nameField(), "Casa");
  await clickText("Next");
  await clickText(/Create Casa/);
  assert.match(created()[0].body.shape, /^object:/);
});

test("Use an existing project hands over to the adopt flow", async () => {
  await render();
  await click(byText(/Use an existing project/));
  assert.equal(useApp.getState().dialog, "adopt-project");
});

test("a Bot file fills the form", async () => {
  await render();
  const file = new window.File(
    [
      JSON.stringify({
        format: "kinbot-bot-v1",
        name: "Reviewer",
        label: "Reviews diffs",
        shape: "gem",
        color: "blue",
        instructions: "Block risky merges.",
      }),
    ],
    "reviewer.kinbot.json",
  );
  const input = sheet().querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => {
    input.dispatchEvent(new window.Event("change", { bubbles: true }));
    await flush();
    await flush();
  });
  assert.equal(nameField()!.value, "Reviewer");
  assert.ok(pressed(colourButton("blue")));
  await clickText("Next");
  assert.ok(pressed(role("custom")));
  assert.equal(document.querySelector<HTMLInputElement>('input[aria-label="Its job"]')!.value, "Reviews diffs");
  assert.equal(instructions()!.value, "Block risky merges.");
});

test("a ZIP from another Kinbot opens the review dialog, routines included, and leaves the form alone", async () => {
  await render();
  const zip = new window.File(["zip"], "atlas.zip", { type: "application/zip" });
  const input = sheet().querySelector<HTMLInputElement>('input[type="file"]')!;
  assert.match(input.getAttribute("accept")!, /\.zip/, "the one import button takes a ZIP as well as a template");
  Object.defineProperty(input, "files", { configurable: true, value: [zip] });
  await act(async () => {
    input.dispatchEvent(new window.Event("change", { bubbles: true }));
    await flush();
    await flush();
  });
  const dialog = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].at(-1)!;
  assert.equal(dialog.querySelector(".bot-modal-title")?.textContent, "Import Bot from ZIP");
  assert.equal(dialog.querySelector<HTMLInputElement>('input[maxlength="100"]')!.value, "Imported Atlas");
  const routines =
    dialog.querySelector("details.kin-disclosure:last-of-type") ??
    [...dialog.querySelectorAll("details")].find((d) => /Routines/.test(d.textContent!))!;
  assert.match(routines.textContent!, /Routines \(1\) · come in paused/);
  assert.match(routines.textContent!, /Morning brief/);
  assert.match(routines.textContent!, /Read my calendar and tell me the day\./);
  assert.equal(nameField()!.value, "", "the New bot form was not filled by a ZIP");
  assert.ok(gateway.calls.some((call) => call.path === "/api/bots/import/preview"));
});

test("instructions past the limit stop the Create button and say so", async () => {
  await render();
  await goToStepTwo("Casa");
  await typeInto(instructions(), "x".repeat(12_001));
  assert.match(sheet().querySelector('[role="alert"]')!.textContent!, /12,001 \/ 12,000/);
  assert.ok(byText(/Create Casa/)!.disabled);
});

// (#89) The host picker. Another machine that is online and paired directly can host the new bot.
const machine = (environmentId: string, label: string, extra: Record<string, unknown> = {}) => ({
  environmentId,
  label,
  local: false,
  status: "online",
  lastSeenAt: null,
  t3Version: null,
  kinbotVersion: null,
  laptop: false,
  route: "direct",
  paired: true,
  lastError: null,
  ...extra,
});
const here = machine("env-here", "Studio", { local: true, route: "local" });
const hostTile = (id: string) => sheet().querySelector<HTMLButtonElement>(`[data-host="${id}"]`);
const hostChecked = (id: string) => hostTile(id)?.getAttribute("aria-checked") === "true";

test("with no other machine that can host, the dialog doesn't ask where", async () => {
  useApp.setState({
    machines: [
      here,
      machine("env-gone", "Old NAS", { status: "asleep" }),
      machine("env-link", "Linked", { route: "linked" }),
    ],
  });
  await render();
  await goToStepTwo("Casa");
  assert.ok(!sheet().querySelector("[data-host-field]"), "no picker");
  assert.ok(!/Runs on/.test(text()));
  await clickText(/Create Casa/);
  assert.equal("environmentId" in created()[0].body, false, "made here, as before");
});

test("another online machine is offered, picked with the keys, shown in the preview and sent with the create", async () => {
  useApp.setState({ machines: [here, machine("env-nas", "NAS"), machine("env-air", "Air M5", { laptop: true })] });
  await render();
  await goToStepTwo("Casa");
  assert.match(text(), /Runs on/);
  const tiles = [...sheet().querySelectorAll("[data-host]")].map((el) => el.textContent);
  assert.deepEqual(tiles, ["This machine", "NAS", "Air M5"]);
  assert.ok(hostChecked(""), "this machine is the start");
  assert.equal(hostTile("")!.tabIndex, 0, "only the chosen tile is a tab stop");
  assert.equal(hostTile("env-nas")!.tabIndex, -1);
  assert.ok(!sheet().querySelector("[data-host-chip]"), "nothing to say about this machine");
  await click(hostTile("env-nas"));
  assert.ok(hostChecked("env-nas") && !hostChecked(""));
  assert.match(sheet().querySelector("[data-host-chip]")!.textContent!, /On NAS/);
  await key(hostTile("env-nas"), "ArrowRight");
  assert.ok(hostChecked("env-air"), "the arrow keys move the choice");
  assert.equal(document.activeElement, hostTile("env-air"), "and the focus with it");
  await key(hostTile("env-air"), "ArrowRight");
  assert.ok(hostChecked(""), "round to this machine");
  await key(hostTile(""), "ArrowLeft");
  assert.ok(hostChecked("env-air"));
  await click(hostTile("env-nas"));
  await clickText(/Create Casa/);
  assert.equal(created().length, 1);
  assert.equal(created()[0].body.environmentId, "env-nas");
  assert.deepEqual(
    accessCalls().map((call) => call.body),
    [{ level: "auto-review" }],
    "the level is set on the bot there, as on any other",
  );
});

test("a machine picked and then lost falls back to this one, and picking one counts as something typed", async () => {
  useApp.setState({ machines: [here, machine("env-nas", "NAS")] });
  await render();
  await goToStepTwo("Casa");
  await click(hostTile("env-nas"));
  await act(async () => {
    useApp.setState({ machines: [here, machine("env-nas", "NAS", { status: "asleep" })] });
    await flush();
  });
  assert.ok(!sheet().querySelector("[data-host-field]"), "it can't host any more, so no picker");
  await clickText(/Create Casa/);
  assert.equal("environmentId" in created()[0].body, false, "made here");
});

// ---------- Templates (issue #287) ----------

const templatesOpen = () =>
  act(async () => {
    root.render(h(NewBot));
    await flush();
  });
const cards = () => [...document.querySelectorAll<HTMLElement>("[data-template]")].map((card) => card.dataset.template);

test("the dialog opens on the everyday templates, Home picked; the technical ones wait under For coders", async () => {
  await templatesOpen();
  assert.match(sheet().textContent!, /Start from a template\. You can change everything later\./);
  assert.deepEqual(cards(), ["home", "money", "health", "travel", "studies", "myday"]);
  const home = document.querySelector('[data-template="home"]')!;
  assert.equal(home.getAttribute("aria-checked"), "true");
  assert.match(home.textContent!, /Bills due · Groceries/);
  assert.match(sheet().textContent!, /Comes with 2 routines, off until you turn them on\./);
  await click(document.querySelector('[role="tab"][data-id="coders"]'));
  assert.deepEqual(cards(), ["reviewer", "server"]);
  assert.ok(byText(/Create the Code reviewer bot/), "the first of the tab is picked");
  assert.equal(created().length, 0, "looking makes nothing");
});

test("Create makes the bot from the template at once: its name, job, instructions and face", async () => {
  await templatesOpen();
  await click(document.querySelector('[data-template="money"]'));
  await click(document.querySelector('[data-template="home"]'));
  await clickText(/Create the Home bot/);
  assert.equal(created().length, 1);
  const body = created()[0].body;
  assert.equal(body.name, "Home");
  assert.equal(body.label, "Bills, groceries and the family calendar.");
  assert.match(body.instructions, /bills and their due dates/);
  assert.equal(body.shape, "dome");
  assert.equal(body.color, "magenta");
  assert.equal(useApp.getState().dialog, null, "the dialog closes");
});
