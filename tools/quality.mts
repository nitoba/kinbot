#!/usr/bin/env bun
// Lint (oxlint), format (bun fmt) and the name guard for Kinbot's code.
//   bun tools/quality.mts lint | fmt | fmt:check | guard
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { LINT_EXCLUDE } from "./lint-exclude.mts";

const root = fileURLToPath(new URL("../", import.meta.url));

/** What lint and format cover: all of Kinbot's code. The web app's tests and plugins are in `web/`. */
export const INCLUDE = [
  "server/**/*.mts",
  "shared/**/*.mts",
  "scripts/**/*.mts",
  "tools/*.mts",
  "web/src/**/*.{ts,tsx,css}",
  "web/tests/**/*.mts",
  "web/plugins/*.ts",
];

/**
 * Files lint and format skip. Keep this short and give every entry a reason; an empty list is the goal.
 * (None today: every file under INCLUDE passes.)
 */
export const EXCLUDE: string[] = [];

const excluded = new Set(EXCLUDE);

/** The files oxlint skips for now: see tools/lint-exclude.mts. */
export function lintTargets() {
  return targets().filter((file) => !LINT_EXCLUDE.has(file));
}

export function targets() {
  // With `/` on Windows too, as the lists here and in lint-exclude.mts write them.
  const found = INCLUDE.flatMap((pattern) =>
    [...new Bun.Glob(pattern).scanSync(root)].map((file) => file.replaceAll("\\", "/")),
  );
  return [...new Set(found)].filter((file) => !file.includes("node_modules/") && !excluded.has(file)).toSorted();
}

// The guard. A file name that starts with the old marker, or a source comment that carries it, fails the check, so
// neither comes back. The patterns are written in pieces so this file doesn't match itself.
const MARK = ["for", "k"].join("");
const NAME = new RegExp(`(^|/)${MARK}([-./]|$)`);
const COMMENT = new RegExp(`(//|/\\*|\\{/\\*|^\\s*\\*|#)\\s*${MARK}(:| \\(#)`);
const CODE = /\.(mts|ts|tsx|mjs|js|css|go|ya?ml|sh|ps1|toml|iss)$/;

// The icon guard. The web app draws every icon from its own library (web/src/icons); the lucide package is gone and
// must not come back, as an import or as a dependency. (Written in pieces so this file doesn't match itself.)
const OLD_ICON_LIBRARY = ["lucide", "react"].join("-");
const OLD_ICON_REFERENCE = new RegExp(`["'\`]${OLD_ICON_LIBRARY}(/[^"'\`]*)?["'\`]`);

/** The problem with one web file (an import, a require or a package.json entry of the old icon library), or null. */
export function iconProblem(file: string, text: string) {
  if (!file.startsWith("web/") || file.includes("node_modules/") || !/\.(mts|ts|tsx|mjs|js|json)$/.test(file))
    return null;
  const line = text.split("\n").findIndex((one) => OLD_ICON_REFERENCE.test(one));
  return line < 0 ? null : `${file}:${line + 1}: the old icon library is used again; import from web/src/icons`;
}

function git(args: string[]) {
  return spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 })
    .stdout.split("\n")
    .filter(Boolean);
}

export function guard() {
  const files = git(["ls-files", "--cached", "--others", "--exclude-standard"]);
  const problems: string[] = [];
  for (const file of files) {
    if (NAME.test(file)) problems.push(`${file}: the file name starts with the old marker`);
    if (!CODE.test(file) && !file.endsWith("package.json")) continue;
    let text: string;
    try {
      text = readFileSync(path.join(root, file), "utf8");
    } catch {
      continue; // deleted in the working tree
    }
    const icon = iconProblem(file, text);
    if (icon) problems.push(icon);
    if (!CODE.test(file)) continue;
    text.split("\n").forEach((line, index) => {
      if (COMMENT.test(line)) problems.push(`${file}:${index + 1}: a comment carries the old marker`);
    });
  }
  return problems;
}

/** Windows takes a command line of at most 32,767 characters, and the files alone are more. */
const LINE_LIMIT = process.platform === "win32" ? 30_000 : Infinity;

/** Runs the command over the files, in as many turns as their names need. */
function run(command: string, args: string[], files: string[]) {
  const turns: string[][] = [[]];
  let length = 0;
  for (const file of files) {
    if (length + file.length > LINE_LIMIT) {
      turns.push([]);
      length = 0;
    }
    turns.at(-1)!.push(file);
    length += file.length + 3; // a space, and quotes at worst
  }
  let failed = 0;
  for (const turn of turns) {
    const { status, error } = spawnSync(command, [...args, ...turn], { cwd: root, stdio: "inherit" });
    if (error) console.error(error.message);
    failed ||= status ?? 1;
  }
  return failed;
}

const mode = process.argv[2];
if (import.meta.main) {
  const bun = process.execPath;
  // The package's own entry file, run by Bun: the same on every platform (the .bin shims differ on Windows).
  const oxlint = path.join(root, "tools", "node_modules", "oxlint", "bin", "oxlint");
  if (mode === "guard") {
    const problems = guard();
    for (const problem of problems) console.error(problem);
    process.exit(problems.length ? 1 : 0);
  } else if (mode === "lint") {
    const problems = guard();
    for (const problem of problems) console.error(problem);
    const lint = run(bun, [oxlint, "--deny-warnings", "-c", ".oxlintrc.json"], lintTargets());
    process.exit(problems.length ? 1 : lint);
  } else if (mode === "fmt") process.exit(run(bun, ["fmt", "--no-script"], targets()));
  else if (mode === "fmt:check") process.exit(run(bun, ["fmt", "--no-script", "--check"], targets()));
  else {
    console.error("Usage: bun tools/quality.mts lint | fmt | fmt:check | guard");
    process.exit(2);
  }
}
