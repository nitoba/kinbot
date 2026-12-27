// What the reserve model (#423) keeps on disk: the owner's choices (`reserve.json`) and what it moved, so it can be put back
// after a crash (`reserve-state.json`). A move is written before T3 is asked for it, and its end after T3 answered.
import { promises as fs } from "node:fs";
import path from "node:path";
import { parseModelSelection, type ModelSelection } from "../shared/model.mts";
import type { Money } from "../shared/plan-usage.mts";
import type { Rate } from "../shared/spend.mts";
import type { Said } from "./cut-calls.mts";
import type { CutNote } from "./reserve-continue.mts";
import {
  readReserve,
  type BackWhy,
  type ReserveAsk,
  type ReserveWhy,
  type ReserveEvent,
  type ReserveRun,
  type ReserveSettings,
  type SeenOut,
} from "../shared/reserve.mts";
import { firstRead, readJson } from "./first-read.mts";
import { replaceFile } from "./safe-write.mts";

/** A conversation on the reserve. `step` says which change T3 may not have answered yet. */
export type Move = {
  bot: string;
  from: ModelSelection;
  to: ModelSelection;
  step: "going" | "there" | "returning";
  since: number;
  renewsAt: number | null;
  answers: number;
  /** The last run counted in `answers`. */
  lastRun?: string;
  /** The routine whose own conversation this is, when its adopted pin was made the owner's for the move. */
  pinned?: string;
  /** What the owner accepted to spend a month when it went: it holds this answer also when the choice changes meanwhile. */
  limit?: Money;
  /** What the model cost when it went (`ReserveChoice.price`). */
  price?: Rate;
  /** T3 changes the model with a message that is still to be sent. */
  next?: Pending;
};
/** A routine that opens a new conversation each run: its task holds the reserve meanwhile. */
export type TaskMove = {
  from: ModelSelection;
  to: ModelSelection;
  step: "going" | "there" | "returning";
  since: number;
  renewsAt: number | null;
  percent: number | null;
  adopted: boolean;
  limit?: Money;
  price?: Rate;
};
/** A message nothing could answer. */
/** What a move that waits for its message is for: the message takes the new model along, and then this is said. */
export type Pending =
  { kind: "go"; why: ReserveWhy; runId?: string } | { kind: "back"; why: BackWhy; silent?: boolean; held?: boolean };

export type Kept = {
  bot: string;
  runId: string;
  since: number;
  until: number | null;
  /** App calls that were cut: a person has to say it goes on. */
  unsure?: string[];
  /** It is on its way: nobody is waiting, and only a send T3 didn't take is tried again. */
  going?: boolean;
  /** How many times T3 didn't take it. */
  fails?: number;
  /** It waits for a person to try again. */
  ask?: ReserveAsk;
  /** A person already said that it goes: held by its bot's pause (`ask: "paused"`), it goes by itself when the bot is back. */
  yes?: true;
  /** What the answer had done couldn't be read, so it is looked at when a person tries again. */
  unread?: true;
  /** Since when its own plan could answer again. */
  back?: number;
  /** (section 54) No plan stopped it: a person sends on an answer that was cut. */
  cut?: CutNote;
};

/** Whether it waits only for its bot to be back: the person said what they had to. */
export const waitsForBot = (kept: Kept) => kept.ask === "paused" && kept.yes === true;

export type ReserveState = {
  /** When the owner turned this on: what stopped before is left alone. */
  onSince: number;
  moves: Record<string, Move>;
  tasks: Record<string, TaskMove>;
  kept: Record<string, Kept>;
  /** Conversations somebody put on their plan by hand: they leave it only when it really stops. */
  held: Record<string, true>;
  /** Plans seen stopping an answer, by `<instance>/<model>`. */
  seen: Record<string, SeenOut>;
  /** Runs a plan stopped that were already dealt with. */
  stopped: string[];
  /** Runs stopped at the money accepted for a reserve, by conversation, until they go on or wait. */
  money: Record<string, string>;
  /** The last stopped run of a conversation that went on or was kept. */
  took: Record<string, string>;
  /** Conversations that changed provider and whose next answer has to be told first what was done in apps before (`tellCalls`). */
  owed: Record<string, true>;
  /** The last run of a conversation whose calls were told to the model that took over. */
  told: Record<string, string>;
  /** (section 54) What the person said of the one call a run had left open, by conversation and run: it holds if the answer is cut again. */
  said: Record<string, Said>;
  /** How many ids of a message T3 refused: it keeps a refusal with its id for ever, so the next try has a new one. */
  refused: Record<string, number>;
  events: Record<string, ReserveEvent[]>;
  runs: ReserveRun[];
};

