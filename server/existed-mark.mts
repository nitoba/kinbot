// Whether a settings file that limits the bots was ever written, kept away from it (in the data folder, while those files are in
// the keys' folder). A file that isn't there means "nothing decided yet" on a first run and "it was lost" after one: moving only
// the data folder, or a keys' folder deleted, must not quietly lift every limit. A bot that takes the mark away lifts nothing: the
// file itself is out of its reach.
import { promises as fs } from "node:fs";
import path from "node:path";

export function createExistedMark(file: string | undefined, log: (line: string) => void = () => {}) {
  let written = false;
  return {
    /** One that can't be looked for counts as there: in doubt, the limits hold. */
    isThere: async () => {
      if (!file) return false;
      return fs.access(file).then(
        () => true,
        (error: NodeJS.ErrnoException) => error.code !== "ENOENT",
      );
    },
    /** Written once a run; one that can't be written is logged, and tried again at the next save. */
    put: async () => {
      if (!file || written) return;
      try {
        await fs.mkdir(path.dirname(file), { recursive: true });
        // "wx": never through a link, or over a file, that something else put there.
        await fs.writeFile(file, "", { mode: 0o600, flag: "wx" });
        written = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") return void (written = true);
        log(`[tool-access] couldn't write ${file}: ${(error as Error).message}`);
      }
    },
  };
}
