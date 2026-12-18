// The organizations of an install (#306, stage 1): `organizations.db` in the keys' folder, which isolated bots can't read
// (app-keys.mts), never in a bot's own `bot.json` or in `.botapp`, which a bot can write. It holds the organizations, the
// one each bot and each room belongs to, and which one the owner is looking at. Routines and threads have no row: they
// belong to their bot's (organizations.mts). A Kinbot from before this file never opens it, so going back to one loses
// nothing: the file only adds.
import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, existsSync, lstatSync, openSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { LOCALES, translate } from "../shared/i18n/index.mts";

export const ORGANIZATIONS_DB = "organizations.db";
/** Raise it with a step in `migrate`. A version of Kinbot that knows fewer steps refuses the file. */
export const ORGANIZATIONS_SCHEMA = 1;
export const MAX_ORGANIZATION_NAME = 60;
/** The colours an organization's initial can have (the web draws them; `slate` is the quiet one). */
export const ORGANIZATION_COLORS = ["teal", "amber", "violet", "pink", "sky", "red", "green", "slate"] as const;
export type OrganizationColor = (typeof ORGANIZATION_COLORS)[number];
/** The logo kinds the gateway keeps, by the file extension it saves them under. */
export const ORGANIZATION_LOGO_KINDS = ["png", "jpg", "svg"] as const;
export type OrganizationLogoKind = (typeof ORGANIZATION_LOGO_KINDS)[number];

export class OrganizationsTooNew extends Error {
  constructor() {
    super("The organizations were saved by a newer version of Kinbot, and this one can't read them. Update Kinbot.");
  }
}

export class OrganizationError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "OrganizationError";
    this.status = status;
  }
}

const V1 = `
  create table organization (
    id text primary key,
    -- null on the first one until the owner renames it: its name is then said in the owner's language
    name text,
    personal integer not null default 0,
    created_at text not null
  );
  create unique index organization_name on organization (name collate nocase) where name is not null;
  create table bot_organization (slug text primary key, organization_id text not null references organization (id));
  create index bot_organization_org on bot_organization (organization_id);
  create table room_organization (room_id text primary key, organization_id text not null references organization (id));
  create index room_organization_org on room_organization (organization_id);
  create table organization_meta (key text primary key, value text not null);
`;
/**
 * (#306 stage 1.4) The organization each Vault item is in. Made at every open where it isn't there yet, inside schema 1:
 * a Kinbot that knows only the first tables opens the file and never reads this one. An item without a row is in the first
 * organization, so every item from before it (and every item of an install with one organization) stays where it was.
 */
const VAULT_ITEMS = `
  create table if not exists vault_item_organization (item_id text primary key, organization_id text not null references organization (id));
  create index if not exists vault_item_organization_org on vault_item_organization (organization_id);
`;

/** What the owner is looking at. A person gets a row of their own in stage 2. */
const CURRENT = "current:owner";
/** Set when the first start put every bot and room in the first organization. */
const PLACED = "placed:first";
/** (#306) An organization's look, kept as meta rows so a Kinbot that knows only schema 1 still opens the file. */
const COLOR = (id: string) => `color:${id}`;
/** `<kind>:<version>`: the kind names the file, the version makes the URL change when the logo does. */
const LOGO = (id: string) => `logo:${id}`;

export type OrganizationRow = { id: string; name: string | null; personal: boolean; createdAt: string };
/** What `placeUnowned` and the first start are given: today's bots and rooms. */
export type Unplaced = {
  /** `createdAt` and `createdBy` (a helper's maker) place a bot made after the first organization (`placeUnowned`). */
  bots: ReadonlyArray<{ slug: string; createdAt?: string | null; createdBy?: string | null }>;
  rooms: ReadonlyArray<{ id: string; parentId?: string | null }>;
};

function createEmpty(file: string) {
  const stats = lstatSync(file, { throwIfNoEntry: false });
  if (stats && !stats.isFile()) throw new Error(`${file} is not a regular file`);
  // SQLite gives its -wal and -shm files the mode of this one.
  if (!stats) closeSync(openSync(file, "a", 0o600));
  if (process.platform !== "win32") chmodSync(file, 0o600);
}

/** A name as typed: one line, trimmed, 1 to 60 characters. */
export function organizationName(value: unknown): string {
  const name = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  if (!name) throw new OrganizationError("Give the organization a name.");
  if ([...name].length > MAX_ORGANIZATION_NAME)
    throw new OrganizationError("An organization's name has at most 60 characters.");
  return name;
}

