// fork: how the onboarding's crew reacts (docs/design/DESIGN.md, 2026-12-07; the spec is the board "09 · Onboarding · Crew
// reactions"). Kinbot's mark hosts the page and five bots watch. Every interaction is an *event*; a table says what each one
// does to the faces: a mood for the host, a mood for each bot (the avatar-config states `Avatar` already draws), an optional
// line in the bubble, and a motion class with how long it lasts. When a reaction ends the faces go back to the step's resting
// pose. The next event cancels the one that runs, and nothing here blocks input: this file is pure (no timers, no DOM), the
// hook (useCrew.ts) owns the clock.
import type { StepId } from "../../../../shared/fork-onboarding.mts";
import type { AvatarState } from "../character";
import type { KinbotMood } from "./kinbotMood";

/** The timings of the board, in ms. CSS reads the same numbers from fork-onboarding.css's custom properties. */
export const TIMING = {
  /** Kinbot drops in on its antenna. */
  arrive: 420,
  /** One bot after another pops in. */
  popStagger: 60,
  /** Every eye squashes. */
  blink: 90,
  hop: 360,
  /** The celebration's wave runs one bot after another. */
  waveStagger: 80,
  droop: 1200,
  /** Two small shakes of 4 px. */
  shake: 300,
  /** A bot leans 3° toward the row under the pointer. */
  lean: 1500,
  /** Content slides 16 px: 240 ms in, 160 ms out. */
  slideIn: 240,
  slideOut: 160,
  /** No input for this long and the crew dozes off; a move wakes it in `wake` ms. */
  idle: 60_000,
  wake: 300,
} as const;

/** The bots on the floor, left to right; the middle one is the lead. */
export const CREW_SIZE = 5;
export const LEAD = 2;

export type CrewMotion = "hop" | "droop" | "shake" | "lean" | "pop-in" | "blink" | "wave";
export type Bubble = { title: string; sub?: string };

export type CrewEvent =
  | { type: "arrive" }
  | { type: "click" }
  | { type: "hover-row"; row: number }
  | { type: "typing" }
  | { type: "working"; bot?: number }
  | { type: "connected"; bubble?: Bubble }
  | { type: "step-done" }
  | { type: "failed"; bubble?: Bubble }
  /** Skip, cancel, "later": everyone droops, then Kinbot says it is fine. */
  | { type: "skip"; sub?: string }
  | { type: "hover-skip" }
  | { type: "idle-timeout" }
  | { type: "wake" }
  /** What was running ended with nothing to say (a dialog closed): the faces go back to the step's. */
  | { type: "rest" }
  | { type: "finish"; bubble?: Bubble };
export type CrewEventType = CrewEvent["type"];

/** The faces as they are drawn. */
export type CrewPose = { host: KinbotMood; bots: AvatarState[]; bubble: Bubble };

/** One stretch of a reaction. A null `host`, `bots` or `bubble` keeps the resting one; a null `ms` lasts until the next event. */
type Beat = {
  ms: number | null;
  host?: KinbotMood;
  bots?: AvatarState | AvatarState[];
  bubble?: Bubble;
  motion?: CrewMotion;
  /** The bot that leans (hover-row). */
  lean?: number;
};

const all = (mood: AvatarState): AvatarState[] => Array.from({ length: CREW_SIZE }, () => mood);

/** One bot at work and the others looking down at the progress bar. */
const looking = (worker: number): AvatarState[] =>
  all("thinking").map((mood, index) => (index === worker ? "working" : mood));

/** The bot nearest to a row: rows run down the list and the crew runs across, so the row picks a bot by its place. */
export const botForRow = (row: number) => Math.max(0, Math.min(CREW_SIZE - 1, Math.floor(row)));

