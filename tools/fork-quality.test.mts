// fork: every file bun fmt checks must be LF on every checkout, or Windows CI sees CRLF and fails fmt:check.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { targets } from "./fork-quality.mts";

const root = fileURLToPath(new URL("../", import.meta.url));
const git = (args: string[]) => spawnSync("git", args, { cwd: root, encoding: "utf8" }).stdout.trim();

test("every fork path is eol=lf in .gitattributes", () => {
  // Folders in FORK_PATHS expand to the files git sees under them (tracked or new).
  const files = git(["ls-files", "--cached", "--others", "--exclude-standard", "--", ...targets()]).split("\n");
  expect(files.length).toBeGreaterThan(10);
  const notLf = git(["check-attr", "eol", "--", ...files])
    .split("\n")
    .filter((line) => !line.endsWith(": eol: lf"));
  expect(notLf).toEqual([]);
});
