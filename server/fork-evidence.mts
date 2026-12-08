// fork: the file half of "What I did" (issue #64). The block lists the files a turn touched or said it wrote; each is checked
// against the disk when the block is read, not against what the bot said. This stats the paths inside the bot's folder (its
// Library is a folder of it) and answers present, missing or outside. It never follows a link out of the folder, never reads
// more than the first 512 KB of a file (to count its lines) and never answers with a path it was not asked about.
//   POST /api/bots/:slug/evidence/files   { paths: string[] }  -> { checkedAt, files: FileEvidence[] }
// The caller has already checked the user is signed in; the page decides what "another machine" means (the gateway only ever
// sees its own disk), so a file of a bot that ran elsewhere never reaches here.
import { promises as fs } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { createRouter, type SendFn } from "./routes/router.mts";

export const MAX_EVIDENCE_PATHS = 200;
const LINE_COUNT_MAX_BYTES = 512 * 1024;

/**
 * `present`: a regular file is there (size, lines when it is text, modified time). `missing`: nothing is there. `outside`: the
 * path is not inside the bot's folder, or goes through a link that leaves it, so it is not checked from here.
 */
export type FileEvidence =
  | { path: string; state: "present"; size: number; lines: number | null; modifiedAt: string }
  | { path: string; state: "missing" }
  | { path: string; state: "outside" };

const inside = (root: string, file: string) =>
  file === root || file.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

/** Where a path the page sends points: absolute stays, relative is under the folder. NUL and non-strings are refused. */
function resolveUnder(root: string, given: string): string | null {
  if (!given || given.includes("\0") || given.length > 1024) return null;
  return path.resolve(root, given);
}

async function countLines(file: string, size: number): Promise<number | null> {
  if (size === 0) return 0;
  if (size > LINE_COUNT_MAX_BYTES) return null;
  const bytes = await fs.readFile(file);
  if (bytes.includes(0)) return null; // binary: no lines
  let lines = 0;
  for (const byte of bytes) if (byte === 10) lines++;
  return bytes.at(-1) === 10 ? lines : lines + 1;
}

/** Stats `given` inside `root` (the bot's folder). Never throws for a bad path: that is `outside`. */
export async function checkFile(root: string, realRoot: string, given: string): Promise<FileEvidence> {
  const resolved = resolveUnder(root, given);
  if (!resolved || !(inside(root, resolved) || inside(realRoot, resolved))) return { path: given, state: "outside" };
  let info;
  try {
    info = await fs.lstat(resolved);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // The parent is looked at too: a path under a link that leaves the folder is not this folder's to say "missing" about.
    if (code === "ENOENT" || code === "ENOTDIR") {
      const parent = await fs.realpath(path.dirname(resolved)).catch(() => null);
      return parent && !inside(realRoot, parent)
        ? { path: given, state: "outside" }
        : { path: given, state: "missing" };
    }
    return { path: given, state: "outside" };
  }
  const real = await fs.realpath(resolved).catch(() => null);
  if (!real || !inside(realRoot, real)) return { path: given, state: "outside" };
  // A link to a file inside the folder is that file; a folder, socket or device is not a file a bot "created".
  const target = info.isSymbolicLink() ? await fs.stat(real).catch(() => null) : info;
  if (!target || !target.isFile()) return { path: given, state: "missing" };
  return {
    path: given,
    state: "present",
    size: target.size,
    lines: await countLines(real, target.size).catch(() => null),
    modifiedAt: target.mtime.toISOString(),
  };
}

export async function checkFiles(root: string, paths: readonly string[]): Promise<FileEvidence[]> {
  const realRoot = await fs.realpath(root).catch(() => root);
  const unique = [...new Set(paths)].slice(0, MAX_EVIDENCE_PATHS);
  return Promise.all(unique.map((given) => checkFile(root, realRoot, given)));
}

const ROUTE = /^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/evidence\/files$/;
const noStore = { "cache-control": "no-store" };

export function createEvidenceRoutes({
  workspaceOf,
  send,
  readBody,
  requireJson,
}: {
  /** The bot's own folder on this machine, or null for a bot that isn't here. */
  workspaceOf: (slug: string) => Promise<string | null>;
  send: SendFn;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
}) {
  const router = createRouter();
  router.post(
    ROUTE,
    async ({ req, res, match }: { req: IncomingMessage; res: ServerResponse; match: RegExpExecArray | null }) => {
      requireJson(req);
      const root = await workspaceOf(match![1]!);
      if (!root) return send(res, 404, { error: "No such bot." }, noStore);
      const body = await readBody(req, 256 * 1024);
      const paths: unknown = body?.paths;
      if (
        !Array.isArray(paths) ||
        paths.length > MAX_EVIDENCE_PATHS ||
        paths.some((entry) => typeof entry !== "string")
      )
        return send(res, 400, { error: `Send up to ${MAX_EVIDENCE_PATHS} paths.` }, noStore);
      return send(
        res,
        200,
        { checkedAt: new Date().toISOString(), files: await checkFiles(root, paths as string[]) },
        noStore,
      );
    },
  );
  return { handle: router.handle };
}
