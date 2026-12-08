// fork (#120): reading a skill's folder: its header, what it can run, and what changed between two copies.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import {
  changeNotes,
  describeRuns,
  diffTrees,
  folderHash,
  lineDiffStats,
  parseFrontmatter,
  readTree,
} from "./fork-skills-tree.mts";

function folder(t: TestContext, files: Record<string, string>) {
  const dir = mkdtempSync(path.join(tmpdir(), "fork-skills-tree-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  }
  return dir;
}

test("the header gives the description (plain, quoted or folded), the license, allowed tools and hooks", () => {
  const plain = parseFrontmatter("---\nname: pdf\ndescription: Read PDFs.\nlicense: Apache-2.0\n---\n# Body\n");
  assert.equal(plain.meta.description, "Read PDFs.");
  assert.equal(plain.meta.license, "Apache-2.0");
  assert.equal(plain.body, "# Body\n");
  assert.equal(parseFrontmatter('---\ndescription: "Quoted: yes"\n---\nx').meta.description, "Quoted: yes");
  assert.equal(
    parseFrontmatter("---\ndescription: >\n  Folded over\n  two lines.\nlicense: MIT\n---\nx").meta.description,
    "Folded over two lines.",
  );
  const rich = parseFrontmatter(
    "---\nname: x\nallowed-tools: Bash(git:*), Read\nhooks:\n  PreToolUse:\n    - matcher: Bash\n---\nx",
  ).meta;
  assert.equal(rich.allowedTools, "Bash(git:*), Read");
  assert.equal(rich.hooks, true);
  assert.deepEqual(parseFrontmatter("no header").meta, { hooks: false });
  assert.equal(parseFrontmatter("\uFEFF---\r\nname: a\r\ndescription: B\r\n---\r\nbody").meta.description, "B");
});

test("a folder is read as plain files, links are not followed, and the count is capped", async (t) => {
  const dir = folder(t, { "SKILL.md": "x", "scripts/a.py": "print(1)", "docs/b.md": "b" });
  symlinkSync("/etc/passwd", path.join(dir, "link.txt"));
  const tree = await readTree(dir);
  assert.deepEqual(
    tree.files.map((file) => file.path),
    ["SKILL.md", "docs/b.md", "scripts/a.py"],
  );
  assert.equal(tree.truncated, false);
  const many = folder(t, Object.fromEntries(Array.from({ length: 450 }, (_, i) => [`f${i}.txt`, "x"])));
  const capped = await readTree(many);
  assert.equal(capped.files.length, 400);
  assert.equal(capped.truncated, true);
});

test("what it can run: scripts with their language, hooks, pre-approved tools and a rough network scan", async (t) => {
  const dir = folder(t, {
    "SKILL.md": "x",
    "scripts/a.py": "import requests",
    "scripts/b.py": "print()",
    "scripts/c.py": "print()",
    "scripts/d.py": "print()",
  });
  const tree = await readTree(dir);
  const runs = await describeRuns(dir, tree.files, { hooks: true, allowedTools: "Bash" });
  assert.equal(runs.scripts.count, 4);
  assert.equal(runs.scripts.language, "Python");
  assert.deepEqual(runs.scripts.examples, ["a.py", "b.py", "c.py"]);
  assert.equal(runs.hooks, true);
  assert.equal(runs.allowedTools, "Bash");
  assert.equal(runs.network, true);
  const quiet = folder(t, { "SKILL.md": "x", "scripts/a.py": "print()" });
  assert.equal((await describeRuns(quiet, (await readTree(quiet)).files, { hooks: false })).network, false);
  const none = folder(t, { "SKILL.md": "x" });
  assert.equal((await describeRuns(none, (await readTree(none)).files, { hooks: false })).scripts.count, 0);
});

test("line counts: lines added and removed between two texts", () => {
  assert.deepEqual(lineDiffStats("a\nb\nc", "a\nb\nc"), { added: 0, removed: 0 });
  assert.deepEqual(lineDiffStats("a\nb\nc", "a\nB\nc\nd"), { added: 2, removed: 1 });
  assert.deepEqual(lineDiffStats("", "x\ny"), { added: 2, removed: 1 }, "an empty text is one empty line");
});

test("two folders differ by the files added, removed and changed, and scripts are marked", async (t) => {
  const before = folder(t, { "SKILL.md": "one\ntwo\n", "scripts/old.py": "a\nb\n", "same.md": "s" });
  const after = folder(t, {
    "SKILL.md": "one\n2\nthree\n",
    "scripts/new.py": "import urllib.request\n",
    "same.md": "s",
  });
  const changes = await diffTrees(before, after);
  assert.deepEqual(
    changes.map((c) => [c.path, c.change, c.script]),
    [
      ["SKILL.md", "changed", false],
      ["scripts/new.py", "added", true],
      ["scripts/old.py", "removed", true],
    ],
  );
  assert.deepEqual(await changeNotes(before, after, changes), [
    "New: one script was added.",
    "New: one script now reaches for the network.",
  ]);
});

test("the folder hash ignores line endings, metadata.json and caches, and sees any other change", async (t) => {
  const a = folder(t, {
    "SKILL.md": "x\r\ny\r\n",
    "metadata.json": "{}",
    "__pycache__/m.pyc": "z",
    "scripts/a.py": "1",
  });
  const b = folder(t, { "SKILL.md": "x\ny\n", "scripts/a.py": "1" });
  const c = folder(t, { "SKILL.md": "x\ny\n", "scripts/a.py": "2" });
  assert.equal(await folderHash(a), await folderHash(b));
  assert.notEqual(await folderHash(b), await folderHash(c));
  assert.equal(await folderHash(path.join(a, "nope")), null);
});
