// the gateway refreshes its list of bots' worktrees as soon as T3 makes one, not at the next 45 s round.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { watchWorktreeRoots } from "./worktree-watch.mts";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (done: () => boolean, ms = 3_000) => {
  for (let waited = 0; waited < ms && !done(); waited += 20) await wait(20);
  return done();
};

function setup(t: { after: (fn: () => void) => void }) {
  const root = mkdtempSync(path.join(tmpdir(), "worktree-watch-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const worktrees = path.join(root, "worktrees");
  const calls: number[] = [];
  const started = Date.now();
  return { worktrees, calls, started, refresh: () => void calls.push(Date.now() - started) };
}

test("a new worktree refreshes the list at once, and again while T3 records its thread", async (t) => {
  const { worktrees, calls, refresh } = setup(t);
  mkdirSync(path.join(worktrees, "alpha"), { recursive: true });
  const watcher = watchWorktreeRoots({ roots: [worktrees], refresh, delaysMs: [30, 150, 400], rescanMs: 50 });
  t.after(() => watcher.close());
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
  t.after(() => watcher.close());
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
