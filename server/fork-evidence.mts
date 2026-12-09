// fork: the file half of "What I did" (issue #64). The block lists the files a turn touched or said it wrote; each is checked
// against the disk when the block is read, not against what the bot said. This stats the paths inside the bot's folder (its
// Library is a folder of it) and answers present, missing or outside. It never follows a link out of the folder, never reads
// more than the first 512 KB of a file (to count its lines) and never answers with a path it was not asked about.
//   POST /api/bots/:slug/evidence/files   { paths: string[], bases?: string[] }  -> { checkedAt, files: FileEvidence[] }
// `bases` are the folders inside the bot's folder the turn worked in (a clone it `cd`ed into): a relative path is looked for
// there too, so a file a bot wrote from a subfolder is not "missing".
// The caller has already checked the user is signed in; the page decides what "another machine" means (the gateway only ever
// sees its own disk), so a file of a bot that ran elsewhere never reaches here.
import { constants, promises as fs } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { createRouter, type SendFn } from "./routes/router.mts";

export const MAX_EVIDENCE_PATHS = 200;
export const MAX_EVIDENCE_BASES = 8;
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

/** Where a path the page sends points: absolute stays, relative is under `base`. NUL, `~` and over-long paths are refused. */
function resolveUnder(base: string, given: string): string | null {
  if (!given || given.includes("\0") || given.length > 1024 || given.startsWith("~")) return null;
  return path.resolve(base, given);
}

/**
 * The file's size, modified time and lines, read from ONE descriptor: opened without following a link (a bot can swap its
 * file for a link to /dev/zero between any two calls), without blocking (a FIFO), checked to be a regular file on that same
 * descriptor, and never read past 512 KB. Null when it is not a regular file.
 */
export async function readRegular(file: string) {
  let handle;
  try {
    handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return null;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) return null;
    let lines: number | null = null;
    if (info.size === 0) lines = 0;
    else if (info.size <= LINE_COUNT_MAX_BYTES) {
      const buffer = Buffer.alloc(Math.min(info.size, LINE_COUNT_MAX_BYTES));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      lines = countLines(buffer.subarray(0, bytesRead));
    }
    return { size: info.size, lines, modifiedAt: info.mtime.toISOString() };
  } finally {
    await handle.close();
  }
}

function countLines(bytes: Buffer): number | null {
  if (bytes.length === 0) return 0;
  if (bytes.includes(0)) return null; // binary: no lines
  let lines = 0;
  for (const byte of bytes) if (byte === 10) lines++;
  return bytes.at(-1) === 10 ? lines : lines + 1;
}

/** The nearest ancestor of `file` that exists, resolved through links; null when none does. */
async function realAncestor(file: string): Promise<string | null> {
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    const real = await fs.realpath(dir).catch(() => null);
    if (real) return real;
    if (dir === path.dirname(dir)) return null;
  }
}

/** Stats `given` inside `root` (the bot's folder), relative paths from `base`. Never throws for a bad path: that is `outside`. */
export async function checkFile(root: string, realRoot: string, given: string, base = root): Promise<FileEvidence> {
  const resolved = resolveUnder(base, given);
  if (!resolved || !(inside(root, resolved) || inside(realRoot, resolved))) return { path: given, state: "outside" };
  try {
    await fs.lstat(resolved);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // What is above it is looked at too: a path under a link that leaves the folder is not this folder's to say "missing"
    // about, however deep the part that isn't there starts (else "missing" vs "outside" tells what exists elsewhere).
    if (code === "ENOENT" || code === "ENOTDIR") {
      const ancestor = await realAncestor(resolved);
      return ancestor && inside(realRoot, ancestor)
        ? { path: given, state: "missing" }
        : { path: given, state: "outside" };
    }
    return { path: given, state: "outside" };
  }
  const real = await fs.realpath(resolved).catch(() => null);
  if (!real || !inside(realRoot, real)) return { path: given, state: "outside" };
  // A link to a file inside the folder is that file; a folder, socket or device is not a file a bot "created". The read is
  // of the resolved path, with no link followed: if it was swapped for one since, it is not a regular file now.
  const file = await readRegular(real);
  if (!file) return { path: given, state: "missing" };
  return { path: given, state: "present", ...file };
}

/** Where a relative path can be: the folder itself, then each folder the turn worked in. The first that has it answers. */
async function checkAcross(root: string, realRoot: string, given: string, bases: readonly string[]) {
  const first = await checkFile(root, realRoot, given);
  if (first.state === "present" || path.isAbsolute(given)) return first;
  for (const base of bases) {
    const next = await checkFile(root, realRoot, given, base);
    if (next.state === "present") return next;
  }
  return first;
}

export async function checkFiles(
  root: string,
  paths: readonly string[],
  bases: readonly string[] = [],
): Promise<FileEvidence[]> {
  const realRoot = await fs.realpath(root).catch(() => root);
  const unique = [...new Set(paths)].slice(0, MAX_EVIDENCE_PATHS);
  // A base is a folder inside the bot's folder, given relative to it; one that leaves it is dropped.
  const folders = [...new Set(bases)].slice(0, MAX_EVIDENCE_BASES).flatMap((base) => {
    const at = resolveUnder(root, base);
    return at && at !== root && inside(root, at) ? [at] : [];
  });
  return Promise.all(unique.map((given) => checkAcross(root, realRoot, given, folders)));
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
      const bases: unknown = body?.bases ?? [];
      if (
        !Array.isArray(paths) ||
        paths.length > MAX_EVIDENCE_PATHS ||
        paths.some((entry) => typeof entry !== "string") ||
        !Array.isArray(bases) ||
        bases.length > MAX_EVIDENCE_BASES ||
        bases.some((entry) => typeof entry !== "string")
      )
        return send(res, 400, { error: `Send up to ${MAX_EVIDENCE_PATHS} paths.` }, noStore);
      return send(
        res,
        200,
        { checkedAt: new Date().toISOString(), files: await checkFiles(root, paths as string[], bases as string[]) },
        noStore,
      );
    },
  );
  return { handle: router.handle };
}
