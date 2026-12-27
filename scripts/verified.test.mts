// verified.sh: a commit whose files a run already passed isn't checked again; anything else is. Real git, and a `gh` that knows some runs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const script = path.join(import.meta.dirname, "verified.sh");

test(
  "a commit is taken for checked only when a run passed on exactly its files",
  { skip: process.platform === "win32" },
  (t) => {
    const dir = mkdtempSync(path.join(tmpdir(), "verified-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const env: NodeJS.ProcessEnv = {
      PATH: `${dir}${path.delimiter}${process.env.PATH}`,
      HOME: dir,
      GITHUB_REPOSITORY: "someone/kinbot",
      GIT_CONFIG_GLOBAL: "/dev/null",
      ...Object.fromEntries(
        ["AUTHOR", "COMMITTER"].flatMap((who) => [
          [`GIT_${who}_NAME`, "Ana"],
          [`GIT_${who}_EMAIL`, "ana@example.com"],
        ]),
      ),
    };
    const repo = path.join(dir, "repo");
    const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { env, encoding: "utf8" }).trim();
    execFileSync("git", ["init", "-q", "-b", "main", repo], { env });
    const commit = (name: string) => {
      writeFileSync(path.join(repo, name), name);
      git("add", "-A");
      git("commit", "-qm", name);
      return git("rev-parse", "HEAD");
    };
    const gh = (answer: string) => {
      writeFileSync(path.join(dir, "gh"), `#!/bin/sh\n${answer}\n`);
      chmodSync(path.join(dir, "gh"), 0o755);
    };
    const passed = (...commits: string[]) =>
      gh(`case "$2" in ${commits.map((one) => `*head_sha=${one}*`).join("|")}) echo 1 ;; *) echo 0 ;; esac`);
    const verified = () =>
      execFileSync("bash", [script], { cwd: repo, env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

    commit("one");
    git("switch", "-qc", "change");
    const head = commit("two");
    git("switch", "-q", "main");
    git("merge", "-q", "--no-ff", "-m", "merge", "change");
    passed(head);
    assert.equal(verified(), "true", "a merge that added nothing to the pull request");
    passed(git("rev-parse", "HEAD"));
    assert.equal(verified(), "true", "the commit itself");
    passed();
    assert.equal(verified(), "false", "nobody checked it");
    gh("exit 1");
    assert.equal(verified(), "false", "GitHub doesn't say");

    git("switch", "-qc", "behind", "HEAD~1");
    const behind = commit("three");
    git("switch", "-q", "main");
    git("merge", "-q", "--no-ff", "-m", "merge", "behind");
    passed(behind);
    assert.equal(verified(), "false", "the branch was behind: these files together were never checked");
  },
);
