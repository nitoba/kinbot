// "Replace the keys a bot could have copied" (Settings › Isolation, docs/design/ISOLATION.md).
// A bot that ran with isolation off could have copied the vault key and the tokens Kinbot issues. This module swaps them
// for new ones and never leaves the vault unreadable:
//
//   1. stage   journal "staging"; every file sealed with the vault key is opened with the old key and sealed again with a
//              new one; each new copy is read back and compared; old contents are copied to `prev/`. Nothing real changed.
//   2. staged  journal "staged": the new vault key, the new tokens and the compare are on disk (in `next/`).
//   3. swap    journal "swapping"; each file is replaced by temp file + rename (atomic), the vault key last. Every step is
//              idempotent: what is on disk tells whether a step is old or new.
//   4. check   the vault and the other sealed files are opened with the key now on disk and compared with what they held.
//   5. commit  journal "committed"; `next/` and `prev/` (which hold the OLD secrets) are deleted; the journal goes last.
//
// The journal and the staging copies live in `dir`, inside the keys' folder (hidden from bots, owner-only). The journal
// holds only hashes: every secret value is in a file of `next/` or `prev/`, and both go on every way out. A crash at any
// point is finished by `recover()` when the gateway starts, and again before the next run: before "swapping" everything is
// undone (nothing real had changed); from "swapping" on it rolls forward, and rolls back if that fails; a "committed"
// journal (the checks had passed) only has its leftovers deleted. `recover()` writes nowhere but to the files it was told
// about (`files`, the sealed files, the vault key): a journal that names another is refused and deleted.
import { createHash, randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { parseEnv } from "./fork-env.mts";
import { writeUserFile } from "./fork-safe-write.mts";
import { decrypt, encrypt, type VaultEnvelope } from "./vault.mts";

/**
 * A file sealed with the vault key. `at` says where its envelope is: the whole file (the vault, the transcription key), or
 * the `sealed` field of a JSON file that keeps other things beside it (the room router, the voice service).
 */
export type Sealed = { id: string; label: string; file: string; at?: "file" | "sealed" };
/** A token Kinbot issues, and where it lives: a file of its own, or a `KEY=value` line in the `.env`. */
export type TokenTarget = {
  id: string;
  label: string;
  where: { file: string } | { env: string; file: string };
};

export type StepId = "check" | "swap" | "bots" | "webhook" | "t3";
export type StepState = "pending" | "running" | "done" | "partial" | "skipped" | "failed" | "rolled-back";
export type Step = { id: StepId; label: string; state: StepState; detail?: string };

export type Outcome = {
  /**
   * done: replaced. failed: it didn't start or check out, nothing was changed. rolled-back: it had begun, and everything
   * was put back (the vault still opens with the old key).
   */
  result: "done" | "rolled-back" | "failed";
  at: string;
  steps: Step[];
  error?: string;
  /**
   * Something is left on disk that `recover()` deals with at the next start or run. "undo": a half-done replacement that
   * couldn't be undone. "cleanup": the keys are replaced, and the working copies (with the old keys) couldn't be deleted.
   */
  needsRecovery?: "undo" | "cleanup";
  /** What the vault held, as a count. */
  vaultItems?: number;
};

type Phase = "staging" | "staged" | "swapping" | "committed";
const PHASES: readonly Phase[] = ["staging", "staged", "swapping", "committed"];
type FileOp = {
  id: string;
  kind: "file";
  role: "sealed" | "token" | "key" | "mask";
  target: string;
  mode: number;
  prevSha: string;
  nextSha: string;
};
/** A `KEY=value` line of an env file. The values are in `next/<id>` and `prev/<id>`, never here. */
type EnvOp = { id: string; kind: "env"; role: "token"; file: string; key: string; prevSha: string; nextSha: string };
type Op = FileOp | EnvOp;
type Journal = {
  id: string;
  startedAt: string;
  phase: Phase;
  ops: Op[];
  vaultItems: number;
};

/** The only env lines a journal may name. */
const ENV_KEYS: readonly string[] = ["BOT_MCP_TOKEN", "KINBOT_WEBHOOK_TOKEN"];

/** A stop that is not a failure: nothing is tidied up, as if the process was killed there. For tests only. */
export class Killed extends Error {}

export const T3_NOTE = (tokenFile: string) =>
  `Kinbot can't replace T3 Code's own token from here. To do it by hand, run "t3 auth session issue --ttl 365d --label kinbot --token-only" and save what it prints in ${tokenFile}. Then restart Kinbot and revoke the old one ("t3 auth session list", then "t3 auth session revoke <id>").`;

const sha = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
/** What a file that isn't there hashes to: a step that creates a file starts from it. */
const EMPTY_SHA = sha("");
const newToken = () => randomBytes(32).toString("hex");
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const HASH = /^[0-9a-f]{64}$/;
const ID = /^[a-z][a-z0-9-]{0,40}$/;

/** Writes `file` whole: a new temp file beside it, flushed, then renamed over it. A link at the name is replaced. */
async function put(file: string, content: Buffer | string, mode = 0o600) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  const handle = await fs.open(temp, "wx", mode);
  try {
    await handle.writeFile(content);
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await fs.rename(temp, file);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

const readOrNull = (file: string) =>
  fs.readFile(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });

const envValue = (text: string, key: string) => parseEnv(text)[key];
const withEnvValue = (text: string, key: string, value: string) => {
  const pattern = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=.*$`, "m");
  return pattern.test(text)
    ? text.replace(pattern, `${key}=${value}`)
    : `${text}${text && !text.endsWith("\n") ? "\n" : ""}${key}=${value}\n`;
};

/** `old` is what the step replaces, `new` what it wrote. Anything else was changed by something else. */
async function stateOf(op: Op): Promise<"old" | "new" | "other"> {
  if (op.kind === "file") {
    const current = await readOrNull(op.target);
    const digest = current ? sha(current) : EMPTY_SHA;
    return digest === op.nextSha ? "new" : digest === op.prevSha ? "old" : "other";
  }
  const current = await readOrNull(op.file);
  const value = current ? envValue(current.toString("utf8"), op.key) : undefined;
  const digest = value === undefined ? "" : sha(value);
  return digest === op.nextSha ? "new" : digest === op.prevSha ? "old" : "other";
}

const sealedItems = (payload: { items?: unknown }) => (Array.isArray(payload.items) ? payload.items.length : 0);

/** The envelope a sealed file holds, or null when it holds none (a router with no setup yet). */
function envelopeIn(text: string, at: Sealed["at"]): VaultEnvelope | null {
  const parsed = JSON.parse(text) as Record<string, unknown> | null;
  if (at !== "sealed") return parsed as unknown as VaultEnvelope;
  const sealed = parsed && typeof parsed === "object" ? parsed.sealed : null;
  return sealed && typeof sealed === "object" ? (sealed as VaultEnvelope) : null;
}

/** `text` with its envelope replaced by `envelope`, and everything beside it kept as it was. */
function withEnvelope(text: string, at: Sealed["at"], envelope: VaultEnvelope): string {
  if (at !== "sealed") return JSON.stringify(envelope) + (text.endsWith("\n") ? "\n" : "");
  return JSON.stringify({ ...(JSON.parse(text) as object), sealed: envelope }, null, 2) + "\n";
}

/** What a sealed file holds with `key`, or null when it holds nothing sealed. */
async function open(file: string, at: Sealed["at"], key: Buffer) {
  const envelope = envelopeIn(await fs.readFile(file, "utf8"), at);
  return envelope ? decrypt(key, envelope) : null;
}

const stepsOf = (journal: Journal | null, result: Outcome["result"], failed?: string): Step[] => {
  const had = (id: string) => !!journal?.ops.some((op) => op.id === id);
  const done = result === "done";
  const bad = result === "failed" ? "failed" : "rolled-back";
  const hadKey = had("key");
  return [
    {
      id: "check",
      label: "Check the new vault opens",
      state: result === "failed" && !journal?.ops.length ? "failed" : "done",
      ...(result === "failed" && failed ? { detail: failed } : {}),
    },
    {
      id: "swap",
      label: "Switch to the new key",
      state: !hadKey && done ? "skipped" : done ? "done" : result === "failed" ? "pending" : bad,
      ...(!hadKey && done ? { detail: "There is no vault key yet, so there was none to replace." } : {}),
    },
    {
      id: "bots",
      label: "Give bots their new keys",
      state: done ? (had("bot-token") ? "done" : "skipped") : result === "failed" ? "pending" : bad,
    },
    {
      id: "webhook",
      label: "Replace the webhook key",
      state: done ? (had("webhook-token") ? "done" : "skipped") : result === "failed" ? "pending" : bad,
    },
    { id: "t3", label: "T3 Code's key", state: done ? "skipped" : "pending" },
  ];
};

/** A result whose leftovers couldn't be deleted. */
const leftover = (journal: Journal | null, at: string, error: unknown): Outcome => ({
  result: "done",
  at,
  steps: stepsOf(journal, "done"),
  vaultItems: journal?.vaultItems,
  needsRecovery: "cleanup",
  error: `The keys are replaced, but Kinbot couldn't delete the working copies that hold the old keys (${message(error)}). It deletes them when Kinbot starts, or when you try again.`,
});