/** What each event does: a table, so a new event is a new line and nothing else. */
const REACTIONS: { [K in CrewEventType]: (event: Extract<CrewEvent, { type: K }>) => Beat[] } = {
  arrive: () => [
    { ms: TIMING.arrive + CREW_SIZE * TIMING.popStagger, host: "wink", bots: all("idle"), motion: "pop-in" },
  ],
  click: () => [{ ms: TIMING.blink, motion: "blink" }],
  "hover-row": (event) => [{ ms: TIMING.lean, host: "curious", motion: "lean", lean: botForRow(event.row) }],
  typing: () => [{ ms: 1600, host: "curious", bots: all("listening") }],
  working: (event) => [
    {
      ms: null,
      host: "thinking",
      bots: looking(botForRow(event.bot ?? LEAD)),
      bubble: { title: "Working on it…", sub: "This can take a minute." },
    },
  ],
  connected: (event) => [
    {
      ms: 2400,
      host: "happy",
      bots: all("happy"),
      motion: "hop",
      bubble: event.bubble ?? { title: "Connected. Nice!", sub: "Add another, or keep going." },
    },
  ],
  "step-done": () => [{ ms: TIMING.hop + 200, host: "happy", bots: all("happy"), motion: "hop" }],
  failed: (event) => [
    { ms: 450, host: "surprised", bots: all("surprised"), motion: "shake" },
    {
      ms: 2600,
      host: "oops",
      bots: all("sad"),
      bubble: event.bubble ?? { title: "That didn't work.", sub: "Try again, or pick another one." },
    },
  ],
  skip: (event) => [
    { ms: TIMING.droop, host: "sad", bots: all("sad"), motion: "droop" },
    {
      ms: 2600,
      host: "idle",
      bots: all("idle"),
      bubble: { title: "No problem. It'll be here.", ...(event.sub ? { sub: event.sub } : {}) },
    },
  ],
  "hover-skip": () => [{ ms: 1500, host: "curious", bots: all("shy") }],
  "idle-timeout": () => [
    { ms: 3000, host: "idle", bots: all("drowsy") },
    { ms: null, host: "sleeping", bots: all("sleeping") },
  ],
  wake: () => [{ ms: TIMING.wake, host: "curious", bots: all("idle") }],
  rest: () => [{ ms: 0 }],
  finish: (event) => [
    {
      ms: null,
      host: "celebrate",
      // The avatar's own "celebrate" spins and orbits; the board's wave is calm faces hopping one after another.
      bots: all("happy"),
      motion: "wave",
      ...(event.bubble ? { bubble: event.bubble } : {}),
    },
  ],
};

// ---------- the resting pose ----------

export type RestContext = {
  /** The T3 link as the step shows it. */
  t3?: "connecting" | "open" | "down";
  /** The step can't go on yet: no AI account for the first bot. */
  locked?: boolean;
  /** The person's name and the first bot's, for the last step's lines. */
  person?: string;
  bot?: string;
};

const STEP_LINES: Record<StepId, Bubble> = {
  t3: { title: "Hi, I'm Kinbot.", sub: "Let me find T3 Code first…" },
  providers: { title: "Now your AI account.", sub: "Pick the one you already pay for." },
  bot: { title: "Ooh, a new friend!", sub: "Give it a face and a name." },
  connect: { title: "Found your tools!", sub: "Want your bots to use them?" },
  app: { title: "Want me in your dock?", sub: "One click and I get my own window." },
  notify: { title: "Should we tap you on the shoulder?", sub: "Only when a bot needs you." },
  ready: { title: "You did it!", sub: "Your first bot just joined the crew." },
};

/** The faces of a step at rest, for what the step shows now. */
export function restOf(step: StepId, context: RestContext = {}): CrewPose {
  if (step === "t3" && context.t3 === "down")
    return {
      host: "surprised",
      bots: all("sleeping"),
      bubble: { title: "Hmm, T3 Code isn't answering.", sub: "Let's try again in a moment." },
    };
  if (step === "t3" && context.t3 === "open")
    return {
      host: "happy",
      bots: all("idle"),
      bubble: { title: "T3 Code is up.", sub: "Now your AI account." },
    };
  if (step === "t3") return { host: "curious", bots: all("idle"), bubble: STEP_LINES.t3 };
  if (step === "bot" && context.locked)
    return {
      host: "sad",
      bots: all("sleeping"),
      bubble: { title: "No problem. It'll be here.", sub: "But your first bot will need one." },
    };
  if (step === "ready") {
    const who = context.person ? `, ${context.person}` : "";
    return {
      host: "celebrate",
      bots: all("happy"),
      bubble: {
        title: `You did it${who}!`,
        sub: context.bot ? `${context.bot} just joined the crew.` : STEP_LINES.ready.sub,
      },
    };
  }
  return { host: "idle", bots: all("idle"), bubble: STEP_LINES[step] };
}

