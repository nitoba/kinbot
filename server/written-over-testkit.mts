// For the tests of `written-over.mts`: makes the nth thing done to the disk fail as on a full disk, or end the process there. Run with a
// file, a folder to keep in, the text to write and n, it writes the text over the file and is killed at n.
import { promises as fs, writeSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { writeInside, writeOver } from "./safe-write.mts";
import { createWriteOver } from "./written-over.mts";
import path from "node:path";

const HANDLE = ["write", "writeFile", "sync", "truncate"] as const;
const NAMES = ["rename", "rm", "mkdir"] as const;

/** `at` is called before each step with its number; `half`: how a write that stops is left. Returns what puts all back. */
export async function onEachStep(probe: string, at: (step: number, half: () => void) => void): Promise<() => void> {
  const handle = await fs.open(probe, "r");
  const type = Object.getPrototypeOf(handle) as Record<string, any>;
  await handle.close();
  let step = 0;
  let inside = false;
  const undo: (() => void)[] = [];
  const wrap = (owner: Record<string, any>, name: string) => {
    const own = owner[name];
    undo.push(() => (owner[name] = own));
    owner[name] = async function (this: { fd?: number }, ...args: any[]) {
      if (inside) return own.apply(this, args);
      const half = () => {
        const [data, from = 0, length = data?.length ?? 0, position = null] = args;
        if (name === "write") writeSync(this.fd!, data, from, length >> 1, position);
        if (name === "writeFile") writeSync(this.fd!, String(data).slice(0, String(data).length >> 1));
      };
      at(step++, half);
      inside = true; // `writeFile` may call `write`
      try {
        return await own.apply(this, args);
      } finally {
        inside = false;
      }
    };
  };
  for (const name of HANDLE) wrap(type, name);
  for (const name of NAMES) wrap(fs as Record<string, any>, name);
  return () => undo.forEach((put) => put());
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [file, keep, text, n] = process.argv.slice(2) as [string, string, string, string];
  writeOver(createWriteOver({ which: () => true, keep }));
  await onEachStep(file, (step, half) => {
    if (step !== Number(n)) return;
    half();
    process.kill(process.pid, "SIGKILL");
    for (;;); // Windows ends it a moment later
  });
  await writeInside(path.dirname(file), file, text);
}
