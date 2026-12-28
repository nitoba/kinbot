// How wide a conversation is: the setting of this device, focus, and the message being read, which stays in its place.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("chat-width", (path) =>
  [
    `export { setChatWidth, watchChatWidth } from ${path("lib/kinbot/chatWidth.ts")};`,
    `export { keepPlace } from ${path("lib/kinbot/keepPlace.ts")};`,
    `export { canFocus, focusNow, setFocusView, useFocusKeys } from ${path("lib/kinbot/focusView.ts")};`,
    `export { FocusButton } from ${path("components/kinbot/FocusButton.tsx")};`,
    `export { searchActions, shortcutLabel } from ${path("lib/kinbot/searchActions.ts")};`,
    `export { useApp } from ${path("store.ts")};`,
  ].join("\n"),
);
const { h, mount, unmount } = env;
const m = env.mod as any;
const act = env.act as (work: () => unknown) => Promise<void>;
const media = window.matchMedia;
let phone = false;
window.matchMedia = ((query: string) => ({
  matches: phone && query.includes("760px"),
  addEventListener() {},
  removeEventListener() {},
})) as unknown as typeof window.matchMedia;
after(() => {
  window.matchMedia = media;
  return env.close();
});

function Page({ children }: { children?: unknown }) {
  const on = m.useFocusKeys();
  return h("div", { "data-focus": on ?? undefined, id: "shell" }, h(m.FocusButton), children);
}
const worn = () => document.querySelector("#shell")?.getAttribute("data-focus") ?? null;
const press = (key: string, more: object = {}, target: EventTarget = document.body) =>
  act(() => void target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more })));
const box = (top: number, height: number) => () => ({ top, height, bottom: top + height }) as DOMRect;
const keys = { ctrlKey: true, shiftKey: true };

beforeEach(() => {
  phone = false;
  localStorage.clear();
  m.useApp.setState({ page: "room", selectedRoom: "r1", selected: null, detailsOpen: false, sidebarCompact: true });
});
afterEach(async () => {
  await act(() => m.setFocusView(null));
  await unmount();
});

test("the width is a switch on <html>, none for Normal, kept in this browser", () => {
  const root = document.createElement("html");
  const stop = m.watchChatWidth(root);
  const wear = (width: string) => (m.setChatWidth(width), root.dataset.chatWidth);
  assert.deepEqual([root.dataset.chatWidth, wear("wide"), wear("full")], [undefined, "wide", "full"]);
  assert.equal(localStorage.getItem("kinbot.chatWidth"), "full");
  assert.equal(wear("normal"), undefined);
  stop();
});

test("a phone never wears a width", () => {
  phone = true;
  m.setChatWidth("full");
  const root = document.createElement("html");
  m.watchChatWidth(root)();
  assert.equal(root.dataset.chatWidth, undefined);
});

test("focus: the button and the keys turn it on and off, and what it hid comes back as it was", async () => {
  m.useApp.setState({ detailsOpen: true });
  await mount(h(Page));
  const button = document.querySelector<HTMLButtonElement>(".kin-focus-btn")!;
  assert.equal(button.getAttribute("aria-pressed"), "false");
  await act(() => button.click());
  assert.deepEqual([worn(), button.getAttribute("aria-pressed")], ["whole", "true"]);
  assert.equal(m.useApp.getState().detailsOpen, false, "Details leaves with the rest");
  assert.equal(localStorage.getItem("bot.details"), null, "nothing of it is saved");
  await press("F", keys);
  assert.equal(worn(), null);
  const { detailsOpen, sidebarCompact } = m.useApp.getState();
  assert.deepEqual([detailsOpen, sidebarCompact], [true, true]);
  await press("f", { metaKey: true, shiftKey: true });
  assert.equal(worn(), "whole");
});

test("Escape ends focus only when nothing else wants it", async () => {
  await mount(
    h(
      Page,
      {},
      h("input", { id: "name" }),
      h("div", { className: "composer-shell" }, h("textarea", { id: "write" })),
      h("div", { id: "used", onKeyDown: (event: Event) => event.preventDefault() }),
    ),
  );
  await act(() => m.setFocusView("whole"));
  // A menu that closes itself on the key, before focus hears it.
  const menu = document.createElement("div");
  menu.setAttribute("role", "menu");
  document.body.append(menu);
  const close = () => menu.remove();
  document.addEventListener("keydown", close, { once: true });
  await press("Escape");
  assert.deepEqual([worn(), menu.isConnected], ["whole", false], "the menu took it");
  await press("Escape", {}, document.querySelector("#name")!);
  assert.equal(worn(), "whole", "a name being changed");
  await press("Escape", {}, document.querySelector("#used")!);
  assert.equal(worn(), "whole", "the @ list, a question or dictation used it");
  await press("Escape", {}, document.querySelector("#write")!);
  assert.equal(worn(), null);
});

