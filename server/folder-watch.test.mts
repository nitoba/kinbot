import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { botFolderWanted, watchFolders, watchWhole, type WatchFolder } from "./folder-watch.mts";

const onLinux = { skip: process.platform !== "linux" };
const asPerson = { skip: process.platform !== "linux" || process.getuid?.() === 0 };
const until = async (check: () => boolean, what: string) => {
  for (let waited = 0; waited < 5_000; waited += 20) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(`never: ${what}`);
};

function setup(t: TestContext, options: Partial<Parameters<typeof watchFolders>[0]> = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "folder-watch-"));
  mkdirSync(path.join(root, "alpha", "memory"), { recursive: true });
  const seen: (string | null)[] = [];
  const lines: string[] = [];
  const start = () => {
    const made = watchFolders({
      root,
      wanted: () => true,
      onChange: (rel) => seen.push(rel),
      log: (line) => lines.push(line),
      ...options,
    });
    t.after(() => made.close());
    return made;
  };
  const closed: string[] = [];
  t.after(() => {
    for (const dir of closed) chmodSync(dir, 0o700);
    rmSync(root, { recursive: true, force: true });
  });
  const shut = (rel: string) => {
    mkdirSync(path.join(root, rel));
    chmodSync(path.join(root, rel), 0);
    closed.push(path.join(root, rel));
  };
  const write = (rel: string) => writeFileSync(path.join(root, rel), String(Math.random()));
  const sees = async (rel: string) => {
    seen.length = 0;
    write(rel);
    await until(() => seen.includes(rel), `a change to ${rel}`);
  };
  return { root, seen, lines, start, sees, write, shut };
}

test(
  "the bots' folder may be the person's own link to another disk, and one that isn't there is said",
  onLinux,
  async (t) => {
    const l = setup(t);
    const link = `${l.root}-link`;
    symlinkSync(l.root, link);
    t.after(() => rmSync(link));
    const made = watchFolders({
      root: link,
      wanted: () => true,
      onChange: (rel) => l.seen.push(rel),
      log: (line) => l.lines.push(line),
    });
    t.after(() => made.close());
    await l.sees("alpha/memory/a.md");
    assert.deepEqual(l.lines, []);
    watchFolders({
      root: `${l.root}-none`,
      wanted: () => true,
      onChange: () => {},
      log: (line) => l.lines.push(line),
    }).close();
    assert.equal(l.lines.length, 1);
  },
);

