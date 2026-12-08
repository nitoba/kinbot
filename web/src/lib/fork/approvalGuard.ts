// fork: what an approval button may do (issues #62 and #63), as pure rules the card asks before it sends anything.
import {
  factsOf,
  fingerprint,
  isSimpleCommand,
  suggestScope,
  type RuleScope,
} from "../../../../shared/fork-approval-rules.mts";
import type { ApprovalRule } from "./approvalRules";
import { ruleFor } from "./approvalRules";

/**
 * Whether the request is still the one the person is looking at. T3 may update an approval's item while the card is on
 * screen; the answer that goes out names the request by id only, so a button pressed on a request that now asks for
 * something else would approve the new action. The card compares what it drew with what the store holds now (the command, the
 * tool, the app; not the wording) and refuses to send when they differ.
 */
export function sameApproval(shown: unknown, live: unknown): boolean {
  return live === undefined || fingerprint(factsOf(shown)) === fingerprint(factsOf(live));
}

export type RuleOffer = {
  scope: RuleScope;
  /** "Always allow" is offered only for a request one rule can name exactly: a chained command is for the person to read. */
  canAllow: boolean;
  /** A Never rule that already covers it (the card is only left to the person because the gateway couldn't answer yet). */
  blockedBy: ApprovalRule | null;
};

/** What the card offers to remember about this request, or null when no rule can name it. */
export function ruleOffer(item: unknown, rules: readonly ApprovalRule[]): RuleOffer | null {
  const facts = factsOf(item);
  const scope = suggestScope(facts);
  if (!facts || !scope) return null;
  const covered = ruleFor(rules, item);
  const chained = scope.type === "command" && facts.command !== null && !isSimpleCommand(facts.command);
  return { scope, canAllow: !chained, blockedBy: covered?.effect === "never" ? covered.rule : null };
}
