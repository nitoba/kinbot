// fork: `kinbot memory install | status` (issue #112): the pinned ai-memory that memory search runs on. The installer calls
// `install` (and goes on when it fails: bots keep their memory files); the person can run either by hand.
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  AI_MEMORY_VERSION,
  installAiMemory,
  installedBinary,
  platformOf,
  pruneOldReleases,
} from "./fork-memory-release.mts";

async function folderBytes(dir: string): Promise<number> {
  let total = 0;
  for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += await folderBytes(full);
    else if (entry.isFile()) total += (await fs.stat(full).catch(() => null))?.size ?? 0;
  }
  return total;
}

export async function memoryCommand(
  action: string,
  {
    home,
    say,
    fail,
    json = false,
    cli = "kinbot",
  }: { home: string; say: (line?: string) => void; fail: (message: string) => never; json?: boolean; cli?: string },
) {
  if (action === "install") {
    if (!platformOf())
      fail("Memory search isn't available for this system yet. Your bots keep reading their memory files.");
    try {
      const result = await installAiMemory(home, { log: (line) => say(line) });
      await pruneOldReleases(home).catch(() => {});
      say(
        result.installed
          ? `ai-memory ${result.version} is installed.`
          : `ai-memory ${result.version} was already installed.`,
      );
      say(`Restart ${cli} to start memory search: ${cli} service restart`);
    } catch (error) {
      fail(
        `Couldn't install memory search: ${(error as Error).message}. Your bots keep reading their memory files; try again with ${cli} memory install.`,
      );
    }
    return;
  }
  if (action === "status") {
    const binary = await installedBinary(home);
    const bytes = await folderBytes(path.join(home, "memory", "ai-memory"));
    const state = {
      pinned: AI_MEMORY_VERSION,
      supported: platformOf() !== null,
      installed: Boolean(binary),
      binary,
      storeBytes: bytes,
    };
    if (json) return say(JSON.stringify(state, null, 2));
    say(
      `Memory search runs on ai-memory ${AI_MEMORY_VERSION}${state.supported ? "" : ", which isn't available for this system yet"}.`,
    );
    say(binary ? `Installed: ${binary}` : `Not installed. Run: ${cli} memory install`);
    if (bytes)
      say(`The store takes ${(bytes / 1024 / 1024).toFixed(1)} MB. Health in the app says whether it is running.`);
    return;
  }
  fail(`Unknown memory action: ${action}. Use \`${cli} memory install\` or \`${cli} memory status\`.`);
}
