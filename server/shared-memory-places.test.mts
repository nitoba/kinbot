// (#306 stage 1.6) The shared memory per organization: where each bot's is, what `memory_remember` with `everyBot` writes,
// what a session's `<memory>` block carries, what memory search reaches, and an install with one organization unchanged.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { DEFAULT_MEMORY_SETTINGS } from "../shared/memory-review.mts";
import type { Evidence } from "./memory-evidence.mts";
import { createMemoryLedger } from "./memory-ledger.mts";
import { createMemorySearch } from "./memory-search.mts";
import { SHARED_PROJECT, type MemoryStore } from "./memory-store.mts";
import { readMemoryFiles, readSnapshot } from "./memory.mts";
import { openOrganizationsStore } from "./organizations-store.mts";
import { SHARED_MEMORY_HEADER, createSharedMemoryPlaces } from "./shared-memory-places.mts";
import { later } from "./test-cleanup.mts";

function setup(t: TestContext, { second = true }: { second?: boolean } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "kinbot-shared-orgs-"));
  later(t, () => rmSync(root, { recursive: true, force: true }));
  const appDir = path.join(root, "bots", ".botapp");
  mkdirSync(appDir, { recursive: true });
  writeFileSync(path.join(appDir, "shared-memory.md"), "# Shared facts (all Bots)\n\n- The owner's name is Nitoba\n");
  mkdirSync(path.join(root, "keys-dir"), { recursive: true });
  let n = 0;
  const store = openOrganizationsStore(path.join(root, "keys-dir"), {
    newId: () => `org_${String(++n).padStart(12, "0")}`,
  });
  later(t, () => store.close());
  const personal = store.placeUnowned({ bots: [{ slug: "atlas" }], rooms: [] }).organization;
  const work = second ? store.create("Work") : null;
  if (work) store.placeBot("dev", work.id, { fresh: true });
  const places = createSharedMemoryPlaces({ appDir, store: () => store });
  return { root, appDir, store, places, personal, work };
}

const chat: Evidence = {
  readable: true,
  runId: "run-1",
  outside: [],
  origin: {
    kind: "chat",
    label: "Chat",
    threadId: "thread-1",
    messageId: "m1",
    quote: "my client is ACME",
    quoteAt: "2026-12-14T10:00:00Z",
  },
};

test("with one organization every bot reads the shared file it read before", (t) => {
  const { appDir, places } = setup(t, { second: false });
  assert.equal(places.separate(), false);
  assert.equal(places.pathFor("atlas"), path.join(appDir, "shared-memory.md"));
  assert.equal(places.pathFor("someone-new"), path.join(appDir, "shared-memory.md"));
  assert.equal(places.searchable("atlas"), true);
});

test("without the organizations' store every bot reads the first file", () => {
  const places = createSharedMemoryPlaces({ appDir: "/bots/.botapp", store: () => null });
  assert.equal(places.pathFor("dev"), path.join("/bots/.botapp", "shared-memory.md"));
});

test("with two organizations each has its own file; a bot in none has none", async (t) => {
  const { appDir, places, work } = setup(t);
  assert.equal(places.separate(), true);
  assert.equal(places.pathFor("atlas"), path.join(appDir, "shared-memory.md"), "the first keeps the old file");
  const workFile = path.join(appDir, "orgs", work!.id, "shared-memory.md");
  assert.equal(places.pathFor("dev"), workFile);
  assert.equal(places.pathFor("stray"), null);
  assert.equal(existsSync(workFile), false, "made only when needed");
  assert.equal(await places.fileFor("dev"), workFile);
  assert.equal(readFileSync(workFile, "utf8"), SHARED_MEMORY_HEADER);
  assert.equal(await places.fileFor("stray"), null);
  assert.equal(places.searchable("atlas"), true);
  assert.equal(places.searchable("dev"), false, "the searchable copy is the first organization's");
});

test("memory_remember everyBot from a bot of another organization goes in its own file, never the first", async (t) => {
  const { root, appDir, places } = setup(t);
  const botDir = path.join(root, "bots", "dev");
  mkdirSync(path.join(botDir, "memory"), { recursive: true });
  writeFileSync(path.join(botDir, "memory", "MEMORY.md"), "# Dev memory\n\n");
  const ledger = createMemoryLedger({
    dir: path.join(root, "keys-dir", "memory-ledger"),
    sharedFile: path.join(appDir, "shared-memory.md"),
    sharedFileFor: (slug) => places.fileFor(slug),
  });
  const firstBefore = readFileSync(path.join(appDir, "shared-memory.md"), "utf8");
  const saved = await ledger.remember(
    { slug: "dev", botDir },
    { text: "The main client is ACME", everyBot: true },
    { settings: DEFAULT_MEMORY_SETTINGS, evidence: async () => chat },
  );
  assert.equal(saved.result, "saved");
  assert.equal(readFileSync(path.join(appDir, "shared-memory.md"), "utf8"), firstBefore, "Personal's file untouched");
  const workFile = places.pathFor("dev")!;
  assert.match(readFileSync(workFile, "utf8"), /The main client is ACME/u);

  // Each bot's `<memory>` block carries its own organization's shared memory only.
  const devSnapshot = await readSnapshot({
    botDir,
    sharedFile: workFile,
    judge: { shared: await ledger.judgeSharedFor("dev") },
  });
  assert.match(devSnapshot.shared, /ACME/u);
  assert.doesNotMatch(devSnapshot.shared, /Nitoba/u);
  const atlasSnapshot = await readSnapshot({
    botDir,
    sharedFile: places.pathFor("atlas"),
    judge: { shared: await ledger.judgeSharedFor("atlas") },
  });
  assert.doesNotMatch(atlasSnapshot.shared, /ACME/u);
  assert.match(atlasSnapshot.shared, /Nitoba/u);

  // A bot in no organization has none to write to.
  const stray = await ledger.remember(
    { slug: "stray", botDir },
    { text: "Something for everyone", everyBot: true },
    { settings: DEFAULT_MEMORY_SETTINGS, evidence: async () => chat },
  );
  assert.equal(stray.result, "refused");
  assert.equal((await readSnapshot({ botDir, sharedFile: null })).shared, "");
  assert.equal((await readMemoryFiles({ botDir, sharedFile: null })).shared.text, "");
});

test("memory search: a bot of another organization never reaches the first one's shared copy", async () => {
  const asked: string[][] = [];
  const store = {
    ready: () => true,
    tokenFor: async () => "aim_token",
    alive: async () => true,
    status: async () => ({ state: "ready" }),
    client: {
      search: async (_token: string, { projects }: { projects: string[] }) => {
        asked.push(projects);
        return projects.map((project) => ({ project, path: "memory/main.md", title: "Main", snippet: "x" }));
      },
      readPage: async () => ({ title: "Shared", body_markdown: "- The owner's name is Nitoba" }),
    },
  } as unknown as MemoryStore;
  const search = createMemorySearch({ store, sharedFor: (slug) => slug !== "dev" });

  const dev = await search.search("dev", "owner name");
  assert.deepEqual(asked.at(-1), ["bot-dev"]);
  assert.ok(dev.hits.every((hit) => hit.scope === "bot"));
  assert.deepEqual((await search.search("dev", "owner", { scope: "shared" })).hits, []);
  assert.equal(await search.read("dev", "shared", "memory/shared.md"), null);

  await search.search("atlas", "owner name");
  assert.deepEqual(asked.at(-1), ["bot-atlas", SHARED_PROJECT], "a bot of the first organization as before");
  assert.ok(await search.read("atlas", "shared", "memory/shared.md"));
});