// ---------- the reducer ----------

type Active = { type: CrewEventType; beats: Beat[]; startedAt: number; seq: number };
export type CrewState = {
  rest: CrewPose;
  /** The reaction that runs, or null at rest. */
  reaction: Active | null;
  /** How many reactions have started: a new one restarts its motion even when it is the same kind. */
  seq: number;
};

export const startCrew = (rest: CrewPose): CrewState => ({ rest, reaction: null, seq: 0 });

/** The resting pose changed (a new step, a provider connected): the reaction that runs goes on, and ends here. */
export const restCrew = (state: CrewState, rest: CrewPose): CrewState => ({ ...state, rest });

const FLOURISHES = new Set<CrewEventType>(["click", "hover-row", "hover-skip"]);

/** When the reaction ends, or null when it lasts until the next event. */
const endOf = (reaction: Active): number | null => {
  let at = reaction.startedAt;
  for (const beat of reaction.beats) {
    if (beat.ms === null) return null;
    at += beat.ms;
  }
  return at;
};

/**
 * One event. It cancels the reaction that runs and starts its own. Two exceptions keep the faces honest: "wake" does
 * something only to a crew that is dozing, and a flourish (a blink, a lean, a shy look) never takes the "Working…" pose
 * away from a task that runs.
 */
export function reduceCrew(state: CrewState, event: CrewEvent, now: number): CrewState {
  const current = state.reaction;
  if (event.type === "wake" && current?.type !== "idle-timeout") return state;
  if (FLOURISHES.has(event.type) && current?.type === "working") return state;
  const beats = (REACTIONS[event.type] as (event: CrewEvent) => Beat[])(event);
  const seq = state.seq + 1;
  return { ...state, seq, reaction: { type: event.type, beats, startedAt: now, seq } };
}

/** The reaction as it is at `now`: dropped once it has ended, so the next view is the resting one. */
export function tickCrew(state: CrewState, now: number): CrewState {
  const reaction = state.reaction;
  if (!reaction) return state;
  const end = endOf(reaction);
  return end !== null && now >= end ? { ...state, reaction: null } : state;
}

/** The beat the reaction is in at `now`. */
function beatAt(reaction: Active, now: number): Beat | null {
  let at = reaction.startedAt;
  for (const beat of reaction.beats) {
    if (beat.ms === null || now < at + beat.ms) return beat;
    at += beat.ms;
  }
  return null;
}

/** The next moment the view changes by itself (a beat ends), for whoever sets the timer; null when nothing is due. */
export function nextChange(state: CrewState, now: number): number | null {
  const reaction = state.reaction;
  if (!reaction) return null;
  let at = reaction.startedAt;
  for (const beat of reaction.beats) {
    if (beat.ms === null) return null;
    at += beat.ms;
    if (at > now) return at;
  }
  return at;
}

export type CrewView = CrewPose & {
  motion: CrewMotion | null;
  /** The bot that leans, if one does. */
  lean: number | null;
  /** The reaction's number: a new one restarts the motion's animation. */
  seq: number;
  /** Which event is running, for a style or a test; null at rest. */
  reacting: CrewEventType | null;
};

export function viewOf(state: CrewState, now: number): CrewView {
  const reaction = state.reaction;
  const beat = reaction ? beatAt(reaction, now) : null;
  if (!reaction || !beat) return { ...state.rest, motion: null, lean: null, seq: state.seq, reacting: null };
  const bots = beat.bots ?? state.rest.bots;
  return {
    host: beat.host ?? state.rest.host,
    bots: Array.isArray(bots) ? bots : all(bots),
    bubble: beat.bubble ?? state.rest.bubble,
    motion: beat.motion ?? null,
    lean: beat.lean ?? null,
    seq: reaction.seq,
    reacting: reaction.type,
  };
}
