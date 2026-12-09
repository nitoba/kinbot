import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { strToU8, zipSync } from "fflate";
import { buildOnce, domWindow, entryChunk } from "./support.mts";

const channels: MessageChannel[] = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
};
const window = domWindow(new Window({ url: "http://kinbot.test" }));
for (const key of [
  "window",
  "document",
  "navigator",
  "localStorage",
  "HTMLElement",
  "Event",
  "File",
  "getComputedStyle",
  "IntersectionObserver",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "Element",
  "Node",
])
  Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [
    {
      name: "archive-test",
      resolveId: (id) => (id.endsWith("virtual:archive-test") ? "\0archive-test" : undefined),
      load: (id) =>
        id === "\0archive-test"
          ? `export { createElement, act } from 'react'; export { createRoot } from 'react-dom/client'; export { BotImportPreview, BotExportDialog } from ${JSON.stringify(join(src, "components/BotArchive.tsx"))}; export { NewBotDialog } from ${JSON.stringify(join(src, "components/NewBotDialog.tsx"))};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:archive-test", write: false },
});
const directory = await mkdtemp(join(tmpdir(), "bot-archive-dom-"));
const bundleFile = join(directory, "bundle.mjs");
await writeFile(bundleFile, entryChunk(bundle).code);
const {
  createElement: h,
  act,
  createRoot,
  BotImportPreview,
  BotExportDialog,
  NewBotDialog,
} = await import(pathToFileURL(bundleFile).href);
after(async () => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  await window.happyDOM.close();
  await rm(directory, { recursive: true });
});
const buttons = () => Array.from(document.querySelectorAll<HTMLButtonElement>("button"));
const button = (name: string) => {
  const found = buttons().find((b) => b.textContent?.trim() === name);
  assert.ok(found, name);
  return found;
};
// The file is asked for with a drop zone (components/kinbot/ZipDrop.tsx), not a "Choose ZIP" button
const dropZone = () => buttons().find((b) => /Drop a \.zip here/.test(b.textContent ?? ""));
const report = {
  included: ["AGENTS.md"],
  excluded: [".env"],
  redacted: ["AGENTS.md"],
  warnings: ["Review before using"],
};

test("import keeps a selected file after invalid ZIP and previews a retry before import", async () => {
  let calls = 0,
    imports = 0;
  globalThis.fetch = async (url) => {
    if (String(url).includes("/import/preview"))
      return ++calls === 1
        ? Response.json({ error: "Invalid ZIP" }, { status: 400 })
        : Response.json({
            name: "Alpha 2",
            label: "",
            shape: "sphere",
            color: "teal",
            instructions: "Be kind",
            memory: "Tea",
            skills: [".agents/skills/demo"],
            report,
          });
    if (String(url).includes("/import?"))
      return ++imports === 1
        ? Response.json({ error: "Import incomplete" }, { status: 500 })
        : Response.json({ bot: { slug: "alpha-2" }, report });
    if (String(url).includes("/bot-identities")) return Response.json({ bots: [] });
    return Response.json({ bots: [{ slug: "alpha-2", name: "Alpha 2" }] });
  };
  const root = createRoot(document.body);
  try {
    await act(async () => root.render(h(BotImportPreview, { onClose: () => {}, onComplete: () => {} })));
    assert.ok(dropZone());
    assert.doesNotMatch(document.body.textContent ?? "", /No file chosen/);
    const input = document.querySelector<HTMLInputElement>("input[type=file]");
    assert.ok(input);
    assert.equal(input.getAttribute("accept"), ".zip");
    const chosen = new window.File(["zip"], "alpha.zip", { type: "application/zip" });
    const pick = async () => {
      Object.defineProperty(input, "files", { configurable: true, value: [chosen] });
      await act(async () => input.dispatchEvent(new window.Event("change", { bubbles: true })));
    };
    await pick();
    assert.match(document.querySelector("[role=alert]")?.textContent ?? "", /Invalid ZIP/);
    assert.match(document.body.textContent ?? "", /alpha.zip/);
    assert.equal(document.querySelector(".kin-zip-name")?.textContent, "alpha.zip", "the chosen file shows as a chip");
    await pick();
    assert.match(document.body.textContent ?? "", /Skills \(1\)/);
    assert.match(document.body.textContent ?? "", /\.env/);
    assert.equal((document.querySelector("input:not([type=file])") as HTMLInputElement).value, "Alpha 2");
    await act(async () => button("Import Bot").click());
    assert.match(document.querySelector("[role=alert]")?.textContent ?? "", /Import incomplete/);
    assert.match(document.body.textContent ?? "", /alpha.zip/);
    await act(async () => button("Import Bot").click());
    assert.match(document.body.textContent ?? "", /Bot imported/);
    assert.match(document.body.textContent ?? "", /Review before using/);
    assert.ok(button("Done"));
  } finally {
    await act(async () => root.unmount());
  }
});

test("export reviews the exact archive before downloading it", async () => {
  const bytes = zipSync({ "kinbot-export.json": strToU8(JSON.stringify({ report })) });
  let objectMade = false;
  globalThis.fetch = async () => new Response(bytes, { headers: { "content-type": "application/zip" } });
  const originalCreate = URL.createObjectURL,
    originalRevoke = URL.revokeObjectURL;
  URL.createObjectURL = () => {
    objectMade = true;
    return "blob:fixture";
  };
  URL.revokeObjectURL = () => {};
  const root = createRoot(document.body);
  try {
    await act(async () =>
      root.render(h(BotExportDialog, { bot: { name: "Alpha", slug: "alpha" }, onClose: () => {} })),
    );
    assert.ok(button("Download ZIP").disabled);
    assert.match(document.body.textContent ?? "", /scan can miss secrets/);
    await act(async () => button("Review export").click());
    assert.match(document.body.textContent ?? "", /AGENTS.md/);
    assert.match(document.body.textContent ?? "", /\.env/);
    assert.equal(button("Download ZIP").disabled, false);
    await act(async () => button("Download ZIP").click());
    assert.equal(objectMade, true);
  } finally {
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
    await act(async () => root.unmount());
  }
});

test("full ZIP import is visible on the creation screen without opening More options", async () => {
  const root = createRoot(document.body);
  try {
    await act(async () => root.render(h(NewBotDialog)));
    assert.ok(button("Import Bot…"));
    assert.equal(document.querySelectorAll("#new-bot-more-panel").length, 0);
    await act(async () => button("Import Bot…").click());
    assert.ok(dropZone());
  } finally {
    await act(async () => root.unmount());
  }
});

test("a ZIP dropped on the import dialog is previewed, and removing it starts over", async () => {
  const previews: number[] = [];
  globalThis.fetch = async (url) => {
    if (String(url).includes("/import/preview")) {
      previews.push(1);
      return Response.json({
        name: "Alpha",
        label: "",
        shape: "sphere",
        color: "teal",
        instructions: "",
        memory: "",
        skills: [],
        report,
      });
    }
    return Response.json({ bots: [] });
  };
  const root = createRoot(document.body);
  try {
    await act(async () => root.render(h(BotImportPreview, { onClose: () => {}, onComplete: () => {} })));
    const zone = document.querySelector(".kin-zip")!;
    const drop = new window.Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(drop, "dataTransfer", {
      value: { types: ["Files"], files: [new window.File(["zip"], "dropped.zip", { type: "application/zip" })] },
    });
    await act(async () => {
      zone.dispatchEvent(drop);
    });
    assert.equal(previews.length, 1, "the dropped file is validated like a picked one");
    assert.equal(document.querySelector(".kin-zip-name")?.textContent, "dropped.zip");
    assert.equal((document.querySelector("input:not([type=file])") as HTMLInputElement).value, "Alpha");
    assert.equal(button("Import Bot").disabled, false);
    await act(async () =>
      document.querySelector<HTMLButtonElement>('button[aria-label="Remove dropped.zip"]')!.click(),
    );
    assert.ok(dropZone(), "the zone is back");
    assert.ok(document.querySelector(".kin-zip-chip") === null);
    assert.ok(document.querySelector("input:not([type=file])") === null, "the preview goes with the file");
    assert.equal(button("Import Bot").disabled, true);
    // Cancel and Import sit at the end of the footer, like Kinbot's other dialogs.
    const foot = button("Cancel").parentElement!;
    assert.match(foot.className, /kin-modal-foot-end/);
    assert.deepEqual(
      [...foot.children].map((c) => c.textContent?.trim()),
      ["Cancel", "Import Bot"],
    );
  } finally {
    await act(async () => root.unmount());
  }
});
