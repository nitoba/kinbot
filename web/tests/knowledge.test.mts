// "What <bot> knows" (delivery 8, frame "07 · Modal · Instructions and memory"). The Instructions tab opens it with
// Edit; HTTP is answered by the test. Three tabs, the file in a list with how many facts it holds, a Read | Edit switch,
// saving each file with its revision guard, the question before a draft is thrown away, and the footer's line.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, afterEach, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("knowledge", (path) =>
  [
    `export { InstructionsTab } from ${path("components/Instructions.tsx")};`,
    `export { countFacts, factsLabel, tidyNote, fileName, wordsLabel } from ${path("lib/kinbot/knowledge.ts")};`,
    `export { useApp } from ${path("store.ts")};`,
  ].join("\n"),
);
const { h, click, typeInto, buttonNamed } = env;
const { InstructionsTab, countFacts, factsLabel, tidyNote, fileName, wordsLabel, useApp } = env.mod as any;
const css = await readFile(new URL("../src/foundations.css", import.meta.url), "utf8");
after(() => env.close());

const bot = { slug: "atlas", name: "Atlas", label: "Chief of staff", projectId: "p-atlas" } as any;
const revision = (text: string) => `r${text.length}:${text.slice(-6)}`;
let instructions: string;
let memory: { bot: string; shared: string };
let puts: any[];
let failMemory: boolean;
let holdPut: Promise<void> | null;
beforeEach(() => {
  holdPut = null;
  instructions = "## Rules\n- Keep answers short.\n";
  memory = { bot: "- Lives in Florianópolis.\n- Prefers bullets.\n- Partner: Ana.\n", shared: "- Time zone: BRT.\n" };
  puts = [];
  failMemory = false;
  useApp.setState({ bots: { atlas: bot }, tasks: [], threads: {}, providers: [] });
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const path = String(url);
    if (init.method === "PUT") {
      if (holdPut) await holdPut;
      const body = JSON.parse(String(init.body));
      puts.push({ path, body });
      const isMemory = path === "/api/memory";
      const current = isMemory ? memory[body.scope as "bot" | "shared"] : instructions;
      if (body.expectedRevision !== revision(current))
        return Response.json(
          { ok: false, code: "conflict", message: "changed", revision: revision(current), text: current },
          { status: 409 },
        );
      if (isMemory) memory[body.scope as "bot" | "shared"] = body.text;
      else instructions = body.text;
      return Response.json({ ok: true, revision: revision(body.text), bytes: body.text.length, totalBytes: 19000 });
    }
    if (path.startsWith("/api/memory")) {
      if (failMemory) return Response.json({ error: "memory is down" }, { status: 500 });
      return Response.json({
        bot: { path: "memory/MEMORY.md", text: memory.bot, revision: revision(memory.bot) },
        shared: { path: "shared/MEMORY.md", text: memory.shared, revision: revision(memory.shared) },
        tidyPrompt: "",
      });
    }
    return Response.json({
      path: "AGENTS.md",
      text: instructions,
      revision: revision(instructions),
      bytes: instructions.length,
      totalBytes: 19000,
      maxChars: 12000,
      warnAt: 24000,
      maxTotalBytes: 32000,
      managed: true,
    });
  }) as typeof fetch;
});
afterEach(() => env.unmount());

