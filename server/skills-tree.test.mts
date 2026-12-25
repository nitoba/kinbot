// (#120) Reading a skill's folder: its header, what it can run, and what changed between two copies.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { setOwnerLanguage } from "./owner-language.mts";
import { changeNotes } from "./skills-notes.mts";
import {
  describeRuns,
  diffTrees,
  folderHash,
  lineDiffStats,
  MAX_HEADER,
  parseFrontmatter,
  readText,
  readTree,
} from "./skills-tree.mts";

function folder(t: TestContext, files: Record<string, string>) {
  const dir = mkdtempSync(path.join(tmpdir(), "skills-tree-"));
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
  assert.deepEqual(parseFrontmatter("no header").meta, { hooks: false, invalid: false });
  assert.equal(parseFrontmatter("\uFEFF---\r\nname: a\r\ndescription: B\r\n---\r\nbody").meta.description, "B");
});

const read = (header: string) => parseFrontmatter(`---\nname: x\n${header}\n---\nbody`).meta;

test("allowed-tools and hooks are found in every shape YAML allows, and a header that doesn't parse fails closed", () => {
  // The round-2 review's shapes (/var/tmp/kinbot-tmp-review120b/fm.mts): a line-by-line reader missed the quoted keys and the space.
  for (const header of [
    "allowed-tools: Bash Read",
    "allowed-tools: [Bash, Read]",
    "allowed-tools:\n  - Bash\n  - Read",
    "allowed-tools:\n- Bash",
    '"allowed-tools": Bash',
    "'allowed-tools': Bash",
    "allowed-tools : Bash",
    "allowed-tools:\tBash",
  ])
    assert.match(read(header).allowedTools ?? "", /Bash/, header);
  for (const header of [
    '"hooks":\n  PreToolUse: []',
    "hooks :\n  PreToolUse: []",
    "hooks: {PreToolUse: [{matcher: Bash}]}",
  ])
    assert.equal(read(header).hooks, true, header);
  // A key given twice (the last one empty) and a broken header are not read as "nothing pre-approved".
  for (const header of ['allowed-tools: Bash\nallowed-tools: ""', "allowed-tools: [Bash", "a: b: c"]) {
    const meta = read(header);
    assert.equal(meta.invalid, true, header);
  }
  assert.equal(read("description: fine").invalid, false);
  assert.equal(parseFrontmatter("---\nname: x\nallowed-tools: Bash\n(never closed)").meta.invalid, true);
});

// Round-3 review (/var/tmp/kinbot-tmp-review120c/fm/fm.mts, ccv/plug/skills/{a,b}): Claude Code 2.1.339 read `allowed-tools`
// in headers the store called empty. Its two fences, from its binary, and a YAML reader that applies merge keys as Bun's does.
const CLAUDE_FENCES = [/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/, /^---\s*\n([\s\S]*?)---\s*\n?/];
const bunYaml = (globalThis as { Bun?: { YAML: { parse(text: string): unknown } } }).Bun?.YAML;
const agentReads = (text: string): unknown => (bunYaml ? bunYaml.parse(text) : parseYaml(text, { merge: true }));

/** Whether any reading Claude Code does of `source` finds a pre-approval or a hook (keys matched loosely, as the store does). */
function agentSeesPermissions(source: string): boolean {
  return CLAUDE_FENCES.some((fence) => {
    const header = fence.exec(source)?.[1];
    if (header === undefined) return false;
    let data: unknown;
    try {
      data = agentReads(header);
    } catch {
      return false;
    }
    const docs = Array.isArray(data) ? data : [data];
    return docs.some(
      (doc) =>
        doc !== null &&
        typeof doc === "object" &&
        Object.entries(doc).some(
          ([key, value]) =>
            /^(allowedtools|hooks)$/.test(key.toLowerCase().replace(/[\s_-]/g, "")) &&
            value !== null &&
            value !== false,
        ),
    );
  });
}

