// A fake provider's CLI for the tests, written as a shell script. On Windows it gets what npm gives a real one: a `.cmd` beside the
// script, here run by the `sh` that comes with Git.
import { execFileSync } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
import path from "node:path";

const windows = process.platform === "win32";
/** `<Git>/bin/sh.exe`, three folders above `<Git>/mingw64/libexec/git-core`. */
const gitSh = () =>
  path.resolve(execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim(), "../../../bin/sh.exe");

/**
 * `helper <file>` starts a program that outlives the script, as a CLI's callback server would, and writes its pid in the file. On
 * Windows it is a real one, not Git's `sleep`, and writes the pid itself: the shell can still name the fork that is starting it.
 */
const HELPER = windows
  ? `helper() {
  "${process.execPath.replaceAll("\\", "/")}" -e "require('fs').writeFileSync(process.argv[1], process.pid + String.fromCharCode(10)); setTimeout(() => {}, 300000)" "$1" &
  while [ ! -s "$1" ]; do sleep 0.05; done
}\n`
  : 'helper() { sleep 300 & echo $! > "$1"; }\n';
/** In a script, `pid $$` prints the pid the system knows (Git's shell on Windows has numbers of its own). */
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