const EVENTS_PER_THREAD = 30;
const THREADS_WITH_EVENTS = 400;
const RUNS_KEPT = 300;
const STOPS_KEPT = 1_000;

const record = <T,>(value: unknown, valid: (entry: T) => boolean): Record<string, T> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(
        Object.entries(value as Record<string, T>).filter(
          ([, entry]) => !!entry && typeof entry === "object" && valid(entry),
        ),
      )
    : {};
const moved = (entry: { from: unknown; to: unknown }) =>
  !!parseModelSelection(entry.from) && !!parseModelSelection(entry.to);

const ids = (value: unknown): Record<string, string> =>
  Object.fromEntries(Object.entries((value as object) ?? {}).filter(([, id]) => typeof id === "string"));
const list = <T,>(value: unknown): T[] => (Array.isArray(value) ? value : []);

function readState(raw: unknown): ReserveState {
  const saved = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof ReserveState, unknown>>;
  return {
    onSince: typeof saved.onSince === "number" ? saved.onSince : 0,
    moves: record<Move>(saved.moves, moved),
    tasks: record<TaskMove>(saved.tasks, moved),
    kept: record<Kept>(saved.kept, (entry) => typeof entry.runId === "string" && typeof entry.bot === "string"),
    held: Object.fromEntries(Object.keys((saved.held as object) ?? {}).map((id) => [id, true as const])),
    seen: record<SeenOut>(saved.seen, (entry) => typeof entry.at === "number"),
    stopped: list<string>(saved.stopped).filter((id) => typeof id === "string"),
    money: ids(saved.money),
    took: ids(saved.took),
    owed: Object.fromEntries(Object.keys((saved.owed as object) ?? {}).map((id) => [id, true as const])),
    told: ids(saved.told),
    said: Object.fromEntries(
      Object.entries((saved.said as object) ?? {}).map(([id, runs]) => [
        id,
        Object.fromEntries(Object.entries((runs as object) ?? {}).filter(([, one]) => one === "went" || one === "not")),
      ]),
    ),
    refused: Object.fromEntries(
      Object.entries((saved.refused as object) ?? {}).filter(([, count]) => typeof count === "number"),
    ),
    events: record<ReserveEvent[]>(saved.events, Array.isArray),
    runs: list<ReserveRun>(saved.runs).filter((run) => !!run && moved(run)),
  };
}

export function createReserveStore({ dir, log }: { dir: string; log?: (line: string) => void }) {
  const settingsFile = path.join(dir, "reserve.json");
  const stateFile = path.join(dir, "reserve-state.json");
  let settings: ReserveSettings | null = null;
  let state: ReserveState | null = null;
  let saving: Promise<unknown> = Promise.resolve();
  const loadSettings = firstRead(
    () => settings,
    async () => (settings = readReserve(await readJson(settingsFile, log))),
  );
  const loadState = firstRead(
    () => state,
    async () => (state = readState(await readJson(stateFile, log))),
  );
  const write = async (file: string, value: unknown) => {
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    await replaceFile(file, `${JSON.stringify(value, null, 2)}\n`, 0o600);
  };
  return {
    settings: loadSettings,
    async setSettings(next: ReserveSettings) {
      await loadSettings();
      await write(settingsFile, next);
      settings = next;
    },
    state: loadState,
    /** What is in memory; null until the file was read. */
    now: () => state,
    /**
     * Changes the state and has it on disk before it resolves; one change at a time. A change that can't be written didn't happen: what
     * is in memory is never ahead of what a restart would read.
     */
    change<T>(edit: (state: ReserveState) => T): Promise<T> {
      const next = saving.then(async () => {
        const now = await loadState();
        const before = structuredClone(now);
        const result = edit(now);
        now.stopped = now.stopped.slice(-STOPS_KEPT);
        now.runs = now.runs.slice(-RUNS_KEPT);
        now.refused = Object.fromEntries(Object.entries(now.refused).slice(-RUNS_KEPT));
        try {
          await write(stateFile, now);
        } catch (error) {
          Object.assign(now, before);
          throw error;
        }
        return result;
      });
      saving = next.catch(() => {});
      return next;
    },
  };
}
export type ReserveStore = ReturnType<typeof createReserveStore>;

export function addEvent(state: ReserveState, threadId: string, event: ReserveEvent) {
  const { [threadId]: before = [], ...rest } = state.events;
  state.events = Object.fromEntries([
    ...Object.entries(rest).slice(-(THREADS_WITH_EVENTS - 1)),
    [threadId, [...before.filter((known) => known.id !== event.id), event].slice(-EVENTS_PER_THREAD)],
  ]);
}