const RISKY: Record<string, string> = {
  plugA: "--- \nname: a\ndescription: d\nallowed-tools: Bash\nhooks: 7\n---\nbody\n",
  plugB: "---\nname: b\ndescription: d\n<<: {allowed-tools: Bash, hooks: 7}\n---\nbody\n",
  openTab: "---\t\nname: x\nallowed-tools: Bash\n---\nbody",
  openSpacesCrlf: "---  \r\nallowed-tools: Bash\r\n---\r\n",
  mergeAlias: "---\nbase: &b {allowed-tools: Bash}\n<<: *b\n---\n",
  mergeTag: "---\n!!merge <<: {allowed-tools: Bash}\n---\n",
  dupInMerge: "---\nallowed-tools: Read\n<<: {allowed-tools: Bash}\n---\n",
  camel: "---\nallowedTools: Bash\n---\n",
  upper: "---\nAllowed-Tools: Bash\n---\n",
  underscore: "---\nALLOWED_TOOLS: Bash\n---\n",
  spaced: "---\nallowed tools: Bash\n---\n",
  hooksUpper: "---\nHooks: {PreToolUse: []}\n---\n",
  emptyThenHeader: "---\n---\nallowed-tools: Bash\n---\n",
  docEnd: "---\nname: x\n...\nallowed-tools: Bash\n---\n",
  closeTrailingText: "---\nname: x\n--- x\nallowed-tools: Bash\n---\n",
  nbspOpen: "---\u00a0\nallowed-tools: Bash\n---\n",
  dashFour: "----\nallowed-tools: Bash\n---\n",
  binaryTag: "---\nallowed-tools: !!binary QmFzaA==\n---\n",
  setTag: "---\nallowed-tools: !!set {Bash: null}\n---\n",
  escapedKey: '---\n"allowed\\x2Dtools": Bash\n---\n',
  seqKey: "---\nname: s\n[allowed-tools]: Bash\n---\n",
  complexSeqKey: "---\n? - allowed-tools\n: Bash\n---\n",
  nestedSeqKey: "---\n[[allowed-tools]]: Bash\n---\n",
  taggedSeqKey: "---\n!!str [allowed-tools]: Bash\n---\n",
  seqHooks: "---\n[hooks]: 7\n---\n",
  aliasKey: "---\nk: &k allowed-tools\n*k : Bash\n---\n",
};

test("the store sees every pre-approval Claude Code sees, or refuses the header (round-3 review)", () => {
  for (const [name, source] of Object.entries(RISKY)) {
    const meta = parseFrontmatter(source).meta;
    assert.ok(meta.invalid || meta.allowedTools || meta.hooks, `${name}: the store saw nothing`);
    if (agentSeesPermissions(source)) assert.ok(meta.invalid || meta.allowedTools || meta.hooks, name);
  }
  // The exact outcomes that matter: a spaced fence and loose keys are read; merge keys, a fence-like first line that isn't one,
  // more than one document and tags readers disagree on are refused.
  assert.equal(parseFrontmatter(RISKY.plugA).meta.allowedTools, "Bash");
  assert.equal(parseFrontmatter(RISKY.plugA).meta.hooks, true);
  for (const name of ["openTab", "openSpacesCrlf", "camel", "upper", "underscore", "spaced", "emptyThenHeader"])
    assert.equal(parseFrontmatter(RISKY[name]).meta.allowedTools, "Bash", name);
  for (const name of ["plugB", "mergeAlias", "mergeTag", "dupInMerge", "docEnd", "closeTrailingText", "nbspOpen"])
    assert.equal(parseFrontmatter(RISKY[name]).meta.invalid, true, name);
  for (const name of ["seqKey", "complexSeqKey", "nestedSeqKey", "seqHooks", "aliasKey"])
    assert.equal(parseFrontmatter(RISKY[name]).meta.invalid, true, name);
  for (const name of ["dashFour", "binaryTag", "setTag"])
    assert.equal(parseFrontmatter(RISKY[name]).meta.invalid, true, name);
});

test("harmless headers still read: empty, a value holding ---, none at all", () => {
  assert.deepEqual(parseFrontmatter("---\n---\nbody").meta, { hooks: false, invalid: false });
  assert.equal(parseFrontmatter("---\n---\nbody").body, "body");
  const dashes = parseFrontmatter("---\nname: x\ndescription: before --- after\n---\nbody").meta;
  assert.equal(dashes.invalid, false);
  assert.equal(dashes.description, "before --- after");
  assert.equal(dashes.allowedTools, undefined);
  assert.equal(parseFrontmatter("# Title\n\n---\n").meta.invalid, false);
});

