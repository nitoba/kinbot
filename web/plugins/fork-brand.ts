// fork: says Kinbot wherever the app shows Threebot's name (see shared/brand-rewrite.mts and FORK.md), in the
// app's own sources while Vite builds or serves them, and in the landing pages it copies from public/.
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseAst, type Plugin, type ResolvedConfig } from "vite";
import { brandSource, brandText, type Parse } from "../../shared/brand-rewrite.mts";

const SOURCES = fileURLToPath(new URL("../src/", import.meta.url));
const LANDING_FILES = /\.(html|txt|xml|webmanifest)$/;

async function* filesUnder(dir: string): AsyncGenerator<string> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* filesUnder(file);
    else yield file;
  }
}

export function forkBrand(): Plugin {
  let config: ResolvedConfig;
  return {
    name: "fork-brand",
    enforce: "pre",
    configResolved(resolved) {
      config = resolved;
    },
    transform(code, id) {
      const file = id.split("?")[0] ?? id;
      if (id.includes("?") || !file.startsWith(SOURCES) || !/\.(tsx?|mts|jsx?)$/.test(file)) return null;
      const out = brandSource(code, file, parseAst as unknown as Parse);
      return out.changed ? { code: out.code, map: null } : null;
    },
    // Public files are copied as they are, so the pages people can open before they sign in are rewritten there.
    async writeBundle() {
      const landing = path.resolve(config.root, config.build.outDir, "welcome");
      for await (const file of filesUnder(landing)) {
        if (!LANDING_FILES.test(file)) continue;
        const text = await readFile(file, "utf8");
        const branded = brandText(text);
        if (branded !== text) await writeFile(file, branded);
      }
    },
  };
}
