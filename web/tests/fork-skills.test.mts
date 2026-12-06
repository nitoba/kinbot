// fork: the Skills dialog (delivery 8, frame "07 · Modal · Skills"). Threebot's SkillsDialog mounted in happy-dom with
// T3's provider config answered by the test: the sentence about the bot, a row per skill, Copy and the labels that
// replace it, the search, the loading, error and empty states, and Refresh.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, afterEach, beforeEach, test } from "node:test";
import { forkEnv } from "./fork-harness.mts";

const env = await forkEnv("skills", (path) =>
  [
    `export { SkillsDialog } from ${path("components/SkillsDialog.tsx")};`,
    `export { skillBlock } from ${path("components/fork/Skills.tsx")};`,
    `export { useApp } from ${path("store.ts")};`,
    `export { t3 } from ${path("lib/t3.ts")};`,
  ].join("\n"),
);
const { h, click, typeInto, buttonNamed } = env;
const { SkillsDialog, skillBlock, useApp, t3 } = env.mod as any;
const css = await readFile(new URL("../src/fork.css", import.meta.url), "utf8");
after(() => env.close());

const config = {
  providers: [
    {
      instanceId: "claude",
      displayName: "Claude",
      skills: [
        { name: "pdf", displayName: "pdf", description: "Read, fill and merge PDFs", enabled: true },
        { name: "computer-use", description: "Control apps on your Mac", enabled: true, userInvocable: false },
      ],
    },
    {
      instanceId: "codex",
      displayName: "Codex",
      skills: [
        { name: "web-search", description: "Search the web and cite sources", enabled: true },
        { name: "deep-research", description: "Multi-source reports", enabled: false },
      ],
    },
  ],
};
const bot = {
  slug: "atlas",
  name: "Atlas",
  workspaceRoot: "/atlas",
  mainThreadId: "atlas-main",
  model: { instanceId: "claude", model: "opus" },
};

const original = { call: t3.call, stream: t3.stream };
let getConfig: () => Promise<unknown>;
let refreshed: unknown[];
let copied: string[];
beforeEach(() => {
  refreshed = [];
  copied = [];
  getConfig = async () => config;
  t3.stream = () => ({ cancel() {}, done: Promise.resolve(), live: () => false });
  t3.call = async (tag: string, input: unknown) => {
    if (tag === "server.refreshProviders") {
      refreshed.push(input);
      return config;
    }
    return getConfig();
  };
  Object.defineProperty(window, "isSecureContext", { configurable: true, value: true });
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text: string) => void copied.push(text) },
  });
  useApp.setState({ bots: { atlas: bot }, selected: "atlas", toast: null });
});
afterEach(async () => {
  Object.assign(t3, original);
  await env.unmount();
});

const open = (props: Record<string, unknown> = {}) => env.mount(h(SkillsDialog, { onClose() {}, ...props }));
const rows = () => [...document.querySelectorAll<HTMLElement>(".kin-skill-row")];
const nameOf = (row: Element) => row.querySelector(".kin-skill-name")!.textContent;

test("the dialog says what skills are for, for this bot", async () => {
  await open();
  const dialog = document.querySelector("[data-bot-modal]")!;
  assert.match(dialog.textContent!, /Skills/);
  assert.match(
    document.querySelector(".kin-modal-note")!.textContent!,
    /Extra abilities your providers give Atlas\. Copy a command to use one in a chat\./,
  );
  assert.ok(document.querySelector('input[aria-label="Search skills"]'));
});

test("a row names the skill, its provider and what it does", async () => {
  await open();
  assert.deepEqual(rows().map(nameOf), ["pdf", "computer-use", "web-search", "deep-research"]);
  const pdf = rows()[0];
  assert.ok(pdf.querySelector(".kin-skill-provider")!.textContent === "Claude");
  assert.ok(pdf.querySelector(".kin-skill-desc")!.textContent === "Read, fill and merge PDFs");
});

