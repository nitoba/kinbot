// Writing over a file instead of replacing it: a bot's `AGENTS.md`, which the open sessions of its conversations with people have mounted
// read-only (`people-lock.mts`), and whose mount a rename would undo in every one. A write over a file can stop half way (a full disk, a
// crash), and the owner's own text is in this one. So both texts are first kept whole, beside nothing a bot reaches (`keep`), and:
//   - a write that fails puts the old text back, and says it failed. When even that fails, the old text is what Kinbot's own readers get
//     (`readWhole`) until the next save or the next start puts it back;
//   - one that a crash or a power cut stopped half way goes back to the old text at the next start (`finishWrites`), before anything reads
//     the file: nobody was told it was saved. When that fails too, it is as after a write that failed.
// Another program that reads the file in the middle of a write (Claude, Codex) can get part of each text: it is one write, so the moment is
// short, but nothing makes it whole for them.
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { cutSave, openNoLink, overwrite, processAlive, replaceFile } from "./safe-write.mts";

/** The whole text of each file being written now, or that a failed write left in pieces, by path. */
const whole = new Map<string, Buffer>();
/** How many writes over each file began: a read that one crossed is made again. */
const began = new Map<string, number>();

async function read(file: string): Promise<Buffer> {
  const handle = await openNoLink(file);
  return handle.readFile().finally(() => handle.close());
}

/** A file's bytes as `fs.readFile` gives them, but never part of a save on its way or of one that failed. */
export async function readWhole(file: string): Promise<Buffer> {
  const key = path.resolve(file);
  for (;;) {
    const before = began.get(key);
    const kept = whole.get(key);
    if (kept) return Buffer.from(kept);
    const bytes = await fs.readFile(file);
    if (began.get(key) === before) return bytes;
  }
}

/** The whole text of a file that is in the middle of a write, or null: for a reader that opens it its own way. */
export const wholeOf = (file: string): Buffer | null => whole.get(path.resolve(file)) ?? null;

const flush = async (file: string) => {
  // Windows can't open a folder, and flushes the names with the file.
  const handle = await fs.open(file, "r").catch(() => null);
  await handle
    ?.sync()
    .catch(() => {})
    .finally(() => handle.close());
};

export function createWriteOver({ which, keep }: { which: (file: string) => boolean; keep: string }) {
  const keptAt = (file: string) =>
    path.join(keep, `${createHash("sha256").update(path.resolve(file)).digest("hex").slice(0, 32)}.json`);
  async function forget(file: string) {
    await fs.rm(keptAt(file), { force: true });
    whole.delete(path.resolve(file));
  }

  async function write(file: string, content: string | Uint8Array, mode: number) {
    const key = path.resolve(file);
    const bytes = Buffer.from(content as Uint8Array);
    // What a failed write left in pieces goes back first: what is on the disk is then one text again.
    const left = whole.get(key);
    if (left) {
      await overwrite(file, left, mode);
      await forget(file);
    }
    const before = await read(file);
    if (before.equals(bytes) && ((await fs.lstat(file)).mode & 0o777) === mode) return;
    // Nothing of the file is touched until both texts are on the disk.
    await fs.mkdir(keep, { recursive: true, mode: 0o700 });
    const kept = { file: key, pid: process.pid, before: before.toString("base64"), content: bytes.toString("base64") };
    await replaceFile(keptAt(file), JSON.stringify(kept), 0o600, { sync: true });
    await flush(keep);
    whole.set(key, before);
    began.set(key, (began.get(key) ?? 0) + 1);
    try {
      await overwrite(file, bytes, mode);
    } catch (error) {
      const isBack = async () => (await read(file)).equals(before);
      if (!(await isBack().catch(() => false))) await overwrite(file, before, mode).catch(() => {});
      if (await isBack().catch(() => false)) await forget(file).catch(() => {});
      throw error;
    }
    whole.delete(key);
    await forget(file).catch(() => {}); // one that stays says what the file already holds
  }
  /** `file` was just replaced whole: what a failed write kept of it is over. */
  const replaced = (file: string) => (whole.has(path.resolve(file)) ? forget(file) : Promise.resolve());
  return { which, write, replaced };
}

/** Whether `now` is what putting `old` back over the shorter `next` leaves when that is cut too. */
const cutBack = (now: Buffer, old: Buffer, next: Buffer) =>
  now.length > next.length &&
  now.length < old.length &&
  now.every((byte, at) => byte === old[at] || byte === next[at] || byte === 0);

/** Undoes the writes a crash, a power cut or a full disk left half way. At the start of the gateway, before it reads the files. */
export async function finishWrites(keep: string, warn: (message: string) => void = console.warn) {
  for (const name of await fs.readdir(keep).catch(() => [] as string[])) {
    if (!name.endsWith(".json")) continue;
    const at = path.join(keep, name);
    try {
      const saved = JSON.parse(await fs.readFile(at, "utf8")) as Record<string, unknown>;
      if (saved.pid !== process.pid && Date.now() - (await fs.stat(at)).mtimeMs < 10_000 && processAlive(saved.pid))
        continue; // another gateway is at it now
      const [file, before, content] = [saved.file, saved.before, saved.content].map(String) as [string, string, string];
      const old = Buffer.from(before, "base64");
      const next = Buffer.from(content, "base64");
      const now = await read(file).catch(() => null);
      if (
        now &&
        (await fs.lstat(path.dirname(file))).isDirectory() &&
        (cutSave(now, old, next) || cutBack(now, old, next))
      ) {
        if (!now.equals(next))
          await overwrite(file, old, (await fs.lstat(file)).mode & 0o777).catch((error) => {
            // Still in pieces: Kinbot's readers get the old text, and the next save puts it back first.
            whole.set(path.resolve(file), old);
            throw error;
          });
        await fs.rm(at, { force: true });
      } else {
        // Somebody edited the file since, or it is gone: theirs stays, and so do the two texts.
        await fs.rename(at, `${at}.${Date.now()}.old`);
        warn(
          `A save of ${file} was cut off, and the file changed since: it was left as it is. The texts are in ${at}.*.old`,
        );
      }
    } catch (error) {
      warn(`Couldn't finish saving what ${at} keeps: ${error instanceof Error ? error.message : error}`);
    }
  }
}
