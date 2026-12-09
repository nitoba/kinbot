// (#165) a value shown on the page once, and kept (owner-only, in the keys' folder) until it has been: the new webhook key of a
// replacement a restart finished, which nobody was looking at when it ended. `take` returns it and deletes it.
import { promises as fs } from "node:fs";
import { replaceFile } from "./fork-safe-write.mts";

export type Revealed = { at: string; webhookToken?: string };

export function createRevealOnce({ file, beforeWrite }: { file: string; beforeWrite?: () => void }) {
  return {
    async put(value: Revealed) {
      beforeWrite?.();
      await replaceFile(file, JSON.stringify(value) + "\n", 0o600);
    },
    /** What was kept, once. A second call (or a file that isn't ours) answers null. */
    async take(): Promise<Revealed | null> {
      let text: string;
      try {
        text = await fs.readFile(file, "utf8");
      } catch {
        return null;
      }
      await fs.rm(file, { force: true }).catch(() => {});
      try {
        const value = JSON.parse(text) as Revealed;
        return typeof value?.at === "string" ? value : null;
      } catch {
        return null;
      }
    },
  };
}