test("Copy puts the skill's command on the clipboard", async () => {
  await open();
  await click(buttonNamed("Copy", rows()[2]));
  assert.deepEqual(copied, ["/web-search"]);
  assert.match(useApp.getState().toast?.message ?? JSON.stringify(useApp.getState().toast), /Skill command copied/);
});

test("a skill that can't be copied says why instead of offering Copy", async () => {
  await open();
  assert.ok(!buttonNamed("Copy", rows()[1]), "an agent-only skill has no Copy");
  assert.ok(rows()[1].querySelector(".kin-skill-badge")!.textContent === "Agent only");
  assert.ok(!buttonNamed("Copy", rows()[3]));
  assert.ok(rows()[3].querySelector(".kin-skill-badge")!.textContent === "Disabled");
  assert.ok(rows()[3].classList.contains("is-off"), "a disabled skill is dimmed");
  assert.ok(skillBlock({ enabled: true, invocable: true }) === null);
});

test("the search narrows by name, provider and description, and says when nothing is left", async () => {
  await open();
  await typeInto(document.querySelector('input[aria-label="Search skills"]'), "codex");
  assert.deepEqual(rows().map(nameOf), ["web-search", "deep-research"]);
  await typeInto(document.querySelector('input[aria-label="Search skills"]'), "merge pdfs");
  assert.deepEqual(rows().map(nameOf), ["pdf"]);
  await typeInto(document.querySelector('input[aria-label="Search skills"]'), "zzzz");
  assert.match(document.querySelector(".kin-skill-empty")!.textContent!, /No skills match your search\./);
});

test("it opens already narrowed when a search came with it", async () => {
  await open({ initialQuery: "web" });
  assert.deepEqual(rows().map(nameOf), ["web-search"]);
});

test("while skills load there are placeholders, not a spinner, and no rows", async () => {
  getConfig = () => new Promise(() => {});
  await open();
  assert.ok(document.querySelectorAll(".kin-skeleton").length >= 3);
  assert.deepEqual(rows(), []);
});

test("a failed read shows the error with Retry, which asks again", async () => {
  let attempts = 0;
  getConfig = async () => {
    attempts++;
    if (attempts === 1) throw new Error("offline");
    return config;
  };
  await open();
  assert.match(document.querySelector('[role="alert"]')!.textContent!, /Couldn't load provider skills\./);
  await click(buttonNamed("Retry"));
  assert.ok(!document.querySelector('[role="alert"]'));
  assert.ok(rows().length === 4);
});

test("a workspace with no skills says so", async () => {
  getConfig = async () => ({ providers: [{ instanceId: "claude", displayName: "Claude", skills: [] }] });
  await open();
  assert.match(document.querySelector(".kin-skill-empty")!.textContent!, /No skills reported for this workspace\./);
});

test("Refresh asks T3 for this bot's workspace and shows what comes back", async () => {
  await open();
  assert.match(document.querySelector(".kin-modal-foot")!.textContent!, /snapshot for this bot/);
  await click(buttonNamed("Refresh workspace skills"));
  assert.ok(refreshed.length === 1);
  assert.ok((refreshed[0] as any).cwd === "/atlas" && (refreshed[0] as any).instanceId === "claude");
});

test("a bot with no model has nothing to refresh with", async () => {
  useApp.setState({ bots: { atlas: { ...bot, model: null } } });
  await open();
  assert.ok(!buttonNamed("Refresh workspace skills"));
});

test("Escape closes it", async () => {
  let closed = 0;
  await open({ onClose: () => closed++ });
  await env.act(async () => {
    window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  assert.ok(closed === 1);
});

test("the stylesheet gives the rows their look", () => {
  for (const rule of [".kin-skill-row", ".kin-skill-copy", ".kin-skill-badge", ".kin-skill-list"])
    assert.ok(css.includes(rule), `${rule} is styled`);
});
