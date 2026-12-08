// The pinned ai-memory (issue #112): which archive, which digest, and that a download that doesn't check out is never run.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  AI_MEMORY_ASSETS,
  AI_MEMORY_VERSION,
  download,
  installAiMemory,
  installedBinary,
  platformOf,
  pruneOldReleases,
  releaseBinary,
  releaseUrl,
} from "./fork-memory-release.mts";

const temp = () => mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), "kinbot-release-"));

/** A tar.gz with a fake `ai-memory` that prints its version, as the real archive's `./ai-memory`. */
function fakeArchive(dir: string, version = AI_MEMORY_VERSION) {
  const src = path.join(dir, "src");
  mkdirSync(src);
  writeFileSync(path.join(src, "ai-memory"), `#!/bin/sh\necho "ai-memory ${version}"\n`, { mode: 0o755 });
  const archive = path.join(dir, "fake.tar.gz");
  assert.equal(spawnSync("tar", ["-czf", archive, "-C", src, "./ai-memory"]).status, 0);
  return {
    archive,
    sha256: createHash("sha256")
      .update(spawnSync("cat", [archive]).stdout)
      .digest("hex"),
  };
}

test("the pin: four archives of one release, each with a SHA-256", () => {
  assert.match(AI_MEMORY_VERSION, /^3\.\d+\.\d+$/);
  assert.deepEqual(Object.keys(AI_MEMORY_ASSETS).toSorted(), [
    "darwin-arm64",
    "darwin-x64",
    "linux-arm64",
    "linux-x64",
  ]);
  for (const asset of Object.values(AI_MEMORY_ASSETS)) {
    assert.match(asset.sha256, /^[0-9a-f]{64}$/);
    assert.match(
      releaseUrl(asset),
      new RegExp(
        `^https://github\\.com/akitaonrails/ai-memory/releases/download/v${AI_MEMORY_VERSION.replaceAll(".", "\\.")}/ai-memory-(linux|macos)-(x86_64|aarch64)\\.tar\\.gz$`,
      ),
    );
  }
  assert.equal(platformOf("linux", "x64"), "linux-x64");
  assert.equal(platformOf("darwin", "arm64"), "darwin-arm64");
  assert.equal(platformOf("win32", "x64"), null);
  assert.equal(platformOf("linux", "ia32"), null);
});

test(
  "an install checks the digest, unpacks the one program and runs it once",
  { skip: process.platform === "win32" },
  async () => {
    const home = temp();
    const work = temp();
    try {
      const { archive, sha256 } = fakeArchive(work);
      const assets = { "linux-x64": { name: "fake.tar.gz", sha256 } };
      const asked: string[] = [];
      const deps = {
        assets,
        platform: "linux" as const,
        arch: "x64",
        download: async (url: string, file: string) => (
          asked.push(url),
          writeFileSync(file, spawnSync("cat", [archive]).stdout),
          1
        ),
      };
      const result = await installAiMemory(home, deps);
      assert.equal(result.installed, true);
      assert.equal(result.binary, releaseBinary(home));
      assert.ok(statSync(result.binary).mode & 0o100, "it can run");
      assert.equal(await installedBinary(home), result.binary);
      assert.match(asked[0], /^https:\/\/github\.com\/akitaonrails\/ai-memory\/releases\/download\/v/);
      // Again: nothing is downloaded.
      assert.equal((await installAiMemory(home, deps)).installed, false);
      assert.equal(asked.length, 1);
      // No half-made folder is left behind.
      assert.deepEqual(readdirSync(path.dirname(releaseBinary(home))).toSorted(), ["ai-memory"]);
      assert.deepEqual(readdirSync(path.join(home, "runtime", "ai-memory")), [AI_MEMORY_VERSION]);
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(work, { recursive: true, force: true });
    }
  },
);

test("a download whose checksum differs is never unpacked or run", async () => {
  const home = temp();
  try {
    let extracted = false;
    await assert.rejects(
      installAiMemory(home, {
        assets: { "linux-x64": { name: "x.tar.gz", sha256: "0".repeat(64) } },
        platform: "linux",
        arch: "x64",
        download: async (_url, file) => (writeFileSync(file, "not what was pinned"), 1),
        extract: async () => void (extracted = true),
      }),
      /checksum/,
    );
    assert.equal(extracted, false);
    assert.equal(existsSync(path.join(home, "runtime", "ai-memory", AI_MEMORY_VERSION)), false);
    assert.equal(await installedBinary(home), null);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test(
  "a program that isn't the pinned release is refused, and a system without an archive says so",
  { skip: process.platform === "win32" },
  async () => {
    const home = temp();
    const work = temp();
    try {
      const { archive, sha256 } = fakeArchive(work, "9.9.9");
      await assert.rejects(
        installAiMemory(home, {
          assets: { "linux-x64": { name: "f.tar.gz", sha256 } },
          platform: "linux",
          arch: "x64",
          download: async (_u, file) => (writeFileSync(file, spawnSync("cat", [archive]).stdout), 1),
        }),
        /doesn't say it is ai-memory/,
      );
      assert.equal(await installedBinary(home), null);
      await assert.rejects(
        installAiMemory(home, { platform: "win32", arch: "x64" }),
        /isn't available for this system/,
      );
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(work, { recursive: true, force: true });
    }
  },
);

test("only https is fetched, and old releases are pruned", async () => {
  await assert.rejects(download("http://github.com/x", "/nonexistent/x"), /Only https/);
  const home = temp();
  try {
    for (const name of ["3.0.0", AI_MEMORY_VERSION])
      mkdirSync(path.join(home, "runtime", "ai-memory", name), { recursive: true });
    assert.deepEqual(await pruneOldReleases(home), ["3.0.0"]);
    assert.deepEqual(readdirSync(path.join(home, "runtime", "ai-memory")), [AI_MEMORY_VERSION]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
