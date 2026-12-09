// The rename and the releases around it: an updater from before the rename finds and installs this release (it only knows the
// name threebot-<version>.tar.gz), this updater finds both names, and a rollback to a release from before the rename gives
// the database its old name back. Everything runs against files made here; nothing is downloaded or installed for real.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { expectedSum, findRelease, installRelease, type FetchBytes } from "./release.mts";
import { testDir } from "./fork-testdirs.mts";
import { usesLegacyLayout } from "./fork-legacy.mts";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const bun = process.execPath;

/** A GitHub release as the releases API lists it, with these assets. */
const listing = (version: string, assets: string[]) => [
  {
    tag_name: `v${version}`,
    prerelease: false,
    assets: assets.map((name) => ({ name, browser_download_url: `https://dl.test/v${version}/${name}` })),
  },
];
const json = (value: unknown) => ({ ok: true as const, status: 200, json: async () => value });

test("a release that has both names is found under the new one; one from before the rename, under the old one", async () => {
  const both = await findRelease({
    env: {},
    fetchImpl: async () => json(listing("0.3.0", ["kinbot-0.3.0.tar.gz", "threebot-0.3.0.tar.gz", "SHA256SUMS"])),
  });
  assert.equal(both?.archive, "https://dl.test/v0.3.0/kinbot-0.3.0.tar.gz");
  const old = await findRelease({
    env: {},
    fetchImpl: async () => json(listing("0.2.0", ["threebot-0.2.0.tar.gz", "SHA256SUMS"])),
  });
  assert.equal(
    old?.archive,
    "https://dl.test/v0.2.0/threebot-0.2.0.tar.gz",
    "rolling forward to or installing 0.2.0 by number still works",
  );
  assert.equal(await findRelease({ env: {}, fetchImpl: async () => json(listing("0.3.0", ["SHA256SUMS"])) }), null);
});

const emptyListing = async () => json(listing("0.2.0", []));

test("a mirror is asked for the new name, then the old one; THREEBOT_RELEASE_BASE_URL still names the mirror", async () => {
  const fetchImpl = emptyListing;
  const viaNew = await findRelease({ fetchImpl, env: { KINBOT_RELEASE_BASE_URL: "http://m.test/" } });
  assert.equal(viaNew?.archive, "http://m.test/v0.2.0/kinbot-0.2.0.tar.gz");
  assert.equal(viaNew?.legacyArchive, "http://m.test/v0.2.0/threebot-0.2.0.tar.gz");
  const viaOld = await findRelease({ fetchImpl, env: { THREEBOT_RELEASE_BASE_URL: "http://old.test" } });
  assert.equal(viaOld?.sums, "http://old.test/v0.2.0/SHA256SUMS");
  const listed = await findRelease({
    env: { KINBOT_RELEASES_URL: "http://api.test/releases" },
    fetchImpl: async (url) => {
      assert.equal(url, "http://api.test/releases");
      return json(listing("0.3.0", ["kinbot-0.3.0.tar.gz", "SHA256SUMS"]));
    },
  });
  assert.ok(listed);
  await findRelease({
    env: { THREEBOT_RELEASES_URL: "http://api.old/releases" },
    fetchImpl: async (url) => {
      assert.equal(url, "http://api.old/releases");
      return json([]);
    },
  });
});

