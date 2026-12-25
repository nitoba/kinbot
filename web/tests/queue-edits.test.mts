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
function Line({ line }: { line: string[] | null }) {
  m.useEditsOut(bot, "trip", line);
  return null;
}
const written = () => m.chatDraft(bot, "trip").getSnapshot().text;

test("the message left the line while it was being edited: the words go to the composer, after what is there", async () => {
  m.keepEdit("r1", { threadId: "trip", was: "Two rooms", draft: "Three rooms, with a view" });
  await env.mount(env.h(Line, { line: ["r1"] }));
  await env.render(env.h(Line, { line: null }));
  assert.equal(written(), "", "while the line isn't known nothing moves");
  await env.render(env.h(Line, { line: [] }));
  assert.equal(written(), "Three rooms, with a view");
  assert.match(m.useApp.getState().toast, /saiu da fila como estava\. O que você escrevia está no campo abaixo/u);
  m.keepEdit("r2", { threadId: "trip", was: "x", draft: "And breakfast" });
  await env.render(env.h(Line, { line: [] }));
  assert.equal(written(), "Three rooms, with a view\n\nAnd breakfast");
  m.keepEdit("r3", { threadId: "trip", was: "same", draft: "same" });
  await env.render(env.h(Line, { line: [] }));
  assert.equal(written(), "Three rooms, with a view\n\nAnd breakfast", "nothing was changed: nothing is moved");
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
