// fork: the first-run onboarding as a pure domain model (docs/design/ROUND-APP.md, R6), shared by the gateway (which keeps
// it in <appDir>/onboarding.json and serves it) and the web app (which applies the same action at once, then follows the
// server's answer). One reducer, `applyOnboarding`, is the only place that knows what each action means; a stale or repeated
// action converges to the same state instead of moving the person around. Whether a step is *ready* (T3 answers, a provider
// is connected, the app is installed) is never kept here: the page derives it live.

// `connect` (issue #82, part 2) is optional and comes after the first bot: the person's other tools, and Executor.
export const STEPS = ["t3", "providers", "bot", "connect", "app", "notify", "ready"] as const;
export type StepId = (typeof STEPS)[number];
export type StepOutcome = "done" | "skipped";
export type OnboardingStatus = "active" | "paused" | "done";

export type OnboardingState = {
  status: OnboardingStatus;
  /** The step the person is on. */
  at: StepId;
  outcomes: Partial<Record<StepId, StepOutcome>>;
  /** The slug of the bot the first-bot step created: the ready step says hi to it. */
  botSlug?: string;
  updatedAt: number;
};

export type OnboardingAction =
  | { op: "go"; at: StepId }
  | { op: "complete"; step: StepId; botSlug?: string }
  | { op: "skip"; step: StepId }
  /** "Skip setup for now": Home shows the resume card. */
  | { op: "pause" }
  /** Home's "Continue setup". */
  | { op: "resume" }
  /** The ready step's button. */
  | { op: "finish" }
  /** The X on Home's card. */
  | { op: "dismiss" }
  /** Settings' "Set up again". */
  | { op: "restart" };

export const isStep = (value: unknown): value is StepId => STEPS.includes(value as StepId);
export const stepIndex = (step: StepId) => STEPS.indexOf(step);
/** The step after `step`, or the same one at the end. */
export const nextStep = (step: StepId): StepId => STEPS[Math.min(stepIndex(step) + 1, STEPS.length - 1)]!;

/** A new install starts the guide at T3; an install that already ran never sees it unless it asks (restart). */
export function seedState(kind: "new" | "existing", now: number): OnboardingState {
  return kind === "new"
    ? { status: "active", at: "t3", outcomes: {}, updatedAt: now }
    : { status: "done", at: "ready", outcomes: {}, updatedAt: now };
}

const sameState = (a: OnboardingState, b: OnboardingState) =>
  a.status === b.status &&
  a.at === b.at &&
  a.botSlug === b.botSlug &&
  STEPS.every((id) => a.outcomes[id] === b.outcomes[id]);

/**
 * The state after one action. Step actions (go, complete, skip) only move an active guide and pause only pauses one, so a
 * tab that is behind (the guide finished on another device) changes nothing. `complete` and `skip` only move `at` forward: a
 * late one for an earlier step records its outcome and keeps the person where they are. An action that changes nothing returns the
 * same state, `updatedAt` included, so applying it twice is the same as once.
 */
export function applyOnboarding(state: OnboardingState, action: OnboardingAction, now: number): OnboardingState {
  const next = reduce(state, action);
  return sameState(state, next) ? state : { ...next, updatedAt: now };
}

function reduce(state: OnboardingState, action: OnboardingAction): OnboardingState {
  const active = state.status === "active";
  switch (action.op) {
    case "go":
      return active ? { ...state, at: action.at } : state;
    case "complete":
    case "skip": {
      if (!active) return state;
      const outcome: StepOutcome = action.op === "complete" ? "done" : "skipped";
      const botSlug = action.op === "complete" && action.botSlug ? action.botSlug : state.botSlug;
      // A late answer for a step the person already left records its outcome and leaves them where they are.
      const forward = stepIndex(action.step) >= stepIndex(state.at);
      return {
        ...state,
        at: forward ? nextStep(action.step) : state.at,
        outcomes: { ...state.outcomes, [action.step]: outcome },
        ...(botSlug ? { botSlug } : {}),
      };
    }
    case "pause":
      return active ? { ...state, status: "paused" } : state;
    case "resume":
      return state.status === "paused" ? { ...state, status: "active" } : state;
    case "finish":
      return state.status === "done"
        ? state
        : { ...state, status: "done", outcomes: { ...state.outcomes, ready: "done" } };
    case "dismiss":
      return { ...state, status: "done" };
    case "restart": {
      const { botSlug: _gone, ...rest } = state;
      return { ...rest, status: "active", at: "providers", outcomes: { t3: "done" } };
    }
  }
}

/** How many steps are not settled (done or skipped) yet: Home's "4 steps left". The last step counts until finish. */
export const stepsLeft = (state: OnboardingState) => STEPS.filter((id) => !state.outcomes[id]).length;

// ---------- the boundary ----------

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const BOT_SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** What a request body may be: anything else is refused here, so the reducer only ever sees an action it understands. */
export function parseAction(input: unknown): Parsed<OnboardingAction> {
  if (!record(input) || typeof input.op !== "string") return { ok: false, error: "Send an action: { op }." };
  switch (input.op) {
    case "go":
      return isStep(input.at) ? { ok: true, value: { op: "go", at: input.at } } : { ok: false, error: "Unknown step." };
    case "skip":
      return isStep(input.step)
        ? { ok: true, value: { op: "skip", step: input.step } }
        : { ok: false, error: "Unknown step." };
    case "complete": {
      if (!isStep(input.step)) return { ok: false, error: "Unknown step." };
      if (input.botSlug === undefined) return { ok: true, value: { op: "complete", step: input.step } };
      if (typeof input.botSlug !== "string" || !BOT_SLUG.test(input.botSlug))
        return { ok: false, error: "That isn't a bot name." };
      return { ok: true, value: { op: "complete", step: input.step, botSlug: input.botSlug } };
    }
    case "pause":
    case "resume":
    case "finish":
    case "dismiss":
    case "restart":
      return { ok: true, value: { op: input.op } };
    default:
      return { ok: false, error: "Unknown action." };
  }
}

/** A state read back from disk or from the gateway: anything that isn't a whole state is refused. */
export function parseState(input: unknown): Parsed<OnboardingState> {
  if (!record(input)) return { ok: false, error: "Not a state." };
  const { status, at, outcomes, botSlug, updatedAt } = input;
  if (status !== "active" && status !== "paused" && status !== "done") return { ok: false, error: "Unknown status." };
  if (!isStep(at)) return { ok: false, error: "Unknown step." };
  if (typeof updatedAt !== "number" || !Number.isFinite(updatedAt)) return { ok: false, error: "No time." };
  if (!record(outcomes)) return { ok: false, error: "No outcomes." };
  const kept: Partial<Record<StepId, StepOutcome>> = {};
  for (const [key, value] of Object.entries(outcomes)) {
    if (!isStep(key) || (value !== "done" && value !== "skipped")) return { ok: false, error: "Bad outcome." };
    kept[key] = value;
  }
  // A guide saved before `connect` existed (six steps) and already past it never saw that step: it counts as skipped, so
  // "N steps left" doesn't count a step the person can no longer reach from where they are.
  const later = STEPS.slice(stepIndex("connect") + 1);
  if (!kept.connect && (stepIndex(at) > stepIndex("connect") || later.some((id) => kept[id]))) kept.connect = "skipped";
  if (botSlug === undefined) return { ok: true, value: { status, at, outcomes: kept, updatedAt } };
  if (typeof botSlug !== "string" || !BOT_SLUG.test(botSlug)) return { ok: false, error: "Bad bot." };
  return { ok: true, value: { status, at, outcomes: kept, botSlug, updatedAt } };
}