export function createKeyRotation({
  dir,
  keyFile,
  sealed,
  files,
  maskKey,
  tokens,
  hold = (work) => work(),
  isolated = () => true,
  checkKeys,
  crashAt,
  now = () => new Date(),
}: {
  /** Where the journal and the staging copies are: in the keys' folder. */
  dir: string;
  keyFile: string;
  sealed: Sealed[];
  /** Every other file a run may write: the token files and the env file. `recover()` writes nowhere else. */
  files: string[];
  /**
   * The secret mask's key file (`mask-key.mts`) and what it holds for a vault key. When it isn't there, the replacement writes it
   * from the OLD vault key before the new one goes in, so it is never derived from the new one afterwards.
   */
  maskKey?: { file: string; content: (vaultKey: Buffer) => string };
  /** The tokens that can be replaced, asked when a run starts (a value set outside the settings file isn't in it). */
  tokens: () => TokenTarget[];
  /** Holds every writer of what is sealed (the vault's lock and the stores') while the files change, then makes them read again. */
  hold?: <T>(work: () => Promise<T>) => Promise<T>;
  /** Whether bots are isolated: it decides how a `.env` that is a link is written (`writeUserFile`). */
  isolated?: () => boolean;
  /** Throws when the keys' folder can't be trusted (a link a bot could swap). */
  checkKeys?: () => void;
  /** A test hook: called at each named point; throwing `Killed` there stops like a kill, anything else is a failure. */
  crashAt?: (point: string) => void | Promise<void>;
  now?: () => Date;
}) {
  const journalFile = path.join(dir, "journal.json");
  const lastFile = path.join(dir, "last.json");
  const stagedFile = (id: string) => path.join(dir, "next", id);
  const backupFile = (id: string) => path.join(dir, "prev", id);
  const point = async (name: string) => void (await crashAt?.(name));
  const sealedAt = (id: string) => sealed.find((item) => item.id === id);

  /** Why a journal can't be trusted to name what it writes, or null. Nothing reads a path from a journal that fails. */
  function problemWith(journal: unknown): string | null {
    const value = journal as Partial<Journal> | null;
    if (!value || typeof value !== "object" || !PHASES.includes(value.phase as Phase) || !Array.isArray(value.ops))
      return "it has no steps Kinbot knows";
    const known = new Set([keyFile, ...sealed.map((item) => item.file), ...files]);
    const seen = new Set<string>();
    for (const op of value.ops as Partial<Op>[]) {
      if (!op || typeof op.id !== "string" || !ID.test(op.id) || seen.has(op.id))
        return "a step has a name Kinbot doesn't use";
      seen.add(op.id);
      if (
        typeof op.prevSha !== "string" ||
        !HASH.test(op.prevSha) ||
        typeof op.nextSha !== "string" ||
        !HASH.test(op.nextSha)
      )
        return `step ${op.id} has no hashes`;
      if (op.kind === "env") {
        if (!ENV_KEYS.includes(String(op.key)) || !known.has(String(op.file)) || op.role !== "token")
          return `step ${op.id} names a file or a setting Kinbot doesn't write`;
      } else if (op.kind === "file") {
        const fileOp = op as Partial<FileOp>;
        const expected = fileOp.role === "key" ? keyFile : fileOp.role === "sealed" ? sealedAt(op.id)?.file : undefined;
        if (
          fileOp.role === "key"
            ? op.id !== "key"
            : fileOp.role === "sealed"
              ? !expected
              : fileOp.role === "mask"
                ? op.id !== "mask-key"
                : fileOp.role !== "token"
        )
          return `step ${op.id} isn't one Kinbot makes`;
        if (typeof fileOp.target !== "string" || (expected ? fileOp.target !== expected : !known.has(fileOp.target)))
          return `step ${op.id} names a file Kinbot doesn't write`;
      } else return `step ${op.id} isn't one Kinbot makes`;
    }
    return null;
  }

  const readJournal = async (): Promise<Journal | null | "damaged"> => {
    const raw = await readOrNull(journalFile);
    if (!raw) return null;
    try {
      return JSON.parse(raw.toString("utf8")) as Journal;
    } catch {
      // A journal cut off in its own write is from before the swap (it is replaced by rename): nothing real changed.
      return "damaged";
    }
  };
  const writeJournal = (journal: Journal) => put(journalFile, JSON.stringify(journal, null, 2) + "\n");

  async function writeOp(op: Op, direction: "next" | "prev") {
    const from = direction === "next" ? stagedFile(op.id) : backupFile(op.id);
    const wanted = direction === "next" ? op.nextSha : op.prevSha;
    const content = await fs.readFile(from);
    // A copy the disk damaged is never written over a good file.
    if (sha(content) !== wanted)
      throw new Error(`The ${direction === "next" ? "new" : "saved"} copy of ${op.id} is damaged.`);
    if (op.kind === "file" && op.role === "mask" && direction === "prev") return fs.rm(op.target, { force: true });
    if (op.kind === "file") return put(op.target, content, op.mode);
    const text = ((await readOrNull(op.file)) ?? Buffer.alloc(0)).toString("utf8");
    await writeUserFile(op.file, withEnvValue(text, op.key, content.toString("utf8")), {
      isolated: isolated(),
      warn: () => {},
    });
  }

  async function stage(): Promise<Journal> {
    await clean();
    await fs.mkdir(path.join(dir, "next"), { recursive: true, mode: 0o700 });
    await fs.mkdir(path.join(dir, "prev"), { recursive: true, mode: 0o700 });
    const journal: Journal = {
      id: randomBytes(6).toString("hex"),
      startedAt: now().toISOString(),
      phase: "staging",
      ops: [],
      vaultItems: 0,
    };
    await writeJournal(journal);
    await point("staging");
    const ops: Op[] = [];
    const oldKey = await readOrNull(keyFile);
    if (oldKey) {
      if (oldKey.length !== 32) throw new Error("The vault key file isn't a 32-byte key, so nothing was changed.");
      const newKey = randomBytes(32);
      await put(stagedFile("key"), newKey);
      for (const item of sealed) {
        const before = await readOrNull(item.file);
        if (!before) continue;
        const text = before.toString("utf8");
        let payload;
        try {
          const envelope = envelopeIn(text, item.at);
          if (!envelope) continue; // a router with usage counts and no setup: nothing is sealed in it
          payload = decrypt(oldKey, envelope);
        } catch {
          throw new Error(`${item.label} doesn't open with the current key, so nothing was changed.`);
        }
        if (item.id === "vault") journal.vaultItems = sealedItems(payload);
        const next = withEnvelope(text, item.at, encrypt(newKey, payload));
        await put(stagedFile(item.id), next);
        // Read back: the new copy must open with the new key and hold exactly what the old one held, and the rest of the
        // file (what sits beside the seal) must be what it was.
        const again = await open(stagedFile(item.id), item.at, newKey);
        const beside = (value: string) => (item.at === "sealed" ? { ...JSON.parse(value), sealed: null } : null);
        if (
          JSON.stringify(again) !== JSON.stringify(payload) ||
          JSON.stringify(beside(next)) !== JSON.stringify(beside(text))
        )
          throw new Error(`${item.label} didn't read back the same with the new key, so nothing was changed.`);
        await put(backupFile(item.id), before);
        ops.push({
          id: item.id,
          kind: "file",
          role: "sealed",
          target: item.file,
          mode: 0o600,
          prevSha: sha(before),
          nextSha: sha(next),
        });
      }
    }
    // The tokens are replaced with or without a vault key.
    for (const target of tokens()) {
      const value = newToken();
      if ("env" in target.where) {
        const text = ((await readOrNull(target.where.file)) ?? Buffer.alloc(0)).toString("utf8");
        const prev = envValue(text, target.where.env);
        if (prev === undefined) continue;
        await put(stagedFile(target.id), value);
        await put(backupFile(target.id), prev);
        ops.push({
          id: target.id,
          kind: "env",
          role: "token",
          file: target.where.file,
          key: target.where.env,
          prevSha: sha(prev),
          nextSha: sha(value),
        });
        continue;
      }
      const before = await readOrNull(target.where.file);
      if (!before) continue;
      const next = `${value}\n`;
      await put(stagedFile(target.id), next);
      await put(backupFile(target.id), before);
      ops.push({
        id: target.id,
        kind: "file",
        role: "token",
        target: target.where.file,
        mode: 0o600,
        prevSha: sha(before),
        nextSha: sha(next),
      });
    }
    if (oldKey) {
      const newKey = await fs.readFile(stagedFile("key"));
      if (maskKey && (await readOrNull(maskKey.file)) === null) {
        const content = maskKey.content(oldKey);
        await put(stagedFile("mask-key"), content);
        await put(backupFile("mask-key"), "");
        ops.push({
          id: "mask-key",
          kind: "file",
          role: "mask",
          target: maskKey.file,
          mode: 0o600,
          prevSha: EMPTY_SHA,
          nextSha: sha(content),
        });
      }
      await put(backupFile("key"), oldKey);
      // The key goes last: until it does, the files sealed with the new one can only be undone or finished.
      ops.push({
        id: "key",
        kind: "file",
        role: "key",
        target: keyFile,
        mode: 0o600,
        prevSha: sha(oldKey),
        nextSha: sha(newKey),
      });
    }
    journal.ops = ops;
    journal.phase = "staged";
    await writeJournal(journal);
    await point("staged");
    return journal;
  }

  /** Every new file and token is in place and the sealed files open with the key on disk. */
  async function verifyDisk(journal: Journal) {
    for (const op of journal.ops) {
      if ((await stateOf(op)) !== "new") throw new Error(`${op.id} isn't the new value on disk after the swap.`);
    }
    const key = await readOrNull(keyFile);
    if (!key) return;
    for (const op of journal.ops) {
      if (op.kind === "file" && op.role === "sealed") await open(op.target, sealedAt(op.id)?.at, key);
    }
  }

  /** `verifyDisk`, and each sealed file holds exactly what it held before (read from the saved copy). */
  async function verify(journal: Journal) {
    await verifyDisk(journal);
    const key = await readOrNull(keyFile);
    if (!key) return;
    const oldKey = await fs.readFile(backupFile("key"));
    for (const op of journal.ops) {
      if (op.kind !== "file" || op.role !== "sealed") continue;
      const item = sealedAt(op.id)!;
      const before = decrypt(oldKey, envelopeIn(await fs.readFile(backupFile(op.id), "utf8"), item.at)!);
      if (JSON.stringify(await open(item.file, item.at, key)) !== JSON.stringify(before))
        throw new Error(`${item.label} doesn't hold the same after the swap.`);
    }
  }

  async function swap(journal: Journal) {
    journal.phase = "swapping";
    await writeJournal(journal);
    await point("swapping");
    for (const op of journal.ops) {
      const state = await stateOf(op);
      if (state === "other") throw new Error(`${op.id} was changed by something else while the keys were replaced.`);
      if (state === "old") await writeOp(op, "next");
      await point(`applied:${op.id}`);
    }
  }

  /** Puts back what the swap changed, key first. Throws when a file can't be put back. */
  async function undo(journal: Journal) {
    for (const op of journal.ops.toReversed()) {
      const state = await stateOf(op);
      if (state === "new") await writeOp(op, "prev");
      await point(`undone:${op.id}`);
    }
    // What the owner changed meanwhile stays as it is; every sealed file must open with the key now on disk.
    const key = await readOrNull(keyFile);
    if (key) {
      for (const op of journal.ops) {
        if (op.kind === "file" && op.role === "sealed") await open(op.target, sealedAt(op.id)?.at, key);
      }
    }
  }

  /** Deletes everything in `dir` but the last result: the staging copies (old secrets included), strays, and the journal last. */
  async function clean() {
    await fs.rm(path.join(dir, "next"), { recursive: true, force: true });
    await fs.rm(path.join(dir, "prev"), { recursive: true, force: true });
    const rest = await fs.readdir(dir).catch(() => [] as string[]);
    for (const name of rest) {
      if (name !== "last.json" && name !== "journal.json")
        await fs.rm(path.join(dir, name), { recursive: true, force: true });
    }
    await fs.rm(journalFile, { force: true });
  }

  /** The checks passed: say so, then delete the working copies. A failure here is reported, never hidden. */
  async function finish(journal: Journal) {
    journal.phase = "committed";
    await writeJournal(journal);
    await point("committed");
    await clean();
    await point("cleaned");
  }

  /** What a recovery that finished a swap learned: the old and new value of each token, kept until the gateway takes them. */
  let recovered: { old: Record<string, string>; fresh: Record<string, string> } | null = null;
  /** Reads the old and new value of each token from the working copies, if they are still there (a clean-up may have gone part way). */
  async function harvest(journal: Journal) {
    const old: Record<string, string> = {};
    const fresh: Record<string, string> = {};
    for (const op of journal.ops) {
      if (op.role !== "token") continue;
      const before = await readOrNull(backupFile(op.id));
      const after = await readOrNull(stagedFile(op.id));
      if (before) old[op.id] = before.toString("utf8").trim();
      if (after) fresh[op.id] = after.toString("utf8").trim();
    }
    recovered = { old, fresh };
  }

  async function remember(outcome: Outcome) {
    await put(lastFile, JSON.stringify(outcome, null, 2) + "\n").catch(() => {});
  }

  /** Finishes or undoes a run a crash left half done. Returns what it did, or null when there was nothing to do. */
  async function recover(): Promise<Outcome | null> {
    const found = await readJournal();
    if (!found) return null;
    const at = now().toISOString();
    const journal = found === "damaged" ? null : found;
    try {
      if (!journal) {
        await clean();
        const outcome: Outcome = {
          result: "failed",
          at,
          steps: stepsOf(null, "failed", "The saved steps were cut off."),
          error: "A replacement was cut off before it changed anything, and its notes were deleted.",
        };
        await remember(outcome);
        return outcome;
      }
      const problem = problemWith(journal);
      if (problem) {
        // Never acted on: it could name a file the replacement doesn't own.
        await clean();
        const outcome: Outcome = {
          result: "failed",
          at,
          steps: stepsOf(null, "failed", `The saved steps weren't Kinbot's: ${problem}.`),
          error: `Kinbot found notes of a replacement it can't trust (${problem}) and deleted them without acting on them.`,
        };
        await remember(outcome);
        return outcome;
      }
      if (journal.phase === "staging" || journal.phase === "staged") {
        await undo(journal);
        await clean();
        const outcome: Outcome = {
          result: "failed",
          at,
          steps: stepsOf(journal, "failed", "Kinbot was stopped before it changed anything."),
          error: "Kinbot was stopped before it changed anything.",
        };
        await remember(outcome);
        return outcome;
      }
      if (journal.phase === "committed") {
        // The checks passed before this was written: only the leftovers are deleted. A disk that has changed since is not this run's.
        await harvest(journal).catch(() => {});
        try {
          await clean();
        } catch (error) {
          if (error instanceof Killed) throw error;
          return leftover(journal, at, error);
        }
        const outcome: Outcome = {
          result: "done",
          at,
          steps: stepsOf(journal, "done"),
          vaultItems: journal.vaultItems,
        };
        await remember(outcome);
        return outcome;
      }
      try {
        await swap(journal);
        await verify(journal);
        await harvest(journal).catch(() => {});
        try {
          await finish(journal);
        } catch (error) {
          if (error instanceof Killed) throw error;
          return leftover(journal, at, error);
        }
        const outcome: Outcome = {
          result: "done",
          at,
          steps: stepsOf(journal, "done"),
          vaultItems: journal.vaultItems,
        };
        await remember(outcome);
        return outcome;
      } catch (error) {
        if (error instanceof Killed) throw error;
        await undo(journal);
        await clean();
        const outcome: Outcome = {
          result: "rolled-back",
          at,
          steps: stepsOf(journal, "rolled-back"),
          error: message(error),
        };
        await remember(outcome);
        return outcome;
      }
    } catch (error) {
      if (error instanceof Killed) throw error;
      return {
        result: "failed",
        at,
        steps: stepsOf(journal, "failed", message(error)),
        error: `Kinbot couldn't finish undoing a half-done replacement: ${message(error)}`,
        needsRecovery: "undo",
      };
    }
  }

  /** The new value of each token the run staged, read before the staging copies go. */
  async function freshTokens(journal: Journal) {
    const fresh: Record<string, string> = {};
    for (const op of journal.ops) {
      if (op.role === "token") fresh[op.id] = (await fs.readFile(stagedFile(op.id), "utf8")).trim();
    }
    return fresh;
  }

  /** Replaces the keys. `fresh` holds the new value of each token, for the gateway to switch to in memory. */
  async function run(): Promise<{ outcome: Outcome; fresh: Record<string, string> }> {
    const at = now().toISOString();
    const result = (outcome: Outcome, fresh: Record<string, string> = {}) => ({ outcome, fresh });
    try {
      checkKeys?.();
      return await hold(async () => {
        const stuck = await recover();
        if (stuck?.needsRecovery === "undo") return result(stuck);
        let staged: Journal;
        try {
          staged = await stage();
        } catch (error) {
          if (error instanceof Killed) throw error;
          await clean().catch(() => {});
          const outcome: Outcome = {
            result: "failed",
            at,
            steps: stepsOf(null, "failed", message(error)),
            error: message(error),
          };
          await remember(outcome);
          return result(outcome);
        }
        let fresh: Record<string, string>;
        try {
          await swap(staged);
          await verify(staged);
          fresh = await freshTokens(staged);
        } catch (error) {
          if (error instanceof Killed) throw error;
          try {
            await undo(staged);
            await clean();
          } catch (hard) {
            if (hard instanceof Killed) throw hard;
            return result({
              result: "failed",
              at,
              steps: stepsOf(staged, "failed", message(hard)),
              error: `The replacement failed (${message(error)}) and Kinbot couldn't undo it (${message(hard)}). It tries again when Kinbot starts.`,
              needsRecovery: "undo",
            });
          }
          const outcome: Outcome = {
            result: "rolled-back",
            at,
            steps: stepsOf(staged, "rolled-back"),
            error: message(error),
          };
          await remember(outcome);
          return result(outcome);
        }
        // Verified: from here the new keys stand, whatever the clean-up does.
        try {
          await finish(staged);
        } catch (error) {
          if (error instanceof Killed) throw error;
          const outcome = leftover(staged, at, error);
          await remember(outcome);
          return result(outcome, fresh);
        }
        const outcome: Outcome = { result: "done", at, steps: stepsOf(staged, "done"), vaultItems: staged.vaultItems };
        await remember(outcome);
        return result(outcome, fresh);
      });
    } catch (error) {
      if (error instanceof Killed) throw error;
      const outcome: Outcome = {
        result: "failed",
        at,
        steps: stepsOf(null, "failed", message(error)),
        error: message(error),
      };
      await remember(outcome);
      return result(outcome);
    }
  }

  return {
    run,
    recover,
    /** The old and new tokens of a recovery that finished a swap (once), for the gateway to remember the old ones and show the webhook key. */
    takeRecovery: () => {
      const found = recovered;
      recovered = null;
      return found;
    },
    /** Saves what a run reports, once the gateway has added what happened after the files changed. */
    save: remember,
    /** A journal is on disk: a run was cut off, or undoing it failed. */
    pending: async () => (await readOrNull(journalFile)) !== null,
    /** What the last run did, without any secret in it. */
    last: async (): Promise<Outcome | null> => {
      try {
        return JSON.parse((await fs.readFile(lastFile, "utf8")) || "null") as Outcome | null;
      } catch {
        return null;
      }
    },
  };
}

export type KeyRotation = ReturnType<typeof createKeyRotation>;
