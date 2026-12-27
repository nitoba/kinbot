// Where "Import Bot from ZIP" asks for its file: a drop zone with a hover and a drag-over state, and the chosen
// file as a chip with its name, size and a remove button. Mounted in happy-dom; the drag events carry a stand-in
// `dataTransfer`, because happy-dom has none.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, afterEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv(
  "zip-drop",
  (path) => `export { MAX_ZIP_BYTES, ZipDrop, isZipFile } from ${path("components/kinbot/ZipDrop.tsx")};`,
);
const { h, act, flush, mount, unmount, click, buttonNamed, window } = env;
const { MAX_ZIP_BYTES, ZipDrop, isZipFile } = env.mod as any;
const css = await readFile(new URL("../src/screens.css", import.meta.url), "utf8");
const foundationsCss = await readFile(new URL("../src/foundations.css", import.meta.url), "utf8");
after(() => env.close());
afterEach(() => unmount());

const zipFile = (name = "alpha.zip", bytes = 3) =>
  new window.File([new Uint8Array(bytes)], name, { type: "application/zip" });
const zone = () => document.querySelector<HTMLElement>(".kin-zip")!;
const input = () => document.querySelector<HTMLInputElement>("input[type=file]");

/** A drag event as the browser sends it: `types` says what is being dragged; `files` is only filled on a drop. */
async function drag(type: string, target: Element, { types = ["Files"], files = [] as File[] } = {}) {
  const event = new window.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: { types, files } });
  await act(async () => {
    target.dispatchEvent(event);
    await flush();
  });
  return event;
}

test("a ZIP is a .zip by name or by type", () => {
  assert.equal(isZipFile({ name: "alpha.zip", type: "" }), true, "a system that sends no type");
  assert.equal(isZipFile({ name: "ALPHA.ZIP", type: "" }), true);
  assert.equal(isZipFile({ name: "alpha", type: "application/zip" }), true);
  assert.equal(isZipFile({ name: "alpha", type: "application/x-zip-compressed" }), true);
  assert.equal(isZipFile({ name: "alpha.png", type: "image/png" }), false);
  assert.equal(isZipFile({ name: "zip", type: "text/plain" }), false, "a name that only ends in the letters");
  assert.equal(MAX_ZIP_BYTES, 20 * 1024 * 1024);
});

test("nothing chosen: a drop zone, not the browser's file field", async () => {
  await mount(h(ZipDrop, { file: null, onFile: () => {}, onRemove: () => {} }));
  const text = document.body.textContent ?? "";
  assert.match(text, /Drop a \.zip here, or choose one/);
  assert.doesNotMatch(text, /No file chosen/);
  assert.equal(document.querySelectorAll(".kin-zip-chip").length, 0);
  assert.equal(zone().hasAttribute("data-over"), false);
  assert.equal(input()?.getAttribute("accept"), ".zip", "the picker offers ZIPs");
  assert.equal(input()?.hidden, true, "the system's field never shows");
  assert.ok(buttonNamed(/Drop a \.zip here/), "the whole zone is a button, so the keyboard reaches it");
});

test("dragging a file over the zone turns on the drag-over state, and leaving turns it off", async () => {
  await mount(h(ZipDrop, { file: null, onFile: () => {}, onRemove: () => {} }));
  await drag("dragenter", zone());
  assert.equal(zone().hasAttribute("data-over"), true);
  assert.match(document.body.textContent ?? "", /Drop to add this ZIP/);
  // Crossing into a child fires dragenter on it before dragleave on the zone: it is still over.
  const icon = document.querySelector(".kin-zip-icon")!;
  await drag("dragenter", icon);
  await drag("dragleave", zone());
  assert.equal(zone().hasAttribute("data-over"), true, "still over: the pointer is on a child");
  await drag("dragleave", icon);
  assert.equal(zone().hasAttribute("data-over"), false);
  assert.match(document.body.textContent ?? "", /Drop a \.zip here, or choose one/);
});

test("dragging something that isn't a file does nothing", async () => {
  await mount(h(ZipDrop, { file: null, onFile: () => {}, onRemove: () => {} }));
  await drag("dragenter", zone(), { types: ["text/plain"] });
  assert.equal(zone().hasAttribute("data-over"), false);
});

test("dropping a ZIP hands it over and clears the drag-over state", async () => {
  const taken: File[] = [];
  await mount(h(ZipDrop, { file: null, onFile: (file: File) => taken.push(file), onRemove: () => {} }));
  const file = zipFile();
  await drag("dragenter", zone());
  const drop = await drag("drop", zone(), { files: [file] });
  assert.equal(drop.defaultPrevented, true, "the browser doesn't open the file");
  assert.equal(taken.length, 1);
  assert.ok(taken[0] === file, "the very file that was dropped");
  assert.equal(zone().hasAttribute("data-over"), false);
});

test("dropping something that isn't a ZIP says so, doesn't hand it over, and clears on the next good drop", async () => {
  const taken: File[] = [];
  await mount(h(ZipDrop, { file: null, onFile: (file: File) => taken.push(file), onRemove: () => {} }));
  await drag("drop", zone(), { files: [new window.File(["x"], "photo.png", { type: "image/png" })] });
  assert.deepEqual(taken, []);
  assert.match(document.querySelector("[role=alert]")?.textContent ?? "", /isn.t a ZIP/);
  await drag("drop", zone(), { files: [zipFile()] });
  assert.equal(taken.length, 1);
  assert.ok(document.querySelector("[role=alert]") === null, "the message goes with the next good file");
});

