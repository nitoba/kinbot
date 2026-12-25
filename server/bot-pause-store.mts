// What a bot's pause keeps on the disk (bot-pause.mts): who is paused and until when, the routines it switched off, and the messages
// that wait. One file, written whole, with a copy of the last save beside it.
import { promises as fs } from "node:fs";
import path from "node:path";
import type { KeptKind, MissedRoutine, PauseRunning } from "../shared/bot-pause.mts";
import type { Command, PauseTask } from "./bot-pause-types.mts";
import { DamagedFile, firstRead, readObject } from "./first-read.mts";
import { replaceFile } from "./safe-write.mts";
import { setAside } from "./set-aside.mts";

/** A routine this pause switched off (or is about to), with what tells the times it missed. */
export type Off = { id: string; title: string; next: string | null; schedule: PauseTask["schedule"]; quiet?: boolean };
export type Missed = MissedRoutine & { startedAt?: number };
export type Kept = {
  id: string;
  slug: string;
  kind: KeptKind;
  at: string;
  text: string;
  files: number;
  who?: string;
  /** Where it goes: a command for a conversation on a machine, or a turn of a room. */
  env: string | null;
  threadId?: string;
  command?: Command;
  room?: { id: string; name: string; turnId: string };
  state: "waiting" | "go" | "sending" | "failed";
  /**
   * Whose words these are couldn't be told: they aren't kept, only where T3 has them. It is looked at again until it can
   * (`identify`), and nothing of it is shown or sent before.
   */
  from?: { threadId: string; messageId: string };
  /** This run of it was stopped as it began: it goes again only once T3 says that run ended without an answer. */
  stopped?: { threadId: string; runId: string };
  /** It is in T3's queue as this run and must come out of it. */
  taking?: string;
  /** Kinbot can't tell whether it was answered: a person says. */
  ask?: boolean;
  commandId?: string;
  tries?: number;
  nextAt?: number;
};
export type PauseRecord = {
  since: string;
  until: string | null;
  running: PauseRunning;
  phase: "paused" | "back";
  /** The machine its routines were switched off on. */
  env?: string | null;
  /** The conversations that had work under way when the pause began: what that work wakes later is still it. */
  work: string[];
  endedAt?: string;
  late?: boolean;
  /** The bot was deleted or let go: only its routines, on this machine, are still given back. */
  gone?: { env: string | null };
  /** What it left was seen; the record stays only for the routines still to switch on. */
  seen?: boolean;
  off: Off[];
  missed: Missed[];
};
export type PauseState = {
  version: 1;
  bots: Record<string, PauseRecord>;
  kept: Kept[];
  /** The last messages that went out or were removed: the same one arriving late again is not a new one. */
  gone: string[];
};

export function createPauseStore(file: string, log: (line: string) => void) {
  let state: PauseState | null = null;
  const load = firstRead(() => state, read);
  async function read(): Promise<PauseState> {
    const take = (saved: Partial<PauseState> | null): PauseState => {
      if (saved && (saved.version !== 1 || !saved.bots || !Array.isArray(saved.kept)))
        throw new DamagedFile("not a pauses file");
      return { version: 1, bots: saved?.bots ?? {}, kept: saved?.kept ?? [], gone: saved?.gone ?? [] };
    };
    try {
      state = take(await readObject(file));
    } catch (error) {
      if (!(error instanceof DamagedFile)) throw error; // can't be read now: nothing starts until it can
      log(`pause: ${path.basename(file)} is damaged; kept as ${setAside(file)}`);
      state = take(await readObject(`${file}.last`).catch(() => null));
      await save(); // or the next start would find no file, and nobody paused
    }
    return state;
  }
  let writing: Promise<unknown> = Promise.resolve();
  /** Writes what is in memory. Resolves once everything changed before the call is on the disk. */
  function save(): Promise<void> {
    const next = writing.then(async () => {
      const text = `${JSON.stringify(state, null, 2)}\n`;
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await replaceFile(file, text, 0o600);
      await replaceFile(`${file}.last`, text, 0o600).catch(() => {});
    });
    writing = next.catch(() => {});
    return next;
  }
  /** `now`: what is in memory, null until the file was read. */
  return { load, save, now: () => state };
}
