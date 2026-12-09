// fork: the words of an approval card (frame 01 · Conversation): who wants to do what, and what the main button says.
import { t } from "../i18n.ts";
import type { ApprovalOption } from "../runtimeRequests.ts";

const wantsKey = (kind: string | undefined) =>
  kind === "command" ||
  kind === "file-change" ||
  kind === "file-read" ||
  kind === "permission" ||
  kind === "mcp-elicitation"
    ? (`approval.wants.${kind}` as const)
    : undefined;

/** "Atlas wants to run a command"; a kind the app has no words for falls back to asking for approval. */
export function approvalTitle(botName: string | undefined, requestKind: string | undefined): string {
  const who = botName ?? t("approval.theBot");
  const wants = wantsKey(requestKind);
  return wants ? t(wants, { who }) : t("approval.wantsApproval", { who });
}

/** The first option is the one that says yes: for a command it reads "Approve and run"; the no says "Decline", not T3's "Deny". */
export function optionLabel(option: ApprovalOption, index: number, requestKind: string | undefined): string {
  if (option.decision === "decline") return t("approval.decline");
  return index === 0 && option.decision === "accept" && requestKind === "command"
    ? t("approval.approveRun")
    : option.label;
}

/** "expires in 28 min", from the moment a request stops waiting (when T3 sends one); null without a time, or once it passed. */
export function expiresLabel(expiresAt: string | null | undefined, now: number): string | null {
  const at = expiresAt ? Date.parse(expiresAt) : NaN;
  if (!Number.isFinite(at) || at <= now) return null;
  const minutes = Math.max(1, Math.ceil((at - now) / 60_000));
  if (minutes < 60) return t("approval.expiresMin", { n: minutes });
  const hours = Math.round(minutes / 60);
  return hours < 24 ? t("approval.expiresH", { n: hours }) : t("approval.expiresD", { n: Math.round(hours / 24) });
}

/** How a decision is drawn: the yes, the no, and the rest. */
export function optionRole(option: ApprovalOption, index: number): "yes" | "no" | "other" {
  if (option.decision === "decline" || option.decision === "cancel") return "no";
  return index === 0 ? "yes" : "other";
}
