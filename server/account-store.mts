// The owner's account on disk (issue #240): `account.db` in the keys' folder, which isolated bots can't read
// (app-keys.mts). The gateway and the CLI open it at the same time, so every change is one transaction here.
// better-auth (account-auth.mts) uses the first five tables, whose shape is its own; a test says when a new version of it
// wants another one. No import of it here: an install with no account never loads it.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chmodSync, closeSync, lstatSync, openSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AccountDevice } from "../shared/account.mts";
import { PEOPLE_COLUMNS, PEOPLE_TABLES } from "./people-schema.mts";

export const ACCOUNT_DB = "account.db";
/** The `kinbot_meta` key that holds the server owner's account id. */
const SERVER_OWNER = "server-owner";
/** Raise it with a step in `migrate`. A version of Kinbot that knows fewer steps refuses the file (`AccountsTooNew`). */
export const ACCOUNT_SCHEMA = 1;
const HOUR = 3600_000;
export const DAY = 24 * HOUR;
export const SETUP_LINK_MS = DAY;
export const PASSWORD_LINK_MS = 30 * 60_000;
/** "Stay signed in", and a session without it. Both start over while the device is used. */
export const REMEMBER_MS = 90 * DAY;
export const SESSION_MS = DAY;
const TOUCH_MS = 10 * 60_000;

export class AccountsTooNew extends Error {
  constructor() {
    super("The account was made by a newer version of Kinbot, and this one can't read it. Update Kinbot.");
  }
}

const V1 = `
  create table "user" ("id" text not null primary key, "name" text not null, "email" text not null unique, "emailVerified" integer not null, "image" text, "createdAt" date not null, "updatedAt" date not null, "twoFactorEnabled" integer, "color" text);
  create table "session" ("id" text not null primary key, "expiresAt" date not null, "token" text not null unique, "createdAt" date not null, "updatedAt" date not null, "ipAddress" text, "userAgent" text, "userId" text not null references "user" ("id") on delete cascade);
  create table "account" ("id" text not null primary key, "accountId" text not null, "providerId" text not null, "userId" text not null references "user" ("id") on delete cascade, "accessToken" text, "refreshToken" text, "idToken" text, "accessTokenExpiresAt" date, "refreshTokenExpiresAt" date, "scope" text, "password" text, "createdAt" date not null, "updatedAt" date not null);
  create table "verification" ("id" text not null primary key, "identifier" text not null, "value" text not null, "expiresAt" date not null, "createdAt" date not null, "updatedAt" date not null);
  create table "twoFactor" ("id" text not null primary key, "secret" text not null, "backupCodes" text not null, "userId" text not null references "user" ("id") on delete cascade, "verified" integer, "failedVerificationCount" integer, "lockedUntil" date);
  create index "session_userId_idx" on "session" ("userId");
  create index "account_userId_idx" on "account" ("userId");
  create index "verification_identifier_idx" on "verification" ("identifier");
  create index "twoFactor_secret_idx" on "twoFactor" ("secret");
  create index "twoFactor_userId_idx" on "twoFactor" ("userId");

  create table kinbot_meta (key text primary key, value text not null);
  -- A browser that signed in once. It holds a random token (only its hash is here) and at most one session.
  create table kinbot_device (
    id text primary key, token_hash text not null unique, user_id text not null references "user" ("id") on delete cascade,
    session_id text, remember integer not null, trust_id text, push_endpoint text,
    user_agent text, address text, created_at integer not null, seen_at integer not null
  );
  create index kinbot_device_session on kinbot_device (session_id);
  -- The one-use links of \`kinbot setup-link\` and \`kinbot password\`, one of each at a time.
  create table kinbot_link (kind text primary key, token_hash text not null, reset_two_steps integer not null, expires_at integer not null);
`;
// (#245) The second secret of a session: the hash of a key one page keeps (server/page-key.mts), one per address the
// device signed in at. Made whenever it is missing, with no version step: a Kinbot from before it opens the file as
// before and ignores the table, so going back to it locks nobody out (its sessions then need the cookie alone).
const PAGE_KEYS = `
  create table if not exists kinbot_page_key (key_hash text primary key, session_id text not null, created_at integer not null);
  create index if not exists kinbot_page_key_session on kinbot_page_key (session_id);
`;
// Access keys for the owner's own programs (server/access-keys.mts). Made when it is missing, like the table above. A key is
// good whether there is an account or not, so making one, or a new password, leaves it as it is.
const ACCESS_KEYS = `
  create table if not exists kinbot_access_key (
    id text primary key, name text not null unique collate nocase, hash text not null, scope text not null,
    created_at integer not null, used_at integer
  );
`;
/** The keys one session keeps, newest first: more than that is a device that signs in again and again. */
const PAGE_KEYS_PER_SESSION = 8;

