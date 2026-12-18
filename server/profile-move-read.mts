// What a profile holds, read from its own folder on disk, for moving it into an organization (profile-move.mts). Nothing
// here writes: the profile's folder is only ever read, so a move that fails or is undone leaves the profile as it was. The
// profile's gateway has its own data folder (`profiles/<id>`), its own keys' folder and its own Vault, and while it runs it
// holds them open: the move reads them once that gateway is stopped, and the preview reads them as they are.
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { appKeysDir } from "./app-keys.mts";
import { readAdopted } from "./adopted-bots.mts";
import { createBotHomeStore } from "./bot-homes.mts";
import { isSparse } from "./profile-move-copy.mts";
import { createVault, type VaultItem } from "./vault.mts";
import { parseGrant, type VaultGrant } from "./vault-access.mts";
import { profileHome } from "./profiles.mts";
import type { Room } from "./rooms.mts";

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/u;

/** Where each part of a profile is, as its own gateway keeps it. */
export function profilePlaces(home: string, osHome: string, id: string) {
  const dir = profileHome(home, id);
  const botsRoot = path.join(dir, "bots");
  const appDir = path.join(botsRoot, ".botapp");
  return {
    dir,
    botsRoot,
    appDir,
    keysDir: appKeysDir(osHome, dir),
    vaultFile: path.join(dir, "vault.enc"),
    vaultKeyFile: path.join(dir, ".vault-key"),
    tokenFile: path.join(dir, "t3-token"),
  };
}
export type ProfilePlaces = ReturnType<typeof profilePlaces>;

export type ProfileBot = {
  slug: string;
  dir: string;
  name: string;
  label: string;
  /** bot.json as the bot's folder has it. */
  meta: Record<string, unknown>;
  /** Its project in the profile's T3, from the profile's own list of where each bot lives (bot-homes.json). */
  projectId: string | null;
  mainThreadId: string | null;
};
export type SkippedBot = { slug: string; name: string; reason: "adopted" | "other-machine" | "unreadable" };

const text = (value: unknown) => (typeof value === "string" ? value : "");

