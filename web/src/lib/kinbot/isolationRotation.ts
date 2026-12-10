// Settings › Permissions › Isolation › "Replace the keys a bot could have copied": what the gateway answers
// (`GET` and `POST /api/isolation/rotation`, server/rotate-keys-routes.mts) and the words each state of the step uses.
import { apiRequest } from "../api";
import { fmt, getLocale, t } from "../i18n.ts";
import type { MessageKey } from "../../../../shared/i18n/index.mts";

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
  claude: "Claude Code", // i18n-ok
  codex: "Codex",
  opencode: "OpenCode",
  kiro: "Kiro",
  "cursor-agent": "Cursor",
  antigravity: "Antigravity",
};
/** The line for one session in the list of what stops the step. */
export const sessionLine = (session: BlockedSession) =>
  session.own
    ? t("rot.ownSession", { cwd: session.cwd })
    : t("rot.botSession", { program: PROGRAMS[session.program] ?? session.program });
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

// English keeps the plain 2026-12-09 it always showed; Portuguese writes the date its own way.
const day = (at: string) => (getLocale() === "en" ? at.slice(0, 10) : fmt.date(new Date(at), "date"));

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
            ? t("rot.t.peers")
            : blocked?.bots.every((session) => session.own)
              ? t("rot.t.closeFirst")
              : blocked?.bots.some((session) => session.own)
                ? t("rot.t.restartOrClose")
                : t("rot.t.restartBots"),
        lead: blocked?.message ?? "",
      };
    case "running":
      return {
        title: t("rot.t.running"),
        lead: t("rot.l.running"),
      };
    case "done": {
      const items = outcome?.vaultItems;
      return {
        title: t("rot.t.done"),
        lead: `${recovered ? `${t("rot.l.recovered")} ` : ""}${items ? t("rot.l.doneItems", { count: items }) : t("rot.l.done")}${outcome?.needsRecovery === "cleanup" ? ` ${outcome.error ?? ""}` : ""}`,
      };
    }
    case "failed":
      return {
        title: t("rot.t.failed"),
        lead: `${t("rot.l.failed")} ${outcome?.error ?? ""}`.trim(),
      };
    case "rolled-back":
      return {
        title: t("rot.t.rolledBack"),
        lead: `${t("rot.l.rolledBack")} ${outcome?.error ?? ""}`.trim(),
      };
    case "stuck":
      return {
        title: t("rot.t.stuck"),
        lead: outcome?.error ?? t("rot.l.stuck"),
      };
    default:
      return {
        title: t("rot.t.offer"),
        lead: `${
          last?.result === "done"
            ? `${t("rot.l.lastDone", { date: day(last.at) })} `
            : last
              ? `${t(last.result === "failed" ? "rot.l.lastNothing" : "rot.l.lastUndone", { date: day(last.at) })} `
              : ""
        }${t("rot.l.offer")}`,
      };
  }
}

/** The sentence for bots still holding a key Kinbot replaced. */
export const staleSentence = (names: string[]) =>
  t("rot.stale", { count: names.length, names: getLocale() === "en" ? names.join(", ") : fmt.list(names) }); // English keeps the plain commas it had

/** What a step is called: the gateway sends English, the page says it by the step's id. */
export const stepLabel = (step: Pick<RotationStep, "id">) => t(`rot.step.${step.id}` as MessageKey);
export const itemLabel = (item: Pick<RotationItem, "id">) => t(`rot.item.${item.id}` as MessageKey);
/** The line under it. The password's is said here; the others are still the gateway's. */
export const itemNote = (item: Pick<RotationItem, "id" | "note">, passwordInEnv: boolean) =>
  item.id === "password" ? t(passwordInEnv ? "rot.note.passwordEnv" : "rot.note.password") : item.note;

/** What the card shows while a run is going: the gateway answers once, at the end, so these say "working", not how far. */
export const runningSteps = (): RotationStep[] => [
  { id: "check", label: stepLabel({ id: "check" }), state: "running" },
  { id: "swap", label: stepLabel({ id: "swap" }), state: "running" },
  { id: "bots", label: stepLabel({ id: "bots" }), state: "running" },
  { id: "webhook", label: stepLabel({ id: "webhook" }), state: "running" },
  { id: "t3", label: stepLabel({ id: "t3" }), state: "skipped", detail: t("rot.step.t3.running") },
];
