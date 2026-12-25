// What is being written over a message in line doesn't vanish with it, and what the key U is for (section 54).
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("queue-edits", (path) =>
  [
    `export { keepEdit, useEditsOut, useQueueEdits } from ${path("lib/kinbot/queueEdits.ts")};`,
    `export { chatDraft } from ${path("lib/chatDrafts.ts")};`,
    `export { setUnread, unreadSubject } from ${path("lib/kinbot/unread.ts")};`,
    `export { useApp } from ${path("store.ts")};`,
    `export { setLocale } from ${path("lib/i18n.ts")};`,
  ].join("\n"),
);
const m = env.mod as any;
m.setLocale("pt-BR");
after(() => env.close());
afterEach(() => {
  m.useQueueEdits.setState({ edits: {} });
  return env.unmount();
});
const bot = { slug: "atlas", mainThreadId: "main" };
/** What each message says in T3 once it left; one that isn't here, T3 doesn't answer about. */
let now: Record<string, string> = {};
const took = async (_thread: string, runId: string) => {
  if (!(runId in now)) throw new Error("no answer");
  return now[runId]!;
};
function Line({ line }: { line: string | null }) {
  m.useEditsOut(bot, "trip", line, took);
  return null;
}
const written = () => m.chatDraft(bot, "trip").getSnapshot().text;
const toast = () => m.useApp.getState().toast;
const edit = (runId: string, was: string, draft: string) =>
  m.keepEdit(runId, { threadId: "trip", messageId: `m-${runId}`, was, draft });
const leaves = async () => {
  m.chatDraft(bot, "trip").setText("");
  m.useApp.setState({ toast: null });
  await env.mount(env.h(Line, { line: "" }));
  await env.act(() => new Promise<void>((resolve) => setTimeout(resolve, 10)));
};

test("the message left the line while it was being edited: the words go to the composer, after what is there", async () => {
  now = { r1: "Two rooms", r2: "x", r3: "same" };
  edit("r1", "Two rooms", "Three rooms, with a view");
  await env.mount(env.h(Line, { line: "r1" }));
  await env.render(env.h(Line, { line: null }));
  assert.equal(written(), "", "while the line isn't known nothing moves");
  await env.render(env.h(Line, { line: "" }));
  assert.equal(written(), "Three rooms, with a view");
  assert.match(toast(), /saiu da fila sem esta mudança\. O que você escrevia está no campo abaixo/u);
  edit("r2", "x", "And breakfast");
  await env.render(env.h(Line, { line: "" }));
  assert.equal(written(), "Three rooms, with a view\n\nAnd breakfast");
  edit("r3", "same", "same");
  await env.render(env.h(Line, { line: "" }));
  assert.equal(written(), "Three rooms, with a view\n\nAnd breakfast", "nothing was changed: nothing is moved");
});

test("a change that was saved, though its answer was lost, isn't put in the composer to go twice", async () => {
  now = { r1: "Three rooms" };
  edit("r1", "Two rooms", "Three rooms ");
  await leaves();
  assert.equal(written(), "");
  assert.equal(toast(), null, "and nothing is said of it");
  assert.deepEqual(m.useQueueEdits.getState().edits, {});
  edit("r1", "Two rooms", "Three rooms, with a view");
  await leaves();
  assert.equal(written(), "Three rooms, with a view", "written on after the save: that isn't lost");
});

test("a message changed elsewhere while this one's edit was only open: nothing comes back", async () => {
  now = { r1: "Four rooms" };
  edit("r1", "Two rooms", "Two rooms");
  await leaves();
  assert.equal(written(), "");
  assert.equal(toast(), null);
});

test("with no word from T3, the change is kept and nobody says whether it went", async () => {
  now = {};
  edit("r1", "Two rooms", "Three rooms");
  await leaves();
  assert.equal(written(), "Three rooms");
  assert.match(toast(), /não deu para saber se a sua mudança foi junto.*confira antes de enviar/u);
});

test("U is for the page, never for what is under something that is open", () => {
  m.useApp.setState({ page: null, selected: "atlas", selectedThreadId: "trip", bots: { atlas: bot } });
  assert.deepEqual(m.unreadSubject(document.body), { chat: "trip" });
  for (const open of ['<dialog open=""></dialog>', '<div role="dialog"></div>', '<div role="menu"></div>']) {
    const over = document.createElement("div");
    over.innerHTML = open;
    document.body.append(over);
    assert.equal(m.unreadSubject(document.body), null, open);
    over.remove();
  }
  const row = document.createElement("div");
  row.innerHTML = '<button data-unread-chat="main"></button>';
  document.body.append(row);
  assert.deepEqual(m.unreadSubject(row.firstElementChild), { chat: "main" }, "the row that has the focus");
  row.remove();
  m.useApp.setState({ page: "room", selectedRoom: "dm_123" });
  assert.equal(m.unreadSubject(document.body), null, "a private chat has no mark");
});

test("what goes wrong is said in the person's language", async () => {
  await m.setUnread({ room: "nowhere" }, true).catch(() => {});
  assert.doesNotMatch(m.useApp.getState().toast ?? "", /room|found|read in/iu);
});
