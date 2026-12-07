// fork: the words of an approval card (frame 01 · Conversation): who wants to do what, and what the main button says.
import type { ApprovalOption } from "../runtimeRequests.ts";

const WANTS: Record<string, string> = {
  command: "run a command",
  "file-change": "change files",
  "file-read": "read files",
  permission: "use a tool",
  "mcp-elicitation": "use a connected app",
};

/** "Atlas wants to run a command"; a kind the app has no words for falls back to asking for approval. */
export function approvalTitle(botName: string | undefined, requestKind: string | undefined): string {
  const who = botName ?? "The bot";
  const wants = requestKind ? WANTS[requestKind] : undefined;
  return wants ? `${who} wants to ${wants}` : `${who} wants your approval`;
}

/** The first option is the one that says yes: for a command it reads "Approve and run"; the no says "Decline", not T3's "Deny". */
export function optionLabel(option: ApprovalOption, index: number, requestKind: string | undefined): string {
  if (option.decision === "decline") return "Decline";
  return index === 0 && option.decision === "accept" && requestKind === "command" ? "Approve and run" : option.label;
}

/** "expires in 28 min", from the moment a request stops waiting (when T3 sends one); null without a time, or once it passed. */
export function expiresLabel(expiresAt: string | null | undefined, now: number): string | null {
  const at = expiresAt ? Date.parse(expiresAt) : NaN;
  if (!Number.isFinite(at) || at <= now) return null;
  const minutes = Math.max(1, Math.ceil((at - now) / 60_000));
  if (minutes < 60) return `expires in ${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `expires in ${hours} h` : `expires in ${Math.round(hours / 24)} d`;
}

/** How a decision is drawn: the yes, the no, and the rest. */
export function optionRole(option: ApprovalOption, index: number): "yes" | "no" | "other" {
  if (option.decision === "decline" || option.decision === "cancel") return "no";
  return index === 0 ? "yes" : "other";
}
