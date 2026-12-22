// A fake provider's CLI for the tests, written as a shell script. On Windows it gets what npm gives a real one: a `.cmd` beside the
// script, here run by the `sh` that comes with Git.
import { execFileSync } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
import path from "node:path";

const windows = process.platform === "win32";
/** `<Git>/bin/sh.exe`, three folders above `<Git>/mingw64/libexec/git-core`. */
const gitSh = () =>
  path.resolve(execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim(), "../../../bin/sh.exe");

/** `helper &` starts a program that outlives the script, as a CLI's callback server would: on Windows a real one, not Git's `sleep`. */
const HELPER = windows
  ? `helper() { exec "${process.execPath.replaceAll("\\", "/")}" -e "setTimeout(() => {}, 300000)"; }\n`
  : "helper() { exec sleep 300; }\n";
/** In a script, `pid $$` and `pid $!` print the pid the system knows (Git's shell on Windows has numbers of its own). */
const PRELUDE = 'pid() { cat "/proc/$1/winpid" 2>/dev/null || echo "$1"; }\n';

/** Writes `<bin>/<name>` and says which file starts it. */
export function fakeCli(bin: string, name: string, body: string): string {
  const file = path.join(bin, name);
  writeFileSync(file, `#!/bin/sh\n${PRELUDE}${HELPER}${body}\n`);
  if (!windows) {
    chmodSync(file, 0o755);
    return file;
  }
  writeFileSync(`${file}.cmd`, `@"${gitSh()}" "%~dp0${name}" %*\r\n`);
  return `${file}.cmd`;
}
