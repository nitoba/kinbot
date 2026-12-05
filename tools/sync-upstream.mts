#!/usr/bin/env bun
// fork: start the weekly sync with Threebot. Merges the newest upstream release tag (or the one
// given) into a sync/upstream-<tag> branch and resolves the conflicts Kinbot always resolves the same
// way. It never pushes and never touches main; open the PR yourself after `bun run check`.
//   bun tools/sync-upstream.mts [vX.Y.Z]
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const PACKAGES = ["package.json", "web/package.json", "server/package.json"];
const LOCKS = ["web/package-lock.json", "server/package-lock.json"];

function git(args: string[], allowFail = false) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (result.status !== 0 && !allowFail) throw new Error(`git ${args.join(" ")} failed:\n${result.stderr}`);
  return { ok: result.status === 0, out: result.stdout.trim() };
}

const versionKey = (tag: string) => tag.slice(1).split(".").map(Number);

/** The newest stable vX.Y.Z tag on upstream, by version order. */
export function newestTag(tags: string[]) {
  return tags
    .filter((tag) => /^v\d+\.\d+\.\d+$/.test(tag))
    .toSorted((a, b) => {
      const [x, y] = [versionKey(a), versionKey(b)];
      return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
    })
    .at(-1);
}

/**
 * Kinbot's package file with Threebot's changes merged in. The three sides are merged with every version pinned to
 * Kinbot's, so the version line never conflicts and nothing else Kinbot changed (scripts, dependencies) is dropped.
 */
export function mergeKeepingVersion(ours: string, base: string, theirs: string) {
  const version = JSON.parse(ours).version as string;
  const pin = (text: string) => text.replace(/"version": "[^"]+"/, `"version": "${version}"`);
  const dir = mkdtempSync(path.join(tmpdir(), "kinbot-sync-"));
  try {
    const files = Object.entries({ ours, base, theirs }).map(([name, text]) => {
      const file = path.join(dir, name);
      writeFileSync(file, pin(text));
      return file;
    });
    const labels = ["-L", "Kinbot", "-L", "base", "-L", "Threebot"];
    const merged = spawnSync("git", ["merge-file", "-p", ...labels, ...files], { encoding: "utf8" });
    // merge-file exits with the number of conflicts, or above 127 when it failed.
    if (merged.status === null || merged.status > 127) throw new Error(`git merge-file failed:\n${merged.stderr}`);
    return { text: merged.stdout, clean: merged.status === 0 };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function keepOurVersion(file: string, tag: string) {
  const show = (rev: string) => {
    const result = spawnSync("git", ["show", `${rev}:${file}`], { cwd: root, encoding: "utf8" });
    if (result.status !== 0) throw new Error(`git show ${rev}:${file} failed:\n${result.stderr}`);
    return result.stdout;
  };
  const base = git(["merge-base", "HEAD", tag]).out;
  const { text, clean } = mergeKeepingVersion(show("HEAD"), show(base), show(tag));
  writeFileSync(path.join(root, file), text);
  // A real conflict keeps its markers and stays unmerged, so the script lists it below.
  if (clean) git(["add", file]);
}

if (import.meta.main) {
  if (git(["status", "--porcelain"]).out) throw new Error("Commit or stash your changes first.");
  git(["fetch", "upstream", "--tags", "--quiet"]);
  // Only Threebot's tags: Kinbot's own vX.Y.Z tags live in the same repository.
  const upstreamTags = git(["ls-remote", "--tags", "--refs", "upstream", "v*"])
    .out.split("\n")
    .map((line) => line.split("refs/tags/")[1])
    .filter(Boolean);
  const tag = process.argv[2] ?? newestTag(upstreamTags);
  if (!tag) throw new Error("No upstream release tag found.");
  const branch = `sync/upstream-${tag}`;
  git(["switch", "-c", branch, "main"]);
  const merge = git(["merge", "--no-ff", "--no-commit", tag], true);
  for (const lock of LOCKS) if (existsSync(path.join(root, lock))) git(["rm", "-q", "--force", lock], true);
  for (const file of PACKAGES) keepOurVersion(file, tag);
  for (const dir of ["web", "server"]) spawnSync("bun", ["install"], { cwd: path.join(root, dir), stdio: "inherit" });
  git(["add", "web/bun.lock", "server/bun.lock"]);
  const sha = git(["rev-list", "-n", "1", tag]).out;
  writeFileSync(path.join(root, "UPSTREAM"), `swk-tools/threebot ${tag} ${sha}\n`);
  git(["add", "UPSTREAM"]);
  const left = git(["diff", "--name-only", "--diff-filter=U"]).out;
  if (left) {
    console.log(`Merged ${tag} into ${branch}. Resolve these, then commit:\n${left}`);
    process.exit(1);
  }
  git(["commit", "-q", "-m", `chore(sync): merge upstream ${tag}`]);
  console.log(`${merge.ok ? "Merged" : "Merged with resolved conflicts"} ${tag} into ${branch}.`);
  console.log("Next: bun run setup && bun run check, then push the branch and open a PR to main.");
}
