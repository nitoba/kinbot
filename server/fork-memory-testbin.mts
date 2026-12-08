// fork: the pinned ai-memory for the tests that run the real program (issue #112). It is downloaded once, checksum verified,
// into a cache folder (never THREEBOT_HOME); a machine that is offline and has no cached copy skips those tests.
// `KINBOT_TEST_AI_MEMORY` names a binary to use instead (a candidate release being checked).
import { homedir } from "node:os";
import path from "node:path";
import { AI_MEMORY_VERSION, installAiMemory, installedBinary } from "./fork-memory-release.mts";

export const cacheHome = () =>
  path.join(process.env.XDG_CACHE_HOME ?? path.join(homedir(), ".cache"), "kinbot-tests", "ai-memory-home");

let found: Promise<string | null> | undefined;
export function testBinary(): Promise<string | null> {
  found ??= (async () => {
    const override = process.env.KINBOT_TEST_AI_MEMORY?.trim();
    if (override) return override;
    const have = await installedBinary(cacheHome(), AI_MEMORY_VERSION);
    if (have) return have;
    try {
      return (await installAiMemory(cacheHome())).binary;
    } catch (error) {
      console.warn(
        `ai-memory ${AI_MEMORY_VERSION} isn't cached and couldn't be downloaded: ${(error as Error).message}`,
      );
      return null;
    }
  })();
  return found;
}
