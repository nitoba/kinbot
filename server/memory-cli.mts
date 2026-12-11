// `kinbot memory install | status` (issue #112): the pinned ai-memory that memory search runs on. The installer calls
// `install` (and goes on when it fails: bots keep their memory files); the person can run either by hand.
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  AI_MEMORY_VERSION,
  installAiMemory,
  installedBinary,
  platformOf,
  pruneOldReleases,
} from "./memory-release.mts";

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
    serviceRunning = async () => false,
    install = installAiMemory,
  }: {
    home: string;
    say: (line?: string) => void;
    fail: (message: string) => never;
    json?: boolean;
    cli?: string;
    /** Whether the gateway runs now: only then does it need a restart to pick memory search up (a first install has none yet). */
    serviceRunning?: () => Promise<boolean>;
    install?: typeof installAiMemory;
  },
) {
  if (action === "install") {
    if (!platformOf())
      fail("Memory search isn't available for this system yet. Your bots keep reading their memory files.");
    try {
      const result = await install(home, { log: (line) => say(line) });
      await pruneOldReleases(home).catch(() => {});
      say(
        result.installed
          ? `ai-memory ${result.version} is installed.`
          : `ai-memory ${result.version} was already installed.`,
      );
      if (await serviceRunning().catch(() => false))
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

/**
 * What `kinbot doctor` says of memory search: from the files only, since the gateway's own state needs the app's login. A missing
 * program is a hint, not a problem (the exit code stays as it was): the bots keep reading their memory files and Health says so.
 */
export async function memoryDoctor(home: string, env: NodeJS.ProcessEnv = process.env) {
  const supported = platformOf() !== null;
  const binary = await installedBinary(home);
  const off = env.KINBOT_MEMORY === "off";
  const line = off
    ? "switched off (KINBOT_MEMORY=off)"
    : !supported
      ? "not available on this system yet; the bots keep reading their memory files"
      : binary
        ? `ai-memory ${AI_MEMORY_VERSION}, installed`
        : "not installed; the bots keep reading their memory files";
  const problem =
    !off && supported && !binary
      ? "Memory search isn't installed, so the bots read their memory files only. `kinbot memory install` downloads it (checksum verified)."
      : null;
  return { pinned: AI_MEMORY_VERSION, supported, installed: Boolean(binary), off, line, problem };
}
