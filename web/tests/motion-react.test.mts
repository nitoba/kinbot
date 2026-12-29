// The parts of the motion foundation that live in components: the sidebar's motion hook, Pill's loading state and
// the Modal's enter and exit. The stylesheet itself is read as text in motion.test.mts.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, afterEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

type Motion = { className?: string; style: Record<string, string>; onAnimationEnd: (event: unknown) => void };
const env = await moduleEnv<{
  useSidebarMotion: (compact: boolean, enabled: boolean, width: number) => Motion;
  Pill: unknown;
  Modal: unknown;
  Menu: unknown;
  installOverlayExit: (win: unknown) => () => void;
  modalPanels: () => Element[];
  GHOST_MS: number;
  enterOnce: (element: HTMLElement | null) => void;
  withoutEntrance: (draw: () => void) => void;
  hasOpenOverlay: () => boolean;
}>(
  "motion",
  (path) => `export { useSidebarMotion } from ${path("lib/kinbot/sidebarMotion.ts")};
             export { installOverlayExit, modalPanels, hasOpenOverlay, GHOST_MS } from ${path("lib/kinbot/overlayExit.ts")};
             export { enterOnce, withoutEntrance } from ${path("lib/kinbot/enter.ts")};
             export { Pill, Modal, Menu } from ${path("components/ui.tsx")};`,
);
const { h, mod } = env;
after(() => env.close());
afterEach(() => env.unmount());

function Rail({ compact, enabled = true }: { compact: boolean; enabled?: boolean }) {
  const motion = mod.useSidebarMotion(compact, enabled, 300);
  return (h as (...args: unknown[]) => unknown)(
    "aside",
    { id: "rail", className: motion.className, style: motion.style, onAnimationEnd: motion.onAnimationEnd },
    (h as (...args: unknown[]) => unknown)("span", { id: "face" }),
  );
}
const rail = () => document.getElementById("rail")!;
const animationEnd = (target: Element) =>
  env.mod.act(async () => {
    target.dispatchEvent(new env.window.Event("animationend", { bubbles: true }));
  });

test("the rail has no motion on its first render, then expands or collapses with the toggle", async () => {
  await env.mount(h(Rail, { compact: true }));
  assert.ok(!rail().className, "no motion on mount");
  assert.equal(rail().style.getPropertyValue("--kin-sidebar-w"), "300px");
  await env.render(h(Rail, { compact: false }));
  assert.equal(rail().className, "kin-sidebar-expanding");
  await env.render(h(Rail, { compact: true }));
  assert.equal(rail().className, "kin-sidebar-collapsing");
});

test("only the rail's own animation end clears the motion, not a face's", async () => {
  await env.mount(h(Rail, { compact: true }));
  await env.render(h(Rail, { compact: false }));
  await animationEnd(document.getElementById("face")!);
  assert.equal(rail().className, "kin-sidebar-expanding", "a bubbling animation does not end the rail's");
  await animationEnd(rail());
  assert.ok(!rail().className, "the rail's end clears it, so nothing stays clipped");
  await env.render(h(Rail, { compact: true }));
  assert.equal(rail().className, "kin-sidebar-collapsing", "and the next toggle starts again");
});

