// fork: the page's side of the file check behind "What I did" (issue #64). It asks the gateway to stat the paths a turn
// touched or claimed, once per set of paths, and keeps the answer for a short while: a block that is shown, collapsed and
// opened again must not stat the disk every time, but a check is always from "now" and says when it was made.
import { apiRequest } from "../api";
import type { FileCheck } from "./whatIDid";

export type FileChecks = { checkedAt: number; files: Map<string, FileCheck> };

/** How long an answer is reused. Opening the block again after this checks again. */
export const FRESH_MS = 20_000;
const cache = new Map<string, FileChecks>();
const pending = new Map<string, Promise<FileChecks>>();

const keyOf = (slug: string, paths: readonly string[], bases: readonly string[]) =>
  `${slug}\n${paths.join("\n")}\n\n${bases.join("\n")}`;

/** What was last learned for these paths, whatever its age (shown when the gateway can't be reached). */
export const lastChecks = (slug: string, paths: readonly string[], bases: readonly string[] = []) =>
  cache.get(keyOf(slug, paths, bases)) ?? null;

/** Whether a failed check means the gateway can't be reached (no answer, or the proxy's), not that it answered an error. */
export function unreachable(reason: unknown): boolean {
  const status = (reason as { status?: unknown } | null)?.status;
  return typeof status !== "number" || status === 502 || status === 503 || status === 504;
}

/** `bases`: the folders the turn worked in, where a relative claimed path is looked for too (`Evidence.bases`). */
export async function checkFiles(
  slug: string,
  paths: readonly string[],
  bases: readonly string[] = [],
  { force = false } = {},
): Promise<FileChecks> {
  const key = keyOf(slug, paths, bases);
  const held = cache.get(key);
  if (!force && held && Date.now() - held.checkedAt < FRESH_MS) return held;
  const going = pending.get(key);
  if (going) return going;
  const asked = apiRequest<{ checkedAt: string; files: FileCheck[] }>(
    `/api/bots/${encodeURIComponent(slug)}/evidence/files`,
    {
      method: "POST",
      body: JSON.stringify(bases.length ? { paths, bases } : { paths }),
    },
  )
    .then((body) => {
      const made = Date.parse(body.checkedAt);
      const result: FileChecks = {
        checkedAt: Number.isFinite(made) ? made : Date.now(),
        files: new Map(body.files.map((file) => [file.path, file])),
      };
      cache.set(key, result);
      return result;
    })
    .finally(() => pending.delete(key));
  pending.set(key, asked);
  return asked;
}

/** For tests: forget everything. */
export const forgetChecks = () => {
  cache.clear();
  pending.clear();
};
