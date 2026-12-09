// fork (#165): "Replace the keys a bot could have copied" (Settings › Isolation, docs/design/ISOLATION.md).
// A bot that ran with isolation off could have copied the vault key and the tokens Kinbot issues. This module swaps them
// for new ones and never leaves the vault unreadable:
//
//   1. stage   journal "staging"; every file sealed with the vault key is opened with the old key and sealed again with a
//              new one; each new copy is read back and compared; old contents are copied to `prev/`. Nothing real changed.
//   2. staged  journal "staged": the new vault key, the new tokens and the compare are on disk.
//   3. swap    journal "swapping"; each file is replaced by temp file + rename (atomic), the vault key last. Every step is
//              idempotent: what is on disk tells whether a step is old or new.
//   4. check   the vault and the other sealed files are opened with the key now on disk and compared with what they held.
//   5. commit  journal "committed"; the staging copies (which hold the OLD secrets) are deleted; the journal goes last.
//
// The journal and the staging copies live in `dir`, inside the keys' folder (hidden from bots, owner-only). A crash at any
// point is finished by `recover()` when the gateway starts, and again before the next run: before "swapping" everything is
// undone (nothing real had changed); from "swapping" on it rolls forward, and rolls back if that fails. No secret is
// returned from here except the new webhook key, once, in the outcome of the run that made it.
import { createHash, randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { parseEnv } from "./fork-env.mts";
import { writeUserFile } from "./fork-safe-write.mts";
import { decrypt, encrypt, type VaultEnvelope } from "./vault.mts";

/** A file sealed with the vault key (the vault, the transcription key, the room router, the voice service). */
export type Sealed = { id: string; label: string; file: string };
/** A token Kinbot issues, and where it lives: a file of its own, or a `KEY=value` line in the `.env`. */
export type TokenTarget = {
  id: string;
  label: string;
  where: { file: string } | { env: string; file: string };
};

export type StepId = "check" | "swap" | "bots" | "webhook" | "t3";
export type StepState = "pending" | "running" | "done" | "skipped" | "failed" | "rolled-back";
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
  /** The journal is still on disk, because undoing failed: `recover()` runs again at the next start or run. */
  needsRecovery?: boolean;
  /** What the vault held, as a count. */
  vaultItems?: number;
};

type Phase = "staging" | "staged" | "swapping" | "committed";
type FileOp = {
  id: string;
  kind: "file";
  role: "sealed" | "token" | "key";
  target: string;
  mode: number;
  prevSha: string;
  nextSha: string;
};
type EnvOp = { id: string; kind: "env"; role: "token"; file: string; key: string; prev: string; next: string };
type Op = FileOp | EnvOp;
type Journal = {
  id: string;
  startedAt: string;
  phase: Phase;
  ops: Op[];
  vaultItems: number;
};

/** A stop that is not a failure: nothing is tidied up, as if the process was killed there. For tests only. */
export class Killed extends Error {}

export const T3_NOTE = (tokenFile: string) =>
  `Kinbot can't replace T3 Code's own token from here. To do it by hand, run "t3 auth session issue --ttl 365d --label kinbot --token-only" and save what it prints in ${tokenFile}. Then restart Kinbot and revoke the old one ("t3 auth session list", then "t3 auth session revoke <id>").`;

const sha = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
const newToken = () => randomBytes(32).toString("hex");
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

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
    const digest = current ? sha(current) : "";
    return digest === op.nextSha ? "new" : digest === op.prevSha ? "old" : "other";
  }
  const current = await readOrNull(op.file);
  const value = current ? envValue(current.toString("utf8"), op.key) : undefined;
  return value === op.next ? "new" : value === op.prev ? "old" : "other";
}

const sealedItems = (payload: { items?: unknown }) => (Array.isArray(payload.items) ? payload.items.length : 0);

/** Opens `file` with `key`: the payload it holds. */
async function open(file: string, key: Buffer) {
  const raw = await fs.readFile(file, "utf8");
  return decrypt(key, JSON.parse(raw) as VaultEnvelope);
}

const stepsOf = (journal: Journal | null, result: Outcome["result"], failed?: string): Step[] => {
  const had = (id: string) => !!journal?.ops.some((op) => op.id === id);
  const done = result === "done";
  const bad = result === "failed" ? "failed" : "rolled-back";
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
      state: !journal?.ops.length && done ? "skipped" : done ? "done" : result === "failed" ? "pending" : bad,
      ...(!journal?.ops.length && done ? { detail: "There is no vault yet, so there is no key to replace." } : {}),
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
      ...(done && !had("webhook-token") ? { detail: "No webhook key is set up, so there is nothing to replace." } : {}),
    },
    { id: "t3", label: "T3 Code's key", state: done ? "skipped" : "pending" },
  ];
};

