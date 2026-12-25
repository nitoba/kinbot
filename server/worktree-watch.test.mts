// the gateway refreshes its list of bots' worktrees as soon as T3 makes one, not at the next 45 s round.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "./testdirs.mts"; // The real path: macOS's /var is a link
import path from "node:path";
import { test } from "node:test";
import { watchWorktreeRoots } from "./worktree-watch.mts";
import { later } from "./test-cleanup.mts";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (done: () => boolean, ms = 3_000) => {
  for (let waited = 0; waited < ms && !done(); waited += 20) await wait(20);
  return done();
};

function setup(t: { after: (fn: () => void) => void }) {
  const root = mkdtempSync(path.join(tmpdir(), "worktree-watch-"));
  later(t, () => rmSync(root, { recursive: true, force: true }));
  const worktrees = path.join(root, "worktrees");
  const calls: number[] = [];
  const started = Date.now();
  return { worktrees, calls, started, refresh: () => void calls.push(Date.now() - started) };
}

test("a new worktree refreshes the list at once, and again while T3 records its thread", async (t) => {
  const { worktrees, calls, refresh } = setup(t);
  mkdirSync(path.join(worktrees, "alpha"), { recursive: true });
  if (process.platform === "darwin") await wait(300); // FSEvents also tells a new watcher of what was made just before it
  const watcher = watchWorktreeRoots({ roots: [worktrees], refresh, delaysMs: [30, 150, 400], rescanMs: 50 });
  later(t, () => watcher.close());
  await wait(100);
  assert.equal(calls.length, 0, "nothing is refreshed while nothing happens");
  const before = Date.now();
  mkdirSync(path.join(worktrees, "alpha", "feature"));
  assert.ok(await until(() => calls.length >= 1), "refreshed after the worktree's folder appeared");
  assert.ok(Date.now() - before < 1_000, "well before a 45 s round");
  assert.ok(await until(() => calls.length === 3), `refreshed at each delay, got ${calls.length}`);
});

test("a project folder T3 makes later is watched too, and a worktrees folder that doesn't exist yet is found", async (t) => {
  const { worktrees, calls, refresh } = setup(t);
  const watcher = watchWorktreeRoots({ roots: [worktrees], refresh, delaysMs: [20], rescanMs: 40 });
  later(t, () => watcher.close());
  await wait(120);
  // T3 makes its folder with the first worktree: the project folder, then the worktree.
  mkdirSync(path.join(worktrees, "beta"), { recursive: true });
  assert.ok(await until(() => calls.length >= 1), "the new project folder is noticed");
  const seen = calls.length;
  await wait(150);
  mkdirSync(path.join(worktrees, "beta", "wt-1"));
  assert.ok(await until(() => calls.length > seen), "and a worktree made in it after that");
});

test("closing the watcher stops it", async (t) => {
  const { worktrees, calls, refresh } = setup(t);
  mkdirSync(path.join(worktrees, "alpha"), { recursive: true });
  const watcher = watchWorktreeRoots({ roots: [worktrees], refresh, delaysMs: [20], rescanMs: 30 });
  watcher.close();
  mkdirSync(path.join(worktrees, "alpha", "after-close"));
  mkdirSync(path.join(worktrees, "gamma"));
  await wait(200);
  assert.equal(calls.length, 0);
});

// With a fake `watch`, so what is watched can be counted: a real watcher's events would hide a watcher that was never replaced.
function fakeWatch() {
  const open: { dir: string; closed: boolean }[] = [];
  return {
    open,
    watch: (dir: string) => {
      const entry = { dir, closed: false };
      open.push(entry);
      return { close: () => void (entry.closed = true) };
    },
    live: () => open.filter((entry) => !entry.closed).map((entry) => entry.dir),
  };
}

