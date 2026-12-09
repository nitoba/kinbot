// fork (#116): writes what keeps the owner's ai-memory out of an OpenCode or Kiro bot into the bot's folder, and says what changed.
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  kiroConfigWithMemoryOff,
  kiroTransport,
  kiroUserConfig,
  openCodeConfigWithMemoryOff,
  openCodeForm,
  openCodeUserConfigs,
} from "./fork-owner-memory-tools.mts";
import { writeInside } from "./fork-safe-write.mts";

const read = (file: string) => fs.readFile(file, "utf8").catch(() => null);

/** The OpenCode form and the Kiro transport the owner's files call for now (`ownerToolShapes` tracks them). */
export async function ownerToolShapesNow(home: string, env: NodeJS.ProcessEnv = process.env) {
  const [openCode, kiro] = await Promise.all([
    Promise.all(openCodeUserConfigs(home, env).map(read)),
    read(kiroUserConfig(home, env)),
  ]);
  return { openCode: openCodeForm(openCode), kiro: kiroTransport(kiro) };
}

/**
 * Puts the switched-off entry in a bot's `opencode.json` and `.kiro/settings/mcp.json` (the keys it doesn't own are kept).
 * Returns the files it changed, for the caller to commit, and the ones it couldn't merge into (not a JSON object: left as they
 * are, since a bot's own settings in them are not Kinbot's to drop).
 */
export async function writeMemoryOffFiles(dir: string, home: string, env: NodeJS.ProcessEnv = process.env) {
  const shapes = await ownerToolShapesNow(home, env);
  const changed: string[] = [];
  const problems: string[] = [];
  const put = async (relative: string, next: (existing: string | null) => string | null) => {
    const file = path.join(dir, relative);
    const existing = await read(file);
    const text = next(existing);
    if (text === null) return void problems.push(relative);
    if (text === existing) return;
    await writeInside(dir, file, text, 0o600);
    changed.push(relative);
  };
  await put("opencode.json", (existing) => openCodeConfigWithMemoryOff(existing, shapes.openCode));
  await put(path.join(".kiro", "settings", "mcp.json"), (existing) => kiroConfigWithMemoryOff(existing, shapes.kiro));
  return { changed, problems, shapes: [shapes.openCode, shapes.kiro] };
}