const settle = () => env.act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const tab = (label: RegExp) =>
  [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find((el) => label.test(el.textContent!));
const visiblePane = () => [...document.querySelectorAll<HTMLElement>('[role="tabpanel"]')].find((el) => !el.hidden)!;
async function openDialog() {
  await env.mount(h(InstructionsTab, { bot }));
  await settle();
  await click(buttonNamed("Edit"));
  await settle();
}

test("Edit opens the dialog with what the bot knows, in three tabs", async () => {
  await openDialog();
  assert.match(dialog()!.textContent!, /What Atlas knows/);
  assert.match(
    document.querySelector(".kin-modal-note")!.textContent!,
    /Instructions are rules you write\. Memory is what Atlas learned and wrote down\./,
  );
  assert.deepEqual(
    [...document.querySelectorAll('[role="tab"]')].map((el) => el.textContent),
    ["Instructions", "Memory3", "Shared by all bots1"],
  );
  assert.ok(tab(/^Instructions/)!.getAttribute("aria-selected") === "true");
});

test("the Instructions tab edits in the textarea, with the file in the list", async () => {
  await openDialog();
  const files = visiblePane().querySelector(".kin-know-files")!;
  assert.match(files.textContent!, /AGENTS\.md/);
  assert.match(files.textContent!, /6 words/);
  const field = visiblePane().querySelector("textarea")!;
  assert.ok(field.getAttribute("aria-label") === "Edit instructions");
  await typeInto(field, `${instructions}- Never book before 9 AM.\n`);
  assert.match(visiblePane().querySelector(".kin-know-files")!.textContent!, /Unsaved/);
  await click(buttonNamed("Save", visiblePane()));
  await settle();
  assert.ok(puts.length === 1 && puts[0].path === "/api/instructions");
  assert.match(instructions, /Never book before 9 AM/);
  assert.ok(!dialog(), "saving closes it, as before");
});

test("Read shows the text as the bot reads it, and Edit brings the field back", async () => {
  await openDialog();
  await click(buttonNamed("Read", visiblePane()));
  assert.ok(visiblePane().getAttribute("data-view") === "preview");
  assert.ok(!visiblePane().querySelector("textarea"));
  assert.match(visiblePane().textContent!, /Keep answers short/);
  await click(buttonNamed("Edit", visiblePane().querySelector(".kin-know-eh")!));
  assert.ok(visiblePane().querySelector("textarea"));
});

test("Memory counts its facts, opens to read, and saves an edit with its revision", async () => {
  await openDialog();
  await click(tab(/^Memory/));
  const panel = visiblePane();
  assert.match(panel.querySelector(".kin-know-files")!.textContent!, /memory\.md|MEMORY\.md/);
  assert.match(panel.querySelector(".kin-know-files")!.textContent!, /3 facts/);
  assert.match(panel.textContent!, /Prefers bullets/);
  assert.ok(!panel.querySelector("textarea"), "it opens to read");
  assert.ok(buttonNamed("Close", panel), "nothing to save yet");
  await click(buttonNamed("Edit", panel.querySelector(".kin-know-eh")!));
  await typeInto(panel.querySelector("textarea"), `${memory.bot}- Birthday March 14.\n`);
  assert.match(panel.querySelector(".kin-know-files")!.textContent!, /Unsaved/);
  await click(buttonNamed("Save", panel));
  await settle();
  const put = puts.find((entry) => entry.path === "/api/memory");
  assert.ok(
    put &&
      put.body.scope === "bot" &&
      put.body.expectedRevision === revision("- Lives in Florianópolis.\n- Prefers bullets.\n- Partner: Ana.\n"),
  );
  assert.match(memory.bot, /Birthday March 14/);
  assert.match(tab(/^Memory/)!.textContent!, /4/, "the count follows the saved file");
  assert.match(
    document.querySelector("[data-bot-modal]")!.textContent!,
    /Birthday March 14/,
    "it reads the saved file",
  );
});

test("Shared by all bots is its own file", async () => {
  await openDialog();
  await click(tab(/^Shared/));
  assert.match(visiblePane().textContent!, /Time zone: BRT/);
  assert.match(visiblePane().querySelector(".kin-know-note")!.textContent!, /Every bot reads this file/);
});

test("a memory file the bot changed meanwhile is never overwritten without asking", async () => {
  await openDialog();
  await click(tab(/^Memory/));
  const panel = visiblePane();
  await click(buttonNamed("Edit", panel.querySelector(".kin-know-eh")!));
  const original = memory.bot;
  memory.bot = `${original}- Atlas wrote this.\n`;
  await typeInto(panel.querySelector("textarea"), `${original}- I wrote this.\n`);
  await click(buttonNamed("Save", panel));
  await settle();
  assert.match(
    panel.querySelector('[role="alert"]')!.textContent!,
    /This file changed while you were editing, maybe by Atlas\./,
  );
  assert.ok(!memory.bot.includes("I wrote this"), "nothing was overwritten");
  await click(buttonNamed("Load theirs", panel));
  assert.ok((panel.querySelector("textarea") as HTMLTextAreaElement).value.includes("Atlas wrote this"));
});

test("closing with an unsaved memory draft asks first, then closes", async () => {
  await openDialog();
  await click(tab(/^Memory/));
  const panel = visiblePane();
  await click(buttonNamed("Edit", panel.querySelector(".kin-know-eh")!));
  await typeInto(panel.querySelector("textarea"), "- changed\n");
  await click(env.window.document.querySelector(".bot-modal-dismiss"));
  assert.match(dialog()!.textContent!, /Discard unsaved changes\?/);
  await click(buttonNamed("Keep editing", dialog()!));
  assert.ok(dialog());
  await click(env.window.document.querySelector(".bot-modal-dismiss"));
  await click(buttonNamed("Discard", dialog()!));
  assert.ok(!dialog());
});

test("a memory save in flight keeps the dialog open: no close, no discard", async () => {
  let release!: () => void;
  holdPut = new Promise((resolve) => (release = resolve));
  await openDialog();
  await click(tab(/^Memory/));
  const panel = visiblePane();
  await click(buttonNamed("Edit", panel.querySelector(".kin-know-eh")!));
  await typeInto(panel.querySelector("textarea"), `${memory.bot}- Saved while closing.\n`);
  await click(buttonNamed("Save", panel));
  await click(env.window.document.querySelector(".bot-modal-dismiss"));
  assert.ok(dialog(), "close waits for the save");
  assert.ok(!/Discard unsaved changes\?/.test(dialog()!.textContent!), "no discard is offered for a save in flight");
  release();
  await settle();
  assert.match(memory.bot, /Saved while closing/);
});

test("the footer says how memory is tidied, with the model when it is a routine of its own", () => {
  assert.ok(tidyNote("off", "GPT-5 mini") === "Only when you ask");
  assert.ok(tidyNote("nightly", "GPT-5 mini") === "Every night at 03:30 · GPT-5 mini");
  assert.ok(tidyNote("weekly", "") === "Mondays at 03:30");
});

test("a memory file that won't load says so and can be asked for again", async () => {
  failMemory = true;
  await openDialog();
  await click(tab(/^Memory/));
  assert.match(document.querySelector(".kin-know-wait")!.textContent!, /Couldn't load memory: memory is down/);
  failMemory = false;
  await click(buttonNamed("Retry"));
  await settle();
  assert.match(visiblePane().textContent!, /Prefers bullets/);
});

test("facts are the list items of a file", () => {
  assert.ok(countFacts("# Title\n- a\n* b\n+ c\n1. d\n2) e\n\nplain\n-not a fact") === 5);
  assert.ok(factsLabel(1) === "1 fact" && factsLabel(2) === "2 facts" && factsLabel(0) === "0 facts");
  assert.ok(fileName("memory/MEMORY.md") === "MEMORY.md" && fileName("AGENTS.md") === "AGENTS.md");
  assert.ok(wordsLabel("one two three") === "3 words");
});

test("the stylesheet gives the dialog its tabs, file list and a hidden pane stays hidden", () => {
  for (const rule of [".kin-know-tab", ".kin-know-files", ".kin-know-eh", ".kin-know-pane[hidden]"])
    assert.ok(css.includes(rule), `${rule} is styled`);
});
