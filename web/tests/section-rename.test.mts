// Renaming a section of the sidebar (#293): its bots follow the new name, the saved list keeps the section's place, and a
// name another section already has makes the two one.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildOnce, entryChunk } from "./support.mts";

const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "section-rename",
      enforce: "pre",
      resolveId: (id) =>
        id.endsWith("virtual:section-rename") ? "\0entry" : id.endsWith("/store") ? "\0store-stub" : undefined,
      load: (id) =>
        id === "\0entry"
          ? `export { renameSection } from ${JSON.stringify(`${src}lib/kinbot/botMapActions.ts`)};
             export { state } from "../store";`
          : id === "\0store-stub"
            ? `export const state = { sections: [], updates: [] };
               export const changeSettings = async (fn) => { const patch = fn({ sections: state.sections }); if (patch?.sections) state.sections = patch.sections; };
               export const updateBot = async (slug, patch) => { state.updates.push([slug, patch.section]); };
               export const ensureBotSection = async (name) => name;`
            : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:section-rename", write: false },
});
const directory = await mkdtemp(join(tmpdir(), "section-rename-"));
const filename = join(directory, "entry.mjs");
await writeFile(filename, entryChunk(bundle)!.code);
const { renameSection, state } = await import(pathToFileURL(filename).href);
after(() => rm(directory, { recursive: true }));

const members = [{ slug: "lia" }, { slug: "nina" }];
const reset = (sections: string[]) => {
  state.sections = sections;
  state.updates = [];
};

test("a renamed section keeps its place in the saved list, and its bots move to the new name", async () => {
  reset(["Home & life", "Work", "Play"]);
  await renameSection("Work", "  Trabalho   duro ", members);
  assert.deepEqual(state.sections, ["Home & life", "Trabalho duro", "Play"]);
  assert.deepEqual(state.updates, [
    ["lia", "Trabalho duro"],
    ["nina", "Trabalho duro"],
  ]);
});

test("a name another section has, in any case, makes the two one, in the place of the one that had it", async () => {
  reset(["Home & life", "Work", "Play"]);
  await renameSection("Play", "home & LIFE", members);
  assert.deepEqual(state.sections, ["Home & life", "Work"]);
  assert.deepEqual(state.updates, [
    ["lia", "Home & life"],
    ["nina", "Home & life"],
  ]);
});

test("an empty name or the same name changes nothing; a section only bots name is saved under its new one", async () => {
  reset(["Work"]);
  await renameSection("Work", "   ", members);
  await renameSection("Work", "Work", members);
  assert.deepEqual([state.sections, state.updates], [["Work"], []]);
  await renameSection("Elsewhere", "Somewhere", [{ slug: "dev" }]);
  assert.deepEqual(state.sections, ["Work", "Somewhere"]);
  assert.deepEqual(state.updates, [["dev", "Somewhere"]]);
});