test("a sidebar that is a full-screen list has no rail motion", async () => {
  await env.mount(h(Rail, { compact: true, enabled: false }));
  await env.render(h(Rail, { compact: false, enabled: false }));
  assert.ok(!rail().className);
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const button = () => document.querySelector("button")!;
const ghosts = () => [...document.querySelectorAll<HTMLElement>(".kin-exit")];

test("a closed dialog leaves as an inert ghost that fades, is not a dialog any more, and then goes", async () => {
  const stop = mod.installOverlayExit(env.window);
  try {
    await env.mount(h(mod.Modal, { title: "Rename", onClose() {} }, h("button", null, "Save")));
    assert.equal(mod.modalPanels().length, 1);
    await env.render(null);
    await wait(20);
    const [ghost] = ghosts();
    assert.ok(ghost, "the backdrop stays for its exit");
    assert.equal(ghost.parentElement, document.body);
    assert.equal(ghost.dataset.exiting, "backdrop");
    assert.ok(
      ghost.hasAttribute("inert") && ghost.getAttribute("aria-hidden") === "true",
      "not reachable while it fades",
    );
    assert.ok(
      ghost.querySelector("[data-bot-modal]"),
      "it keeps the shell's classes and attributes, so it looks the same",
    );
    assert.equal(mod.modalPanels().length, 0, "a ghost is not an open dialog");
    await wait(mod.GHOST_MS + 40);
    assert.equal(ghosts().length, 0, "it is gone once the exit is over");
  } finally {
    stop();
  }
});

test("a dialog that opens while another fades out is the top dialog and takes the focus", async () => {
  const stop = mod.installOverlayExit(env.window);
  try {
    await env.mount(h(mod.Modal, { title: "First", onClose() {} }, h("button", null, "One")));
    await env.render(null);
    await wait(20);
    assert.equal(ghosts().length, 1);
    await env.render(h(mod.Modal, { title: "Second", onClose() {} }, h("button", { id: "second" }, "Two")));
    const open = mod.modalPanels();
    assert.equal(open.length, 1);
    assert.ok(open[0].contains(document.activeElement), "the focus moved into the new dialog, not nowhere");
  } finally {
    stop();
  }
});

test("a menu leaves the same way, and reduced motion skips the ghost", async () => {
  const stop = mod.installOverlayExit(env.window);
  try {
    const menu = h(mod.Menu, { items: [{ label: "Rename" }], onClose() {}, x: 10, y: 10 });
    await env.mount(menu);
    await env.render(null);
    await wait(20);
    assert.equal(ghosts()[0]?.dataset.exiting, "popover");
    assert.ok(!mod.hasOpenOverlay(), "a menu fading out no longer takes the page's keys");
    document.body.replaceChildren();

    const original = env.window.matchMedia;
    env.window.matchMedia = (() => ({ matches: true })) as unknown as typeof env.window.matchMedia;
    await env.mount(menu);
    await env.render(null);
    await wait(20);
    assert.equal(ghosts().length, 0, "reduced motion: it leaves at once");
    env.window.matchMedia = original;
  } finally {
    stop();
  }
});

test("Pill: loading keeps it a busy, quiet button that ignores clicks, and a disabled one has no hover", async () => {
  let clicks = 0;
  const pill = (props: Record<string, unknown>) =>
    h(mod.Pill, { onClick: () => clicks++, ...props }, props.loading ? "Saving…" : "Save");
  await env.mount(pill({}));
  // Its hover is the stylesheet's, and only for a button that can be pressed.
  const finish = await readFile(new URL("../src/finish.css", import.meta.url), "utf8");
  assert.match(finish, /\.kf-btn:not\(:disabled, \[aria-busy="true"\]\):hover \{/);
  assert.ok(!/\.kf-btn:hover/.test(finish));
  await env.click(button());
  assert.equal(clicks, 1);

  await env.render(pill({ loading: true }));
  assert.equal(button().getAttribute("aria-busy"), "true");
  await env.click(button());
  assert.equal(clicks, 1, "a click while loading does nothing");

  await env.render(pill({ disabled: true }));
  assert.ok(button().disabled);
  assert.ok(!button().hasAttribute("aria-busy"));
});

const rows = (order: string[]) =>
  h(
    "ul",
    null,
    order.map((id) => h("li", { key: id, id, ref: mod.enterOnce })),
  );

test("a row fades up once when it appears, not again when the list reorders, and never under reduced motion", async () => {
  const animated: string[] = [];
  const proto = env.window.HTMLElement.prototype as unknown as { animate?: unknown };
  const original = proto.animate;
  proto.animate = function (this: HTMLElement) {
    animated.push(this.id);
    return {};
  };
  try {
    await env.mount(rows(["a", "b"]));
    assert.deepEqual(animated, ["a", "b"], "each row arrives on first paint");
    await env.render(rows(["b", "a"]));
    assert.deepEqual(animated, ["a", "b"], "a row that only moved does not arrive again");
    await env.render(rows(["c", "b", "a"]));
    assert.deepEqual(animated, ["a", "b", "c"], "a new row does");

    // The stylesheet is asked once, and what comes from a conversation's history is just there.
    const asked = globalThis.getComputedStyle;
    let asks = 0;
    globalThis.getComputedStyle = ((element: Element) => (asks++, asked(element))) as typeof getComputedStyle;
    document.documentElement.style.setProperty("--motion-in", "180ms");
    const arrive = (...ids: string[]) =>
      ids.forEach((id) => mod.enterOnce(Object.assign(document.createElement("li"), { id })));
    arrive("x", "y", "z");
    mod.withoutEntrance(() => arrive("old"));
    globalThis.getComputedStyle = asked;
    assert.equal(asks, 1);
    assert.deepEqual(animated.splice(3), ["x", "y", "z"]);

    const media = env.window.matchMedia;
    env.window.matchMedia = (() => ({ matches: true })) as unknown as typeof env.window.matchMedia;
    await env.render(rows(["d", "c", "b", "a"]));
    env.window.matchMedia = media;
    assert.deepEqual(animated, ["a", "b", "c"], "reduced motion: it is just there");
  } finally {
    proto.animate = original;
  }
});

test("a ghost sits under a dialog that opens in the same moment, and carries no live media", async () => {
  const stop = mod.installOverlayExit(env.window);
  const proto = env.window.HTMLMediaElement.prototype as unknown as { pause: () => void };
  const pause = proto.pause;
  let paused = 0;
  proto.pause = () => {
    paused++;
  };
  try {
    // A menu item that opens a dialog: the menu leaves and the dialog arrives in one commit.
    const menu = h(mod.Menu, { items: [{ label: "Rename" }], onClose() {}, x: 10, y: 10 });
    await env.mount(menu);
    await env.render(h(mod.Modal, { title: "Rename", onClose() {} }, h("button", null, "Save")));
    await wait(20);
    const [ghost] = ghosts();
    const dialog = document.querySelector(".bot-modal-backdrop:not(.kin-exit)")!;
    assert.ok(ghost && dialog);
    assert.ok(
      ghost.compareDocumentPosition(dialog) & env.window.Node.DOCUMENT_POSITION_FOLLOWING,
      "the ghost is earlier in <body>, so the new dialog paints over it",
    );
    await env.render(null);
    document.body.replaceChildren();

    // A file preview: re-attaching its iframe would load the signed URL again, and a playing video would keep going.
    await env.mount(
      h(
        mod.Modal,
        { title: "report.html", onClose() {} },
        h("iframe", { src: "https://files.test/report.html", title: "report" }),
        h("video", { src: "https://files.test/clip.mp4" }),
      ),
    );
    await env.render(null);
    await wait(20);
    const [preview] = ghosts();
    assert.ok(preview, "the dialog still fades out");
    assert.ok(!preview.querySelector("iframe"), "its iframe is dropped, not reloaded");
    assert.ok(paused >= 1, "its video is paused");
  } finally {
    proto.pause = pause;
    stop();
  }
});

test("Pill: a loading submit button does not submit, and its width is locked to the idle one", async () => {
  let submits = 0;
  const proto = env.window.HTMLElement.prototype;
  const offsetWidth = Object.getOwnPropertyDescriptor(proto, "offsetWidth");
  Object.defineProperty(proto, "offsetWidth", { configurable: true, get: () => 72 });
  const form = (loading: boolean) =>
    h(
      "form",
      {
        onSubmit: (event: Event) => {
          event.preventDefault();
          submits++;
        },
      },
      h(mod.Pill, { type: "submit", loading }, loading ? "Saving…" : "Save"),
    );
  try {
    await env.mount(form(false));
    await env.click(button());
    assert.equal(submits, 1, "an idle submit pill submits");
    await env.render(form(true));
    await env.click(button());
    assert.equal(submits, 1, "a loading one does not submit again");
    assert.equal(button().style.width, "72px", "the width, not only a minimum, so the new label cannot widen it");
  } finally {
    if (offsetWidth) Object.defineProperty(proto, "offsetWidth", offsetWidth);
  }
});