/** The profile's bots: its folders with a readable bot.json. A bot made from a project of the person's own, or on another machine, stays where it is. */
export async function readProfileBots(places: ProfilePlaces): Promise<{ bots: ProfileBot[]; skipped: SkippedBot[] }> {
  const bots: ProfileBot[] = [];
  const skipped: SkippedBot[] = [];
  const adopted = await readAdopted(places.botsRoot).catch(() => []);
  const homes = await createBotHomeStore({ file: path.join(places.keysDir, "bot-homes.json") })
    .all()
    .catch(() => new Map());
  for (const entry of adopted) skipped.push({ slug: entry.slug, name: entry.slug, reason: "adopted" });
  let names: string[] = [];
  try {
    names = readdirSync(places.botsRoot, { withFileTypes: true })
      .filter(
        (entry) => entry.isDirectory() && SLUG.test(entry.name) && !adopted.some((bot) => bot.slug === entry.name),
      )
      .map((entry) => entry.name)
      .toSorted();
  } catch {
    /* no bots folder: no bots */
  }
  for (const slug of names) {
    const dir = path.join(places.botsRoot, slug);
    let meta: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(readFileSync(path.join(dir, ".bot", "bot.json"), "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
      meta = parsed as Record<string, unknown>;
    } catch {
      if (existsSync(path.join(dir, ".bot"))) skipped.push({ slug, name: slug, reason: "unreadable" });
      continue; // a folder with no .bot is not a bot
    }
    const name = text(meta.name).trim() || slug;
    const home = homes.get(slug);
    const elsewhere = text(home?.activeEnvironmentId ?? meta.activeEnvironmentId);
    if (elsewhere && elsewhere !== "local") {
      skipped.push({ slug, name, reason: "other-machine" });
      continue;
    }
    bots.push({
      slug,
      dir,
      name,
      label: text(meta.label),
      meta,
      projectId: typeof (home?.projectId ?? meta.projectId) === "string" ? (home?.projectId ?? meta.projectId) : null,
      mainThreadId:
        typeof (home?.mainThreadId ?? meta.mainThreadId) === "string"
          ? (home?.mainThreadId ?? meta.mainThreadId)
          : null,
    });
  }
  return { bots, skipped };
}

/** The profile's rooms, from its database when it has one (read only), else the file an older version kept. Throws when neither can be read. */
export function readProfileRooms(places: ProfilePlaces): Room[] {
  const dbFile = path.join(places.appDir, "kinbot.db");
  if (existsSync(dbFile)) {
    const db = new DatabaseSync(dbFile, { readOnly: true });
    try {
      db.exec("PRAGMA busy_timeout = 2000");
      const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'rooms'").get();
      if (has) {
        const rows = db.prepare("SELECT data FROM rooms").all() as Array<{ data: string }>;
        const rooms = rows
          .map((row) => JSON.parse(row.data) as Room)
          .filter((room) => room && typeof room.id === "string");
        if (rooms.length) return rooms;
      }
    } finally {
      db.close();
    }
  }
  const file = path.join(places.appDir, "rooms.json");
  if (!existsSync(file)) return [];
  const raw = JSON.parse(readFileSync(file, "utf8")) as { rooms?: unknown };
  return Array.isArray(raw.rooms) ? (raw.rooms as Room[]).filter((room) => room && typeof room.id === "string") : [];
}

export type ProfileVault = { items: VaultItem[] } | { problem: "key-missing" | "unreadable" };

/** The profile's Vault with its passwords (they are re-sealed with this install's key, never shown). None there: no items. */
export async function readProfileVault(places: ProfilePlaces): Promise<ProfileVault> {
  if (!existsSync(places.vaultFile)) return { items: [] };
  // A vault without its key stays locked: never make a key here, it would lock the file for good.
  if (!existsSync(places.vaultKeyFile)) return { problem: "key-missing" };
  try {
    const vault = createVault({ file: places.vaultFile, keyFile: places.vaultKeyFile });
    const items: VaultItem[] = [];
    for (const redacted of await vault.list()) {
      const item = await vault.get(redacted.id, { reveal: true });
      if (item) items.push(item);
    }
    return { items };
  } catch {
    return { problem: "unreadable" };
  }
}

/**
 * Which Vault items each of the profile's bots could use (vault-access.json in its keys' folder), as `vault-access.mts` reads it:
 * no file, every item; no entry, every item only for a bot there before the list was made. A file that can't be read gives none.
 */
export function readProfileGrants(places: ProfilePlaces, slugs: readonly string[]): Map<string, VaultGrant> {
  const out = new Map<string, VaultGrant>();
  const file = path.join(places.keysDir, "vault-access.json");
  if (!existsSync(file)) {
    for (const slug of slugs) out.set(slug, "all");
    return out;
  }
  let saved: { bots?: Record<string, unknown>; seededAt?: unknown };
  try {
    saved = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    for (const slug of slugs) out.set(slug, []);
    return out;
  }
  const since = typeof saved.seededAt === "string" ? Date.parse(saved.seededAt) : NaN;
  for (const slug of slugs) {
    const entry = parseGrant(saved.bots?.[slug]);
    if (entry) {
      out.set(slug, entry);
      continue;
    }
    let made = 0;
    try {
      made = statSync(path.join(places.botsRoot, slug)).birthtimeMs;
    } catch {
      /* unknown */
    }
    out.set(slug, Number.isFinite(since) && made > 0 && made < since ? "all" : []);
  }
  return out;
}

/** What the profile's shared memory says beyond its header, or "" when it is empty or missing. */
export function readProfileSharedMemory(places: ProfilePlaces): string {
  try {
    const body = readFileSync(path.join(places.appDir, "shared-memory.md"), "utf8");
    return body.replace(/^# Shared facts \(all Bots\)\s*/u, "").trim() ? body : "";
  } catch {
    return "";
  }
}

/**
 * A folder's size and file count, stopping at `limit` entries so a huge one doesn't hold the preview up. Every name a file has
 * counts (a file with two hard links is copied twice), and `sparse` says one is far bigger than the space it takes (`isSparse`).
 */
export function folderSize(
  dir: string,
  limit = 50_000,
): { bytes: number; files: number; capped: boolean; sparse: boolean } {
  let bytes = 0;
  let files = 0;
  let sparse = false;
  const pending = [dir];
  while (pending.length) {
    const here = pending.pop()!;
    let entries: string[];
    try {
      entries = readdirSync(here);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (files >= limit) return { bytes, files, capped: true, sparse };
      const full = path.join(here, name);
      let stats;
      try {
        stats = lstatSync(full);
      } catch {
        continue;
      }
      if (stats.isDirectory()) pending.push(full);
      else {
        files += 1;
        if (stats.isFile()) {
          bytes += stats.size;
          if (isSparse(stats)) sparse = true;
        }
      }
    }
  }
  return { bytes, files, capped: false, sparse };
}