test("a folder that was removed loses its watcher, and one made again under that name is watched anew", async (t) => {
  const { worktrees, calls, refresh } = setup(t);
  const fake = fakeWatch();
  mkdirSync(path.join(worktrees, "alpha"), { recursive: true });
  const watcher = watchWorktreeRoots({ roots: [worktrees], refresh, delaysMs: [10], rescanMs: 30, watch: fake.watch });
  later(t, () => watcher.close());
  const alpha = path.join(worktrees, "alpha");
  assert.ok(fake.live().includes(alpha), "watched at first");
  rmSync(alpha, { recursive: true });
  assert.ok(await until(() => !fake.live().includes(alpha)), "the removed folder's watcher is closed and forgotten");
  const before = fake.open.filter((entry) => entry.dir === alpha).length;
  mkdirSync(path.join(alpha, "feature"), { recursive: true }); // made again: a new folder, with a worktree in it
  assert.ok(await until(() => fake.live().includes(alpha)), "watched again");
  assert.equal(
    fake.open.filter((entry) => entry.dir === alpha).length,
    before + 1,
    "by a new watcher, not the old one",
  );
  assert.ok(await until(() => calls.length >= 1), "and the list is refreshed for it");
  // The same for a folder renamed away.
  const renamed = path.join(worktrees, "renamed-away");
  const { renameSync } = await import("node:fs");
  renameSync(alpha, renamed);
  assert.ok(await until(() => !fake.live().includes(alpha) && fake.live().includes(renamed)));
});

test("a link in the worktrees' folder is never followed: what it points to isn't watched", async (t) => {
  const { worktrees, refresh } = setup(t);
  const fake = fakeWatch();
  const elsewhere = path.join(path.dirname(worktrees), "elsewhere");
  mkdirSync(path.join(worktrees, "alpha"), { recursive: true });
  mkdirSync(elsewhere);
  symlinkSync(elsewhere, path.join(worktrees, "linked"));
  const watcher = watchWorktreeRoots({ roots: [worktrees], refresh, delaysMs: [10], rescanMs: 30, watch: fake.watch });
  later(t, () => watcher.close());
  await wait(150);
  assert.deepEqual(
    fake.live().toSorted(),
    [path.join(worktrees, "alpha"), worktrees].toSorted(),
    "the link is no place to watch",
  );
  // A link that replaces a watched folder drops its watcher too.
  rmSync(path.join(worktrees, "alpha"), { recursive: true });
  symlinkSync(elsewhere, path.join(worktrees, "alpha"));
  await wait(150);
  assert.ok(!fake.live().includes(path.join(worktrees, "alpha")));
  // The root itself may be a link (the engine's data on another disk): that one is the gateway's own setting and is resolved.
  const real = path.join(path.dirname(worktrees), "real-worktrees");
  mkdirSync(path.join(real, "beta"), { recursive: true });
  const front = path.join(path.dirname(worktrees), "front");
  symlinkSync(real, front);
  const second = fakeWatch();
  const viaLink = watchWorktreeRoots({ roots: [front], refresh, delaysMs: [10], rescanMs: 30, watch: second.watch });
  later(t, () => viaLink.close());
  assert.deepEqual(second.live().toSorted(), [path.join(real, "beta"), real].toSorted());
});

test("an error of one folder's watch is that folder's: logged once, tried again, the rest watched", async (t) => {
  const { worktrees, refresh } = setup(t);
  mkdirSync(path.join(worktrees, "alpha"), { recursive: true });
  mkdirSync(path.join(worktrees, "beta"));
  const open = new Map<string, (error: Error) => void>();
  const lines: string[] = [];
  const watcher = watchWorktreeRoots({
    roots: [worktrees],
    refresh,
    rescanMs: 30,
    log: (line) => lines.push(line),
    watch: (dir) => ({
      close: () => void open.delete(dir),
      on: (_event, listener) => void open.set(dir, listener),
    }),
  });
  later(t, () => watcher.close());
  const alpha = path.join(worktrees, "alpha");
  for (let n = 0; n < 3; n++) {
    assert.ok(await until(() => open.has(alpha)), "watched again");
    open.get(alpha)!(new Error("not now"));
    assert.ok(open.has(path.join(worktrees, "beta")) && !open.has(alpha));
  }
  assert.deepEqual(lines, [`worktrees: couldn't watch ${alpha}: not now`]);
});
