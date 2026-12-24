// The organization's action log, "Registro" (organizations stage 4): who did what, and when. Its own file (`org-log.db`) in the
// keys' folder, which isolated bots can't read or write, apart from the bots' audit (db.mts `audit_log`), which is about what a bot
// did and keeps targets and conversations this one must never hold.
//
// - Append-only: an entry is written once and never changed (the database refuses an UPDATE), but for its `repeats`, which only
//   grows: the same thing done again by the same person within `REPEAT_MS` is counted on the entry instead of written again, so a
//   switch flipped in a loop is one or two lines. An entry leaves only when it is older than `RETENTION_DAYS`, with its
//   organization, or when its organization has more than `MAX_PER_ORG` of its kind (the oldest go). The frequent kinds (private
//   chats and switches, approvals, routines) have their own bound: however many of them there are, they never push out who was
//   invited, removed or given a role, a Vault export or a connection.
// - Each write is one transaction.
// - Nothing is kept but what `shared/action-log.mts` lists for the entry's kind, cut short and masked. No caller can put a message,
//   a title, a command or a secret in it: there is no field for one.
// - Writing never fails the action it records: a log that can't be written says so on the console.
import { chmodSync, closeSync, lstatSync, openSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { lastSetAside, setAside } from "./set-aside.mts";
import { oneLine } from "./room-author.mts";
import {
  BUILT_IN_ROLES,
  isLogKind,
  LOG_ACCESS,
  LOG_KINDS,
  LOG_WHAT,
  type LogActorView,
  type LogCategory,
  type LogDetails,
  type LogEntryView,
  type LogKind,
  type LogPage,
  type LogRole,
  type LogSubject,
} from "../shared/action-log.mts";

export const ACTION_LOG_DB = "org-log.db";
export const RETENTION_DAYS = 365;
/** Past this many of the frequent kinds, or of the others, the oldest of them go, however new: the file stays small (about 10 MB an organization). */
export const MAX_PER_ORG = 10_000;
/** Done again within this, by the same person, to the same thing, the same way: counted on the entry there is. */
export const REPEAT_MS = 60_000;
/** The kinds anyone can make many of, which have their own bound. */
const FREQUENT = new Set<LogCategory>(["privacy", "approvals", "routines"]);
const kindsWhere = (frequent: boolean) =>
  Object.entries(LOG_KINDS)
    .filter(([, kind]) => FREQUENT.has(kind.category) === frequent)
    .map(([name]) => name);
const FREQUENT_KINDS = kindsWhere(true);
const RARE_KINDS = kindsWhere(false);
/** An id a subject may have: a slug, an account's or an item's id. Anything else is no id. */
const SUBJECT_ID = /^[\w:.-]{1,80}$/;
const BUILT_IN = new Set<string>(BUILT_IN_ROLES);
/** The kinds whose subject is a person, named by their id when the caller gives none. */
const PERSON_SUBJECT = new Set<LogKind>([
  "person.removed",
  "person.left",
  "person.rooms",
  "person.password-link",
  "role.assigned",
  "limit.set",
]);
const ROLE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const PAGE_SIZE = 50;
const DAY_MS = 24 * 3600_000;
const MAX_NAME = 80;
const MAX_LIST = 10;

/** Who did it: a person (or the server's owner), or a bot acting by itself. */
export type ActorRef = { personId: string | null; serverOwner: boolean; bot?: string | null };

/** Who a request is, as the log names them: a person (or the server's owner), or a bot. */
export const actorRef = (who: { kind: string; personId?: string; slug?: string }): ActorRef => ({
  personId: who.personId ?? null,
  serverOwner: who.kind === "server-owner",
  ...(who.kind === "bot" ? { bot: who.slug ?? null } : {}),
});

/**
 * The details a caller hands over: as `LogDetails`, but a role may be a bare word. A word is a built-in role (`member`) only
 * when no `roleId` says it is a custom one's name. `replacement`: a deleted role's, as feat/org-roles sends it (its `to`).
 */
export type LogDetailsInput = Omit<LogDetails, "role" | "from" | "to"> & {
  role?: string | LogRole;
  from?: string | LogRole | number | null;
  to?: string | LogRole | number | null;
  roleId?: string | null;
  replacement?: string | null;
};

export type LogEvent = {
  orgId: string;
  actor: ActorRef;
  kind: LogKind;
  /** What it is about. A person's id is enough: their name is read when the entry is written. */
  subject?: string | LogSubject | null;
  details?: LogDetailsInput;
};

export type LogFilters = {
  person?: string | null;
  category?: LogCategory | null;
  /** Milliseconds: entries at or after `from`, and before `to`. */
  from?: number | null;
  to?: number | null;
  cursor?: number | null;
  limit?: number;
};

export type ActionLogDeps = {
  keysDir: string;
  /** A person's name and colour now; null for an id that is nobody's. */
  person?: (id: string) => { name: string; color: string | null } | null;
  /** The server owner's account id, and name when there is no account. */
  owner?: () => { id: string | null; name: string };
  botName?: (slug: string) => string | null;
  /** A custom role's name by its id, for where a deleted role's people went (feat/org-roles). */
  roleName?: (orgId: string, id: string) => string | null;
  /** Secrets out of every name, as everywhere (secret-mask.mts). */
  mask?: (text: string) => string;
  now?: () => number;
  beforeWrite?: () => void;
  retentionDays?: number;
  maxPerOrg?: number;
  log?: (line: string) => void;
};

type Row = {
  id: number;
  at: number;
  actor_id: string | null;
  actor_name: string;
  actor_color: string | null;
  server_owner: number;
  kind: string;
  subject_id: string | null;
  subject_name: string | null;
  details: string;
  repeats: number;
};

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS org_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    org_id TEXT NOT NULL,
    at INTEGER NOT NULL,
    actor_id TEXT,
    actor_name TEXT NOT NULL,
    actor_color TEXT,
    server_owner INTEGER NOT NULL,
    kind TEXT NOT NULL,
    subject_id TEXT,
    subject_name TEXT,
    details TEXT NOT NULL,
    repeats INTEGER NOT NULL DEFAULT 1
  );
  CREATE INDEX IF NOT EXISTS org_log_org ON org_log (org_id, id);
  CREATE INDEX IF NOT EXISTS org_log_org_at ON org_log (org_id, at);
  CREATE INDEX IF NOT EXISTS org_log_actor ON org_log (org_id, actor_id, id);
  CREATE INDEX IF NOT EXISTS org_log_kind ON org_log (org_id, kind, id);
