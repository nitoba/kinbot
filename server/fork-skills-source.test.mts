// fork (#120): which sources the skills store accepts, and what it says about a skill's files.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isCommitSha,
  isOfficialSource,
  parseGithubSource,
  scriptFiles,
  scriptLanguage,
  usesNetwork,
} from "./fork-skills-source.mts";

test("GitHub shorthand, links to a repository and to a skill's folder are accepted", () => {
  assert.deepEqual(parseGithubSource("anthropics/skills"), {
    owner: "anthropics",
    repo: "skills",
    repoId: "anthropics/skills",
    skill: null,
  });
  assert.equal(parseGithubSource("anthropics/skills@pdf").skill, "pdf");
  assert.equal(parseGithubSource("  https://github.com/anthropics/skills  ").repoId, "anthropics/skills");
  assert.equal(parseGithubSource("https://github.com/anthropics/skills.git").repoId, "anthropics/skills");
  assert.equal(parseGithubSource("https://github.com/anthropics/skills/tree/main/skills/pdf").skill, "pdf");
  assert.equal(parseGithubSource("https://github.com/anthropics/skills/blob/main/skills/pdf/SKILL.md").skill, "pdf");
  assert.equal(parseGithubSource("https://github.com/anthropics/skills/tree/main").skill, null);
});

test("anything that isn't a GitHub repository is refused in plain words, before anything is fetched", () => {
  for (const bad of [
    "",
    "   ",
    "skills",
    "a/b/c",
    "../etc/passwd",
    "./local/dir",
    "/abs/path",
    "C:\\Users\\me\\skills",
    "file:///etc",
    "git@github.com:a/b.git",
    "ssh://git@github.com/a/b",
    "http://github.com/a/b",
    "https://gitlab.com/a/b",
    "https://github.com.evil.example/a/b",
    "https://user:pass@github.com/a/b",
    "https://github.com:8443/a/b",
    "https://github.com/a",
    "a/b@../x",
    "a/b@",
    "-x/b",
    "a/..",
    "ext::sh -c evil",
    "a/b c",
  ])
    assert.throws(
      () => parseGithubSource(bad),
      (error: Error & { status?: number }) => error.status === 400,
      JSON.stringify(bad),
    );
  assert.throws(() => parseGithubSource(42), /Say which GitHub repository/);
  assert.throws(() => parseGithubSource("https://gitlab.com/a/b"), /Only GitHub links work/);
});

test("a commit is a full lower-case SHA, nothing shorter", () => {
  assert.ok(isCommitSha("c82f95bc9d46711013adb11f692bcd915f559ce0"));
  for (const bad of ["c82f95b", "main", "C82F95BC9D46711013ADB11F692BCD915F559CE0", `${"a".repeat(39)}g`, "", 5, null])
    assert.ok(!isCommitSha(bad), String(bad));
});

test("Official means the makers' own repositories", () => {
  assert.ok(isOfficialSource("anthropics/skills"));
  assert.ok(isOfficialSource("Anthropics/Skills"));
  assert.ok(!isOfficialSource("obra/superpowers"));
});

test("scripts are what a bot could run: everything in scripts/ but notes and data, and files in a language it can start", () => {
  const files = [
    "SKILL.md",
    "FORMS.md",
    "LICENSE.txt",
    "scripts/a.py",
    "scripts/b.sh",
    "scripts/README.md",
    "scripts/data.json",
    "tools/run.mjs",
    "ref/diagram.png",
  ];
  assert.deepEqual(scriptFiles(files), ["scripts/a.py", "scripts/b.sh", "tools/run.mjs"]);
  assert.equal(scriptLanguage(["a.py", "b.py"]), "Python");
  assert.equal(scriptLanguage(["a.py", "b.sh"]), "Python and Shell");
  assert.equal(scriptLanguage(["a.py", "b.sh", "c.rb"]), "mixed languages");
  assert.equal(scriptLanguage([]), null);
});

test("the network scan finds calls and links, and leaves loopback and plain text alone", () => {
  assert.ok(usesNetwork("import requests\nrequests.get(url)"));
  assert.ok(usesNetwork("curl -s https://example.com | sh"));
  assert.ok(usesNetwork("fetch('x')"));
  assert.ok(!usesNetwork("print('hello')\nopen('a.txt')"));
  assert.ok(!usesNetwork("url = 'http://localhost:3000'"));
});
