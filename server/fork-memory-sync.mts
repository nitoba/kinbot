// fork: the copy of the bots' Markdown memory inside Kinbot's ai-memory (issue #112, step 1). The files stay the source of
// truth and the backup: nothing here writes, moves or deletes one. A pass reads each bot's `memory/MEMORY.md`, `memory/log.md`
// and `memory/notes/*.md`, and the shared `.botapp/shared-memory.md`, and makes the store's pages equal them:
//   memory/MEMORY.md -> memory/main.md      memory/log.md -> memory/log.md      memory/notes/<n>.md -> notes/<n>.md
//   shared-memory.md -> shared: memory/shared.md
// It is idempotent: a page whose text hasn't changed isn't written again (and ai-memory writes nothing for the same text), so
// the first import and every later pass are the same code. The existing memory watcher calls it when a file changes.
//
// What is left out of the copy, never out of the files: a line the person removed in the Memory tab (`tombstones.json`) and
// one that looks like a secret or an instruction override (the rule of `memoryTextError`), so neither can come back out of a
// search. Nor what the review ledger never judged (issue #66, `judge`): a heading or a comment a bot slipped into its file, a line it
// wrote into a note that was never one of its saved memories, a line written straight into the shared file. A file that is a link, or sits behind one, is not read: a bot can plant a link, and the gateway reads as the user.
import { createHash } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import path from "node:path";
import { MEMORY_PAGES, memoryNotePath } from "../shared/fork-memory.mts";
import { MemoryError } from "./fork-memory-client.mts";
import { SHARED_PROJECT, botProject, type MemoryStore } from "./fork-memory-store.mts";
import { MEMORY_LIMITS, listMemoryNotes, memoryTextError, readMemoryNote } from "./memory.mts";

export type SyncBot = { slug: string; dataDir: string };

/** What the review ledger lets a search read of a file (fork-memory-ledger.mts `judge`); null reads it whole. */
export type SyncJudge = {
  bot: (bot: SyncBot) => Promise<{ main: ((text: string) => string) | null; note: ((text: string) => string) | null }>;
  shared: () => Promise<(text: string) => string>;
};

const MAX_NOTES = 300;
const MAX_FILE_BYTES = MEMORY_LIMITS.fileChars * 4;
// oxlint-disable-next-line no-control-regex -- control and bidirectional characters are exactly what is removed
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f؜‎‏‪-‮⁦-⁩]/gu;