export type OrganizationsStore = ReturnType<typeof openOrganizationsStore>;

/** (#306) What `organizations.db` says, read only: its organizations, oldest first, and each placed bot's. */
export type OrganizationsPeek = { ids: readonly string[]; bots: ReadonlyMap<string, string> };

/**
 * Reads the organizations without opening the store (organizations-guard.mts): for while the store isn't open yet, so two
 * organizations are kept apart even before the bots are placed. Null: there is no file yet. Throws when it can't be read.
 */
export function peekOrganizations(keysDir: string): OrganizationsPeek | null {
  const file = path.join(keysDir, ORGANIZATIONS_DB);
  if (!existsSync(file)) return null;
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 1000");
    const has = (table: string) =>
      Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
    if (!has("organization")) return { ids: [], bots: new Map() };
    const ids = (db.prepare("SELECT id FROM organization ORDER BY created_at, rowid").all() as { id: string }[]).map(
      (row) => row.id,
    );
    const bots = has("bot_organization")
      ? (db.prepare("SELECT slug, organization_id FROM bot_organization").all() as {
          slug: string;
          organization_id: string;
        }[])
      : [];
    return { ids, bots: new Map(bots.map((row) => [row.slug, row.organization_id])) };
  } finally {
    db.close();
  }
}

const ORGANIZATION_ID = /^org_[a-z0-9_-]{1,40}$/u;
/** A new organization's id. */
export const newOrganizationId = () => `org_${randomBytes(6).toString("hex")}`;