test("a folder that can't be read, there at the start or made later, stops nothing else", asPerson, async (t) => {
  const l = setup(t, { rescanMs: 100 });
  l.shut("alpha/before");
  l.start();
  await l.sees("alpha/memory/a.md");
  l.shut("alpha/after");
  l.shut("alpha/another");
  await until(() => l.seen.includes("alpha/another"), "the folder's own event");
  await new Promise((resolve) => setTimeout(resolve, 400)); // some regular looks
  await l.sees("alpha/memory/b.md");
  assert.equal(l.lines.length, 1, l.lines.join("\n"));
  assert.match(l.lines[0]!, /couldn't watch .*before \(E(ACCES|PERM)\)/);
  // Once it can be read, it is watched as the rest.
  chmodSync(path.join(l.root, "alpha/after"), 0o700);
  await new Promise((resolve) => setTimeout(resolve, 300));
  await l.sees("alpha/after/c.md");
});

test("folders made, moved in, taken away and made again are watched as they are now", onLinux, async (t) => {
  const l = setup(t);
  l.start();
  mkdirSync(path.join(l.root, "beta", "memory", "deep"), { recursive: true });
  l.write("beta/memory/deep/first.md");
  await until(() => l.seen.includes("beta/memory/deep/first.md"), "a file made with its folders");
  await l.sees("beta/memory/deep/second.md");
  rmSync(path.join(l.root, "beta"), { recursive: true });
  mkdirSync(path.join(l.root, "beta"));
  await new Promise((resolve) => setTimeout(resolve, 200));
  await l.sees("beta/third.md");
  renameSync(path.join(l.root, "beta"), path.join(l.root, "gamma"));
  await new Promise((resolve) => setTimeout(resolve, 200));
  await l.sees("gamma/fourth.md");
  assert.deepEqual(l.lines, [], "a folder that went away is no error");
});

test("a link is never followed, so one in a circle is nothing", onLinux, async (t) => {
  const l = setup(t);
  symlinkSync("..", path.join(l.root, "alpha", "up"));
  symlinkSync("loop", path.join(l.root, "alpha", "loop"));
  const watcher = l.start();
  assert.equal(watcher.size(), 3);
  symlinkSync(l.root, path.join(l.root, "alpha", "memory", "all"));
  await l.sees("alpha/memory/a.md");
  assert.equal(watcher.size(), 3);
  assert.deepEqual(l.lines, []);
});

/** Watches nothing: the test says what happens. */
function fakeWatch(refuse: (dir: string) => string | null) {
  const open = new Map<string, { change: (name: string | null) => void; fail: (code: string) => void }>();
  const watch: WatchFolder = (dir, listener) => {
    const code = refuse(dir);
    if (code) throw Object.assign(new Error(code), { code });
    const listening: ((error: Error) => void)[] = [];
    open.set(dir, {
      change: (name) => listener("change", name),
      fail: (failure) => listening.forEach((tell) => tell(Object.assign(new Error(failure), { code: failure }))),
    });
    return { close: () => void open.delete(dir), on: (_event, listen) => void listening.push(listen) };
  };
  return { open, watch };
}

test("too many watches, and an error of one that was open, are that folder's alone and are tried again", async (t) => {
  let full = true;
  const { open, watch } = fakeWatch((dir) => (full && dir.endsWith("memory") ? "ENOSPC" : null));
  const l = setup(t, { watch, rescanMs: 50 });
  l.start();
  const memory = path.join(l.root, "alpha", "memory");
  const alpha = path.join(l.root, "alpha");
  assert.ok(open.has(alpha) && !open.has(memory));
  assert.match(l.lines.join(), /memory \(ENOSPC\)/);
  full = false;
  await until(() => open.has(memory), "it is tried again");
  open.get(alpha)!.fail("EIO");
  assert.ok(open.has(l.root), "the rest goes on");
  await until(() => open.has(alpha) && open.has(memory), "it is opened again");
  open.get(alpha)!.fail("EIO");
  assert.equal(l.lines.length, 2, "each kind once");
  open.get(l.root)!.change(null);
  assert.ok(l.seen.includes(null));
});

test("it never watches more folders than its limit, and says so once", (t) => {
  const { open, watch } = fakeWatch(() => null);
  const l = setup(t, { watch, maxFolders: 5 });
  for (let n = 0; n < 20; n++) mkdirSync(path.join(l.root, `b${n}`));
  l.start();
  assert.equal(open.size, 5);
  assert.equal(l.lines.length, 1);
  assert.match(l.lines[0]!, /over 5 folders/);
});

test("the one watch of a Mac logs its error, whenever it comes", () => {
  const lines: string[] = [];
  watchWhole(
    "/bots",
    () => {},
    (line) => lines.push(line),
    () => {
      throw Object.assign(new Error("no"), { code: "EMFILE" });
    },
  );
  const listening: ((error: Error) => void)[] = [];
  let closed = 0;
  const watcher = {
    close: () => void closed++,
    on: (_event: string, listen: (error: Error) => void) => void listening.push(listen),
  };
  watchWhole(
    "/bots",
    () => {},
    (line) => lines.push(line),
    () => watcher,
  );
  listening[0]!(Object.assign(new Error("no"), { code: "EACCES" }));
  assert.equal(closed, 1);
  assert.match(lines.join("\n"), /EMFILE[\s\S]*EACCES/);
});

test("what matters in a bot's folder is watched, and not its projects", () => {
  for (const rel of [
    "alpha",
    "alpha/memory",
    "alpha/memory/2026/12",
    "alpha/library/a",
    "alpha/.bot",
    "alpha/.bot/memory",
  ])
    assert.equal(botFolderWanted(rel.replaceAll("/", path.sep)), true, rel);
  for (const rel of [".botapp", ".botapp/orgs", ".botapp/orgs/org_1"])
    assert.equal(botFolderWanted(rel.replaceAll("/", path.sep)), true, rel);
  for (const rel of ["alpha/code", "alpha/.git", "alpha/library/x/node_modules", "alpha/.bot/tools", ".botapp/trash"])
    assert.equal(botFolderWanted(rel.replaceAll("/", path.sep)), false, rel);
});
