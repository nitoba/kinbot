// What every entry point does about the data folder before it reads anything from it: find it, move `~/.threebot` to
// `~/.kinbot` when that is still to do (fork-home-migration.mts), and say what was done, or why it stopped.
import { CLI_NAME } from "../shared/brand.mts";
import { adoptedLegacyEnv } from "./fork-legacy-env.mts";
import { noteLegacyEnv } from "./fork-legacy.mts";
import { ensureHome, type HomeResult } from "./fork-home-migration.mts";

export function startHome({
  say = (line: string) => void process.stderr.write(`${line}\n`),
  exit = (code: number): never => process.exit(code),
}: { say?: (line: string) => void; exit?: (code: number) => never } = {}): HomeResult {
  const result = ensureHome();
  if (result.refusal) return exit((say(`${CLI_NAME}: ${result.refusal}`), 1));
  for (const note of result.notes) say(`[home] ${note}`);
  const used = [...adoptedLegacyEnv, ...(result.usedLegacyHomeEnv ? ["THREEBOT_HOME"] : [])];
  noteLegacyEnv(result.home, used, (line) => say(`[env] ${line}`));
  return result;
}