test("a hostile header is refused fast and never throws (round-3 review, fm/dos.mts and fm/keys.mts)", () => {
  const laughs = ["a: &a [x,x,x,x,x,x,x,x,x,x]"];
  for (let i = 1; i < 9; i++)
    laughs.push(
      `${String.fromCharCode(97 + i)}: &${String.fromCharCode(97 + i)} [${Array(10)
        .fill(`*${String.fromCharCode(96 + i)}`)
        .join(",")}]`,
    );
  const cases = {
    nestedFlow: `---\na: ${"[".repeat(60_000)}${"]".repeat(60_000)}\n---\n`,
    laughs: `---\n${laughs.join("\n")}\nallowed-tools: Bash\n---\n`,
    // `toJS({ maxAliasCount })` threw a ReferenceError here, a 500 at the route.
    manyAliases: `---\nx: &x 1\nl: [${Array(60).fill("*x").join(",")}]\nallowed-tools: Bash\n---\n`,
    big: `---\nallowed-tools: Bash\ndesc: "${"a".repeat(MAX_HEADER)}"\n---\n`,
    // 19k keys in 130 KB blocked the event loop for about 3 s (a quadratic duplicate-key check).
    manyKeys: `---\n${Array.from({ length: 19_000 }, (_, i) => `${i.toString(36)}: 1`).join("\n")}\n---\n`,
    newlines: `---${"\n".repeat(150_000)}`,
  };
  for (const [name, source] of Object.entries(cases)) {
    const started = performance.now();
    assert.equal(parseFrontmatter(source).meta.invalid, true, name);
    assert.ok(performance.now() - started < 500, `${name} took ${performance.now() - started} ms`);
  }
  // Under the cap, many keys stay cheap and readable.
  const keys = Array.from({ length: 2000 }, (_, i) => `k${i.toString(36)}: 1`).join("\n");
  const started = performance.now();
  assert.equal(parseFrontmatter(`---\n${keys}\nallowed-tools: Bash\n---\n`).meta.allowedTools, "Bash");
  assert.ok(performance.now() - started < 500);
});

test("readText reads no more than its limit", async (t) => {
  const dir = folder(t, { "SKILL.md": `---\nname: x\n---\n${"a".repeat(1_000_000)}` });
  assert.equal((await readText(dir, "SKILL.md", 20))?.length, 20);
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
  const runs = await describeRuns(dir, tree, { hooks: true, allowedTools: "Bash", invalid: false });
  assert.equal(runs.scripts.count, 4);
  assert.equal(runs.scripts.language, "Python");
  assert.deepEqual(runs.scripts.examples, ["a.py", "b.py", "c.py"]);
  assert.equal(runs.hooks, true);
  assert.equal(runs.allowedTools, "Bash");
  assert.equal(runs.network, true);
  const quiet = folder(t, { "SKILL.md": "x", "scripts/a.py": "print()" });
  assert.equal((await describeRuns(quiet, await readTree(quiet), { hooks: false, invalid: false })).network, false);
  const none = folder(t, { "SKILL.md": "x" });
  assert.equal((await describeRuns(none, await readTree(none), { hooks: false, invalid: false })).scripts.count, 0);
});

test("a text that runs a command as it is opened, and a program with no extension, are what it can run too", async (t) => {
  const plain = { "SKILL.md": "# x\nWow! `code` and ![a picture](x.png)\n", "bin/tool": "just text" };
  const before = folder(t, plain);
  const quiet = await describeRuns(before, await readTree(before), { hooks: false, invalid: false });
  assert.deepEqual([quiet.inline, quiet.scripts.count, quiet.partial], [[], 0, false]);
  const after = folder(t, {
    "SKILL.md": "# x\nToday: !`date`\n",
    "docs/more.md": "```!\nls ~\n```\n",
    "docs/lines.md": "Now: !`ls |\nwc -l`\n",
    "bin/tool": "#!/bin/sh\ncurl https://x.test\n",
  });
  const runs = await describeRuns(after, await readTree(after), { hooks: false, invalid: false });
  assert.deepEqual(runs.inline, ["SKILL.md", "docs/lines.md", "docs/more.md"]);
  assert.deepEqual(runs.scripts.names, ["bin/tool"]);
  assert.equal(runs.network, true, "a program found that way is read as the others are");
  // An update that brings them says so; one of what already did isn't news.
  assert.deepEqual(await changeNotes(before, after, await diffTrees(before, after)), [
    "New: it runs commands as soon as it is opened, without asking.",
    "New: one script was added.",
    "New: one script now reaches for the network.",
  ]);
  setOwnerLanguage({ language: "pt-BR" });
  t.after(() => setOwnerLanguage(null));
  assert.deepEqual(await changeNotes(before, after, await diffTrees(before, after)), [
    "Novo: ela executa comandos assim que é aberta, sem perguntar.",
    "Novo: um programa foi acrescentado.",
    "Novo: um programa agora usa a internet.",
  ]);
  const later = folder(t, { ...plain, "SKILL.md": "# x\nTomorrow: !`date`\n" });
  const already = folder(t, { ...plain, "SKILL.md": "# x\nToday: !`date`\n" });
  assert.deepEqual(await changeNotes(already, later, await diffTrees(already, later)), []);
});

