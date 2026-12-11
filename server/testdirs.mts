// (#84) The temp folders the tests make under TMPDIR, removed when the test process ends. They used to stay: a real-Mac run
// left about 274 `kb-*` folders behind. A folder a test made unremovable is left, never an error at exit.
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/** The temp folder by its real path: macOS's `/var/folders/…` is a link to `/private/var/…`, and code that resolves paths names that. */
export const tmpdir = () => realpathSync(os.tmpdir());

const made: string[] = [];

/** A new folder `<TMPDIR>/<prefix>XXXXXX`, removed with everything in it when the process exits. */
export function testDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  if (made.push(dir) === 1)
    process.on("exit", () => {
      for (const each of made) {
        try {
          rmSync(each, { recursive: true, force: true });
        } catch {} // one a test made read-only stays; the others still go
      }
    });
  return dir;
}
