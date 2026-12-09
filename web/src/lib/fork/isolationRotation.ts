// fork (#165): Settings › Permissions › Isolation › "Replace the keys a bot could have copied": what the gateway answers
// (`GET` and `POST /api/isolation/rotation`, server/fork-rotate-keys-routes.mts) and the words each state of the step uses.
import { apiRequest } from "../api";

export type RotationStepState = "pending" | "running" | "done" | "skipped" | "failed" | "rolled-back";
export type RotationStep = {
  id: "check" | "swap" | "bots" | "webhook" | "t3";
  label: string;
  state: RotationStepState;
  detail?: string;
};
export type RotationOutcome = {
  result: "done" | "rolled-back" | "failed";
  at: string;
  steps: RotationStep[];
  error?: string;
  /** The gateway couldn't undo a half-done run: it tries again when Kinbot starts. */
  needsRecovery?: boolean;
  vaultItems?: number;
};
export type RotationItem = {
  id: "vault" | "bots" | "webhook" | "t3" | "password";
  label: string;
  note: string;
  /** Kinbot replaces it; false is a key it can't replace (T3's, the password). */
  replace: boolean;
};
export type RotationState = {
  available: boolean;
  reason?: string;
  running: boolean;
  pending: boolean;
  items: RotationItem[];
  last: RotationOutcome | null;
  /** Bots that sent a key Kinbot replaced since it started: their chat threads need a restart. */
  staleBots: string[];
  passwordSet: boolean;
  passwordInEnv: boolean;
};
export type RotationRun = RotationState & { outcome: RotationOutcome; reveal?: { webhookToken?: string } };

export const getRotation = () => apiRequest<RotationState>("/api/isolation/rotation", { cache: "no-store" });

/** One run. The result is in `outcome.result`, whatever it is; a refusal (no isolation, one already running) rejects. */
export const runRotation = () => apiRequest<RotationRun>("/api/isolation/rotation", { method: "POST", body: "{}" });

export type RotationView = "offer" | "running" | "done" | "failed" | "rolled-back" | "stuck";

/** Which state the card is in: a run in this page wins over what the gateway remembers. */
export function rotationView({
  state,
  outcome,
  running,
}: {
  state: RotationState | null;
  outcome: RotationOutcome | null;
  running: boolean;
}): RotationView {
  if (running) return "running";
  if (outcome) return outcome.needsRecovery ? "stuck" : outcome.result;
  return state?.pending ? "stuck" : "offer";
}

const day = (at: string) => at.slice(0, 10);

/** The title and the line under it. */
export function rotationWords(
  view: RotationView,
  outcome: RotationOutcome | null,
  last: RotationOutcome | null,
): { title: string; lead: string } {
  switch (view) {
    case "running":
      return {
        title: "Replacing the keys…",
        lead: "Kinbot locks the vault again with a new key and checks it opens before it switches. Keep this page open.",
      };
    case "done": {
      const items = outcome?.vaultItems;
      return {
        title: "The keys are replaced",
        lead: `Your vault opens with the new key${items ? ` and its ${items === 1 ? "1 saved item reads" : `${items} saved items read`} the same` : ""}. A bot that is running gets its new key when its chat thread restarts.`,
      };
    }
    case "failed":
      return {
        title: "The keys weren't replaced",
        lead: `Nothing was changed: your vault and your bots keep their old keys. ${outcome?.error ?? ""}`.trim(),
      };
    case "rolled-back":
      return {
        title: "Kinbot put everything back",
        lead: `Something went wrong halfway, so Kinbot undid it. Your vault opens with the old key, as before. ${outcome?.error ?? ""}`.trim(),
      };
    case "stuck":
      return {
        title: "A replacement was cut off",
        lead:
          outcome?.error ??
          "Kinbot was stopped in the middle of replacing the keys. It finishes undoing it when Kinbot starts again, and your vault stays readable.",
      };
    default:
      return {
        title: "Replace the keys a bot could have copied",
        lead: `${
          last?.result === "done"
            ? `Last replaced on ${day(last.at)}. `
            : last
              ? `The last try (${day(last.at)}) ${last.result === "failed" ? "changed nothing" : "was undone"}. `
              : ""
        }Before isolation was on, a bot could have copied Kinbot's keys. Replace them, and any copy stops working.`,
      };
  }
}

/** The sentence for bots still holding a key Kinbot replaced. */
export const staleSentence = (names: string[]) =>
  `${names.join(", ")} ${names.length === 1 ? "is" : "are"} still using the old key. Restart ${names.length === 1 ? "its" : "their"} chat ${names.length === 1 ? "thread" : "threads"} in T3 Code.`;

/** What the card shows while a run is going: the gateway answers once, at the end, so these say "working", not how far. */
export const RUNNING_STEPS: RotationStep[] = [
  { id: "check", label: "Check the new vault opens", state: "running" },
  { id: "swap", label: "Switch to the new key", state: "running" },
  { id: "bots", label: "Give bots their new keys", state: "running" },
  { id: "webhook", label: "Replace the webhook key", state: "running" },
  {
    id: "t3",
    label: "T3 Code's key",
    state: "skipped",
    detail: "Kinbot can't replace this one. The steps are shown when it's done.",
  },
];