`;
/** Nothing of an entry changes, but its count, which only grows. */
const FROZEN = `
  DROP TRIGGER IF EXISTS org_log_append_only;
  CREATE TRIGGER IF NOT EXISTS org_log_frozen
  BEFORE UPDATE OF id, org_id, at, actor_id, actor_name, actor_color, server_owner, kind, subject_id, subject_name, details ON org_log
  BEGIN SELECT RAISE(ABORT, 'the action log is append-only'); END;
  CREATE TRIGGER IF NOT EXISTS org_log_repeats
  BEFORE UPDATE OF repeats ON org_log WHEN NEW.repeats <= OLD.repeats
  BEGIN SELECT RAISE(ABORT, 'the action log is append-only'); END;
`;

const BOT = "bot:";

/** The kinds whose subject is a room, by name and id. */
const ROOM_SUBJECT = new Set<LogKind>([
  "privacy.room",
  "privacy.members-approve",
  "room.created",
  "room.changed",
  "room.deleted",
]);
/**
 * (stage 4) An entry as someone who doesn't read every room is shown it: a room they don't read has no id, name or limit, and is
 * `""` where the entry names it (the app says "a room"); how many of them there were isn't told either. `reads` answers by id,
 * `names` are the rooms they read as they are called now: an entry that keeps only a name is told by it.
 */
export function withoutRooms(
  entry: LogEntryView,
  { reads, names }: { reads: (roomId: string) => boolean; names: ReadonlySet<string> },
): LogEntryView {
  const { details, subject, kind } = entry;
  const out: LogEntryView = { ...entry, details: { ...details } };
  if (details.room !== undefined && !names.has(details.room)) out.details.room = "";
  if (details.rooms) {
    const seen = details.rooms.filter((name) => names.has(name));
    out.details.rooms = seen.length < details.rooms.length ? [...seen, ""] : seen;
  }
  if (ROOM_SUBJECT.has(kind) || (kind === "limit.set" && details.scope === "room")) {
    const known = subject?.id !== undefined ? reads(subject.id) : names.has(subject?.name ?? "");
    if (!known) {
      out.subject = null;
      delete out.details.from;
      delete out.details.to;
    }
  }
  return out;
}

/** The kinds whose subject is a bot, by name and slug. */
const BOT_SUBJECT = new Set<LogKind>(["privacy.bot", "privacy.chat-opened", "vault.granted"]);
/** The kinds whose subject is a Vault item. */
const VAULT_SUBJECT = new Set<LogKind>([
  "vault.added",
  "vault.changed",
  "vault.removed",
  "vault.ask",
  "vault.use-approved",
  "vault.use-denied",
]);
/**
 * An entry as someone who doesn't reach every bot is shown it: a bot that isn't theirs to talk alone with or manage has no name or
 * slug, as who did it, as what it is about, or in the words (the app says "a bot"). Told by the names those bots have now: one with an
 * older name is "a bot" too.
 */
export function withoutBots(
  entry: LogEntryView,
  { reaches, names }: { reaches: (slug: string) => boolean; names: ReadonlySet<string> },
): LogEntryView {
  const out: LogEntryView = { ...entry, details: { ...entry.details } };
  if (entry.actor.bot && !names.has(entry.actor.name)) out.actor = { ...entry.actor, name: "" };
  if (entry.details.bot !== undefined && !names.has(entry.details.bot)) out.details.bot = "";
  if (BOT_SUBJECT.has(entry.kind)) {
    const known = entry.subject?.id !== undefined ? reaches(entry.subject.id) : names.has(entry.subject?.name ?? "");
    if (!known) out.subject = null;
  }
  return out;
}
/** An entry as someone without the Vault is shown it: what changed there has no name or id (the app says "a login"). */
export const withoutVault = (entry: LogEntryView): LogEntryView =>
  VAULT_SUBJECT.has(entry.kind) ? { ...entry, subject: null } : entry;

/** A row as the app reads it. */
const view = (row: Row): LogEntryView => {
  let details: LogDetails = {};
  try {
    details = JSON.parse(row.details) as LogDetails;
  } catch {
    /* an unreadable row shows its fact alone */
  }
  const bot = row.actor_id?.startsWith(BOT) === true;
  const actor: LogActorView = {
    id: bot ? null : row.actor_id,
    name: row.actor_name,
    color: row.actor_color,
    serverOwner: row.server_owner === 1,
    bot,
  };
  return {
    id: row.id,
    at: new Date(row.at).toISOString(),
    actor,
    kind: row.kind as LogKind,
    subject:
      row.subject_id || row.subject_name
        ? {
            ...(row.subject_id ? { id: row.subject_id } : {}),
            ...(row.subject_name ? { name: row.subject_name } : {}),
          }
        : null,
    details,
    ...(row.repeats > 1 ? { count: row.repeats } : {}),
  };
};

export type ActionLog = ReturnType<typeof createActionLog>;

/** SQLite says the file is not a database, or a broken one (`SQLITE_CORRUPT`, `SQLITE_NOTADB`), in Node's words or Bun's. */
function isDamage(error: unknown): boolean {
  const { errcode, errno } = error as { errcode?: unknown; errno?: unknown };
  return [errcode, errno].some((code) => typeof code === "number" && [11, 26].includes(code & 0xff));
}

export function createActionLog({
  keysDir,
  person = () => null,
  owner = () => ({ id: null, name: "" }),
  botName = () => null,
  roleName = () => null,
  mask = (text) => text,
  now = Date.now,
  beforeWrite,
  retentionDays = RETENTION_DAYS,
  maxPerOrg = MAX_PER_ORG,
  log = (line) => console.warn(line),
}: ActionLogDeps) {
  let db: DatabaseSync | null = null;
  /** Opened at the first use: an install that never has people still has the file only once something is written or read. */
  function open(): DatabaseSync {
    if (db) return db;
    beforeWrite?.();
    const file = path.join(keysDir, ACTION_LOG_DB);
    const stats = lstatSync(file, { throwIfNoEntry: false });
    if (stats && !stats.isFile()) throw new Error(`${file} is not a regular file`);
    // SQLite gives its -wal and -shm files the mode of this one.
    if (!stats) closeSync(openSync(file, "a", 0o600));
    if (process.platform !== "win32") chmodSync(file, 0o600);
    const opened = new DatabaseSync(file);
    try {
      opened.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;");
      opened.exec(SCHEMA);
      // A file from before repeats were counted.
      const columns = opened.prepare("PRAGMA table_info(org_log)").all() as { name: string }[];
      if (!columns.some((column) => column.name === "repeats"))
        opened.exec("ALTER TABLE org_log ADD COLUMN repeats INTEGER NOT NULL DEFAULT 1");
      opened.exec(FROZEN);
    } catch (error) {
      opened.close();
      throw error;
    }
    return (db = opened);
  }

  /** `run` on the log. A damaged file is set aside, whatever found it, and `run` goes on with a new one. */
  function use<T>(run: (database: DatabaseSync) => T): T {
    try {
      return run(open());
    } catch (error) {
      if (!isDamage(error)) throw error;
      const file = path.join(keysDir, ACTION_LOG_DB);
      beforeWrite?.();
      try {
        db?.close();
      } catch {}
      db = null;
      const kept = setAside(file, { now: now(), extra: ["-wal", "-shm"] });
      log(`action-log: the file was damaged (${(error as Error).message}); kept as ${kept}, and a new one started`);
      return run(open());
    }
  }

  const oldest = () => now() - retentionDays * DAY_MS;

  /**
   * One line, masked, at most `MAX_NAME` characters; "" for anything that is not text. Masked as it was given (a secret with a
   * space or a line in it is found), then again on one line, with no control or direction characters that would make it read as
   * another line, and only then cut.
   */
  const text = (value: unknown): string =>
    typeof value === "string" ? [...mask(oneLine(mask(value)))].slice(0, MAX_NAME).join("").trim() : "";

  /**
   * A role as the entry keeps it. A word is a built-in role only when the caller says no custom role is meant (no `roleId`):
   * anything else is a custom role's name, shown as it is.
   */
  function role(value: unknown, custom: boolean): LogRole | undefined {
    if (value && typeof value === "object") {
      const given = value as { builtIn?: unknown; name?: unknown };
      if (typeof given.builtIn === "string" && BUILT_IN.has(given.builtIn))
        return { builtIn: given.builtIn as (typeof BUILT_IN_ROLES)[number] };
      const name = text(given.name);
      return name ? { name } : undefined;
    }
    if (typeof value !== "string") return undefined;
    if (!custom && BUILT_IN.has(value)) return { builtIn: value as (typeof BUILT_IN_ROLES)[number] };
    const name = text(value);
    return name ? { name } : undefined;
  }

  /** Where a deleted role's people went: a built-in role, or a custom one by its id (feat/org-roles) or name. */
  function replacement(orgId: string, value: unknown): LogRole | undefined {
    if (typeof value !== "string") return role(value, false);
    if (BUILT_IN.has(value)) return { builtIn: value as (typeof BUILT_IN_ROLES)[number] };
    if (ROLE_ID.test(value)) {
      const name = text(roleName(orgId, value));
      return name ? { name } : undefined;
    }
    return role(value, true);
  }

  /** The details this kind keeps, each of its own shape: anything else is dropped. */
  function clean(orgId: string, kind: LogKind, details: Record<string, unknown>): LogDetails {
    const out: Record<string, unknown> = {};
    const custom = typeof details.roleId === "string" && details.roleId !== "";
    for (const key of LOG_KINDS[kind].details) {
      const value = kind === "role.deleted" && key === "to" ? (details.to ?? details.replacement) : details[key];
      if (value === undefined) continue;
      if (kind === "role.deleted" && key === "to") {
        const found = replacement(orgId, value);
        if (found) out[key] = found;
      } else if (key === "role" || ((key === "from" || key === "to") && typeof value === "string")) {
        const found = role(value, custom);
        if (found) out[key] = found;
      } else if (key === "item") {
        if (value === "contact") out[key] = value;
      } else if (key === "rooms") {
        if (Array.isArray(value)) out[key] = value.map(text).filter(Boolean).slice(0, MAX_LIST);
      } else if (key === "what") out[key] = (LOG_WHAT as readonly unknown[]).includes(value) ? value : "other";
      else if (key === "on" || key === "always" || key === "all" || key === "approved") out[key] = value === true;
      else if (key === "uses" || key === "count") {
        if (Number.isSafeInteger(value)) out[key] = value;
      } else if (key === "scope") {
        if (value === "org" || value === "room" || value === "person") out[key] = value;
      } else if (key === "field") {
        if (value === "name" || value === "color" || value === "logo") out[key] = value;
      } else if (key === "access") {
        if ((LOG_ACCESS as readonly unknown[]).includes(value)) out[key] = value;
      } else if (key === "connection") {
        if (value === "ai" || value === "mcp" || value === "executor" || value === "app") out[key] = value;
      } else if (key === "from" || key === "to") {
        if (value === null || Number.isFinite(value)) out[key] = value;
        else if (typeof value === "object") {
          const found = role(value, custom);
          if (found) out[key] = found;
        }
      } else if (text(value)) out[key] = text(value);
    }
    return out as LogDetails;
  }

  function who(actor: ActorRef) {
    if (actor.bot) return { id: `${BOT}${actor.bot}`, name: text(botName(actor.bot) ?? actor.bot), color: null };
    const host = actor.serverOwner ? owner() : null;
    const id = actor.personId ?? host?.id ?? (actor.serverOwner ? "server-owner" : null);
    const found = id ? person(id) : null;
    return { id, name: text(found?.name ?? host?.name ?? ""), color: found?.color ?? null };
  }

  function about(kind: LogKind, subject: LogEvent["subject"]) {
    if (!subject) return { id: null, name: null };
    const given = typeof subject === "string" ? { id: subject } : subject;
    const id = typeof given.id === "string" && SUBJECT_ID.test(given.id) ? given.id : null;
    // An id is read as a person's only where the subject is one: a Vault item's or a bot's id is nobody's name.
    const name = text(given.name) || (id && PERSON_SUBJECT.has(kind) ? text(person(id)?.name) : "");
    return { id, name: name || null };
  }

  /** Writes the entry, or counts it on the same one written less than `REPEAT_MS` ago. True when a row was added. */
  function write(database: DatabaseSync, event: LogEvent): boolean {
    const actor = who(event.actor);
    const subject = about(event.kind, event.subject);
    const at = now();
    const serverOwner = event.actor.serverOwner && !event.actor.bot ? 1 : 0;
    const details = JSON.stringify(clean(event.orgId, event.kind, (event.details ?? {}) as Record<string, unknown>));
    const same = database
      .prepare(
        `SELECT id FROM org_log WHERE org_id = ? AND kind = ? AND at > ? AND at <= ? AND actor_id IS ? AND server_owner = ?
         AND subject_id IS ? AND subject_name IS ? AND details = ? ORDER BY id DESC LIMIT 1`,
      )
      .get(event.orgId, event.kind, at - REPEAT_MS, at, actor.id, serverOwner, subject.id, subject.name, details) as
      { id: number } | undefined;
    if (same) {
      database.prepare("UPDATE org_log SET repeats = repeats + 1 WHERE id = ?").run(same.id);
      return false;
    }
    database
      .prepare(
        "INSERT INTO org_log (org_id, at, actor_id, actor_name, actor_color, server_owner, kind, subject_id, subject_name, details) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        event.orgId,
        at,
        actor.id,
        actor.name,
        actor.color,
        serverOwner,
        event.kind,
        subject.id,
        subject.name,
        details,
      );
    return true;
  }

  /** The old ones out, and past the bound the oldest of the entry's own group (frequent or not). */
  function prune(database: DatabaseSync, orgId: string, kind: LogKind) {
    database.prepare("DELETE FROM org_log WHERE org_id = ? AND at < ?").run(orgId, oldest());
    const kinds = FREQUENT.has(LOG_KINDS[kind].category) ? FREQUENT_KINDS : RARE_KINDS;
    const among = `kind IN (${kinds.map(() => "?").join(", ")})`;
    database
      .prepare(
        `DELETE FROM org_log WHERE org_id = ? AND ${among} AND id <= (SELECT id FROM org_log WHERE org_id = ? AND ${among} ORDER BY id DESC LIMIT 1 OFFSET ?)`,
      )
      .run(orgId, ...kinds, orgId, ...kinds, maxPerOrg);
  }

  return {
    /** Writes one entry. False when it couldn't (said on the console): the action it records stands. */
    record(event: LogEvent): boolean {
      try {
        if (!isLogKind(event.kind) || !event.orgId) throw new Error(`not an entry: ${String(event.kind)}`);
        beforeWrite?.();
        use((database) => {
          database.exec("BEGIN IMMEDIATE");
          try {
            if (write(database, event)) prune(database, event.orgId, event.kind);
            database.exec("COMMIT");
          } catch (error) {
            try {
              database.exec("ROLLBACK");
            } catch {} // What went wrong first is what matters
            throw error;
          }
        });
        return true;
      } catch (error) {
        log(`action-log: not written: ${(error as Error).message}`);
        return false;
      }
    },

    /** One page of an organization's entries, newest first. Throws when the log can't be read. */
    page: (orgId: string, filters: LogFilters = {}): LogPage =>
      use((database) => {
        const limit = Math.max(1, Math.min(100, Math.trunc(filters.limit ?? PAGE_SIZE)));
        const where = ["org_id = ?", "at >= ?"];
        const values: (string | number)[] = [orgId, Math.max(oldest(), filters.from ?? 0)];
        if (filters.to != null) {
          where.push("at < ?");
          values.push(filters.to);
        }
        if (filters.person) {
          where.push("actor_id = ?");
          values.push(filters.person);
        }
        if (filters.category) {
          const kinds = Object.entries(LOG_KINDS)
            .filter(([, kind]) => kind.category === filters.category)
            .map(([name]) => name);
          where.push(`kind IN (${kinds.map(() => "?").join(", ")})`);
          values.push(...kinds);
        }
        if (filters.cursor != null) {
          where.push("id < ?");
          values.push(filters.cursor);
        }
        const brokenAt = lastSetAside(path.join(keysDir, ACTION_LOG_DB));
        const rows = database
          .prepare(`SELECT * FROM org_log WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT ?`)
          .all(...values, limit + 1) as unknown as Row[];
        const shown = rows.slice(0, limit);
        // A person's newest name: the filter lists them once.
        const people = database
          .prepare(
            "SELECT actor_id AS id, actor_name AS name, MAX(id) AS last FROM org_log WHERE org_id = ? AND at >= ? AND actor_id IS NOT NULL AND actor_id NOT LIKE 'bot:%' GROUP BY actor_id ORDER BY name",
          )
          .all(orgId, oldest()) as { id: string; name: string }[];
        return {
          entries: shown.filter((row) => isLogKind(row.kind)).map(view),
          next: rows.length > limit ? String(shown.at(-1)!.id) : null,
          people: people.map(({ id, name }) => ({ id, name })),
          retentionDays,
          brokenAt: brokenAt === null || brokenAt < oldest() ? null : new Date(brokenAt).toISOString(),
        };
      }),

    /** An organization was deleted: its entries go with it. */
    forget(orgId: string) {
      try {
        beforeWrite?.();
        use((database) => database.prepare("DELETE FROM org_log WHERE org_id = ?").run(orgId));
      } catch (error) {
        log(`action-log: not removed: ${(error as Error).message}`);
      }
    },

    close() {
      db?.close();
      db = null;
    },
  };
}

let installed: ActionLog | null = null;
/** The gateway's log, for the modules that write an entry with `logEvent`. */
export function installActionLog(actionLog: ActionLog | null) {
  installed = actionLog;
}
/** Writes one entry in the running gateway's log; nothing without one. Never throws. */
export function logEvent(event: LogEvent): void {
  installed?.record(event);
}
