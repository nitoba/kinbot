// (#170) The vault key, the bots' MCP token and Kinbot's copy of the T3 token move from the data folder (where the wrapper
// hides each one by name) into the install's keys' folder (`app-keys.mts`), which the wrapper hides whole, and the secrets
// a person put in `KINBOT_HOME/.env` follow them once no older version can come back.
//
// The vault key can't be made again: a vault without it is lost. So nothing here ever deletes or overwrites a key it has
// no other copy of, and an older version must still find what it reads while `kinbot rollback` can take the install back
// to it:
//
//   1. copy    the old file is copied into the keys' folder: a temp file, flushed, renamed, the folder flushed.
//   2. verify  the copy is read back and compared; the vault key must open the vault. A copy that fails is removed and this
//              start reads the old file as before.
//   3. record  `moved-keys.json` keeps a hash of what was copied, so a later start can tell which side changed.
//   4. mirror  while a version from before can still be rolled back to, the old file is kept and kept equal to the new one
//              (written in place, never renamed: a session already running keeps seeing it hidden, #248). One an older
//              version changed after a rollback is copied in again.
//   5. drop    once no such version has been left for seven days (`oldCopies`), and the key in the keys' folder opens the
//              vault right then, the old file goes, after one more compare, and the secrets in `.env` move to
//              `secrets.env` in the keys' folder. Any doubt keeps them.
//
// A cut at any point leaves either the old file alone, or both: every start runs `settleKeys` again, which picks up
// where the last one stopped. docs/design/ISOLATION.md, "A pasta das chaves".
import { createHash, randomBytes } from "node:crypto";
import { constants, existsSync, readFileSync, readlinkSync, realpathSync, statSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { parseEnv } from "./env.mts";
import { findMarker } from "./import-model.mts";
import { lockFile } from "./update-paths.mts";
import { isActive, readRun } from "./update-run.mts";
import { decrypt, type VaultEnvelope } from "./vault.mts";

/** What `settleKeys` records, in the keys' folder. */
export const MOVED_FILE = "moved-keys.json";
/** The secrets `.env` stops carrying once no older version can come back: they live in this file of the keys' folder. */
export const SECRETS_ENV = "secrets.env";
/** The `.env` settings that are secrets. The CLI reads them from `secrets.env` when `.env` doesn't set them. */
export const SECRET_ENV_KEYS = ["BOT_PASSWORD", "BOT_MCP_TOKEN", "KINBOT_WEBHOOK_TOKEN", "T3_TOKEN"] as const;

/** The `.env` line that names the secrets that moved, so a `secrets.env` that is gone is noticed (`secretsProblem`). */
export const SECRETS_MARK = "KINBOT_SECRETS_MOVED";
/** How long an old copy stays after the last version that reads it can't come back. */
export const KEEP_DAYS = 7;
const DAY = 24 * 60 * 60 * 1000;

export type MoveId = "vault-key" | "bot-mcp-token" | "t3-token";
/** One file that moves: where it is read from now (`to`, in the keys' folder) and where older versions read it. */
export type Move = { id: MoveId; to: string; from: string };

export type KeyPlaces = {
  keysDir: string;
  kinbotHome: string;
  /** The folder the vault key was in (VAULT_KEY_FILE's, else KINBOT_HOME): `transcription.json` and `bot-secrets/` stay there. */
  legacyDir: string;
  vaultFile: string;
  /** The vault key's file as the keys' folder has it, or VAULT_KEY_FILE when that is set (then it doesn't move). */
  vaultKeyFile: string;
  botMcpTokenFile: string;
  /** Kinbot's copy of the T3 token; null when T3_TOKEN_FILE names a file of the person's own (it stays where it is). */
  t3TokenFile: string | null;
  envFile: string;
  secretsEnvFile: string;
  moves: Move[];
};

const realOf = (file: string) => {
  try {
    return realpathSync(file);
  } catch {
    return path.resolve(file);
  }
};
/** The same file, however it is spelled. */
const same = (a: string, b: string) => {
  return path.resolve(a) === path.resolve(b) || realOf(a) === realOf(b);
};

/**
 * Where each file is, for one install. A profile other than the default one keeps its files: its whole data folder is in
 * `profiles/`, which the wrapper already hides whole, and the default profile's gateway reads its T3 token there.
 */
export function keyPlaces({
  kinbotHome,
  keysDir,
  env,
  secondary = false,
}: {
  kinbotHome: string;
  keysDir: string;
  env: NodeJS.ProcessEnv;
  secondary?: boolean;
}): KeyPlaces {
  const customKey = env.VAULT_KEY_FILE?.trim() || null;
  const oldKey = customKey ?? path.join(kinbotHome, ".vault-key");
  const legacyDir = path.dirname(oldKey);
  const oldToken = path.join(legacyDir, ".bot-mcp-token");
  const oldT3 = path.join(kinbotHome, "t3-token");
  const t3Env = env.T3_TOKEN_FILE?.trim() || null;
  // `kinbot up` writes T3_TOKEN_FILE=<KINBOT_HOME>/t3-token in `.env`: that one is still Kinbot's own copy.
  // Once the old copy is dropped, that line names the one in the keys' folder (`moveEnvSecrets`).
  const ownT3 = !t3Env || same(t3Env, oldT3) || same(t3Env, path.join(keysDir, "t3-token"));
  const moves: Move[] = secondary
    ? []
    : [
        ...(customKey ? [] : [{ id: "vault-key" as const, to: path.join(keysDir, "vault-key"), from: oldKey }]),
        { id: "bot-mcp-token" as const, to: path.join(keysDir, "bot-mcp-token"), from: oldToken },
        ...(ownT3 ? [{ id: "t3-token" as const, to: path.join(keysDir, "t3-token"), from: oldT3 }] : []),
      ];
  const to = (id: MoveId, fallback: string) => moves.find((move) => move.id === id)?.to ?? fallback;
  return {
    keysDir,
    kinbotHome,
    legacyDir,
    vaultFile: env.VAULT_FILE?.trim() || path.join(kinbotHome, "vault.enc"),
    vaultKeyFile: to("vault-key", oldKey),
    botMcpTokenFile: to("bot-mcp-token", oldToken),
    t3TokenFile: ownT3 ? to("t3-token", oldT3) : null,
    envFile: path.join(kinbotHome, ".env"),
    secretsEnvFile: path.join(keysDir, SECRETS_ENV),
    moves,
  };
}

type Recorded = { sha: string };
type Record_ = {
  version: 1;
  files: Partial<Record<MoveId, Recorded>>;
  /** The real paths of the installed versions that ran this code: a rollback to one of them needs no old file. */
  versions: string[];
  /** Since when no older version could come back, and the days (UTC) one that ran this code saw that. */
  since?: number;
  days?: string[];
};

const sha = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function readRecord(keysDir: string): Promise<Record_> {
  try {
    const value = JSON.parse(await fs.readFile(path.join(keysDir, MOVED_FILE), "utf8")) as Partial<Record_>;
    const files: Record_["files"] = {};
    for (const [id, entry] of Object.entries(value.files ?? {}))
      if (typeof entry?.sha === "string" && /^[0-9a-f]{64}$/.test(entry.sha)) files[id as MoveId] = { sha: entry.sha };
    const versions = Array.isArray(value.versions)
      ? value.versions.filter((entry): entry is string => typeof entry === "string")
      : [];
    const clock =
      typeof value.since === "number" && Array.isArray(value.days)
        ? { since: value.since, days: value.days.filter((day): day is string => typeof day === "string") }
        : {};
    return { version: 1, files, versions, ...clock };
  } catch {
    return { version: 1, files: {}, versions: [] };
  }
}

/** Flushes a folder, so a rename in it survives a power cut. Windows can't open a folder for that; there it is skipped. */
async function syncDir(dir: string) {
  const handle = await fs.open(dir, constants.O_RDONLY).catch(() => null);
  if (!handle) return;
  try {
    await handle.sync();
  } catch {
  } finally {
    await handle.close();
  }
}

/** Writes `file` whole and durably: a temp file beside it, flushed, renamed over it, the folder flushed. */
async function writeWhole(file: string, content: Buffer | string) {
  const temp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  const handle = await fs.open(temp, "wx", 0o600);
  try {
    await handle.writeFile(content);
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => {});
    await fs.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
  await handle.close();
  try {
    await fs.rename(temp, file);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
  await syncDir(path.dirname(file));
}

const READ_NO_LINK = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);

/** The file's bytes; null when it isn't there. A link or a folder at the name is never followed: "other". */
async function readFileOnly(file: string): Promise<Buffer | null | "other"> {
  const stats = await fs.lstat(file).catch(() => null);
  if (!stats) return null;
  if (!stats.isFile()) return "other";
  const handle = await fs.open(file, READ_NO_LINK).catch(() => null);
  if (!handle) return "other";
  try {
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

/**
 * Writes the old file in place: the same inode, never a rename, so the empty file the wrapper mounts over it in a session
 * already running keeps hiding it (#248). Keys and tokens keep their length, so a cut write leaves either copy readable
 * from the keys' folder. Made when missing (only while a version from before can come back).
 */
async function writeInPlace(file: string, content: Buffer) {
  const stats = await fs.lstat(file).catch(() => null);
  if (stats && !stats.isFile()) throw new Error(`${file} is not a plain file`);
  if (!stats) await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const flags = stats
    ? constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0)
    : constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL;
  const handle = await fs.open(file, flags, 0o600);
  try {
    await handle.write(content, 0, content.length, 0);
    await handle.truncate(content.length);
    await handle.sync();
  } finally {
    await handle.close();
  }
  if (!stats) await syncDir(path.dirname(file));
  const back = await readFileOnly(file);
  if (!Buffer.isBuffer(back) || !back.equals(content))
    throw new Error(`${file} reads back different from what was written`);
}

/** Whether `key` opens a vault that is there and holds something: only then does a key prove it is the vault's. */
function provesVault(key: Buffer, vaultFile: string): boolean {
  try {
    JSON.parse(readFileSync(vaultFile, "utf8"));
  } catch {
    return false;
  }
  return opensVault(key, vaultFile);
}

/** Whether the key in `keyFile`, read now, opens the vault. */
export function keyOpensVault(keyFile: string, vaultFile: string): boolean {
  try {
    return provesVault(readFileSync(keyFile), vaultFile);
  } catch {
    return false;
  }
}

/** Whether `key` is a vault key, and opens the vault when there is one. A vault that can't be parsed judges nothing. */
export function opensVault(key: Buffer, vaultFile: string): boolean {
  if (key.length !== 32) return false;
  let envelope: VaultEnvelope;
  try {
    envelope = JSON.parse(readFileSync(vaultFile, "utf8")) as VaultEnvelope;
  } catch {
    return true;
  }
  try {
    decrypt(key, envelope);
    return true;
  } catch {
    return false;
  }
}

export type SettleOptions = {
  /** Keep the old files and equal to the new ones: a version from before can still be rolled back to. */
  mirror: boolean;
  /** With `mirror`: only the old files that are still there are kept equal; one that isn't is not made. */
  existingOnly?: boolean;
  /**
   * Bots are isolated: an old file that changed after it was copied, or came back after it was deleted, may be a bot's
   * (one the wrapper didn't hide because it wasn't there when the session started). Only a vault key that opens a real
   * vault is taken in then; anything else is replaced by the keys' folder's.
   */
  isolated?: boolean;
  warn?: (line: string) => void;
  /** A test hook: called at each named point; throwing there stops like a power cut. */
  crashAt?: (point: string) => void | Promise<void>;
};

export type Settled = {
  /** The file each one is read from on this start: the keys' folder's, or the old one when its copy couldn't be made. */
  use: Record<MoveId, string | null>;
  /** The old copies that couldn't be kept equal: a rollback now could find an older key. */
  stale: string[];
  /** The vault opens with the key the keys' folder has (or there is no vault): what the old copies hold may go. */
  sure: boolean;
};

/**
 * Brings each moved file to where it belongs (see the top of this file). Safe to run any number of times, at every start,
 * before `kinbot rollback`, and after anything wrote one of them. Never throws for a single file: what it can't do is
 * said through `warn`, and that file is read from where it still is.
 */
export async function settleKeys(places: KeyPlaces, options: SettleOptions): Promise<Settled> {
  const warn = options.warn ?? ((line: string) => console.warn(line));
  const point = async (name: string) => void (await options.crashAt?.(name));
  const record = await readRecord(places.keysDir);
  const use: Settled["use"] = { "vault-key": null, "bot-mcp-token": null, "t3-token": null };
  const stale: string[] = [];
  await removeLeftovers(places);
  const sure = () => !existsSync(places.vaultFile) || keyOpensVault(places.vaultKeyFile, places.vaultFile);
  for (const move of places.moves) {
    try {
      use[move.id] = await settleOne(move, places, record, options, sure, stale, warn, point);
    } catch (error) {
      if ((error as { killed?: boolean }).killed) throw error;
      warn(`[keys] Couldn't move ${move.from} to ${move.to} (${message(error)}); it is read where it is for now.`);
      use[move.id] = (await readFileOnly(move.from).catch(() => null)) ? move.from : move.to;
    }
  }
  return { use, stale, sure: sure() };
}

/** Temp files a cut copy left in the keys' folder (only the names this file writes). */
async function removeLeftovers(places: KeyPlaces) {
  const names = new Set([...places.moves.map((move) => path.basename(move.to)), MOVED_FILE, SECRETS_ENV]);
  for (const entry of await fs.readdir(places.keysDir).catch(() => [] as string[])) {
    const match = /^(.+)\.\d+\.[0-9a-f]{8}\.tmp$/.exec(entry);
    if (match && names.has(match[1])) await fs.rm(path.join(places.keysDir, entry), { force: true }).catch(() => {});
  }
}

async function saveRecord(keysDir: string, record: Record_) {
  await writeWhole(path.join(keysDir, MOVED_FILE), JSON.stringify(record, null, 2) + "\n");
}

/** Keeps `content`, which is about to be replaced and is no copy Kinbot knows, beside the keys: a key is never just lost. */
async function keepAside(places: KeyPlaces, id: MoveId, content: Buffer, warn: (line: string) => void) {
  const dir = path.join(places.keysDir, "aside");
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${id}-${new Date().toISOString().replace(/[:.]/g, "-")}-${sha(content).slice(0, 8)}`);
  await writeWhole(file, content);
  warn(`[keys] Kept a copy of a different ${id} at ${file}.`);
}

async function settleOne(
  move: Move,
  places: KeyPlaces,
  record: Record_,
  { mirror, existingOnly = false, isolated = false }: SettleOptions,
  sure: () => boolean,
  stale: string[],
  warn: (line: string) => void,
  point: (name: string) => Promise<void>,
): Promise<string> {
  const valid = (content: Buffer) =>
    move.id === "vault-key" ? opensVault(content, places.vaultFile) : content.toString("utf8").trim().length > 0;
  let fromRead = await readFileOnly(move.from);
  // A link there is the person's own (dotfiles) while bots aren't isolated: read through it, never written or deleted.
  const linked = fromRead === "other";
  if (linked && !isolated) fromRead = (await fs.readFile(move.from).catch(() => null)) ?? "other";
  if (fromRead === "other")
    warn(`[keys] ${move.from} is a link or a folder; Kinbot leaves it alone and doesn't read it.`);
  const old = Buffer.isBuffer(fromRead) ? fromRead : null;
  const toRead = await readFileOnly(move.to);
  if (toRead === "other") throw new Error(`${move.to} is a link or a folder`);
  let now = toRead;
  /** What was copied last time: a side whose hash differs was written since. */
  const before = record.files[move.id]?.sha;
  const remember = async (content: Buffer) => {
    if (record.files[move.id]?.sha === sha(content)) return;
    record.files[move.id] = { sha: sha(content) };
    await saveRecord(places.keysDir, record);
  };

  const copyIn = async (content: Buffer) => {
    if (now && !now.equals(content) && (move.id === "vault-key" || sha(now) !== before))
      await keepAside(places, move.id, now, warn);
    await point(`${move.id}:copy`);
    await writeWhole(move.to, content);
    await point(`${move.id}:copied`);
    const back = await readFileOnly(move.to);
    if (!Buffer.isBuffer(back) || !back.equals(content) || !valid(back)) {
      await fs.rm(move.to, { force: true });
      now = null;
      throw new Error("the copy didn't read back the same");
    }
    now = back;
    await remember(content);
    await point(`${move.id}:recorded`);
  };

  let kept = false;
  // 1. Copy in: the first time; when the keys' folder lost its copy or holds a broken one; and when the old file changed
  //    since the last start (an older version wrote it after a rollback, or `kinbot up` saved a new T3 token there).
  if (old && valid(old) && !(now && now.equals(old))) {
    const oldChanged = sha(old) !== before;
    const nowChanged = Boolean(now && before && sha(now) !== before && valid(now));
    if (!now || !valid(now)) await copyIn(old);
    else if (oldChanged && nowChanged) {
      // Both written since: the keys' folder's wins, and the other is never lost.
      await keepAside(places, move.id, old, warn);
      kept = true;
      warn(`[keys] ${move.from} and ${move.to} both changed since the last start; Kinbot uses ${move.to}.`);
    } else if (
      oldChanged &&
      before &&
      isolated &&
      !(move.id === "vault-key" && provesVault(old, places.vaultFile)) &&
      // The owner renews the T3 token there (docs, `t3 auth session issue`), and while it is kept the wrapper hides it.
      !(move.id === "t3-token" && mirror)
    ) {
      warn(`[keys] ${move.from} changed while bots are isolated; Kinbot keeps ${move.to}.`);
    } else if (oldChanged) {
      await copyIn(old);
      if (before) warn(`[keys] ${move.from} changed since the last start (an older version ran?); copied it in again.`);
    }
  }
  if (!now) return old || linked ? move.from : move.to; // nothing to move yet: made later, in the keys' folder
  if (!valid(now)) return move.to; // the only copy there is: whatever reads it says what is wrong
  const current: Buffer = now;

  // 2. While an older version can come back, the old file stays equal to the new one; the record follows, so a cut
  //    between the two is told apart from an older version writing it.
  if (mirror) {
    if (old ? !old.equals(current) : linked || !existingOnly) {
      if (old && !kept && sha(old) !== before) await keepAside(places, move.id, old, warn);
      if (linked) stale.push(move.from);
      else {
        await point(`${move.id}:mirror`);
        try {
          await writeInPlace(move.from, current);
        } catch (error) {
          stale.push(move.from);
          warn(`[keys] Couldn't keep ${move.from} equal to ${move.to} (${message(error)}).`);
          return move.to;
        }
      }
    }
    await remember(current);
    return move.to;
  }

  // 3. Once none can, the old file goes: when it is the same, or a copy Kinbot made that was replaced since. Never on the
  //    start that copied it: the copy has to be there, and good, a start later. And only while the vault opens with the key
  //    in the keys' folder, read again here; a vault key with no vault to prove it stays.
  await remember(current);
  if (old && before && (!sure() || (move.id === "vault-key" && !existsSync(places.vaultFile)))) {
    if (!sure()) warn(`[keys] The vault doesn't open with ${places.vaultKeyFile}, so Kinbot keeps ${move.from}.`);
    return move.to;
  }
  if (old && !linked && before && (old.equals(current) || sha(old) === before)) {
    const again = await readFileOnly(move.from);
    if (Buffer.isBuffer(again) && again.equals(old)) {
      await point(`${move.id}:drop`);
      await fs.rm(move.from, { force: true });
      await syncDir(path.dirname(move.from));
      warn(`[keys] ${move.from} is gone; Kinbot keeps it in ${move.to} only.`);
    }
  }
  return move.to;
}

export const envLine = (key: string) => new RegExp(`^[ \\t]*${key}[ \\t]*=.*(?:\\r?\\n|$)`, "gm");

/**
 * (Once no older version can come back.) Moves the secrets set in `.env` into `secrets.env` in the keys' folder, and points
 * a T3_TOKEN_FILE that named Kinbot's old copy at the new one. `.env` is rewritten whole only after `secrets.env` has them:
 * without its secrets, a session that sees the new `.env` sees nothing it shouldn't. `write` writes `.env` the way the CLI does.
 */
export async function moveEnvSecrets(
  places: KeyPlaces,
  {
    write,
    warn = (line) => console.warn(line),
  }: { write: (file: string, text: string) => Promise<void>; warn?: (line: string) => void },
) {
  const text = await fs.readFile(places.envFile, "utf8").catch(() => null);
  if (text === null) return;
  const values = parseEnv(text);
  // An empty line holds nothing: it stays, and still wins there.
  const secrets = SECRET_ENV_KEYS.filter((key) => values[key]);
  const oldT3 = path.join(places.kinbotHome, "t3-token");
  const repoint =
    places.t3TokenFile !== null && values.T3_TOKEN_FILE !== undefined && same(values.T3_TOKEN_FILE, oldT3)
      ? places.t3TokenFile
      : null;
  if (!secrets.length && !repoint) return;
  if (secrets.length) {
    const kept = parseEnv((await fs.readFile(places.secretsEnvFile, "utf8").catch(() => "")) || "");
    for (const key of secrets) kept[key] = values[key];
    const body = Object.entries(kept)
      .filter(([key]) => (SECRET_ENV_KEYS as readonly string[]).includes(key))
      .map(([key, value]) => `${key}=${value}\n`)
      .join("");
    const file = places.secretsEnvFile;
    await writeWhole(
      file,
      `# Kinbot's secrets, moved out of ${places.envFile}. A line set there again wins, and moves here at the next start.\n${body}`,
    );
    const back = parseEnv(await fs.readFile(file, "utf8"));
    if (secrets.some((key) => back[key] !== values[key])) throw new Error(`${file} didn't read back the same`);
  }
  let next = text;
  for (const key of secrets) next = next.replace(envLine(key), "");
  if (secrets.length) {
    const moved = new Set([...markedIn(values), ...secrets]);
    next = next.replace(envLine(SECRETS_MARK), "");
    next += `${next && !next.endsWith("\n") ? "\n" : ""}${SECRETS_MARK}=${[...moved].join(",")}\n`;
  }
  if (repoint) next = next.replace(envLine("T3_TOKEN_FILE"), `T3_TOKEN_FILE=${repoint}\n`);
  await write(places.envFile, next);
  if (secrets.length) warn(`[keys] Moved ${secrets.join(", ")} from ${places.envFile} to ${places.secretsEnvFile}.`);
}

/**
 * The other way, before a version that may not know `secrets.env` is installed (`kinbot update <older> --allow-downgrade`):
 * the secrets go back to `.env`, so the password it closes the app with is still set there. Returns `.env`'s new text, or
 * null when nothing is missing from it.
 */
export function envWithSecrets(places: KeyPlaces, others: Record<string, string> = {}): string | null {
  let text = "";
  try {
    text = readFileSync(places.envFile, "utf8");
  } catch {}
  const set = parseEnv(text);
  const missing = Object.entries({ ...readSecretsEnv(places.secretsEnvFile), ...others }).filter(
    ([key]) => set[key] === undefined,
  );
  if (!missing.length) return null;
  return `${text}${text && !text.endsWith("\n") ? "\n" : ""}${missing.map(([key, value]) => `${key}=${value}\n`).join("")}`;
}

const isSecret = (key: string) => (SECRET_ENV_KEYS as readonly string[]).includes(key);
const markedIn = (values: Record<string, string>) => (values[SECRETS_MARK] ?? "").split(/[\s,]+/).filter(isSecret);

/**
 * Why Kinbot must stay closed, in words that say how to fix it, or null: `.env` says secrets moved to the keys' folder, and
 * `env` (the process's, filled from `.env` and then from `secrets.env`) doesn't have them all. Without them an install whose
 * password was one of them would open for anyone. A line set in `.env` again, even an empty one, counts.
 */
export function secretsProblem(places: KeyPlaces, env: Record<string, string | undefined>): string | null {
  const file = places.secretsEnvFile;
  let why = `${file} is missing, or lines are missing from it`;
  let needed: string[] = [];
  try {
    readFileSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      why = `${file} can't be read (${message(error)})`;
      needed = ["BOT_PASSWORD"];
    }
  }
  let text = "";
  try {
    text = readFileSync(places.envFile, "utf8");
  } catch {}
  const marked = markedIn(parseEnv(text));
  if (marked.length) needed = marked;
  const lost = needed.filter((key) => env[key] === undefined);
  if (!lost.length) return null;
  return `Kinbot stays closed: ${why}, and it holds the secrets that were in ${places.envFile} (${lost.join(", ")}). To fix it, put that file back from a backup, or run \`chmod 600 ${file}\` if it is there, then restart Kinbot. With no backup, add ${lost
    .map((key) =>
      key === "BOT_PASSWORD"
        ? "`BOT_PASSWORD=<a new password>`"
        : key === "T3_TOKEN"
          ? "`T3_TOKEN=<your T3 Code token>`"
          : `\`${key}=\``,
    )
    .join(" and ")} to ${places.envFile}, each on a line of its own, and restart Kinbot: what is there always wins.`;
}

/** The secrets `secrets.env` holds, for the settings `.env` and the environment don't set. */
export function readSecretsEnv(file: string): Record<string, string> {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return {};
  }
  const values = parseEnv(text);
  return Object.fromEntries(Object.entries(values).filter(([key]) => isSecret(key)));
}

const readLinkOrNull = (file: string) => {
  try {
    return readlinkSync(file);
  } catch {
    return null;
  }
};
const sameDisk = (a: string, b: string) => {
  try {
    return statSync(a).dev === statSync(b).dev;
  } catch {
    return false;
  }
};
const realOrNull = (file: string) => {
  try {
    return realpathSync(file);
  } catch {
    return null;
  }
};

/**
 * Whether `kinbot rollback` (or an update that fails its check) could start a version that reads the old files, or one is
 * already being started: a rollback points `current` at the older version and then removes `previous`, while this version may
 * still be starting, so they are read the other way round. Records this version first. Only an installed runtime can tell:
 * a copy run from elsewhere (a checkout, a container) keeps them for good. So does a data folder on another disk than the
 * keys' folder: the home may be thrown away (a container, a VPS rebuilt from its data volume), and the data folder must
 * still open its own vault then.
 */
export async function rollbackReachesOldLayout({
  keysDir,
  runtimeHome,
  packageRoot,
}: {
  keysDir: string;
  /** The KINBOT_HOME that has `runtime/` (a profile's gateway runs from the default one's). */
  runtimeHome: string;
  packageRoot: string;
}): Promise<boolean> {
  if (keptForGood({ keysDir, runtimeHome, packageRoot })) return true;
  const self = realpathSync(packageRoot);
  const runtime = path.join(runtimeHome, "runtime");
  const record = await readRecord(keysDir);
  if (!record.versions.includes(self)) {
    record.versions = [...record.versions, self].slice(-20);
    await saveRecord(keysDir, record);
  }
  const pointed = (name: string) => {
    const link = readLinkOrNull(path.join(runtime, name));
    return link === null ? null : (realOrNull(path.resolve(runtime, link)) ?? "nowhere");
  };
  const previous = pointed("previous");
  const current = pointed("current");
  if (current !== self) return true;
  return previous !== null && !record.versions.includes(previous);
}

/** A copy that isn't an installed runtime, or whose data folder is on another disk: it keeps the old copies for good. */
function keptForGood({
  keysDir,
  runtimeHome,
  packageRoot,
}: {
  keysDir: string;
  runtimeHome: string;
  packageRoot: string;
}) {
  const versions = realOrNull(path.join(runtimeHome, "runtime", "versions"));
  const self = realOrNull(packageRoot);
  return !sameDisk(keysDir, runtimeHome) || !versions || !self || path.dirname(self) !== versions;
}

/**
 * What becomes of the old copies now. `always`: they stay for good. `kept`: an older version can come back. `changing`: an
 * update, a rollback or an import is running, or stopped part way. `waiting`: none can, and they go after `until`. `go`:
 * none could for seven days.
 */
export type OldCopies = { state: "always" | "kept" | "changing" | "go" } | { state: "waiting"; until: number };

const quietly = () => {};
export async function oldCopies(
  where: { keysDir: string; runtimeHome: string; packageRoot: string; osHome: string },
  now = Date.now(),
): Promise<OldCopies> {
  if (keptForGood(where)) return { state: "always" };
  const { keysDir, runtimeHome } = where;
  const marker = findMarker(where.osHome);
  const changing =
    isActive(readRun(runtimeHome, quietly)) ||
    existsSync(lockFile(runtimeHome)) ||
    (marker !== null && marker.status !== "done" && marker.status !== "rolled-back");
  if (await rollbackReachesOldLayout(where)) {
    await restartKeeping(keysDir);
    return { state: "kept" };
  }
  if (changing) return { state: "changing" };
  const record = await readRecord(keysDir);
  const running = record.since !== undefined && record.since <= now;
  const since = running ? record.since! : now;
  const days = running ? record.days! : [];
  const today = new Date(now).toISOString().slice(0, 10);
  if (!running || !days.includes(today)) {
    if (days.length < KEEP_DAYS + 1) days.push(today);
    await saveRecord(keysDir, { ...record, since, days });
  }
  // Seven days passed, and Kinbot ran on seven of them: a clock that jumped doesn't count as a week.
  const until = Math.max(since + KEEP_DAYS * DAY, now + (KEEP_DAYS - days.length) * DAY);
  return now >= until ? { state: "go" } : { state: "waiting", until };
}

/** How `settleKeys` treats the old files in each state. */
export const settleAs = (copies: OldCopies): Pick<SettleOptions, "mirror" | "existingOnly"> => ({
  mirror: copies.state !== "go",
  existingOnly: copies.state === "waiting" || copies.state === "changing",
});

/** Starts the seven days again: an older version can come back, or the old copies were just put back for one. */
export async function restartKeeping(keysDir: string) {
  const { since, days: _, ...record } = await readRecord(keysDir);
  if (since !== undefined) await saveRecord(keysDir, record);
}

/** Whether something a backup of the data folder alone would lose is still there too: the vault key, or a secret in `.env`. */
export function oldCopiesHeld(places: KeyPlaces): boolean {
  if (places.moves.some((move) => move.id === "vault-key" && existsSync(move.from))) return true;
  try {
    return Object.keys(parseEnv(readFileSync(places.envFile, "utf8"))).some(isSecret);
  } catch {
    return false;
  }
}

/**
 * A vault with no key beside it: the data folder may have moved (KINBOT_HOME elsewhere), and the key stayed in the keys'
 * folder of its old path. Looks in every install's keys' folder for one that opens this vault, and copies it in.
 */
export async function findMovedVaultKey(places: KeyPlaces, warn: (line: string) => void = console.warn) {
  const move = places.moves.find((entry) => entry.id === "vault-key");
  if (!move || existsSync(move.to) || existsSync(move.from) || !existsSync(places.vaultFile)) return false;
  const root = path.dirname(places.keysDir);
  for (const install of await fs.readdir(root).catch(() => [] as string[])) {
    const candidate = path.join(root, install, "vault-key");
    if (candidate === move.to) continue;
    const content = await readFileOnly(candidate).catch(() => null);
    if (!Buffer.isBuffer(content) || !provesVault(content, places.vaultFile)) continue;
    await writeWhole(move.to, content);
    warn(`[keys] The vault key wasn't beside this data folder; found it in ${candidate} and copied it to ${move.to}.`);
    return true;
  }
  return false;
}
