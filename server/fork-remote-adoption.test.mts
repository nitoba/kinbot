// fork (#89): a Bot adopted from another machine's project gets its local memory the guarded way a local adoption does.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createRemoteAdoptedData } from "./fork-remote-adoption.mts";
import { testDir } from "./fork-testdirs.mts";

function place() {
  const root = testDir("kb-remote-adopt-");
  const botsRoot = path.join(root, "bots");
  mkdirSync(botsRoot, { recursive: true });
  const owner = path.join(root, "owner-file");
  writeFileSync(owner, "the owner's file\n");
  return { root, botsRoot, owner, dir: path.join(botsRoot, "media") };
}

test("a remote adoption makes the Bot's memory and library in its folder", async () => {
  const p = place();
  await createRemoteAdoptedData(p.botsRoot, p.dir, "Media");
  assert.equal(readFileSync(path.join(p.dir, "memory", "MEMORY.md"), "utf8"), "# Media memory\n\n");
  assert.ok(existsSync(path.join(p.dir, "library")));
});

test("a link a bot put at the memory file or at the Bot's folder is refused, never written through", async () => {
  const atFile = place();
  mkdirSync(path.join(atFile.dir, "memory"), { recursive: true });
  symlinkSync(atFile.owner, path.join(atFile.dir, "memory", "MEMORY.md"));
  await assert.rejects(createRemoteAdoptedData(atFile.botsRoot, atFile.dir, "Media"), /link/);
  assert.equal(readFileSync(atFile.owner, "utf8"), "the owner's file\n");

  const atFolder = place();
  const elsewhere = path.join(atFolder.root, "elsewhere");
  mkdirSync(elsewhere);
  symlinkSync(elsewhere, atFolder.dir);
  await assert.rejects(createRemoteAdoptedData(atFolder.botsRoot, atFolder.dir, "Media"), /link/);
  assert.equal(existsSync(path.join(elsewhere, "memory")), false, "nothing was made where the link points");
});
