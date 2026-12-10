// What's new after an update (issue #200). The gateway serves the per-version files in `shared/whats-new/` on demand, so they
// stay out of the web bundle, and falls back to the GitHub release's body for a version that has no file. It also keeps the
// "seen" version in settings.json (`whatsNewSeen`), so the badge and the dialog agree on every device. The format and the
// reader of a file are shared/whats-new.mts.
//   GET /api/whats-new?since=<version>  -> WhatsNewAnswer: the versions after `since` up to the one running, newest first,
//                                         at most WHATS_NEW_KEEP; without `since`, only the running one.
import { promises as fs } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import {
  compareVersions,
  isVersion,
  readWhatsNewText,
  WHATS_NEW_KEEP,
  type WhatsNewAnswer,
  type WhatsNewEntry,
  type WhatsNewFile,
} from "../shared/whats-new.mts";
import { packageRoot } from "./release.mts";

/** Where the files live; KINBOT_WHATS_NEW_DIR points the fixture at its own. */
export const whatsNewDir = (env: NodeJS.ProcessEnv = process.env) =>
  env.KINBOT_WHATS_NEW_DIR || path.join(packageRoot, "shared", "whats-new");

/** The fields of a GitHub release this file reads (release.mts's list, as the checker keeps it). */
export interface ListedRelease {
  version: string;
  url: string;
  notes: string;
  publishedAt: string | null;
  prerelease: boolean;
}

// A folder with thousands of files is not ours: look at no more than this many names.
const MAX_FILES = 400;

/** The versions that have a file, from the names alone. */
async function fileVersions(dir: string): Promise<Set<string>> {
  let names: string[];
  try {
    names = (await fs.readdir(dir)).slice(0, MAX_FILES);
  } catch {
    return new Set();
  }
  return new Set(
    names.flatMap((name) => (name.endsWith(".json") && isVersion(name.slice(0, -5)) ? [name.slice(0, -5)] : [])),
  );
}

/** One version's file, parsed; null when it is missing, too big, not JSON or holds nothing. */
async function readFile(dir: string, version: string): Promise<WhatsNewFile | null> {
  try {
    const file = path.join(dir, `${version}.json`);
    const info = await fs.lstat(file); // a link a bot planted is not a file of ours
    if (!info.isFile() || info.size > 64 * 1024) return null;
    return readWhatsNewText(await fs.readFile(file, "utf8"));
  } catch {
    return null;
  }
}

export function createWhatsNew({
  dir = whatsNewDir(),
  version,
  releases = () => [],
  reached = () => true,
}: {
  dir?: string;
  /** The version this gateway runs. */
  version: string;
  /** GitHub's releases as the update checker last saw them; empty when it hasn't (or can't). */
  releases?: () => ListedRelease[];
  /** False while GitHub hasn't answered the last check: a version missing from `releases` may still have notes there. */
  reached?: () => boolean;
}) {
  const preview = version.includes("-");
  return {
    /** `since` (the version already seen) bounds the list below; without a valid one only the running version is answered. */
    async answer(since: string | null): Promise<WhatsNewAnswer> {
      const listed = new Map(releases().map((release) => [release.version, release]));
      const files = await fileVersions(dir);
      const lower = since && isVersion(since) ? since : null;
      const wanted = new Set<string>([version]);
      if (lower) {
        for (const v of [...files, ...listed.keys()]) {
          if (!isVersion(v) || compareVersions(v, lower) <= 0 || compareVersions(v, version) > 0) continue;
          if (!preview && (v.includes("-") || listed.get(v)?.prerelease)) continue;
          wanted.add(v);
        }
      }
      const sorted = [...wanted].toSorted((a, b) => compareVersions(b, a));
      const kept = sorted.slice(0, WHATS_NEW_KEEP);
      const versions: WhatsNewEntry[] = [];
      for (const v of kept) {
        const release = listed.get(v);
        const file = files.has(v) ? await readFile(dir, v) : null;
        versions.push({
          version: v,
          date: file?.date ?? release?.publishedAt ?? null,
          important: file?.important ?? false,
          url: release?.url ?? null,
          file,
          notes: file ? null : release?.notes || null,
          ...(!file && !release && !reached() ? { unreached: true as const } : null),
        });
      }
      return { current: version, versions, more: sorted.length > kept.length };
    },
  };
}

// ---------- the "seen" version ----------

type Saved = { whatsNewSeen?: unknown; [key: string]: unknown };

/** The last version without What's new: an install that comes from it (or from before) has read nothing since. */
const LAST_WITHOUT = "0.2.1";

/**
 * Where an existing install with no saved "seen" version starts: every note since What's new exists is news to it. Also what an
 * unreadable settings.json counts as: showing notes again costs a click, and staying silent hides them for good.
 */
export const existingInstallSeen = (version: string) =>
  compareVersions(LAST_WITHOUT, version) < 0 ? LAST_WITHOUT : version;

/**
 * True when Kinbot has started here before: its first start writes `paletteVersion` (palette.mts), in every release of it
 * (0.2.0 on). Ask with the settings as they were read, before that start settles anything.
 */
export const startedBefore = (saved: { paletteVersion?: unknown; [key: string]: unknown } | null | undefined) =>
  saved?.paletteVersion !== undefined;

/**
 * The first start with What's new sets the baseline. A fresh install takes the running version and shows nothing; one that was
 * already here (an update, whichever way it came) starts from the last version without it. Returns the settings to write, or
 * null when there is nothing to do.
 */
export function settleWhatsNewSeen<T extends Saved>(
  saved: T | null | undefined,
  { version, existing }: { version: string; existing: boolean },
): (T & Saved) | null {
  if (isVersion(saved?.whatsNewSeen)) return null;
  return { ...(saved ?? ({} as T)), whatsNewSeen: existing ? existingInstallSeen(version) : version };
}

/**
 * What a save of `whatsNewSeen` means: a version no newer than the one running, and never one older than what is saved
 * (a device with an old page open can't bring the badge back on the others).
 */
export function whatsNewSeenPatch(
  value: unknown,
  { saved, running }: { saved: unknown; running: string },
): { value: string } | { error: string } {
  if (!isVersion(value)) return { error: "whatsNewSeen must be a version like 0.2.2" };
  if (compareVersions(value, running) > 0) return { error: "whatsNewSeen can't be newer than this Kinbot" };
  return { value: isVersion(saved) && compareVersions(saved, value) > 0 ? saved : value };
}

// ---------- routes ----------

export function createWhatsNewRoutes({
  whatsNew,
  send,
}: {
  whatsNew: ReturnType<typeof createWhatsNew>;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
}) {
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      if (url.pathname !== "/api/whats-new" || req.method !== "GET") return false;
      const since = url.searchParams.get("since");
      send(res, 200, await whatsNew.answer(since), { "cache-control": "no-store" });
      return true;
    },
  };
}