test("focus goes from a room to a chat, ends on another page, and a phone has none", async () => {
  await mount(h(Page));
  await act(() => m.setFocusView("whole"));
  await act(() => m.useApp.setState({ page: null, selected: "alpha", selectedRoom: null }));
  assert.equal(worn(), "whole");
  await act(() => m.useApp.setState({ page: "settings" }));
  assert.deepEqual([worn(), m.focusNow(), m.canFocus()], [null, null, false]);
  await press("F", keys);
  assert.equal(worn(), null, "no conversation, nothing to focus");
  await unmount();
  phone = true;
  m.useApp.setState({ page: "room", selectedRoom: "r1" });
  await mount(h(Page));
  await press("F", keys);
  assert.deepEqual([worn(), document.querySelectorAll(".kin-focus-btn").length], [null, 0]);
});

test("focus ends with a room that is gone or didn't load, and dictation keeps its Escape", async () => {
  const lost = { roomView: null, roomGone: false, roomMissing: false, roomError: null };
  phone = false;
  m.useApp.setState({ page: "room", selectedRoom: "r1", ...lost });
  await mount(h(Page, {}, h("div", { className: "chat-composer", id: "composer" })));
  await act(() => m.setFocusView("whole"));
  assert.equal(worn(), "whole", "still loading");
  const composer = document.querySelector("#composer")!;
  composer.setAttribute("data-rec", "");
  await press("Escape");
  assert.equal(worn(), "whole", "the Escape is the dictation's");
  composer.removeAttribute("data-rec");
  for (const end of [{ roomGone: true }, { roomMissing: true }, { roomError: "x" }]) {
    await act(() => m.useApp.setState(lost));
    await act(() => m.setFocusView("whole"));
    await act(() => m.useApp.setState(end));
    assert.deepEqual([worn(), m.canFocus()], [null, false], Object.keys(end)[0]);
  }
  m.useApp.setState(lost);
});

test("search lists Focus with its keys where there is a conversation", () => {
  const listed = () => m.searchActions(undefined).find((action: { id: string }) => action.id === "focus")?.keys ?? null;
  assert.equal(listed(), "⇧F");
  assert.equal(m.shortcutLabel("⇧F", { platform: "MacIntel" }), "⌘⇧F");
  assert.equal(m.shortcutLabel("⇧F", { platform: "Linux" }), "Ctrl Shift F");
  m.useApp.setState({ page: "home" });
  assert.equal(listed(), null);
});

test("the block being read stays where it is when the column wraps again", () => {
  // Three paragraphs in a window of 200 px, 100 px each, then 60 px each once the page is wider.
  const scroller = document.createElement("div");
  scroller.dataset.keepPlace = "";
  scroller.innerHTML = '<div style="display: block"><p>a</p><p>b</p><p>c</p></div>';
  document.body.append(scroller);
  let each = 100;
  Object.defineProperties(scroller, {
    offsetHeight: { value: 200 },
    clientHeight: { value: 200 },
    scrollHeight: { get: () => each * 30 },
  });
  scroller.getBoundingClientRect = box(0, 200);
  const column = scroller.firstElementChild!;
  column.getBoundingClientRect = () => box(-scroller.scrollTop, each * 30)();
  [...column.children].forEach((child, at) => {
    child.getBoundingClientRect = () => box(at * each - scroller.scrollTop, each)();
  });
  const topOf = (at: number) => column.children[at]!.getBoundingClientRect().top;
  scroller.scrollTop = 40;
  m.keepPlace(() => (each = 60));
  assert.deepEqual([scroller.scrollTop, topOf(1)], [0, 60], "b was at 60 px and still is");
  scroller.scrollTop = each * 30 - 200;
  m.keepPlace(() => (each = 100));
  assert.equal(scroller.scrollTop, 3000, "at the latest message, it stays at the latest");
  scroller.remove();
});