/** Opens (and makes) the organizations of an install. Throws when they can't be read: the caller then runs without. */
export function openOrganizationsStore(
  keysDir: string,
  {
    now = () => new Date().toISOString(),
    newId = newOrganizationId,
    beforeWrite,
  }: { now?: () => string; newId?: () => string; beforeWrite?: () => void } = {},
) {
  const file = path.join(keysDir, ORGANIZATIONS_DB);
  beforeWrite?.();
  createEmpty(file);
  const db = new DatabaseSync(file);
  let closed = false;
  const version = () => Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
  try {
    db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    if (version() > ORGANIZATIONS_SCHEMA) throw new OrganizationsTooNew();
    if (version() < ORGANIZATIONS_SCHEMA)
      transaction(() => {
        // Read again inside: the CLI and the gateway can both be the first.
        if (version() < 1) db.exec(V1);
        db.exec(`PRAGMA user_version = ${ORGANIZATIONS_SCHEMA}`);
      });
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'vault_item_organization'").get())
      transaction(() => db.exec(VAULT_ITEMS));
  } catch (error) {
    db.close();
    throw error;
  }

  function transaction<T>(fn: () => T): T {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  /** A change: the keys' folder is checked first, as for every file in it. */
  const change = <T,>(fn: () => T): T => {
    beforeWrite?.();
    return transaction(fn);
  };
  const run = (sql: string, ...values: (string | number | null)[]) => db.prepare(sql).run(...values);
  const get = <T,>(sql: string, ...values: (string | number | null)[]) =>
    db.prepare(sql).get(...values) as T | undefined;
  const all = <T,>(sql: string, ...values: (string | number | null)[]) => db.prepare(sql).all(...values) as T[];
  const meta = (key: string) =>
    get<{ value: string }>("SELECT value FROM organization_meta WHERE key = ?", key)?.value ?? null;
  const putMeta = (key: string, value: string) =>
    run(
      "INSERT INTO organization_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      key,
      value,
    );

  type Row = { id: string; name: string | null; personal: number; created_at: string };
  const fromRow = (row: Row): OrganizationRow => ({
    id: row.id,
    name: row.name,
    personal: row.personal === 1,
    createdAt: row.created_at,
  });
  /** Oldest first: the first one is where everything from before organizations is. */
  const list = (): OrganizationRow[] =>
    all<Row>("SELECT id, name, personal, created_at FROM organization ORDER BY created_at, rowid").map(fromRow);
  const find = (id: string) => {
    const row = get<Row>("SELECT id, name, personal, created_at FROM organization WHERE id = ?", id);
    return row ? fromRow(row) : null;
  };
  const first = () => list()[0] ?? null;
  const count = () => Number(get<{ n: number }>("SELECT COUNT(*) AS n FROM organization")?.n ?? 0);

  /** The first organization is shown as "Personal" or "Pessoal" until renamed: another can't take either name meanwhile. */
  const unnamedLabels = new Set(
    LOCALES.map((locale) => translate(locale, "organizations.personal").toLocaleLowerCase()),
  );
  function nameTaken(name: string, except?: string) {
    if (get("SELECT 1 FROM organization WHERE name = ? COLLATE NOCASE AND id IS NOT ?", name, except ?? null))
      return true;
    return (
      unnamedLabels.has(name.toLocaleLowerCase()) &&
      !!get("SELECT 1 FROM organization WHERE name IS NULL AND id IS NOT ?", except ?? null)
    );
  }

  /** The first organization, made when there is none: the install's own, named in the owner's language. */
  function ensureFirst(): OrganizationRow {
    const existing = first();
    if (existing) return existing;
    const id = newId();
    run("INSERT INTO organization (id, name, personal, created_at) VALUES (?, NULL, 1, ?)", id, now());
    putMeta(CURRENT, id);
    return find(id)!;
  }

  /** The organization a row says a bot or room is in, or null when there is no row. */
  const botRow = (slug: string) =>
    get<{ organization_id: string }>("SELECT organization_id FROM bot_organization WHERE slug = ?", slug)
      ?.organization_id ?? null;
  const roomRow = (id: string) =>
    get<{ organization_id: string }>("SELECT organization_id FROM room_organization WHERE room_id = ?", id)
      ?.organization_id ?? null;
  const insertBot = (slug: string, orgId: string) =>
    run(
      "INSERT INTO bot_organization (slug, organization_id) VALUES (?, ?) ON CONFLICT (slug) DO NOTHING",
      slug,
      orgId,
    );
  /** With one organization, everything is in it. */
  const onlyOne = () => (count() === 1 ? (first()?.id ?? null) : null);

  function currentId(): string | null {
    const id = meta(CURRENT);
    if (id && find(id)) return id;
    return first()?.id ?? null;
  }

  /**
   * Everything without an organization goes in one, while there is only one: then nothing is ambiguous, every bot and room is
   * the owner's. With two or more, a bot or room without a row stays without (only the server's owner reaches it) until it
   * is placed by hand. A discussion room goes where its channel is.
   */
  function placeInto(orgId: string, { bots, rooms }: Unplaced) {
    for (const bot of bots) insertBot(bot.slug, orgId);
    const insertRoom = db.prepare(
      "INSERT INTO room_organization (room_id, organization_id) VALUES (?, ?) ON CONFLICT (room_id) DO NOTHING",
    );
    // Channels before their discussions, so a discussion finds its channel's row.
    const ordered = rooms.toSorted((a, b) => Number(!!a.parentId) - Number(!!b.parentId));
    for (const room of ordered) insertRoom.run(room.id, (room.parentId && roomRow(room.parentId)) || orgId);
  }

  /**
   * With two organizations or more, a bot without a row is placed only when it was made after the first organization: then
   * the owner was looking at one when it was made, and only its placing failed (or it came from somewhere that doesn't
   * place, such as the CLI). It goes where a new bot goes: its maker's organization, else the current one; a helper whose
   * maker has none stays without. A bot older than that was missed by the first start (unreadable, or on a machine that was
   * away): nobody chose for it, so it stays the server owner's alone.
   */
  function placeLate(bots: Unplaced["bots"]) {
    const since = Date.parse(meta(PLACED) ?? "");
    const current = currentId();
    if (!Number.isFinite(since) || !current) return;
    for (const bot of bots) {
      if (botRow(bot.slug) || !(Date.parse(bot.createdAt ?? "") > since)) continue;
      const home = bot.createdBy ? botRow(bot.createdBy) : current;
      if (home) insertBot(bot.slug, home);
    }
  }

  return {
    file,
    list,
    find,
    count,
    /** Whether an organization has this name already (or, for the first one, the name it is shown with until renamed). */
    nameTaken: (name: string) => nameTaken(name),
    /** The organization the owner is looking at: the one they chose, else the first. */
    current: (): OrganizationRow | null => {
      const id = currentId();
      return id ? find(id) : null;
    },
    /**
     * The first start's step, and every time the bots are seen after it: makes the first organization when there is none
     * and, while it is the only one, puts every bot and room without one in it; with more, places the bots made since
     * (`placeLate`). Run again, it changes nothing that is already placed.
     */
    placeUnowned(unplaced: Unplaced): { organization: OrganizationRow; placed: boolean } {
      return change(() => {
        const organization = ensureFirst();
        const single = count() === 1;
        if (single) placeInto(organization.id, unplaced);
        else placeLate(unplaced.bots);
        if (!meta(PLACED)) putMeta(PLACED, now());
        return { organization, placed: single };
      });
    },
    /** `id`: one the caller chose beforehand (`newOrganizationId`), so it can tell later whether it was made (a profile's move). */
    create(name: unknown, { id: chosen }: { id?: string } = {}): OrganizationRow {
      const clean = organizationName(name);
      return change(() => {
        if (!first()) throw new OrganizationError("The first organization isn't made yet.", 409);
        if (nameTaken(clean)) throw new OrganizationError("There is already an organization with this name.", 409);
        if (chosen !== undefined && (!ORGANIZATION_ID.test(chosen) || find(chosen)))
          throw new OrganizationError("That organization id can't be used.", 409);
        const id = chosen ?? newId();
        run("INSERT INTO organization (id, name, personal, created_at) VALUES (?, ?, 0, ?)", id, clean, now());
        return find(id)!;
      });
    },
    rename(id: string, name: unknown): OrganizationRow {
      const clean = organizationName(name);
      return change(() => {
        if (!find(id)) throw new OrganizationError("Organization not found.", 404);
        if (nameTaken(clean, id)) throw new OrganizationError("There is already an organization with this name.", 409);
        run("UPDATE organization SET name = ? WHERE id = ?", clean, id);
        return find(id)!;
      });
    },
    switchTo(id: string): OrganizationRow {
      return change(() => {
        const organization = find(id);
        if (!organization) throw new OrganizationError("Organization not found.", 404);
        putMeta(CURRENT, id);
        return organization;
      });
    },
    /** The organization of a bot: its row, or with one organization only, that one. Null: only the server's owner. */
    botOrganization: (slug: string): string | null => botRow(slug) ?? onlyOne(),
    /** The organization a bot's row says, without the one-organization answer: where a helper it makes goes. */
    placedBotOrganization: (slug: string): string | null => botRow(slug),
    roomOrganization: (roomId: string): string | null => roomRow(roomId) ?? onlyOne(),
    /**
     * A new bot is placed once, where it was made; a bot that has a row keeps it (moving a bot is not allowed yet). `fresh`:
     * the bot's folder didn't exist before it was made, so a row with its slug is a removed bot's and is replaced.
     */
    placeBot(slug: string, orgId: string, { fresh = false }: { fresh?: boolean } = {}) {
      change(() => {
        if (!find(orgId)) throw new OrganizationError("Organization not found.", 404);
        if (fresh) run("DELETE FROM bot_organization WHERE slug = ?", slug);
        insertBot(slug, orgId);
      });
    },
    /** A removed bot leaves its organization: a bot made later with its name starts where it is made. */
    forgetBot(slug: string) {
      change(() => run("DELETE FROM bot_organization WHERE slug = ?", slug));
    },
    placeRoom(roomId: string, orgId: string) {
      change(() => {
        if (!find(orgId)) throw new OrganizationError("Organization not found.", 404);
        run(
          "INSERT INTO room_organization (room_id, organization_id) VALUES (?, ?) ON CONFLICT (room_id) DO NOTHING",
          roomId,
          orgId,
        );
      });
    },
    /** Whether a row says where the room is (`roomOrganization` also answers for one without, while there is one org). */
    roomPlaced: (roomId: string) => roomRow(roomId) !== null,
    counts(): Map<string, { bots: number; rooms: number }> {
      const counts = new Map(list().map((org) => [org.id, { bots: 0, rooms: 0 }]));
      for (const row of all<{ organization_id: string; n: number }>(
        "SELECT organization_id, COUNT(*) AS n FROM bot_organization GROUP BY organization_id",
      ))
        counts.get(row.organization_id)!.bots = Number(row.n);
      for (const row of all<{ organization_id: string; n: number }>(
        "SELECT organization_id, COUNT(*) AS n FROM room_organization GROUP BY organization_id",
      ))
        counts.get(row.organization_id)!.rooms = Number(row.n);
      return counts;
    },
    /** Where each bot and room is, by its row (a bot or room without one is in none: with one organization, in it). */
    placements(): { bots: Record<string, string>; rooms: Record<string, string> } {
      type Placed = { key: string; org: string };
      return {
        bots: Object.fromEntries(
          all<Placed>("SELECT slug AS key, organization_id AS org FROM bot_organization").map((row) => [
            row.key,
            row.org,
          ]),
        ),
        rooms: Object.fromEntries(
          all<Placed>("SELECT room_id AS key, organization_id AS org FROM room_organization").map((row) => [
            row.key,
            row.org,
          ]),
        ),
      };
    },
    /** An organization's colour and logo. The colour of one never chosen is the first (`teal`). */
    look(id: string): { color: OrganizationColor; logo: { kind: OrganizationLogoKind; version: string } | null } {
      const color = meta(COLOR(id));
      const logo = meta(LOGO(id))?.split(":") ?? [];
      return {
        color: (ORGANIZATION_COLORS as readonly string[]).includes(color ?? "") ? (color as OrganizationColor) : "teal",
        logo:
          logo.length === 2 && (ORGANIZATION_LOGO_KINDS as readonly string[]).includes(logo[0])
            ? { kind: logo[0] as OrganizationLogoKind, version: logo[1] }
            : null,
      };
    },
    setColor(id: string, color: unknown) {
      if (!(ORGANIZATION_COLORS as readonly unknown[]).includes(color))
        throw new OrganizationError("That colour isn't one of the organization colours.");
      change(() => {
        if (!find(id)) throw new OrganizationError("Organization not found.", 404);
        putMeta(COLOR(id), color as string);
      });
    },
    /** Records the logo the gateway saved (or, with null, that there is none). */
    setLogo(id: string, logo: { kind: OrganizationLogoKind; version: string } | null) {
      change(() => {
        if (!find(id)) throw new OrganizationError("Organization not found.", 404);
        if (logo) putMeta(LOGO(id), `${logo.kind}:${logo.version}`);
        else run("DELETE FROM organization_meta WHERE key = ?", LOGO(id));
      });
    },
    /**
     * Takes an organization off the list. The caller says what is still in it (`left`): only an empty one goes, and the
     * first never does. Rows of bots and rooms that no longer exist go with it; the owner looking at it moves to the first.
     */
    remove(id: string, left: { bots: number; rooms: number; vaultItems?: number | undefined }) {
      return change(() => {
        const organization = find(id);
        if (!organization) throw new OrganizationError("Organization not found.", 404);
        if (organization.personal || first()?.id === id)
          throw new OrganizationError("Your first organization can't be deleted.", 409);
        if (left.bots > 0 || left.rooms > 0)
          throw new OrganizationError("Delete this organization's bots and rooms first.", 409);
        // Its items would fall back to the first organization, where that one's bots could use them.
        const items =
          left.vaultItems ??
          Number(
            get<{ n: number }>("SELECT COUNT(*) AS n FROM vault_item_organization WHERE organization_id = ?", id)?.n ??
              0,
          );
        if (items > 0) throw new OrganizationError("Delete this organization's Vault items first.", 409);
        run("DELETE FROM vault_item_organization WHERE organization_id = ?", id);
        run("DELETE FROM bot_organization WHERE organization_id = ?", id);
        run("DELETE FROM room_organization WHERE organization_id = ?", id);
        run("DELETE FROM organization_meta WHERE key IN (?, ?)", COLOR(id), LOGO(id));
        run("DELETE FROM organization WHERE id = ?", id);
        if (meta(CURRENT) === id) putMeta(CURRENT, first()!.id);
        return organization;
      });
    },
    /** (#306) The organization a Vault item is in: its row, else the first (everything from before organizations is there). */
    vaultItemOrganization: (itemId: string): string | null =>
      get<{ organization_id: string }>("SELECT organization_id FROM vault_item_organization WHERE item_id = ?", itemId)
        ?.organization_id ??
      first()?.id ??
      null,
    /**
     * Puts a Vault item in an organization (a new one where it was saved, or the owner moving it). The first organization
     * keeps no rows: an item without one is there, so a Kinbot that doesn't read rows sees it where it was.
     */
    placeVaultItem(itemId: string, orgId: string) {
      change(() => {
        if (!find(orgId)) throw new OrganizationError("Organization not found.", 404);
        if (first()?.id === orgId) run("DELETE FROM vault_item_organization WHERE item_id = ?", itemId);
        else
          run(
            "INSERT INTO vault_item_organization (item_id, organization_id) VALUES (?, ?) ON CONFLICT (item_id) DO UPDATE SET organization_id = excluded.organization_id",
            itemId,
            orgId,
          );
      });
    },
    /** A deleted item's row goes, so nothing is left to count against its organization. */
    forgetVaultItem(itemId: string) {
      change(() => run("DELETE FROM vault_item_organization WHERE item_id = ?", itemId));
    },
    close: () => {
      if (closed) return;
      closed = true;
      db.close();
    },
  };
}
