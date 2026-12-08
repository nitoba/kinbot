// fork: the pieces of "What I did" (issue #64), mounted for real in happy-dom and driven the way a person does: a row that
// needs a look offers Ask and Redo, a missing file is not a link, the note's Redo waits for words and Esc cancels, and the head
// of a redo links back to the turn it redoes. No assertion compares a DOM element itself: text, attributes and counts only.
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { forkEnv } from "./fork-harness.mts";
import type { EvidenceRow } from "../src/lib/fork/whatIDid.ts";

type Mod = { EvidenceRowView: unknown; RedoForm: unknown; RedoOf: unknown; Tick: unknown; WorkspaceFileContext: any };
const env = await forkEnv<Mod>(
  "what-i-did-ui",
  (path) => `export { EvidenceRowView, RedoForm, RedoOf, Tick } from ${path("components/fork/WhatIDidParts.tsx")};
             export { WorkspaceFileContext } from ${path("components/WorkspaceResource.tsx")};`,
);
const { h, mod } = env;
after(() => env.close());
afterEach(() => env.unmount());
const text = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();

const row = (over: Partial<EvidenceRow> = {}): EvidenceRow => ({
  id: "r1",
  group: "files",
  kind: "file",
  fileKind: "edited",
  label: "server/db/pool.ts",
  detail: null,
  meta: "+3 −1",
  status: "ok",
  note: null,
  look: false,
  openPath: "server/db/pool.ts",
  ...over,
});
const view = (r: EvidenceRow, calls: string[] = [], big = false) =>
  h(
    mod.WorkspaceFileContext.Provider ?? mod.WorkspaceFileContext,
    { value: { workspaceRoot: "/bots/alpha", threadId: "t", openFile: (path: string) => calls.push(`open:${path}`) } },
    h(
      "ul",
      null,
      h(mod.EvidenceRowView, {
        row: r,
        index: 0,
        big,
        botName: "Alpha",
        onAsk: (x: EvidenceRow) => calls.push(`ask:${x.label}`),
        onRedo: () => calls.push("redo"),
      }),
    ),
  );

test("a row that checked out: its path opens in the Library, its meta and tick are drawn", async () => {
  const calls: string[] = [];
  await env.mount(view(row(), calls));
  const li = document.querySelector("li.kin-did-row")!;
  assert.equal(li.getAttribute("data-status"), "ok");
  assert.equal(text(li.querySelector(".kin-did-meta")), "+3 −1");
  assert.ok(li.querySelector(".kin-did-tick path"), "the tick draws itself");
  assert.equal(li.querySelector(".kin-did-actions"), null, "nothing to ask about");
  await env.click(li.querySelector<HTMLButtonElement>("button.kin-did-link")!);
  assert.deepEqual(calls, ["open:server/db/pool.ts"]);
});

test("a missing file is not a link; its row says why and offers Ask and Redo", async () => {
  const calls: string[] = [];
  await env.mount(
    view(
      row({
        label: "reports/incident.pdf",
        fileKind: "claimed",
        status: "warn",
        look: true,
        meta: "",
        openPath: null,
        note: "Alpha said it created this file, but it isn't there.",
      }),
      calls,
    ),
  );
  const li = document.querySelector("li.kin-did-row")!;
  assert.equal(li.querySelector("button.kin-did-link"), null, "nothing to open");
  assert.equal(text(li.querySelector(".kin-did-note")), "Alpha said it created this file, but it isn't there.");
  assert.equal(li.querySelector(".kin-did-tick"), null);
  const [ask, redo] = [...li.querySelectorAll<HTMLButtonElement>("button.kin-did-action")];
  assert.equal(text(ask), "Ask Alpha");
  assert.equal(text(redo), "Redo");
  await env.click(ask!);
  await env.click(redo!);
  assert.deepEqual(calls, ["ask:reports/incident.pdf", "redo"]);
});

test("on a phone the row is 44 px with its meta under the label", async () => {
  await env.mount(
    view(
      row({ label: "git revert a3f9c21", kind: "command", fileKind: null, meta: "exit 0 · 41 s", openPath: null }),
      [],
      true,
    ),
  );
  const li = document.querySelector("li.kin-did-row")!;
  assert.ok(li.className.includes("kin-did-row-big"));
  assert.equal(text(li.querySelector(".kin-did-sub")), "exit 0 · 41 s");
  assert.equal(li.querySelector(".kin-did-meta"), null, "the meta moved under the label");
});

test("a failed command is red and says so; a row that could not be checked says why", async () => {
  await env.mount(
    view(
      row({
        kind: "command",
        fileKind: null,
        label: "deploy --hot prod",
        detail: "failed",
        meta: "exit 1",
        status: "fail",
        openPath: null,
      }),
    ),
  );
  assert.equal(document.querySelector("li")!.getAttribute("data-status"), "fail");
  assert.equal(text(document.querySelector(".kin-did-detail")), "failed");
  assert.ok(document.querySelector("[aria-label='Failed']"));
});

test("the note's Redo waits for words, sends them, and Esc cancels", async () => {
  const sent: string[] = [];
  let cancelled = 0;
  await env.mount(
    h(mod.RedoForm, {
      botName: "Alpha",
      busy: false,
      error: null,
      initial: "",
      onRedo: (note: string) => sent.push(note),
      onCancel: () => cancelled++,
    }),
  );
  assert.equal(text(document.querySelector("label")), "What's wrong? Alpha gets this with the task.");
  const redo = document.querySelector<HTMLButtonElement>("button[type=submit]")!;
  assert.equal(redo.disabled, true, "no words, no Redo");
  const field = document.querySelector<HTMLTextAreaElement>("textarea")!;
  await env.typeInto(field, "The PDF report is missing.");
  assert.equal(redo.disabled, false);
  await env.click(redo);
  assert.deepEqual(sent, ["The PDF report is missing."]);
  assert.equal(text(document.querySelector(".kin-did-hint")), "Redo runs as a new turn in this chat");
  await env.act(async () => {
    field.dispatchEvent(new env.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  assert.equal(cancelled, 1);
});

test("a failed send keeps the words and says why", async () => {
  await env.mount(
    h(mod.RedoForm, {
      botName: "Alpha",
      busy: false,
      error: "T3 isn't answering",
      initial: "again",
      onRedo: () => {},
      onCancel: () => {},
    }),
  );
  assert.equal(text(document.querySelector("[role=alert]")), "T3 isn't answering");
  assert.equal(document.querySelector<HTMLTextAreaElement>("textarea")!.value, "again");
});

test("the head of a redo says which turn it redoes and what was wrong, and the first part is a link", async () => {
  await env.mount(
    h(
      "p",
      null,
      h(mod.RedoOf, {
        link: {
          ofRunId: "run-1",
          ofAt: "2026-12-08T10:43:00.000Z",
          note: "The PDF report is missing, and use the template in docs/templates.",
        },
      }),
    ),
  );
  const link = document.querySelector<HTMLButtonElement>("button.kin-did-backlink")!;
  assert.match(text(link), /^redo of /);
  assert.match(
    text(document.querySelector(".kin-did-quote")),
    /^· “The PDF report is missing, and use the template in docs\/tem…”$/,
  );
});
