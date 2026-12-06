// fork: Kinbot's own keys live in `.botapp/keys/`, a folder the isolation wrapper hides whole (docs/design/ISOLATION.md).
// A file hidden by a mount over it shows again when something outside renames a new one over it, and a file made after
// the session started is not hidden at all; in a hidden folder, neither shows.
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

/** What the gateway keeps in the folder: the session and device-cookie keys, the password hash, the push keys. */
export const APP_KEY_FILES = ["session-secret", "device-secret", "access.json", "push.json"] as const;

export const appKeysDir = (appDir: string) => path.join(appDir, "keys");

/**
 * Makes the folder, and moves in what an older version kept loose in `.botapp`. Runs before T3 can start a wrapped
 * session, since the wrapper hides the folder only when it exists. A link in its place is removed: the gateway would
 * write the keys wherever it points.
 */
export async function prepareAppKeys(appDir: string) {
  const dir = appKeysDir(appDir);
  if ((await fs.lstat(dir).catch(() => null))?.isSymbolicLink()) await fs.rm(dir);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  for (const name of APP_KEY_FILES) {
    const loose = path.join(appDir, name);
    if (!existsSync(loose)) continue;
    if (existsSync(path.join(dir, name))) await fs.rm(loose, { force: true });
    else await fs.rename(loose, path.join(dir, name));
  }
  return dir;
}
