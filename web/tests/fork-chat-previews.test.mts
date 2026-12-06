// fork: every bot chat's last message comes from the gateway's previews (real T3 shells carry none), a batch at a time,
// and a chat is asked for again only when its stamp moved.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildOnce, entryChunk } from "./support.mts";

// The store reads its saved state at load; nothing here needs a browser beyond that.
const saved = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
    removeItem: (key: string) => void saved.delete(key),
  },
});

const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [
    {
      name: "fork-chat-previews",
      resolveId: (id) => (id.endsWith("virtual:chat-previews") ? "\0chat-previews" : undefined),
      load: (id) =>
        id === "\0chat-previews"
          ? `export { refreshChatPreviews } from ${JSON.stringify(`${src}lib/fork/chatPreviews.ts`)};
             export { useApp } from ${JSON.stringify(`${src}store/context.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:chat-previews", write: false },
});
const directory = await mkdtemp(join(tmpdir(), "fork-chat-previews-"));
const filename = join(directory, "entry.mjs");
await writeFile(filename, entryChunk(bundle)!.code);
const { refreshChatPreviews, useApp } = await import(pathToFileURL(filename).href);
after(() => rm(directory, { recursive: true }));

type Stamps = Record<string, string>;
const shell = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  projectId: "p-atlas",
  title: id,
  tags: ["kinbot:chat"],
  archivedAt: null,
  pinnedAt: null,
  updatedAt: "2026-01-01T00:00:00.000Z",
  latestVisibleMessage: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
  ...extra,
});

test("every bot chat, archived ones too, gets its preview in batches, and only a chat whose stamp moved is asked again", async () => {
  const chats = Array.from({ length: 250 }, (_, index) => shell(`chat-${index}`));
  const others = [
    shell("atlas-main", { tags: [] }),
    shell("routine", { tags: [] }),
    shell("archived", { archivedAt: "2026-01-02T00:00:00.000Z" }),
  ];
  useApp.setState({
    bots: { atlas: { slug: "atlas", name: "Atlas", projectId: "p-atlas", mainThreadId: "atlas-main" } },
    threads: Object.fromEntries([...chats, ...others].map((thread) => [thread.id, thread])),
    previews: {},
  });
  const asked: Stamps[] = [];
  const fetch = async (stamps: Stamps) => {
    asked.push(stamps);
    return Object.fromEntries(
      Object.keys(stamps).map((id) => [id, { kind: "text", role: "assistant", text: `last words of ${id}`, at: null }]),
    );
  };
  await refreshChatPreviews(fetch);
  assert.deepEqual(
    asked.map((stamps) => Object.keys(stamps).length),
    [200, 51],
    "the gateway takes at most 200 stamps a request",
  );
  const all = asked.flatMap((stamps) => Object.keys(stamps));
  assert.ok(all.includes("archived"), "archived chats show on All chats too");
  assert.ok(
    !all.includes("routine") && !all.includes("atlas-main"),
    "only the bot's chats; the main one upstream reads",
  );
  assert.equal(useApp.getState().previews["chat-7"]?.text, "last words of chat-7");

  asked.length = 0;
  await refreshChatPreviews(fetch);
  assert.equal(asked.length, 0, "nothing moved, nothing is asked");

  useApp.setState((state: { threads: Record<string, { updatedAt: string }> }) => ({
    threads: { ...state.threads, "chat-3": { ...state.threads["chat-3"]!, updatedAt: "2026-01-03T00:00:00.000Z" } },
  }));
  await refreshChatPreviews(fetch);
  assert.deepEqual(asked, [{ "chat-3": "2026-01-03T00:00:00.000Z" }]);
});

test("a chat the gateway left out is asked again next time, unless it has nothing to say", async () => {
  const talked = { latestUserMessageAt: "2026-01-01T00:00:00.000Z" };
  useApp.setState({
    bots: { atlas: { slug: "atlas", name: "Atlas", projectId: "p-atlas", mainThreadId: "atlas-main" } },
    threads: {
      slow: shell("slow", talked),
      quick: shell("quick", talked),
      blank: shell("blank", { latestUserMessageAt: null }),
    },
    previews: {},
  });
  const asked: string[][] = [];
  // The gateway answers only "quick": "slow" timed out, "blank" has no messages.
  const fetch = async (stamps: Stamps) => {
    asked.push(Object.keys(stamps).toSorted());
    return stamps.quick ? { quick: { kind: "text", role: "assistant", text: "ok", at: null } } : {};
  };
  await refreshChatPreviews(fetch);
  await refreshChatPreviews(fetch);
  assert.deepEqual(asked, [["blank", "quick", "slow"], ["slow"]]);
});