test("a file picked from the system's picker is handed over too", async () => {
  const taken: File[] = [];
  await mount(h(ZipDrop, { file: null, onFile: (file: File) => taken.push(file), onRemove: () => {} }));
  const file = zipFile("picked.zip");
  Object.defineProperty(input()!, "files", { configurable: true, value: [file] });
  await act(async () => {
    input()!.dispatchEvent(new window.Event("change", { bubbles: true }));
    await flush();
  });
  assert.deepEqual(taken, [file]);
});

test("a chosen file shows as a chip with its name and size, and the remove button hands it back", async () => {
  let removed = 0;
  const file = zipFile("alpha-bot.zip", 2.5 * 1024 * 1024);
  await mount(h(ZipDrop, { file, onFile: () => {}, onRemove: () => void removed++ }));
  const chip = document.querySelector(".kin-zip-chip")!;
  assert.ok(chip);
  assert.equal(chip.querySelector(".kin-zip-name")?.textContent, "alpha-bot.zip");
  assert.equal(chip.querySelector(".kin-zip-size")?.textContent, "2.5\u00a0MB");
  assert.equal(zone().hasAttribute("data-has-file"), true);
  assert.doesNotMatch(document.body.textContent ?? "", /Drop a \.zip here/, "the prompt gives way to the chip");
  assert.ok(buttonNamed("Choose a different ZIP"), "a different file can still be chosen");
  await click(document.querySelector('button[aria-label="Remove alpha-bot.zip"]'));
  assert.equal(removed, 1);
});

test("the file field stays mounted from nothing chosen to a chosen file, so a second pick still arrives", async () => {
  const taken: File[] = [];
  const onFile = (file: File) => void taken.push(file);
  await mount(h(ZipDrop, { file: null, onFile, onRemove: () => {} }));
  const before = input();
  assert.ok(before);
  await env.render(h(ZipDrop, { file: zipFile(), onFile, onRemove: () => {} }));
  assert.ok(input() === before, "the same <input>: a change event on it still reaches the dialog");
  const again = zipFile("again.zip");
  Object.defineProperty(before, "files", { configurable: true, value: [again] });
  await act(async () => {
    before.dispatchEvent(new window.Event("change", { bubbles: true }));
    await flush();
  });
  assert.deepEqual(taken, [again]);
});

test("while the file is being checked, nothing can be dropped, picked or removed", async () => {
  const taken: File[] = [];
  let removed = 0;
  await mount(
    h(ZipDrop, { file: zipFile(), disabled: true, onFile: (f: File) => taken.push(f), onRemove: () => void removed++ }),
  );
  await drag("dragenter", zone());
  assert.equal(zone().hasAttribute("data-over"), false);
  await drag("drop", zone(), { files: [zipFile("late.zip")] });
  assert.deepEqual(taken, []);
  const remove = document.querySelector<HTMLButtonElement>(".kin-zip-remove")!;
  assert.equal(remove.disabled, true);
  assert.equal(input()?.disabled, true);
  await click(remove);
  assert.equal(removed, 0);
});

test("while the dialog is busy, a file dropped on the zone is still kept in the page, not opened by the browser", async () => {
  const taken: File[] = [];
  await mount(h(ZipDrop, { file: zipFile(), disabled: true, onFile: (f: File) => taken.push(f), onRemove: () => {} }));
  const over = await drag("dragover", zone());
  assert.equal(over.defaultPrevented, true, "the browser doesn't take the drag over for a download");
  const drop = await drag("drop", zone(), { files: [zipFile("late.zip")] });
  assert.equal(drop.defaultPrevented, true, "or the drop");
  assert.deepEqual(taken, [], "and the zone does nothing with it");
  assert.equal(zone().hasAttribute("data-over"), false);
  // Free again: the same drop lands.
  await env.render(h(ZipDrop, { file: null, onFile: (f: File) => taken.push(f), onRemove: () => {} }));
  await drag("drop", zone(), { files: [zipFile("now.zip")] });
  assert.equal(taken.length, 1);
});

test("a file dropped beside the zone isn't opened by the browser, and a drag of text is left alone", async () => {
  await mount(h(ZipDrop, { file: null, onFile: () => {}, onRemove: () => {} }));
  const beside = await drag("drop", document.body, { files: [zipFile()] });
  assert.equal(beside.defaultPrevented, true, "the dialog isn't lost to a download");
  const over = await drag("dragover", document.body);
  assert.equal(over.defaultPrevented, true);
  const text = await drag("dragover", document.body, { types: ["text/plain"] });
  assert.equal(text.defaultPrevented, false, "dragging text keeps the browser's own behaviour");
});

test("the zone's states are styled, and every movement waits for motion to be allowed", () => {
  for (const rule of [
    ".kin-zip-zone:hover:enabled",
    ".kin-zip-zone:focus-visible",
    ".kin-zip[data-over] .kin-zip-zone",
    ".kin-zip[data-over] .kin-zip-icon",
    ".kin-zip-chip",
    ".kin-zip-remove:hover:enabled",
  ]) {
    assert.ok(css.includes(rule), `${rule} is styled`);
  }
  // The landing, the ring, the shake and the zone's entrance are declared only in a no-preference block.
  const section = css.slice(css.indexOf("Import Bot from ZIP"));
  const outside = section.replaceAll(/@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}\n/g, "");
  assert.equal(/animation\s*:/.test(outside), false, "no animation runs when motion is reduced");
  for (const name of ["kin-zip-land", "kin-zip-ring", "kin-zip-shake"]) {
    assert.ok(section.includes(`animation: ${name}`), `${name} is used`);
  }
});

test("an actions-only footer sits at the end, like the other dialogs", () => {
  assert.match(foundationsCss, /\.kin-modal-foot-end\s*\{[^}]*justify-content:\s*flex-end/);
});
