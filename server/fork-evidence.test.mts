// fork: the file check behind "What I did" (issue #64): present, missing or outside, and never past a link out of the folder.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { checkFiles, MAX_EVIDENCE_PATHS } from "./fork-evidence.mts";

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