function tarball(version: string) {
  const dir = testDir("kb-legacy-tar-");
  const root = path.join(dir, `kinbot-${version}`);
  mkdirSync(path.join(root, "server"), { recursive: true });
  writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "kinbot", version }));
  writeFileSync(path.join(root, "server", "package.json"), JSON.stringify({ name: "bot-gateway", version }));
  const file = path.join(dir, "a.tar.gz");
  assert.equal(spawnSync("tar", ["-czf", file, "-C", dir, `kinbot-${version}`]).status, 0);
  return readFileSync(file);
}
const noBun = path.join(testDir("kb-nobun-"), "bun");
writeFileSync(noBun, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
const serve =
  (files: Record<string, Buffer>): FetchBytes =>
  async (url) =>
    files[url]
      ? { ok: true, status: 200, arrayBuffer: async () => files[url] as unknown as ArrayBuffer }
      : { ok: false, status: 404 };

test("a mirror that only has an older release (threebot-<v>.tar.gz) installs it: the new name 404s, the old one is read against its own line", async () => {
  const home = testDir("kb-legacy-home-");
  const archive = tarball("0.2.0");
  const sums = `${sha(archive)}  threebot-0.2.0.tar.gz\n`;
  const found = await findRelease({
    fetchImpl: async () => json(listing("0.2.0", [])),
    env: { KINBOT_RELEASE_BASE_URL: "http://m.test" },
  });
  const dir = await installRelease(found!, {
    home,
    bun: noBun,
    fetchImpl: serve({
      "http://m.test/v0.2.0/threebot-0.2.0.tar.gz": archive,
      "http://m.test/v0.2.0/SHA256SUMS": Buffer.from(sums),
    }),
  });
  assert.equal(JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")).version, "0.2.0");
  // A tampered archive under the old name is refused all the same.
  const home2 = testDir("kb-legacy-home-");
  await assert.rejects(
    installRelease(found!, {
      home: home2,
      bun: noBun,
      fetchImpl: serve({
        "http://m.test/v0.2.0/threebot-0.2.0.tar.gz": Buffer.concat([archive, Buffer.from("x")]),
        "http://m.test/v0.2.0/SHA256SUMS": Buffer.from(sums),
      }),
    }),
    /Checksum mismatch/,
  );
});

// What 0.2.0's updater does with a release, from its release.mts: pickRelease looks for the asset `threebot-<version>.tar.gz` and
// SHA256SUMS; installRelease reads that name's line in SHA256SUMS, checks the digest, and unpacks with --strip-components=1.
test(
  "the release `pack-release` writes can be updated to by an updater from before the rename (the old name, its own line in SHA256SUMS)",
  { skip: !existsSync(path.join(repo, "web", "dist", "index.html")) && "web/dist is not built" },
  () => {
    const out = testDir("kb-pack-");
    const packed = spawnSync(
      bun,
      [path.join(repo, "scripts", "pack-release.mts"), "--out", out, "--version", "9.9.9"],
      { encoding: "utf8" },
    );
    assert.equal(packed.status, 0, packed.stderr);
    assert.deepEqual(
      readdirSync(out)
        .filter((name) => name.endsWith(".tar.gz"))
        .toSorted(),
      ["kinbot-9.9.9.tar.gz", "threebot-9.9.9.tar.gz"],
    );
    const sums = readFileSync(path.join(out, "SHA256SUMS"), "utf8");
    // The old updater: the asset it names, its line, its digest, its unpack.
    const oldName = "threebot-9.9.9.tar.gz";
    const expected = expectedSum(sums, oldName);
    assert.ok(expected, "SHA256SUMS has a line for the old name");
    const bytes = readFileSync(path.join(out, oldName));
    assert.equal(sha(bytes), expected);
    assert.equal(expectedSum(sums, "kinbot-9.9.9.tar.gz"), expected, "the same bytes under both names");
    const staging = testDir("kb-unpack-");
    assert.equal(spawnSync("tar", ["-xzf", path.join(out, oldName), "-C", staging, "--strip-components=1"]).status, 0);
    assert.equal(
      JSON.parse(readFileSync(path.join(staging, "package.json"), "utf8")).version,
      "9.9.9",
      "the version the old updater checks",
    );
    for (const entry of ["server/cli.mjs", "server/gateway.mjs"])
      assert.ok(existsSync(path.join(staging, entry)), `${entry} is what the old unit runs`);
    assert.equal(JSON.parse(readFileSync(path.join(staging, "server", "package.json"), "utf8")).version, "9.9.9");
  },
);

test("releases up to 0.2.0 use the old layout and later ones the new", () => {
  for (const v of ["0.1.9", "0.2.0", "0.2.0-preview.1", "v0.2.0"]) assert.equal(usesLegacyLayout(v), true, v);
  for (const v of ["0.2.1", "0.3.0", "1.0.0", "0.3.0-preview.1"]) assert.equal(usesLegacyLayout(v), false, v);
});

// ---- `kinbot rollback` to a release from before the rename ----

function installed(home: string, version: string) {
  const dir = path.join(home, "runtime", "versions", version);
  mkdirSync(path.join(dir, "server"), { recursive: true });
  for (const name of readdirSync(here))
    if (/\.m[jt]s$/.test(name) && !name.endsWith(".test.mts"))
      cpSync(path.join(here, name), path.join(dir, "server", name));
  cpSync(path.join(here, "..", "shared"), path.join(dir, "shared"), { recursive: true });
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ version }));
  return dir;
}
const rows = (file: string) => {
  const db = new DatabaseSync(file);
  try {
    return (db.prepare("SELECT v FROM t").all() as { v: string }[]).map((r) => r.v);
  } finally {
    db.close();
  }
};

test("rolling back to 0.2.0 gives the database its old name (and the row written since comes along), then the next start takes it forward again", async (t) => {
  if (process.platform === "win32") return t.skip("symlinked versions");
  const home = testDir("kb-rb-legacy-");
  const old = installed(home, "0.2.0");
  const left = installed(home, "0.3.0");
  symlinkSync(old, path.join(home, "runtime", "previous"));
  symlinkSync(left, path.join(home, "runtime", "current"));
  const appDir = path.join(home, "bots", ".botapp");
  mkdirSync(appDir, { recursive: true });
  const db = new DatabaseSync(path.join(appDir, "kinbot.db"));
  db.exec("PRAGMA journal_mode = WAL; CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('written by 0.3.0')");
  db.close();
  // A port nobody answers on: this machine may have a real Kinbot on 3780.
  const result = spawnSync(process.execPath, [path.join(left, "server", "cli.mjs"), "rollback"], {
    env: { PATH: process.env.PATH, HOME: home, KINBOT_HOME: home, PORT: "1" },
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Gave the database its old name \(threebot\.db\)/);
  assert.match(result.stdout, /Switched back to 0\.2\.0\./);
  assert.equal(readlinkSync(path.join(home, "runtime", "current")), old);
  assert.equal(existsSync(path.join(appDir, "kinbot.db")), false);
  assert.deepEqual(rows(path.join(appDir, "threebot.db")), ["written by 0.3.0"]);
  // A rollback to a release that knows the new name leaves the database alone.
  const home2 = testDir("kb-rb-new-");
  const before = installed(home2, "0.3.0");
  const after = installed(home2, "0.4.0");
  symlinkSync(before, path.join(home2, "runtime", "previous"));
  symlinkSync(after, path.join(home2, "runtime", "current"));
  mkdirSync(path.join(home2, "bots", ".botapp"), { recursive: true });
  writeFileSync(path.join(home2, "bots", ".botapp", "kinbot.db"), "");
  const again = spawnSync(process.execPath, [path.join(after, "server", "cli.mjs"), "rollback"], {
    env: { PATH: process.env.PATH, HOME: home2, KINBOT_HOME: home2, PORT: "1" },
    encoding: "utf8",
  });
  assert.equal(again.status, 0, again.stderr);
  assert.equal(existsSync(path.join(home2, "bots", ".botapp", "kinbot.db")), true);
  assert.equal(existsSync(path.join(home2, "bots", ".botapp", "threebot.db")), false);
});
