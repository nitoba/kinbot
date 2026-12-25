// A bot's memory in two parts, on the owner's page, with the real React DOM and components; only HTTP is mocked, by a small gateway that
// moves lines between the sides. Compare DOM nodes with booleans, never assert.equal on an element.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, afterEach, beforeEach, test } from "node:test";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { buildOnce, domWindow, entryChunk } from "./support.mts";

const channels: MessageChannel[] = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
};
const window = domWindow(new Window({ url: "http://memory-two.test" }));
for (const key of [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "HTMLTextAreaElement",
  "HTMLInputElement",
  "Element",
  "Node",
  "Event",
  "KeyboardEvent",
  "MouseEvent",
  "localStorage",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "IntersectionObserver",
])
  Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.getComputedStyle = (element) => window.getComputedStyle(element);
const src = fileURLToPath(new URL("../src/", import.meta.url));
const from = (file: string) => JSON.stringify(`${src}${file}`);
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [
    {
      name: "memory-two-test-entry",
      resolveId: (id) => (id.endsWith("virtual:memory-two-tests") ? "\0memory-two-tests" : undefined),
      load: (id) =>
        id === "\0memory-two-tests"
          ? `
      export { createElement, act } from "react";
      export { createRoot } from "react-dom/client";
      export { MemoryView } from ${from("components/kinbot/MemoryView.tsx")};
      export { OwnMemoryHint, OwnMemoryMissed } from ${from("components/kinbot/OwnMemoryLines.tsx")};
      export { useApp } from ${from("store.ts")};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:memory-two-tests", write: false },
});
const testDir = await mkdtemp(join(tmpdir(), "bot-memory-two-"));
const testEntry = join(testDir, "components.mjs");
await writeFile(testEntry, entryChunk(bundle).code);
const {
  createElement: h,
  act,
  createRoot,
  MemoryView,
  OwnMemoryHint,
  OwnMemoryMissed,
  useApp,
} = await import(pathToFileURL(testEntry).href);
after(async () => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  await window.happyDOM.close();
  await rm(testDir, { recursive: true });
});

const bot = { slug: "alpha", name: "Atlas", mainThreadId: "t-alpha", shape: "sphere", color: "green" };
type Line = Record<string, any>;
const line = (id: string, text: string, side: string, source: object): Line => ({
  id,
  text,
  side,
  label: null,
  group: null,
  author: "bot",
  status: "active",
  source,
  createdAt: new Date().toISOString(),
  updatedAt: "2026-12-24T10:51:00.000Z",
});
const ANA = { id: "ana", name: "Ana Beatriz", color: null, rooms: ["Financeiro"], alone: true, manages: false };

let root: any,
  host: HTMLElement,
  lines: Line[],
  split: any,
  calls: string[],
  fail: string,
  elsewhere: boolean,
  lost: boolean,
  away: string[],
  onlyHere: boolean;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
beforeEach(() => {
  fail = "";
  elsewhere = lost = false;
  away = [];
  onlyHere = false;
  calls = [];
  lines = [
    line("a", "The accountant is Paulo.", "mine", { kind: "chat", label: "Contracts", threadId: "t-1" }),
    line("b", "Reports go out as PDF.", "mine", { kind: "earlier", label: "Earlier notes" }),
    line("c", "Invoices go to Ana by the 5th.", "common", { kind: "chat", label: "x", threadId: "t-room" }),
  ];
  const at = "2026-12-24T10:00:00.000Z";
  const counts = { mine: 2, common: 1 };
  split = { phase: "separate", at, who: ["Ana Beatriz"], readers: [ANA], card: false, counts, alone: false };
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const path = String(url);
    const body = init.body ? JSON.parse(String(init.body)) : {};
    if (init.method && init.method !== "GET") calls.push(`${init.method} ${path} ${JSON.stringify(body)}`);
    if (lost && path.endsWith("/sides")) for (const one of lines) if (body.ids.includes(one.id)) one.side = body.to;
    if (fail && path.includes(fail)) return json({ error: "nope" }, 500);
    if (path.endsWith("/memory/review")) {
      const stats = { remembered: lines.length, writtenByYou: 0, pending: 0, lastAt: null };
      const settings = { mode: "auto", showInChat: true };
      const more = { ...(split ? { split } : {}), ...(away.length ? { elsewhere: away } : {}), onlyHere };
      return json({ settings, entries: lines, stats, revision: calls.length + 1, ...more });
    }
    if (path.endsWith("/memory/entries")) {
      if (body.text.startsWith("ghp_")) return json({ error: "secret", code: "secret", found: "••••••••" }, 400);
      const added = line("n", body.text, body.side, { kind: "owner", label: "You" });
      lines.push(added);
      return json({ entry: added }, 201);
    }
    if (path.endsWith("/sides")) {
      if (elsewhere) {
        for (const one of lines) if (body.ids.includes(one.id)) one.side = body.to;
        return json({ moved: [], already: body.ids });
      }
      for (const one of lines) if (body.ids.includes(one.id)) one.side = body.to;
      return json({ moved: body.ids, already: [] });
    }
    if (path.endsWith("/split")) {
      if (body.do === "seen") split = { ...split, card: false };
      if (body.do === "keep") split = { ...split, alone: false };
      if (body.do === "join") split = null;
      return json({ split });
    }
    if (path === "/api/bots/alpha/skills")
      return json({
        skills: ["hand", "store", "hand", "computer"].map((origin, n) => ({
          name: `s${n}`,
          description: "",
          origin,
          folders: [],
        })),
      });
    if (path.endsWith("/skills/updates")) return json({ updates: [] });
    if (path.startsWith("/api/computer-skills/")) return json({ changes: [] });
    if (path.includes("/start?")) return json({ missed: true });
    if (path.endsWith("/start")) return json({ ok: true });
    if (path.includes("/own-memory-hints/"))
      return json(
        init.method === "POST"
          ? { ok: true }
          : { hint: { slug: "alpha", turnId: "turn", entry: lines[0], readers: [ANA] } },
      );
    return json({});
  }) as typeof fetch;
  const rooms = { r: { id: "r", name: "Financeiro", members: [], threadIds: ["t-room"] } };
  useApp.setState({ bots: { alpha: bot }, selected: "alpha", allRooms: rooms, threads: {} });
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.querySelectorAll(".kin-modal-backdrop").forEach((node) => node.remove());
});
const settle = () =>
  act(async () => {
    for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  });
const render = async (node: unknown = h(MemoryView, { bot })) => {
  await act(async () => root.render(node));
  await settle();
};
const dialog = () => document.body.querySelector("[role=dialog]");
const button = (label: string, scope: ParentNode = host) =>
  [...scope.querySelectorAll("button, [role=radio], [role=tab]")].find(
    (one) => one.getAttribute("aria-label")?.startsWith(label) || one.textContent?.trim().startsWith(label),
  );
async function click(target: Element | undefined | null) {
  assert.ok(target, "the control is rendered");
  await act(async () => {
    target.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  });
  await settle();
}
// A row on its way out leaves a copy that fades: it is not one of the list.
const rows = () =>
  [...host.querySelectorAll(".mem2-row:not([data-ghost])")].map((row) => row.textContent!.replace(/\s+/gu, " "));
const words = () => host.textContent!.replace(/\s+/gu, " ");

test("a bot only the owner uses has the page it had: no mark, no filter", async () => {
  split = null;
  lines = lines.map(({ side: _side, ...one }) => one);
  await render();
  assert.ok(!host.querySelector(".mem2, .mem2-chip"));
  assert.match(words(), /What Atlas knows about you/);
});

test("each memory says whose it is and where it came from, and the filter shows one side", async () => {
  await render();
  assert.equal(rows().length, 3);
  assert.match(rows().join("|"), /Paulo\. ?Only you ?Your chat · Contracts/);
  assert.match(rows().join("|"), /Common ?Room · Financeiro/);
  assert.match(rows().join("|"), /No known origin/);
  assert.match(words(), /Who else talks to Atlas ?A?Ana Beatriz ?Financeiro and private chat/);
  await click(button("Common"));
  assert.equal(rows().length, 1);
});

test("making one common says who gets to know first, can be undone, and says so when it didn't go", async () => {
  await render();
  await click(button("Make common"));
  assert.match(dialog()!.textContent!, /Make this memory common\?[\s\S]*Ana Beatriz[\s\S]*whoever joins a room/);
  assert.deepEqual(calls, [], "asked first");
  await click(button("Make common", dialog()!));
  assert.deepEqual(calls, ['POST /api/own-memory/alpha/sides {"ids":["a"],"to":"common"}']);
  assert.match(words(), /It is common now/);
  await click(button("Undo"));
  assert.equal(calls.at(-1), 'POST /api/own-memory/alpha/sides {"ids":["a"],"to":"mine"}');
  fail = "/sides";
  await click(button("Make common"));
  await click(button("Make common", dialog()!));
  assert.match(words(), /Still only with you ?I couldn't make it common/);
  fail = "";
  elsewhere = true;
  await click(button("Try again"));
  assert.match(words(), /This was already made common at/);
});

test("when the answer to a move is lost, who knows is said only after looking", async () => {
  await render();
  fail = "/sides";
  lost = true;
  await click(button("Make common"));
  await click(button("Make common", dialog()!));
  assert.match(words(), /It is common now/, "it had gone");
  assert.doesNotMatch(words(), /Still only with you/);
  await click(button("Undo"));
  assert.doesNotMatch(words(), /It is common now/);
  fail = "/";
  await click(button("Make common"));
  await click(button("Make common", dialog()!));
  assert.match(words(), /I don't know if it changed ?“The accountant is Paulo\.” I couldn't check/);
  const again = [...host.querySelectorAll("button")].filter((one) => one.textContent === "Try again");
  assert.equal(again.length, 1, "one thing to do about it, not two");
  assert.doesNotMatch(words(), /Still only with you|Nobody else/);
  fail = "";
  lost = false;
  await click(button("Try again"));
  assert.match(words(), /It is common now/);
});

test("a bot whose memory another computer keeps says so, and keeps the page it had", async () => {
  split = null;
  away = ["Air M5"];
  await render();
  assert.match(words(), /Atlas's memory is kept separately on Air M5 ?Other people talk to Atlas there/);
  assert.ok(!host.querySelector(".mem2"));
  assert.doesNotMatch(words(), /stays on this computer/);
});

test("put together again, the computer that had it in two says that it stays there", async () => {
  split = null;
  onlyHere = true;
  await render();
  assert.match(words(), /Atlas's memory stays on this computer ?It was separated here before/);
});

test("the split says what stayed common by what is on record", async () => {
  split.card = true;
  await render();
  assert.match(words(), /They were saved in rooms with other people/);
  assert.match(words(), /no telling where from/);
});

test("who will know is said whole, and an e-mail isn't cut in two", async () => {
  split.card = true;
  lines[0]!.text = "He answers by e-mail.";
  await render();
  assert.ok(!host.querySelector(".mem2-marked .truncate"));
  assert.ok(host.textContent!.includes("by e-\u2060mail"));
});

test("keeping one only for the owner warns that what was said stays said", async () => {
  await render();
  await click(button("Keep only for me"));
  assert.match(dialog()!.textContent!, /What was said can't be taken back[\s\S]*already in Financeiro stay there/);
});

test("the split's card has the numbers, and what is marked goes in one move", async () => {
  split.card = true;
  await render();
  assert.match(words(), /Ana Beatriz came in, and the memory was separated/);
  assert.match(words(), /2 stayed only with you[\s\S]*1 is common/);
  const boxes = [...host.querySelectorAll<HTMLInputElement>(".mem2-mark input")];
  assert.equal(boxes.length, 2, "only what is the owner's is there to mark");
  await click(button("Mark all"));
  await click(button("Make 2 common"));
  assert.deepEqual(calls, [
    'POST /api/own-memory/alpha/sides {"ids":["a","b"],"to":"common"}',
    'POST /api/own-memory/alpha/split {"do":"seen"}',
  ]);
  assert.ok(!host.querySelector(".mem2-split"));
});

test("the split's card says which skills are there for whoever came in: the learned and the hand-added ones", async () => {
  split.card = true;
  await render();
  assert.match(host.querySelector(".mem2-skills")!.textContent!, /2 skills are also there for whoever came in/);
  await click(button("See"));
  assert.ok(dialog(), "their window opens");
});

test("a memory is added as only the owner's unless they say otherwise, and a password isn't one", async () => {
  await render();
  const type = async (text: string) => {
    const field = dialog()!.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!.call(field, text);
      field.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
  };
  await click(button("Add a memory"));
  assert.equal(button("Only you", dialog()!)!.getAttribute("aria-checked"), "true");
  await type("ghp_abc");
  await click(button("Save", dialog()!));
  assert.match(dialog()!.textContent!, /This looks like a password/);
  await click(button("Edit", dialog()!));
  await type("My flight is on the 28th");
  await click(button("Save", dialog()!));
  assert.match(calls.at(-1)!, /"text":"My flight is on the 28th","side":"mine"/);
  assert.equal(rows().length, 4);
});

test("on its way, stopped, and with nobody else left, it says what to do", async () => {
  split.phase = "separating";
  await render();
  assert.match(words(), /Separating Atlas's memory ?Until it's done, rooms get no memories/);
  assert.equal(rows().length, 0);
  await act(async () => root.render(null));
  split.phase = "failed";
  await render();
  await click(button("Try again"));
  assert.equal(calls.at(-1), 'POST /api/own-memory/alpha/split {"do":"again"}');
  assert.match(words(), /isn't separated yet/);
  await act(async () => root.render(null));
  split.joining = true;
  await render();
  assert.match(words(), /Atlas's memory isn't together yet ?Something got in the way/);
  delete split.joining;
  await act(async () => root.render(null));
  Object.assign(split, { phase: "separate", alone: true, readers: [] });
  await render();
  await click(button("Put them together"));
  assert.equal(calls.at(-1), 'POST /api/own-memory/alpha/split {"do":"join"}');
  assert.ok(!host.querySelector(".mem2"), "one list again");
});

test("in a room, the owner's line offers to make it common, or not now", async () => {
  await render(h(OwnMemoryHint, { roomId: "r", turnId: "other" }));
  assert.equal(words(), "", "of another message, it says nothing");
  await render(h(OwnMemoryHint, { roomId: "r", turnId: "turn" }));
  assert.match(words(), /Atlas knows this only with you ?“The accountant is Paulo\.”/);
  await click(button("Make common"));
  assert.match(dialog()!.textContent!, /Who will be able to know/);
  await click(button("Make common", dialog()!));
  assert.match(words(), /It is common now/);
  await click(button("Undo"));
  await click(button("Not now"));
  assert.equal(calls.at(-1), 'POST /api/own-memory-hints/r {"slug":"alpha","id":"a"}');
  assert.equal(words(), "");
});

test("a chat that started without the owner's part can read it again", async () => {
  await render(h(OwnMemoryMissed, { bot, threadId: "t-1" }));
  assert.match(words(), /Atlas started without the memories that are only yours/);
  await click(button("Read again"));
  assert.equal(calls.at(-1), 'POST /api/own-memory/alpha/start {"thread":"t-1"}');
  assert.equal(words(), "");
});

test("a line from another computer says so in the memory of two parts", async () => {
  lines.push(line("e", "Said on the laptop.", "mine", { kind: "unknown", label: "A conversation", elsewhere: true }));
  await render();
  assert.match(host.textContent ?? "", /Said on the laptop\.[\s\S]*?From another of your computers/u);
});