export type LinkKind = "setup" | "password";
/** An account: the server's owner (the first one) or a person who came by an invite. */
export type Owner = {
  id: string;
  name: string;
  email: string;
  color: string | null;
  twoSteps: boolean;
  createdAt: string;
  passwordHash: string;
  passwordChangedAt: string;
};
export type Device = {
  id: string;
  userId: string;
  sessionId: string | null;
  remember: boolean;
  userAgent: string | null;
  address: string | null;
  createdAt: number;
  seenAt: number;
};
/** A live session, and the device it is on. */
export type LiveSession = { device: Device; sessionId: string; token: string };
/** One access key of the owner's. `hash` is of the whole key; the key itself is nowhere. */
export type AccessKeyRow = {
  id: string;
  name: string;
  hash: string;
  scope: string;
  createdAt: number;
  usedAt: number | null;
};
/** What ending devices takes with it: their open connections and their notifications. */
export type Ended = { id: string; pushEndpoint: string | null }[];

export type User = Owner;

export const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");
export const newToken = () => randomBytes(32).toString("base64url");
const iso = (at: number) => new Date(at).toISOString();

function createEmpty(file: string) {
  const stats = lstatSync(file, { throwIfNoEntry: false });
  if (stats && !stats.isFile()) throw new Error(`${file} is not a regular file`);
  // SQLite gives its -wal and -shm files the mode of this one.
  if (!stats) closeSync(openSync(file, "a", 0o600));
  if (process.platform !== "win32") chmodSync(file, 0o600);
}

