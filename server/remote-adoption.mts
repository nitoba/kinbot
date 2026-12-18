// (#89) a Bot made from a project on another machine keeps its memory and library here, in a folder under the
// Bots folder, which bots can write. They are made the way a local adoption makes its own (`createAdoptedData`):
// through `writeInside`, never through a link a bot put at the Bot's folder or at a name in it.
import path from "node:path";
import { mkdirInside, writeInside } from "./safe-write.mts";

export async function createRemoteAdoptedData(botsRoot: string, dir: string, title: string) {
  await writeInside(botsRoot, path.join(dir, "memory", "MEMORY.md"), `# ${title} memory\n\n`, undefined, {
    makeRoot: true,
  });
  await mkdirInside(botsRoot, path.join(dir, "library"), { makeRoot: true });
}
