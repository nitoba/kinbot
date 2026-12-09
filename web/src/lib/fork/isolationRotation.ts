// Settings › Permissions › Isolation › "Replace the keys a bot could have copied": what the gateway answers
// (`GET` and `POST /api/isolation/rotation`, server/rotate-keys-routes.mts) and the words each state of the step uses.
import { apiRequest } from "../api";

export type RotationStepState = "pending" | "running" | "done" | "partial" | "skipped" | "failed" | "rolled-back";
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
  /**
   * Something is left that the gateway deals with when Kinbot starts (or on a new try). "undo": a half-done replacement it
   * couldn't undo. "cleanup": the keys are replaced, and the working copies that hold the old keys weren't deleted.
   */
  needsRecovery?: "undo" | "cleanup";
  vaultItems?: number;
};
export type RotationItem = {
  id: "vault" | "bots" | "webhook" | "t3" | "password";
  label: string;
  note: string;
  /** Kinbot replaces it; false is a key it can't replace (T3's, the password). */
  replace: boolean;
};
/** Why the step can't run now. */
export type RotationBlock =
  { kind: "peers"; peers: number; message: string } | { kind: "sessions"; bots: BlockedSession[]; message: string };
/** `own`: you started it yourself (no T3 Code above it); else it is a bot's chat thread. */
export type BlockedSession = { slug: string; name: string; program: string; cwd: string; own: boolean };

const PROGRAMS: Record<string, string> = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  kiro: "Kiro",
  "cursor-agent": "Cursor",
  antigravity: "Antigravity",
};
/** The line for one session in the list of what stops the step. */
export const sessionLine = (session: BlockedSession) =>
  session.own
    ? `A session you started yourself in ${session.cwd}: close it.`
    : `Has a ${PROGRAMS[session.program] ?? session.program} session running outside the sandbox. Restart its chat thread in T3 Code.`;
export type RotationState = {
  available: boolean;
  reason?: string;
  blocked: RotationBlock | null;
  /** A replacement a restart finished, with its new webhook key: given once, to the first page that asks. */
  recovered: { at: string; webhookToken?: string } | null;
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

export type RotationView = "offer" | "blocked" | "running" | "done" | "failed" | "rolled-back" | "stuck";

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
  if (outcome) return outcome.needsRecovery === "undo" ? "stuck" : outcome.result;
  if (state?.pending) return "stuck";
  return state?.blocked ? "blocked" : "offer";
}

const day = (at: string) => at.slice(0, 10);

/** The title and the line under it. */
export function rotationWords(
  view: RotationView,
  outcome: RotationOutcome | null,
  last: RotationOutcome | null,
  blocked: RotationBlock | null = null,
  recovered = false,
): { title: string; lead: string } {
  switch (view) {
    case "blocked":
      return {
        title:
          blocked?.kind === "peers"
            ? "Replace the keys on one computer"
            : blocked?.bots.every((session) => session.own)
              ? "Close these sessions first"
              : blocked?.bots.some((session) => session.own)
                ? "Restart or close these first"
                : "Restart these bots first",
        lead: blocked?.message ?? "",
      };
    case "running":
      return {
        title: "Replacing the keys…",
        lead: "Kinbot locks the vault again with a new key and checks it opens before it switches. Keep this page open.",
      };
    case "done": {
      const items = outcome?.vaultItems;
      return {
        title: "The keys are replaced",
        lead: `${recovered ? "Kinbot was stopped in the middle of this replacement, and finished it when it started again. " : ""}Your vault opens with the new key${items ? ` and its ${items === 1 ? "1 saved item reads" : `${items} saved items read`} the same` : ""}. A bot that is running gets its new key when its chat thread restarts.${outcome?.needsRecovery === "cleanup" ? ` ${outcome.error ?? ""}` : ""}`,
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
          "Kinbot was stopped in the middle of replacing the keys. When Kinbot starts again it finishes or undoes it, and your vault stays readable. Trying again does that now.",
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
        }Before isolation was on, a bot could have copied Kinbot's keys. Replacing the vault key and the keys bots and webhooks use makes any copy of the old ones useless. It doesn't cover T3 Code's key or your Kinbot password (both below), and a bot session that was already running when isolation went on has to be restarted first.`,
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
