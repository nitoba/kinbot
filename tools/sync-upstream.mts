#!/usr/bin/env bun
// fork: start the weekly sync with Threebot. Merges the newest upstream release tag (or the one
// given) into a sync/upstream-<tag> branch and resolves the conflicts Kinbot always resolves the same
// way. It never pushes and never touches main; open the PR yourself after `bun run check`.
//   bun tools/sync-upstream.mts [vX.Y.Z]
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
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

function keepOurVersion(file: string) {
  const ours = JSON.parse(git(["show", `HEAD:${file}`]).out).version as string;
  const merged = readFileSync(path.join(root, file), "utf8");
  if (merged.includes("<<<<<<<")) {
    git(["checkout", "--theirs", "--", file]);
  }
  const text = readFileSync(path.join(root, file), "utf8").replace(/"version": "[^"]+"/, `"version": "${ours}"`);
  writeFileSync(path.join(root, file), text);
  git(["add", file]);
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
  for (const file of PACKAGES) keepOurVersion(file);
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
