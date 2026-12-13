// (#299) When this computer could not run a routine, and why: off, asleep, Kinbot not running, T3 not answering, or no
// network. A missed slot is T3's word that it didn't run (shared/routine-run-state.mts); this journal is what tells the person
// the reason ("the computer was off from 2:00 to 7:10"). It keeps only spans of time, never what ran.
//
// How each is seen, with no system service of its own:
//  - off: a minute heartbeat in a small file. At start, a beat older than a few minutes is a gap; the computer's own boot time
//    (now minus its uptime) after that beat says it was turned off, else only Kinbot was stopped.
//  - asleep: the wall clock moves on during sleep and the monotonic clock doesn't (Linux and macOS both stop it): a tick whose
//    wall time jumped well past its monotonic time slept for the difference.
//  - no network: no interface but loopback has an address.
//  - T3 not answering: the routine history's link to T3 says so (`link`).
import { promises as fs, readFileSync } from "node:fs";
import { networkInterfaces, uptime } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { replaceFile } from "./safe-write.mts";

export type AwakeSpanKind = "off" | "stopped" | "asleep" | "t3" | "offline";
export type AwakeSpan = { kind: AwakeSpanKind; from: string; to: string };
type JournalState = { version: 1; beat: string | null; spans: AwakeSpan[] };

/** How long a gap must be to be one: shorter ones are a restart or a slow tick. */
const GAP_MS = 3 * 60_000;
/** Spans older than this are forgotten. */
const KEEP_MS = 35 * 86_400_000;
const MAX_SPANS = 600;
/** Which reason wins when two cover one moment: the deepest first. */
const RANK: Record<AwakeSpanKind, number> = { off: 0, asleep: 1, stopped: 2, t3: 3, offline: 4 };

export function hasNetwork(): boolean {
  return Object.values(networkInterfaces()).some((list) => list?.some((entry) => !entry.internal));
}

/** The span that explains a moment, the deepest reason first, or null. `open` spans (still going) count up to now. */
export function spanAt(spans: readonly AwakeSpan[], at: number, slackMs = 60_000): AwakeSpan | null {
  return (
    spans
      .filter((span) => Date.parse(span.from) - slackMs <= at && at <= Date.parse(span.to) + slackMs)
      .toSorted((a, b) => RANK[a.kind] - RANK[b.kind])[0] ?? null
  );
}

/** The hour this computer usually goes to sleep or off, in `zone`, when it did so on at least `least` days of the last two weeks. */
export function usualSleepHour(
  spans: readonly AwakeSpan[],
  now: number,
  zone: string | undefined,
  least = 3,
): number | null {
  const hours = new Map<number, Set<string>>();
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hour: "numeric",
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
  });
  for (const span of spans) {
    if (span.kind !== "asleep" && span.kind !== "off") continue;
    const from = Date.parse(span.from);
    // An hour asleep at least: a lid closed for a coffee isn't the night.
    if (now - from > 14 * 86_400_000 || Date.parse(span.to) - from < 60 * 60_000) continue;
    const parts = Object.fromEntries(format.formatToParts(from).map((part) => [part.type, part.value]));
    const hour = Number(parts.hour) % 24;
    hours.set(hour, (hours.get(hour) ?? new Set()).add(`${parts.year}-${parts.month}-${parts.day}`));
  }
  const best = [...hours.entries()].toSorted((a, b) => b[1].size - a[1].size || a[0] - b[0])[0];
  return best && best[1].size >= least ? best[0] : null;
}

export function createAwakeJournal({
  file,
  now = () => Date.now(),
  mono = () => performance.now(),
  bootedAt = () => Date.now() - uptime() * 1000,
  online = hasNetwork,
  tickMs = 60_000,
  log = () => {},
}: {
  file: string;
  now?: () => number;
  mono?: () => number;
  /** When the computer last started. */
  bootedAt?: () => number;
  online?: () => boolean;
  tickMs?: number;
  log?: (line: string) => void;
}) {
  let state: JournalState = { version: 1, beat: null, spans: [] };
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<JournalState>;
    if (parsed?.version === 1 && Array.isArray(parsed.spans))
      state = {
        version: 1,
        beat: typeof parsed.beat === "string" ? parsed.beat : null,
        spans: parsed.spans.filter(
          (span) =>
            span &&
            span.kind in RANK &&
            Number.isFinite(Date.parse(span.from)) &&
            Number.isFinite(Date.parse(span.to)),
        ),
      };
  } catch {
    /* No journal yet, or a damaged one: it starts again. It holds no one's data. */
  }
  let lastWall = 0;
  let lastMono = 0;
  /** Since when an open span has gone on, by kind: no network, T3 not answering. */
  const open: Partial<Record<"offline" | "t3", number>> = {};
  let timer: ReturnType<typeof setInterval> | null = null;
  let writing: Promise<void> = Promise.resolve();

  const add = (kind: AwakeSpanKind, from: number, to: number) => {
    if (to - from < GAP_MS && kind !== "asleep") return;
    state.spans.push({ kind, from: new Date(from).toISOString(), to: new Date(to).toISOString() });
    log(`awake: ${kind} ${new Date(from).toISOString()} → ${new Date(to).toISOString()}`);
  };
  const save = () => {
    const cutoff = now() - KEEP_MS;
    state.spans = state.spans.filter((span) => Date.parse(span.to) >= cutoff).slice(-MAX_SPANS);
    writing = writing
      .catch(() => {})
      .then(async () => {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await replaceFile(file, `${JSON.stringify(state)}\n`, 0o600);
      })
      .catch(() => {});
    return writing;
  };
  const watch = (kind: "offline" | "t3", down: boolean, at: number) => {
    if (down && open[kind] === undefined) open[kind] = at;
    if (!down && open[kind] !== undefined) {
      add(kind, open[kind]!, at);
      delete open[kind];
    }
  };
  const tick = () => {
    const wall = now();
    const m = mono();
    if (lastWall) {
      const slept = wall - lastWall - (m - lastMono);
      if (slept > 90_000) add("asleep", wall - slept, wall);
    }
    lastWall = wall;
    lastMono = m;
    watch("offline", !online(), wall);
    state.beat = new Date(wall).toISOString();
    return save();
  };

  return {
    /** Reads the gap since the last beat (off, or Kinbot stopped), then beats every minute. */
    start() {
      if (timer) return;
      const at = now();
      const beat = state.beat ? Date.parse(state.beat) : NaN;
      if (Number.isFinite(beat) && at - beat > GAP_MS) add(bootedAt() > beat ? "off" : "stopped", beat, at);
      void tick();
      timer = setInterval(() => void tick(), tickMs);
      timer.unref?.();
    },
    /** The routine history's link to T3 went down or came back. */
    link(up: boolean) {
      watch("t3", !up, now());
    },
    /** Every span, with the ones still going counted up to now. */
    spans(): AwakeSpan[] {
      const at = new Date(now()).toISOString();
      return [
        ...state.spans,
        ...(Object.entries(open) as Array<[AwakeSpanKind, number]>)
          .filter(([, from]) => now() - from >= GAP_MS)
          .map(([kind, from]) => ({ kind, from: new Date(from).toISOString(), to: at })),
      ];
    },
    tick,
    flush: () => writing,
    close() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

export type AwakeJournal = ReturnType<typeof createAwakeJournal>;
