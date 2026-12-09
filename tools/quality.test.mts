// The files bun fmt checks must be LF on every checkout, or Windows CI sees CRLF and fails fmt:check. The guard keeps
// the old file-name prefix and comment marker from coming back.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LINT_EXCLUDE } from "./lint-exclude.mts";
import { guard, lintTargets, targets } from "./quality.mts";

const root = fileURLToPath(new URL("../", import.meta.url));
const git = (args: string[]) =>
  spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 }).stdout.trim();

test("every file lint and format cover is eol=lf in .gitattributes", () => {
  const files = targets();
  expect(files.length).toBeGreaterThan(500);
  const notLf = git(["check-attr", "eol", "--", ...files])
    .split("\n")
    .filter((line) => !line.endsWith(": eol: lf"));
  expect(notLf).toEqual([]);
});

test("lint and format cover each folder of Kinbot's code", () => {
  const files = targets();
  for (const prefix of ["server/", "shared/", "scripts/", "tools/", "web/src/", "web/tests/", "web/plugins/"]) {
    expect(files.some((file) => file.startsWith(prefix))).toBe(true);
  }
});

test("no file name or comment carries the old marker", () => {
  expect(guard()).toEqual([]);
});

test("the lint exclude list names only files that still exist", () => {
  const missing = [...LINT_EXCLUDE].filter((file) => !existsSync(path.join(root, file)));
  expect(missing).toEqual([]);
  expect(lintTargets().length).toBe(targets().length - LINT_EXCLUDE.size);
});