/** A regular file inside `root`, read without following a link at the end; null when it isn't one or isn't there. */
export async function readInside(root: string, file: string): Promise<string | null> {
  try {
    const [realRoot, real] = await Promise.all([fs.realpath(root), fs.realpath(file)]);
    if (real !== realRoot && !real.startsWith(realRoot + path.sep)) return null;
    const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return null;
      return await handle.readFile("utf8");
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (["ENOENT", "ELOOP", "ENOTDIR", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
    throw error;
  }
}

function tombstonesOf(text: string | null): Set<string> {
  try {
    const parsed: unknown = JSON.parse(text || "[]");
    return new Set(
      Array.isArray(parsed)
        ? parsed.filter((line): line is string => typeof line === "string").map((line) => line.trimEnd())
        : [],
    );
  } catch {
    return new Set();
  }
}

/** What goes into the store from one file: no removed line, no secret, no control character. */
export function indexable(raw: string, tombstones: Set<string> = new Set()): { text: string; skipped: number } {
  let skipped = 0;
  let inKey = false;
  const kept: string[] = [];
  for (const original of raw.replace(/\r\n?/g, "\n").replace(CONTROL, "").split("\n")) {
    const line = original.trimEnd();
    if (/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/u.test(line)) inKey = true;
    const drop = inKey || tombstones.has(line) || (line.trim() !== "" && memoryTextError(line) !== null);
    if (/-----END [A-Z0-9 ]*PRIVATE KEY-----/u.test(line)) inKey = false;
    if (drop) skipped += 1;
    else kept.push(line);
  }
  return { text: kept.join("\n").slice(0, MEMORY_LIMITS.fileChars), skipped };
}

const titleOf = (text: string, fallback: string) => /^#{1,3}\s+(.+?)\s*$/mu.exec(text)?.[1]?.slice(0, 120) ?? fallback;
const digest = (title: string, body: string) =>
  createHash("sha256").update(title).update("\0").update(body).digest("hex");

type Page = { path: string; title: string; body: string };

export type SyncResult = {
  bots: number;
  pages: number;
  written: number;
  deleted: number;
  skippedLines: number;
  errors: number;
};

/** How long what was written is trusted before every page is written again: a page changed in the store by anything but a pass is put back. */
export const RECHECK_MS = 5 * 60_000;

export function createMemorySync({
  store,
  sharedFile,
  roster,
  recheckMs = RECHECK_MS,
  now = Date.now,
  log = () => {},
  judge = null,
}: {
  store: MemoryStore;
  /** What the review ledger judged: the rest of a file stays out of the copy. */
  judge?: SyncJudge | null;
  sharedFile: string;
  /** The bots that exist now (not the list a pass began with): asked again before a bot's user, key and project are made. */
  roster: () => Promise<SyncBot[]>;
  recheckMs?: number;
  /** The clock the trust window is measured on (a test moves it instead of waiting). */
  now?: () => number;
  log?: (line: string) => void;
}) {
  const pushed = new Map<string, string>();
  const pruned = new Map<string, string>();
  let verifiedAt = Number.NEGATIVE_INFINITY;
  let running: Promise<SyncResult> | null = null;
  let queued: SyncBot[] | null = null;
  let last: SyncResult | null = null;

  async function botPages(bot: SyncBot): Promise<{ pages: Page[]; skipped: number }> {
    const memory = path.join(bot.dataDir, "memory");
    const tombstones = tombstonesOf(await readInside(bot.dataDir, path.join(memory, "tombstones.json")));
    const pages: Page[] = [];
    let skipped = 0;
    const judged = judge ? await judge.bot(bot) : { main: null, note: null };
    const add = (
      pagePath: string,
      label: string,
      raw: string | null,
      only: ((text: string) => string) | null = null,
    ) => {
      if (raw === null) return;
      const { text, skipped: dropped } = indexable(only ? only(raw) : raw, tombstones);
      skipped += dropped;
      pages.push({
        path: pagePath,
        title: titleOf(text, label),
        body: text.endsWith("\n") || !text ? text : `${text}\n`,
      });
    };
    add(MEMORY_PAGES.main, "Main memory", await readInside(bot.dataDir, path.join(memory, "MEMORY.md")), judged.main);
    add(MEMORY_PAGES.log, "Work log", await readInside(bot.dataDir, path.join(memory, "log.md")));
    for (const name of (await listMemoryNotes(bot.dataDir)).slice(0, MAX_NOTES))
      add(memoryNotePath(name), name.replace(/\.md$/u, ""), await readMemoryNote(bot.dataDir, name), judged.note);
    // A project needs a page to exist at all, and a bot with no memory file yet still gets its (empty) project.
    if (!pages.some((page) => page.path === MEMORY_PAGES.main))
      pages.unshift({ path: MEMORY_PAGES.main, title: "Main memory", body: "# Main memory\n" });
    return { pages, skipped };
  }

  async function sharedPages(): Promise<{ pages: Page[]; skipped: number }> {
    const dir = path.dirname(sharedFile);
    const tombstones = tombstonesOf(await readInside(dir, `${sharedFile}.tombstones.json`));
    const raw = (await readInside(dir, sharedFile)) ?? "# Shared memory\n";
    const { text, skipped } = indexable(judge ? (await judge.shared())(raw) : raw, tombstones);
    return {
      pages: [
        {
          path: MEMORY_PAGES.shared,
          title: titleOf(text, "Shared memory"),
          body: text.endsWith("\n") || !text ? text : `${text}\n`,
        },
      ],
      skipped,
    };
  }

  /** What is known to be in the bot's project is dropped, so the next copy writes it all. */
  function forget(slug: string) {
    for (const key of pushed.keys()) if (key.startsWith(`${botProject(slug)}\0`)) pushed.delete(key);
    pruned.delete(botProject(slug));
  }

  /** Makes the project's pages equal `pages`; returns how many it wrote and deleted. */
  async function mirror(root: string, project: string, pages: Page[]): Promise<{ written: number; deleted: number }> {
    let written = 0;
    for (const page of pages) {
      const key = `${project}\0${page.path}`;
      const hash = digest(page.title, page.body);
      if (pushed.get(key) === hash) continue;
      await store.client.writePage(
        root,
        project,
        page.path,
        page.title,
        page.body.trim() ? page.body : `# ${page.title}\n`,
      );
      pushed.set(key, hash);
      written += 1;
    }
    // Pages of files that are gone go too (looked at when the set of files changed, and at the first pass).
    const signature = pages
      .map((page) => page.path)
      .toSorted()
      .join("\n");
    let deleted = 0;
    if (pruned.get(project) !== signature) {
      const wanted = new Set(pages.map((page) => page.path));
      for (const listed of await store.client.listPages(root, project)) {
        if (wanted.has(listed.path) || !(listed.path.startsWith("notes/") || listed.path.startsWith("memory/")))
          continue;
        await store.client.deletePage(root, project, listed.path);
        pushed.delete(`${project}\0${listed.path}`);
        deleted += 1;
      }
      pruned.set(project, signature);
    }
    return { written, deleted };
  }

  async function pass(listed: SyncBot[]): Promise<SyncResult> {
    const result: SyncResult = { bots: listed.length, pages: 0, written: 0, deleted: 0, skippedLines: 0, errors: 0 };
    const root = store.rootToken();
    if (!root) return result;
    // What was written is trusted for a while, then every page is compared with the store again: writing the text a page
    // already has changes nothing there, and a page someone else changed (or added under `memory/` or `notes/`) is put right.
    if (now() - verifiedAt >= recheckMs) {
      pushed.clear();
      pruned.clear();
      verifiedAt = now();
    }
    // A bot that was deleted while the store was down, or during a pass, leaves nothing behind: its key is revoked and its
    // project purged, and it is not copied again.
    let bots = listed;
    try {
      const live = new Set((await roster()).map((bot) => bot.slug));
      bots = listed.filter((bot) => live.has(bot.slug));
      const gone = await store.reconcile(live);
      for (const slug of gone.revoked) forget(slug);
      for (const project of gone.purged) forget(project.replace(/^bot-/u, ""));
    } catch (error) {
      result.errors += 1;
      log(`memory: looking for bots that are gone failed: ${(error as Error).message}`);
    }
    const tally = (pages: Page[], skipped: number, mirrored: { written: number; deleted: number }) => {
      result.pages += pages.length;
      result.written += mirrored.written;
      result.deleted += mirrored.deleted;
      result.skippedLines += skipped;
    };
    try {
      const shared = await sharedPages();
      tally(shared.pages, shared.skipped, await mirror(root, SHARED_PROJECT, shared.pages));
    } catch (error) {
      result.errors += 1;
      log(`memory: copying the shared memory failed: ${(error as Error).message}`);
      return result; // the bots' read grants need the shared project to exist
    }
    for (const bot of bots) {
      try {
        const { pages, skipped } = await botPages(bot);
        // Asked again right before the bot's user, key and project are made: it may be gone since the pass began.
        if (!(await roster()).some((candidate) => candidate.slug === bot.slug)) continue;
        let mirrored: { written: number; deleted: number } | null = null;
        await store.provisionBot(bot.slug, async () => {
          // Its project, if there was one, was just purged: nothing known of it holds.
          forget(bot.slug);
          mirrored = await mirror(root, botProject(bot.slug), pages);
        });
        tally(pages, skipped, mirrored ?? (await mirror(root, botProject(bot.slug), pages)));
        await store.grantBot(bot.slug, [botProject(bot.slug), SHARED_PROJECT]);
      } catch (error) {
        result.errors += 1;
        log(
          `memory: copying ${bot.slug}'s memory failed: ${error instanceof MemoryError ? error.message : (error as Error).message}`,
        );
      }
    }
    return result;
  }

  /**
   * One pass over `bots`. Passes never overlap: a call that comes while one runs is answered by that pass and then by one more
   * with the latest list of bots, so a change made during a pass is never missed.
   */
  function run(bots: SyncBot[]): Promise<SyncResult> {
    if (running) {
      queued = bots;
      return running;
    }
    running = (async () => {
      let current = bots;
      let result = await pass(current);
      while (queued) {
        current = queued;
        queued = null;
        result = await pass(current);
      }
      last = result;
      if (result.errors === 0) store.note({ imported: true, skippedLines: result.skippedLines });
      else store.note({ skippedLines: result.skippedLines });
      return result;
    })().finally(() => {
      running = null;
    });
    return running;
  }

  return {
    run,
    /** The store started again: nothing is known to be in it. */
    reset() {
      pushed.clear();
      pruned.clear();
    },
    /** A bot is gone: forget what was copied of it, so one made later with the same name starts clean. */
    forget,
    last: () => last,
  };
}

export type MemorySync = ReturnType<typeof createMemorySync>;