const missingColumns = (db: DatabaseSync) =>
  PEOPLE_COLUMNS.filter(
    ({ table, column }) =>
      !(db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((row) => row.name === column),
  );

export type AccountStore = ReturnType<typeof openAccountStore>;

/** Opens (and makes) the accounts of an install. Throws when they can't be read: the caller then opens nothing. */
export function openAccountStore(
  keysDir: string,
  { now = Date.now, beforeWrite }: { now?: () => number; beforeWrite?: () => void } = {},
) {
  const file = path.join(keysDir, ACCOUNT_DB);
  beforeWrite?.();
  createEmpty(file);
  const db = new DatabaseSync(file);
  const version = () => Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
  try {
    db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    if (version() > ACCOUNT_SCHEMA) throw new AccountsTooNew();
    if (version() < ACCOUNT_SCHEMA) migrate();
    db.exec(PAGE_KEYS);
    db.exec(ACCESS_KEYS);
    db.exec(PEOPLE_TABLES);
    addColumns();
  } catch (error) {
    db.close();
    throw error;
  }

  function migrate() {
    transaction(() => {
      // Read again inside: the CLI and the gateway can both be the first.
      if (version() < 1) db.exec(V1);
      db.exec(`PRAGMA user_version = ${ACCOUNT_SCHEMA}`);
    });
  }

  function addColumns() {
    if (!missingColumns(db).length) return;
    transaction(() => {
      // Read again inside: the CLI and the gateway can both be the first.
      for (const { table, column, type } of missingColumns(db))
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    });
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
    get<{ value: string }>("SELECT value FROM kinbot_meta WHERE key = ?", key)?.value ?? null;
  const putMeta = (key: string, value: string) =>
    run(
      "INSERT INTO kinbot_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      key,
      value,
    );

  type UserRow = Record<string, string | number | null>;
  const toUser = (row: UserRow): User => ({
    id: String(row.id),
    name: String(row.name),
    email: String(row.email),
    color: row.color === null ? null : String(row.color),
    twoSteps: row.twoFactorEnabled === 1,
    createdAt: String(row.createdAt),
    passwordHash: String(row.password),
    passwordChangedAt: String(row.updatedAt),
  });
  const USER_COLUMNS = `u.id, u.name, u.email, u.color, u.twoFactorEnabled, u.createdAt, a.password, a.updatedAt`;
  const USER_JOIN = `FROM "user" u JOIN "account" a ON a.userId = u.id AND a.providerId = 'credential'`;

  const accountCount = () => Number(get<{ n: number }>(`SELECT COUNT(*) AS n FROM "user"`)?.n ?? 0);
  /**
   * Writes down which account is the server's owner, inside a transaction, when it isn't yet: only while there is exactly
   * one account, which can only be theirs. False when it can't be known (no account, or several and none pinned).
   */
  function pinOwner(): boolean {
    if (meta(SERVER_OWNER)) return true;
    if (accountCount() !== 1) return false;
    putMeta(SERVER_OWNER, String(get<{ id: string }>(`SELECT id FROM "user"`)!.id));
    return true;
  }
  /**
   * The server's owner: the account `createOwner` made, by the id written down then, never by a date (a clock that went back
   * would make someone else the oldest). Unpinned, it is the only account there is (one an older Kinbot made while this one
   * ran), and nobody when there are several: that can't be guessed.
   */
  function owner(): Owner | null {
    const id = meta(SERVER_OWNER);
    if (id) return user(id);
    if (accountCount() !== 1) return null;
    const row = get<UserRow>(`SELECT ${USER_COLUMNS} ${USER_JOIN} LIMIT 1`);
    return row ? toUser(row) : null;
  }
  /** Any account, by its id. */
  function user(id: string): User | null {
    const row = get<UserRow>(`SELECT ${USER_COLUMNS} ${USER_JOIN} WHERE u.id = ?`, id);
    return row ? toUser(row) : null;
  }
  /** Any account, by its e-mail (as typed: it is kept in lower case). */
  function userByEmail(email: string): User | null {
    const row = get<UserRow>(`SELECT ${USER_COLUMNS} ${USER_JOIN} WHERE u.email = ?`, email.trim().toLowerCase());
    return row ? toUser(row) : null;
  }
  const users = (): User[] =>
    all<UserRow>(`SELECT ${USER_COLUMNS} ${USER_JOIN} ORDER BY u.createdAt, u.rowid`).map(toUser);

  // ---------- links ----------

  function mintLink(kind: LinkKind, { resetTwoSteps = false }: { resetTwoSteps?: boolean } = {}) {
    const token = newToken();
    const ttl = kind === "setup" ? SETUP_LINK_MS : PASSWORD_LINK_MS;
    change(() =>
      run(
        "INSERT OR REPLACE INTO kinbot_link (kind, token_hash, reset_two_steps, expires_at) VALUES (?, ?, ?, ?)",
        kind,
        hashOf(token),
        resetTwoSteps ? 1 : 0,
        now() + ttl,
      ),
    );
    return token;
  }
  // The hash of 256 random bits is looked up, never compared byte by byte: its timing tells nothing.
  const linkRow = (kind: LinkKind, token: unknown) =>
    typeof token === "string" && token
      ? get<{ reset_two_steps: number }>(
          "SELECT reset_two_steps FROM kinbot_link WHERE kind = ? AND token_hash = ? AND expires_at > ?",
          kind,
          hashOf(token),
          now(),
        )
      : undefined;

  // ---------- the account ----------

  /** A new account with a password, inside a transaction the caller made. Returns its id. */
  function insertUser(input: { name: string; email: string; color: string | null; passwordHash: string }): string {
    const id = randomUUID();
    const at = iso(now());
    run(
      `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, twoFactorEnabled, color) VALUES (?, ?, ?, 1, ?, ?, 0, ?)`,
      id,
      input.name,
      input.email,
      at,
      at,
      input.color,
    );
    run(
      `INSERT INTO "account" (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES (?, ?, 'credential', ?, ?, ?, ?)`,
      randomUUID(),
      id,
      id,
      input.passwordHash,
      at,
      at,
    );
    return id;
  }

  /** The first account, the server's owner. With `link`, that setup link is spent in the same transaction. */
  function createOwner(
    input: { name: string; email: string; color: string | null; passwordHash: string },
    { link }: { link?: unknown } = {},
  ): "created" | "exists" | "bad-link" {
    return change(() => {
      if (get(`SELECT 1 FROM "user"`)) return "exists";
      if (link !== undefined && !linkRow("setup", link)) return "bad-link";
      putMeta(SERVER_OWNER, insertUser(input));
      run("DELETE FROM kinbot_link WHERE kind = 'setup'");
      return "created";
    });
  }

  function updateUser(id: string, patch: { name?: string; email?: string; color?: string }) {
    change(() => {
      for (const key of ["name", "email", "color"] as const)
        if (patch[key] !== undefined)
          run(`UPDATE "user" SET ${key} = ?, updatedAt = ? WHERE id = ?`, patch[key], iso(now()), id);
    });
  }

  const writePassword = (userId: string, hash: string) =>
    run(
      `UPDATE "account" SET password = ?, updatedAt = ? WHERE providerId = 'credential' AND userId = ?`,
      hash,
      iso(now()),
      userId,
    );

  /** A new password, and with `endOthers` every device of that account but `keep` is signed out. */
  function setPassword(userId: string, hash: string, { endOthers, keep }: { endOthers: boolean; keep: string }): Ended {
    return change(() => {
      writePassword(userId, hash);
      if (!endOthers) return [];
      dropCodesPending(userId);
      return dropDevices("user_id = ? AND id <> ?", userId, keep);
    });
  }

  /** Spends a `kinbot password` link: the new password, every device signed out, and two steps off if the link says so. */
  function resetPassword(link: unknown, hash: string): Ended | "bad-link" {
    return change(() => {
      const row = linkRow("password", link);
      const first = owner();
      if (!row || !first) return "bad-link";
      run("DELETE FROM kinbot_link WHERE kind = 'password'");
      writePassword(first.id, hash);
      dropCodesPending(first.id);
      if (row.reset_two_steps) clearTwoSteps(first.id);
      return dropDevices("user_id = ?", first.id);
    });
  }

  /** Whoever got past the old password and has only the code to go starts again. */
  const dropCodesPending = (userId: string) =>
    run(`DELETE FROM "verification" WHERE identifier LIKE '2fa-%' AND value = ?`, userId);
  function clearTwoSteps(userId: string) {
    run(`DELETE FROM "twoFactor" WHERE userId = ?`, userId);
    run(`UPDATE "user" SET twoFactorEnabled = 0 WHERE id = ?`, userId);
    run(
      `DELETE FROM "verification" WHERE value = ? AND (identifier LIKE '2fa-%' OR identifier LIKE 'trust-device-%')`,
      userId,
    );
  }
  /** Turning two steps off (or on anew) forgets the devices that skip the code. */
  const forgetTrust = (userId: string) =>
    change(() => void run(`DELETE FROM "verification" WHERE identifier LIKE 'trust-device-%' AND value = ?`, userId));

  // ---------- access keys ----------

  type KeyRow = Record<string, string | number | null>;
  const toKey = (row: KeyRow): AccessKeyRow => ({
    id: String(row.id),
    name: String(row.name),
    hash: String(row.hash),
    scope: String(row.scope),
    createdAt: Number(row.created_at),
    usedAt: row.used_at === null ? null : Number(row.used_at),
  });
  const accessKeys = () => all<KeyRow>("SELECT * FROM kinbot_access_key ORDER BY created_at, name").map(toKey);
  const accessKey = (id: string) => {
    const row = get<KeyRow>("SELECT * FROM kinbot_access_key WHERE id = ?", id);
    return row ? toKey(row) : null;
  };
  /** False when a key of that name exists already. */
  const addAccessKey = (key: Pick<AccessKeyRow, "id" | "name" | "hash" | "scope">) =>
    change(
      () =>
        run(
          "INSERT OR IGNORE INTO kinbot_access_key (id, name, hash, scope, created_at) VALUES (?, ?, ?, ?, ?)",
          key.id,
          key.name,
          key.hash,
          key.scope,
          now(),
        ).changes === 1,
    );
  const removeAccessKey = (id: string) =>
    change(() => run("DELETE FROM kinbot_access_key WHERE id = ?", id).changes === 1);
  const touchAccessKey = (id: string) =>
    change(() => void run("UPDATE kinbot_access_key SET used_at = ? WHERE id = ?", now(), id));

  // ---------- devices and sessions ----------

  type Row = Record<string, string | number | null>;
  const toDevice = (row: Row): Device => ({
    id: String(row.id),
    userId: String(row.user_id),
    sessionId: row.session_id === null ? null : String(row.session_id),
    remember: row.remember === 1,
    userAgent: row.user_agent === null ? null : String(row.user_agent),
    address: row.address === null ? null : String(row.address),
    createdAt: Number(row.created_at),
    seenAt: Number(row.seen_at),
  });

  function deviceByToken(token: string | undefined): Device | null {
    if (!token) return null;
    const row = get<Row>("SELECT * FROM kinbot_device WHERE token_hash = ?", hashOf(token));
    return row ? toDevice(row) : null;
  }

  function session(token: string | undefined): LiveSession | null {
    if (!token) return null;
    const row = get<Row>(
      `SELECT d.* FROM "session" s JOIN kinbot_device d ON d.session_id = s.id WHERE s.token = ? AND s.expiresAt > ?`,
      token,
      iso(now()),
    );
    if (!row) return null;
    const device = toDevice(row);
    return { device, sessionId: device.sessionId!, token };
  }

  const expiryOf = (remember: boolean) => iso(now() + (remember ? REMEMBER_MS : SESSION_MS));

  /**
   * Puts the session better-auth just made on its device: the one this browser signed in from before, or a new one,
   * whose token goes in a cookie. The device's earlier session ends.
   */
  function bindSession(input: {
    token: string;
    known: Device | null;
    remember: boolean;
    userAgent: string | null;
    address: string | null;
    trustId?: string | null;
  }): { deviceId: string; deviceToken: string | null; sessionId: string; ended: Ended } | null {
    return change(() => {
      const made = get<{ id: string; userId: string }>(`SELECT id, userId FROM "session" WHERE token = ?`, input.token);
      if (!made) return null;
      run(`UPDATE "session" SET expiresAt = ? WHERE id = ?`, expiryOf(input.remember), made.id);
      // Read again in here: the device may have been ended while the password was checked.
      const before = input.known && get<Row>("SELECT * FROM kinbot_device WHERE id = ?", input.known.id);
      // A device is one person's: another person signing in from this browser ("not you?") leaves theirs and gets a device of
      // their own, or they would be taken for whoever the device was made for.
      const known = before && String(before.user_id) === made.userId ? before : null;
      // The other person's device is signed out, as if they had pressed "Sign out": its pages' keys go with its session, and its
      // push subscription is dropped, or this browser would keep getting their notifications.
      const ended: Ended = [];
      if (before && !known && (before.session_id || before.push_endpoint)) {
        if (before.session_id) endSession(String(before.session_id));
        run("UPDATE kinbot_device SET session_id = NULL, push_endpoint = NULL WHERE id = ?", String(before.id));
        ended.push({
          id: String(before.id),
          pushEndpoint: before.push_endpoint === null ? null : String(before.push_endpoint),
        });
      }
      if (known?.session_id && known.session_id !== made.id) {
        run(`DELETE FROM "session" WHERE id = ?`, String(known.session_id));
        // The same browser signed in again (at another of its addresses, or after a key was lost): its other pages keep theirs.
        run("UPDATE kinbot_page_key SET session_id = ? WHERE session_id = ?", made.id, String(known.session_id));
      }
      const values = [made.id, input.remember ? 1 : 0, input.userAgent, input.address, now()];
      if (known) {
        run(
          "UPDATE kinbot_device SET session_id = ?, remember = ?, user_agent = ?, address = ?, seen_at = ?, trust_id = coalesce(?, trust_id) WHERE id = ?",
          ...values,
          input.trustId ?? null,
          String(known.id),
        );
        return { deviceId: String(known.id), deviceToken: null, sessionId: made.id, ended };
      }
      const token = newToken();
      const id = randomUUID();
      run(
        "INSERT INTO kinbot_device (session_id, remember, user_agent, address, seen_at, trust_id, id, token_hash, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        ...values,
        input.trustId ?? null,
        id,
        hashOf(token),
        made.userId,
        now(),
      );
      return { deviceId: id, deviceToken: token, sessionId: made.id, ended };
    });
  }

  /** better-auth replaced a device's session (turning two steps on or off does): the device follows. */
  function moveSession(deviceId: string, token: string) {
    change(() => {
      const made = get<{ id: string }>(`SELECT id FROM "session" WHERE token = ?`, token);
      const device = get<Row>("SELECT * FROM kinbot_device WHERE id = ?", deviceId);
      // Ended meanwhile: the new session has no device, so it opens nothing.
      if (!made || !device) return;
      run(`UPDATE "session" SET expiresAt = ? WHERE id = ?`, expiryOf(device.remember === 1), made.id);
      if (device.session_id)
        run("UPDATE kinbot_page_key SET session_id = ? WHERE session_id = ?", made.id, device.session_id);
      run("UPDATE kinbot_device SET session_id = ? WHERE id = ?", made.id, deviceId);
    });
  }

  /** New tokens for one device, every other one ended: what they were may have been read. */
  function renew(live: LiveSession): { ended: Ended; token: string; deviceToken: string } {
    return change(() => {
      const ended = dropDevices("id <> ?", live.device.id);
      const token = newToken();
      const deviceToken = newToken();
      run(`UPDATE "session" SET token = ? WHERE id = ?`, token, live.sessionId);
      run("DELETE FROM kinbot_page_key WHERE session_id = ?", live.sessionId);
      run("UPDATE kinbot_device SET token_hash = ? WHERE id = ?", hashOf(deviceToken), live.device.id);
      return { ended, token, deviceToken };
    });
  }

  /** The device is in use: its session starts over. Written at most every ten minutes. */
  function touch(device: Device) {
    if (!device.sessionId || now() - device.seenAt < TOUCH_MS) return;
    change(() => {
      run("UPDATE kinbot_device SET seen_at = ? WHERE id = ?", now(), device.id);
      run(`UPDATE "session" SET expiresAt = ? WHERE id = ?`, expiryOf(device.remember), device.sessionId);
    });
  }

  /** A session ends, and its pages' keys with it. */
  function endSession(id: string) {
    run(`DELETE FROM "session" WHERE id = ?`, id);
    run("DELETE FROM kinbot_page_key WHERE session_id = ?", id);
  }

  /** (#245) A new key for one page of a live session; only its hash is kept. */
  function addPageKey(sessionId: string, keyHash: string) {
    change(() => {
      run("INSERT INTO kinbot_page_key (key_hash, session_id, created_at) VALUES (?, ?, ?)", keyHash, sessionId, now());
      run(
        `DELETE FROM kinbot_page_key WHERE session_id = ? AND key_hash NOT IN
          (SELECT key_hash FROM kinbot_page_key WHERE session_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?)`,
        sessionId,
        sessionId,
        PAGE_KEYS_PER_SESSION,
      );
    });
  }
  /** The hashes of the keys a session's pages have. */
  const pageKeys = (sessionId: string) =>
    all<Row>("SELECT key_hash FROM kinbot_page_key WHERE session_id = ?", sessionId).map((row) => String(row.key_hash));

  function dropDevices(where: string, ...values: string[]): Ended {
    const rows = all<Row>(`SELECT * FROM kinbot_device WHERE ${where}`, ...values);
    for (const row of rows) {
      if (row.session_id) endSession(String(row.session_id));
      if (row.trust_id) run(`DELETE FROM "verification" WHERE identifier = ?`, row.trust_id);
      run("DELETE FROM kinbot_device WHERE id = ?", row.id);
    }
    return rows.map((row) => ({
      id: String(row.id),
      pushEndpoint: row.push_endpoint === null ? null : String(row.push_endpoint),
    }));
  }

  /** Signs a device out. It stays known: next time it asks only for the password. */
  function signOut(device: Device): Ended {
    return change(() => {
      const row = get<Row>("SELECT push_endpoint FROM kinbot_device WHERE id = ?", device.id);
      if (device.sessionId) endSession(device.sessionId);
      run("UPDATE kinbot_device SET session_id = NULL, push_endpoint = NULL WHERE id = ?", device.id);
      return [{ id: device.id, pushEndpoint: row?.push_endpoint ? String(row.push_endpoint) : null }];
    });
  }

  /** Every device, or one account's. */
  function devices(userId?: string): (Device & { live: boolean })[] {
    return all<Row>(
      `SELECT d.*, s.id IS NOT NULL AS live FROM kinbot_device d LEFT JOIN "session" s ON s.id = d.session_id AND s.expiresAt > ?
        ${userId === undefined ? "" : "WHERE d.user_id = ?"} ORDER BY d.seen_at DESC`,
      ...(userId === undefined ? [iso(now())] : [iso(now()), userId]),
    ).map((row) => ({ ...toDevice(row), live: row.live === 1 }));
  }

  /** The account a sign-in waits for the code of (the row better-auth keeps while it does), or null. */
  const codePendingFor = (identifier: string): string | null =>
    get<{ value: string }>(
      `SELECT value FROM "verification" WHERE identifier = ? AND identifier LIKE '2fa-%' AND expiresAt > ?`,
      identifier,
      iso(now()),
    )?.value ?? null;
  /** Whether a sign-in waits for its code. */
  const codePending = (identifier: string) => codePendingFor(identifier) !== null;

  /** Until when better-auth refuses one account's codes after too many wrong ones, or 0. */
  const codesLockedUntil = (userId: string) => {
    const at = get<{ lockedUntil: string | null }>(
      `SELECT lockedUntil FROM "twoFactor" WHERE userId = ?`,
      userId,
    )?.lockedUntil;
    return at ? Date.parse(at) : 0;
  };

  function sweep() {
    change(() => {
      run(`DELETE FROM "verification" WHERE expiresAt <= ?`, iso(now()));
      run(`DELETE FROM "session" WHERE expiresAt <= ?`, iso(now()));
      run(`DELETE FROM kinbot_page_key WHERE session_id NOT IN (SELECT id FROM "session")`);
      run("DELETE FROM kinbot_link WHERE expires_at <= ?", now());
      run("DELETE FROM kinbot_reset WHERE expires_at <= ?", now());
      // An invite that ran out stays a while, so its link still says why it doesn't work.
      run("DELETE FROM kinbot_invite WHERE expires_at <= ?", now() - 30 * DAY);
      // A device nobody used for a year is a new one again.
      run("DELETE FROM kinbot_device WHERE session_id IS NULL AND seen_at < ?", now() - 365 * DAY);
    });
  }

  // An install from before the owner was pinned has one account, which is theirs: pinned once, before a second can exist.
  try {
    if (!meta(SERVER_OWNER) && accountCount() === 1) change(() => void pinOwner());
  } catch (error) {
    db.close();
    throw error;
  }

  return {
    db,
    file,
    owner,
    user,
    userByEmail,
    users,
    meta,
    setMeta: (key: string, value: string) => change(() => void putMeta(key, value)),
    mintLink,
    linkValid: (kind: LinkKind, token: unknown) => linkRow(kind, token) !== undefined,
    createOwner,
    updateUser,
    /** The server owner's own, as before there were other accounts. */
    updateOwner: (patch: { name?: string; email?: string; color?: string }) => {
      const first = owner();
      if (first) updateUser(first.id, patch);
    },
    setPassword,
    resetPassword,
    forgetTrust,
    deviceByToken,
    session,
    bindSession,
    moveSession,
    renew,
    touch,
    addPageKey,
    pageKeys,
    signOut,
    devices,
    endDevice: (id: string) => change(() => dropDevices("id = ?", id)),
    /** Every other device of the same account. */
    endOthers: (userId: string, keep: string) => change(() => dropDevices("user_id = ? AND id <> ?", userId, keep)),
    /** Every device of one account: it is out everywhere. */
    endAllOf: (userId: string) => change(() => dropDevices("user_id = ?", userId)),
    notePush: (deviceId: string, endpoint: string | null) =>
      change(() => void run("UPDATE kinbot_device SET push_endpoint = ? WHERE id = ?", endpoint, deviceId)),
    codePending,
    codePendingFor,
    codesLockedUntil,
    accessKeys,
    accessKey,
    addAccessKey,
    removeAccessKey,
    touchAccessKey,
    sweep,
    /**
     * For the people's tables (people-store.mts), which change what the accounts hold in the same transactions. `change` is
     * a transaction after the keys' folder is checked; the rest is for use inside it.
     */
    internals: {
      change,
      run,
      get,
      all,
      insertUser,
      pinOwner,
      writePassword,
      dropDevices,
      clearTwoSteps,
      dropCodesPending,
      iso,
    },
    close: () => db.close(),
  };
}

/** A browser's `User-Agent`, as much of it as a list of devices shows. */
export function describeAgent(agent: string | null): Pick<AccountDevice, "browser" | "os" | "phone"> {
  const ua = agent ?? "";
  const first = (pairs: [RegExp, string][]) => pairs.find(([pattern]) => pattern.test(ua))?.[1] ?? null;
  return {
    // Order matters: Edge and Opera also say Chrome, and every one of them says Safari.
    browser: first([
      [/Edg\//, "Edge"],
      [/OPR\//, "Opera"],
      [/Firefox\/|FxiOS\//, "Firefox"],
      [/Chrome\/|CriOS\//, "Chrome"],
      [/Safari\//, "Safari"],
    ]),
    os: first([
      [/iPhone/, "iPhone"],
      [/iPad/, "iPad"],
      [/Android/, "Android"],
      [/Windows/, "Windows"],
      [/Mac OS X/, "macOS"],
      [/Linux|CrOS/, "Linux"],
    ]),
    phone: /iPhone|Android.*Mobile/.test(ua),
  };
}