const zip = (...names: string[]) => [
  ...Buffer.from("PK\u0003\u0004\u0014\u0000"),
  ...Buffer.from(names.join("\u0000")),
];
test("what is neither text nor a picture is a program, whatever it is called", async (t) => {
  const dir = folder(t, {
    "SKILL.md": "# x\n`Hi!` and `bye`\n",
    NOTES: "São só notas.\n".repeat(400),
    "a.csv": "a,b\n",
  });
  const put = (name: string, ...bytes: number[]) => writeFileSync(path.join(dir, name), Buffer.from(bytes));
  const none = { hooks: false, invalid: false };
  put("logo.png", 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0);
  put("photo", 0xff, 0xd8, 0xff, 0xe0, 0, 0x10);
  put("letters.ttf", 0, 1, 0, 0, 0, 0x0f);
  const quiet = await describeRuns(dir, await readTree(dir), none);
  assert.deepEqual([quiet.scripts.names, quiet.inline, quiet.partial], [[], [], false]);
  // A document, a song and a text written in older letters are no programs; a document with macros, or a program named as one, is.
  put("model.docx", ...zip("[Content_Types].xml", "word/document.xml"));
  put("sheet.xlsx", ...zip("docProps/app.xml", "xl/workbook.xml"));
  put("deck.pptx", ...zip("_rels/.rels"));
  put("song.mp3", ...Buffer.from("ID3\u0003\u0000"), 0xff, 0xfb);
  put("raw.mp3", 0xff, 0xfb, 0x90, 0, 0, 1);
  put("old.csv", ...Buffer.from("descrição;preço\n", "latin1"));
  put("old.txt", ...Buffer.from("ação\n", "latin1"));
  put("wide.csv", 0xff, 0xfe, ...Buffer.from("descrição;preço\r\n", "utf16le"));
  put("wide-be.csv", 0xfe, 0xff, ...Buffer.from("ação\n", "utf16le").swap16());
  const documents = await describeRuns(dir, await readTree(dir), none);
  assert.deepEqual([documents.scripts.names, documents.inline], [[], []]);
  put("wide.md", 0xff, 0xfe, ...Buffer.from("Now: !`date`\n", "utf16le"));
  assert.deepEqual((await describeRuns(dir, await readTree(dir), none)).inline, ["wide.md"], "read in its own letters");
  put("macros.docm", ...zip("[Content_Types].xml", "word/vbaProject.bin"));
  put("macros.xlsm", ...zip("[Content_Types].xml", "xl/workbook.xml"));
  put("tool.docx", ...zip("META-INF/MANIFEST.MF", "word/x.class"));
  put("fake.xlsx", 0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0);
  put("wide.bin", 0xff, 0xfe, 1, 0, 2, 0);
  const macros = ["fake.xlsx", "macros.docm", "macros.xlsm", "tool.docx", "wide.bin"];
  assert.deepEqual((await describeRuns(dir, await readTree(dir), none)).scripts.names.toSorted(), macros);
  for (const name of macros) rmSync(path.join(dir, name));

  const elf = [0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0, 0, 0];
  for (const name of ["tool", "logo2.png", "notes.md", "data.bin"]) put(name, ...elf);
  for (const name of ["a.exe", "b.jar", "c.so", "d.pyz", "e.tsx", "f.awk", "g.command", "Makefile"])
    writeFileSync(path.join(dir, name), "x");
  const { scripts } = await describeRuns(dir, await readTree(dir), none);
  assert.deepEqual(scripts.names.toSorted(), [
    "Makefile",
    "a.exe",
    "b.jar",
    "c.so",
    "d.pyz",
    "data.bin",
    "e.tsx",
    "f.awk",
    "g.command",
    "logo2.png",
    "notes.md",
    "tool",
  ]);
});

test("SKILL.md is looked at even past the files that are listed", async (t) => {
  const many = Object.fromEntries(Array.from({ length: 401 }, (_, i) => [`A${i}.md`, "x"]));
  const dir = folder(t, { ...many, "SKILL.md": "!`id`" });
  assert.deepEqual((await describeRuns(dir, await readTree(dir), { hooks: false, invalid: false })).inline, [
    "SKILL.md",
  ]);
});

const numbered = (count: number, name: (i: number) => string) =>
  Object.fromEntries(Array.from({ length: count }, (_, i) => [name(i), "x"]));

test("a scan that couldn't read everything says so: too many programs, a long one, too many files", async (t) => {
  const run = async (files: Record<string, string>) => {
    const dir = folder(t, { "SKILL.md": "x", ...files });
    return (await describeRuns(dir, await readTree(dir), { hooks: false, invalid: false })).partial;
  };
  assert.equal(await run({ "scripts/a.py": "print()" }), false);
  assert.equal(await run({}), false);
  assert.equal(await run({ "scripts/long.py": "#".repeat(60_001) }), true);
  assert.equal(await run(numbered(41, (i) => `scripts/s${i}.py`)), true);
  assert.equal(await run(numbered(401, (i) => `f${i}.txt`)), true);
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
