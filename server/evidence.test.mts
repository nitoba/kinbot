// The file check behind "What I did" (issue #64): present, missing or outside, and never past a link out of the folder.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { checkFile, checkFiles, MAX_EVIDENCE_PATHS, readRegular } from "./evidence.mts";
import { notOnWindows } from "./test-platform.mts";

const base = mkdtempSync(path.join(tmpdir(), "kinbot-evidence-"));
const root = path.join(base, "bot");
const elsewhere = path.join(base, "elsewhere");
mkdirSync(path.join(root, "library"), { recursive: true });
mkdirSync(path.join(root, "docs"), { recursive: true });
mkdirSync(elsewhere);
writeFileSync(path.join(root, "docs", "plan.md"), "one\ntwo\nthree\n");
writeFileSync(path.join(root, "library", "report.pdf"), Buffer.from([0x25, 0x50, 0x44, 0x46, 0, 1, 2]));
writeFileSync(path.join(root, "empty.txt"), "");
writeFileSync(path.join(elsewhere, "secret.txt"), "not yours");
symlinkSync(elsewhere, path.join(root, "out-link"));
symlinkSync(path.join(root, "docs", "plan.md"), path.join(root, "plan-link.md"));
after(() => rmSync(base, { recursive: true, force: true }));

const one = async (given: string) => (await checkFiles(root, [given]))[0]!;

test("a file in the folder is present, with its lines when it is text", async () => {
  const found = await one("docs/plan.md");
  assert.equal(found.state, "present");
  if (found.state === "present") {
    assert.equal(found.lines, 3);
    assert.equal(found.size, 14);
    assert.ok(Date.parse(found.modifiedAt) > 0);
  }
});

test("an absolute path inside the folder is the same file", async () => {
  assert.equal((await one(path.join(root, "docs", "plan.md"))).state, "present");
});

test("a binary file has no line count and an empty one has zero", async () => {
  const pdf = await one("library/report.pdf");
  assert.equal(pdf.state === "present" && pdf.lines, null);
  const empty = await one("empty.txt");
  assert.equal(empty.state === "present" && empty.lines, 0);
});

test("a file that is not there is missing, in a folder that is or is not", async () => {
  assert.deepEqual(await one("reports/incident-2026-12-08.pdf"), {
    path: "reports/incident-2026-12-08.pdf",
    state: "missing",
  });
  assert.equal((await one("docs/nope.md")).state, "missing");
  assert.equal((await one("docs")).state, "missing", "a folder is not a file the bot wrote");
});

test("a path outside the folder is outside, whatever it holds", async () => {
  assert.equal((await one(path.join(elsewhere, "secret.txt"))).state, "outside");
  assert.equal((await one("../elsewhere/secret.txt")).state, "outside");
  assert.equal((await one("/etc/hostname")).state, "outside");
});

test("a link that leaves the folder is outside; one that stays is its target", async () => {
  assert.equal((await one("out-link/secret.txt")).state, "outside");
  assert.equal((await one("out-link/nothing.txt")).state, "outside", "never 'missing' about somewhere else");
  assert.equal((await one("plan-link.md")).state, "present");
});

test("bad input is outside, never a throw", async () => {
  assert.equal((await one("a\0b")).state, "outside");
  assert.equal((await one("")).state, "outside");
  assert.equal((await one("x".repeat(2000))).state, "outside");
});

test("repeats are answered once and the list is capped", async () => {
  assert.equal((await checkFiles(root, ["docs/plan.md", "docs/plan.md"])).length, 1);
  const many = Array.from({ length: MAX_EVIDENCE_PATHS + 50 }, (_, at) => `f${at}.txt`);
  assert.equal((await checkFiles(root, many)).length, MAX_EVIDENCE_PATHS);
});

test("a link to /dev/zero is never read: the read is one descriptor, no link followed, capped", async () => {
  // The review's race: the bot swaps its file for a link to /dev/zero between the stat and the read. Replayed here as the
  // read step alone on that link, then as a live swap.
  symlinkSync("/dev/zero", path.join(root, "zero.txt"));
  assert.equal(await readRegular(path.join(root, "zero.txt")), null);
  assert.equal((await one("zero.txt")).state, "outside");
  const race = path.join(base, "race");
  mkdirSync(race);
  const file = path.join(race, "x.txt");
  writeFileSync(file, "hi\n");
  symlinkSync("/dev/zero", path.join(race, "zero"));
  const before = process.memoryUsage().rss;
  let swapping = true;
  const swap = () => {
    if (!swapping) return;
    try {
      renameSync(path.join(race, "zero"), path.join(race, "x.tmp"));
      renameSync(file, path.join(race, "zero"));
      renameSync(path.join(race, "x.tmp"), file);
    } catch {
      /* a check holds nothing open across a rename */
    }
    setImmediate(swap);
  };
  swap();
  const end = Date.now() + 1500;
  try {
    while (Date.now() < end) {
      await Promise.all(Array.from({ length: 20 }, () => checkFile(race, race, "x.txt")));
      assert.ok(process.memoryUsage().rss - before < 256 * 1024 * 1024, "the check never reads a device into memory");
    }
  } finally {
    swapping = false;
  }
});

test("a FIFO does not hang the check and is not a file", notOnWindows("no FIFOs in a folder"), async () => {
  execFileSync("mkfifo", [path.join(root, "pipe.txt")]);
  assert.equal((await one("pipe.txt")).state, "missing");
  unlinkSync(path.join(root, "pipe.txt"));
});

test("a file over 512 KB has a size and no line count", async () => {
  writeFileSync(path.join(root, "big.txt"), "x\n".repeat(300 * 1024));
  const big = await one("big.txt");
  assert.equal(big.state === "present" && big.lines, null);
  assert.equal(big.state === "present" && big.size, 600 * 1024);
});

test("under a link that leaves the folder, a deep missing path is outside, the same as one that exists", async () => {
  // Else "missing" vs "outside" tells what exists in /etc.
  assert.equal((await one("out-link/nosuchdir/x.txt")).state, "outside");
  assert.equal((await one("out-link/secret.txt/x")).state, "outside");
  assert.equal((await one("docs/nosuchdir/deeper/x.md")).state, "missing", "inside the folder it is still missing");
});

test("~ paths are outside, never <root>/~/…", async () => {
  mkdirSync(path.join(root, "~"), { recursive: true });
  writeFileSync(path.join(root, "~", "report.pdf"), "x");
  assert.equal((await one("~/report.pdf")).state, "outside");
});

test("a relative path is also looked for in the folders the turn worked in", async () => {
  mkdirSync(path.join(root, "clone", "src"), { recursive: true });
  writeFileSync(path.join(root, "clone", "src", "app.ts"), "export {};\n");
  const [found] = await checkFiles(root, ["src/app.ts"], ["clone"]);
  assert.equal(found!.state, "present");
  assert.equal(found!.path, "src/app.ts", "answered under the path it was asked about");
  assert.equal((await checkFiles(root, ["src/app.ts"]))[0]!.state, "missing");
  assert.equal(
    (await checkFiles(root, ["secret.txt"], ["../elsewhere"]))[0]!.state,
    "missing",
    "a base outside is dropped",
  );
});