export function createKeyRotation({
  dir,
  keyFile,
  sealed,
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
  /** The tokens that can be replaced, asked when a run starts (a value set outside the settings file isn't in it). */
  tokens: () => TokenTarget[];
  /** Holds the vault's lock (and drops what it cached once done) while the files change. */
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

  const readJournal = async (): Promise<Journal | null> => {
    const raw = await readOrNull(journalFile);
    if (!raw) return null;
    try {
      return JSON.parse(raw.toString("utf8")) as Journal;
    } catch {
      // A journal cut off in its own write is from before the swap (it is replaced by rename): nothing real changed.
      return { id: "damaged", startedAt: "", phase: "staging", ops: [], vaultItems: 0 };
    }
  };
  const writeJournal = (journal: Journal) => put(journalFile, JSON.stringify(journal, null, 2) + "\n");

  async function writeOp(op: Op, direction: "next" | "prev") {
    if (op.kind === "file") {
      const content = await fs.readFile(direction === "next" ? stagedFile(op.id) : backupFile(op.id));
      // A copy the disk damaged is never written over a good file.
      if (sha(content) !== (direction === "next" ? op.nextSha : op.prevSha))
        throw new Error(`The ${direction === "next" ? "new" : "saved"} copy of ${op.id} is damaged.`);
      await put(op.target, content, op.mode);
      return;
    }
    const text = ((await readOrNull(op.file)) ?? Buffer.alloc(0)).toString("utf8");
    await writeUserFile(op.file, withEnvValue(text, op.key, direction === "next" ? op.next : op.prev), {
      isolated: isolated(),
      warn: () => {},
    });
  }

  async function stage(): Promise<Journal> {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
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
      for (const item of sealed) {
        const before = await readOrNull(item.file);
        if (!before) continue;
        let payload;
        try {
          payload = await open(item.file, oldKey);
        } catch {
          throw new Error(`${item.label} doesn't open with the current key, so nothing was changed.`);
        }
        if (item.id === "vault") journal.vaultItems = sealedItems(payload);
        const text = JSON.stringify(encrypt(newKey, payload)) + (before.toString("utf8").endsWith("\n") ? "\n" : "");
        await put(stagedFile(item.id), text);
        // Read back: the new copy must open with the new key and hold exactly what the old one held.
        const again = await open(stagedFile(item.id), newKey);
        if (JSON.stringify(again) !== JSON.stringify(payload))
          throw new Error(`${item.label} didn't read back the same with the new key, so nothing was changed.`);
        await put(backupFile(item.id), before);
        ops.push({
          id: item.id,
          kind: "file",
          role: "sealed",
          target: item.file,
          mode: 0o600,
          prevSha: sha(before),
          nextSha: sha(text),
        });
      }
      for (const target of tokens()) {
        if ("env" in target.where) {
          const text = ((await readOrNull(target.where.file)) ?? Buffer.alloc(0)).toString("utf8");
          const prev = envValue(text, target.where.env);
          if (prev === undefined) continue;
          ops.push({
            id: target.id,
            kind: "env",
            role: "token",
            file: target.where.file,
            key: target.where.env,
            prev,
            next: newToken(),
          });
          continue;
        }
        const before = await readOrNull(target.where.file);
        if (!before) continue;
        const text = `${newToken()}\n`;
        await put(stagedFile(target.id), text);
        await put(backupFile(target.id), before);
        ops.push({
          id: target.id,
          kind: "file",
          role: "token",
          target: target.where.file,
          mode: 0o600,
          prevSha: sha(before),
          nextSha: sha(text),
        });
      }
      await put(stagedFile("key"), newKey);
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
      if (op.kind === "file" && op.role === "sealed") await open(op.target, key);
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
      const item = sealed.find((entry) => entry.id === op.id)!;
      const before = decrypt(oldKey, JSON.parse(await fs.readFile(backupFile(op.id), "utf8")) as VaultEnvelope);
      if (JSON.stringify(await open(item.file, key)) !== JSON.stringify(before))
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
        if (op.kind === "file" && op.role === "sealed") await open(op.target, key);
      }
    }
  }

  async function finish(journal: Journal) {
    journal.phase = "committed";
    await writeJournal(journal);
    await point("committed");
    await fs.rm(path.join(dir, "next"), { recursive: true, force: true });
    await fs.rm(path.join(dir, "prev"), { recursive: true, force: true });
    await point("cleaned");
    await fs.rm(journalFile, { force: true });
  }

  async function discard() {
    await fs.rm(path.join(dir, "next"), { recursive: true, force: true });
    await fs.rm(path.join(dir, "prev"), { recursive: true, force: true });
    await fs.rm(journalFile, { force: true });
  }

  async function remember(outcome: Outcome) {
    await put(lastFile, JSON.stringify(outcome, null, 2) + "\n").catch(() => {});
  }

  /** Finishes or undoes a run a crash left half done. Returns what it did, or null when there was nothing to do. */
  async function recover(): Promise<Outcome | null> {
    const journal = await readJournal();
    if (!journal) return null;
    const at = now().toISOString();
    try {
      if (journal.phase === "staging" || journal.phase === "staged") {
        await undo(journal);
        await discard();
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
        await verifyDisk(journal);
        await finish(journal);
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
        await finish(journal);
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
        await discard();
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
        needsRecovery: true,
      };
    }
  }

  /** The new value of each token the run staged, read before the staging copies go. */
  async function freshTokens(journal: Journal) {
    const fresh: Record<string, string> = {};
    for (const op of journal.ops) {
      if (op.role !== "token") continue;
      fresh[op.id] = op.kind === "env" ? op.next : (await fs.readFile(stagedFile(op.id), "utf8")).trim();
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
        if (stuck?.needsRecovery) return result(stuck);
        let staged: Journal;
        try {
          staged = await stage();
        } catch (error) {
          if (error instanceof Killed) throw error;
          await discard().catch(() => {});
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
            await discard();
          } catch (hard) {
            if (hard instanceof Killed) throw hard;
            return result({
              result: "failed",
              at,
              steps: stepsOf(staged, "failed", message(hard)),
              error: `The replacement failed (${message(error)}) and Kinbot couldn't undo it (${message(hard)}). It will try again when Kinbot starts.`,
              needsRecovery: true,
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
        // Verified: from here the new keys stand. A clean-up that fails is finished by the next `recover()`.
        await finish(staged).catch((error) => {
          if (error instanceof Killed) throw error;
        });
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
