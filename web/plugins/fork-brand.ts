// fork: says Kinbot wherever the app shows Threebot's name (see shared/brand-rewrite.mts and FORK.md), in the
// app's own sources while Vite builds or serves them, and in the landing pages it copies from public/.
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseAst, type Plugin, type ResolvedConfig } from "vite";
import { brandSource, brandText, type Parse } from "../../shared/brand-rewrite.mts";

const SOURCES = fileURLToPath(new URL("../src/", import.meta.url));
const LANDING_FILES = /\.(html|txt|xml|webmanifest)$/;
const LANDING_TYPES: Record<string, string> = {
  ".html": "text/html",
  ".txt": "text/plain",
  ".xml": "application/xml",
  ".webmanifest": "application/manifest+json",
};

/** A landing page as people read it, served (`vite`) or built (`vite build`); undefined when it isn't one. */
async function brandLandingFile(file: string) {
  if (!LANDING_FILES.test(file)) return undefined;
  return brandText(await readFile(file, "utf8"));
}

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
    // Vite serves public files as they are, so the landing pages are answered here first, the way the build writes them.
    configureServer(server) {
      const landing = path.join(config.publicDir, "welcome");
      server.middlewares.use(async (req, res, next) => {
        const { pathname } = new URL(req.url ?? "/", "http://localhost");
        const base = config.base.replace(/\/$/, "");
        if (!pathname.startsWith(`${base}/welcome`)) return next();
        let route: string;
        try {
          route = decodeURIComponent(pathname.slice(base.length));
        } catch {
          return next();
        }
        const file = path.join(config.publicDir, route.endsWith("/") ? `${route}index.html` : route);
        if (!file.startsWith(landing + path.sep)) return next();
        const text = await brandLandingFile(file).catch(() => undefined);
        if (text === undefined) return next();
        res.setHeader("Content-Type", `${LANDING_TYPES[path.extname(file)]}; charset=utf-8`);
        res.end(text);
      });
    },
    // Public files are copied as they are, so the pages people can open before they sign in are rewritten there.
    async writeBundle() {
      const landing = path.resolve(config.root, config.build.outDir, "welcome");
      for await (const file of filesUnder(landing)) {
        const branded = await brandLandingFile(file);
        if (branded !== undefined) await writeFile(file, branded);
      }
    },
  };
}
