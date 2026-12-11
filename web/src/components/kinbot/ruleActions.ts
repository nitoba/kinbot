// What an approval card can remember about its request (issue #62): "Always allow" and "Never allow", each for this bot and for
// exactly the words the Always menu says ("commands that start with `git status`"). The two choices live only in that menu
// (AccessLevel.tsx). A rule is saved after this request was answered, so the person's click is never raced by the gateway.
import { t } from "../../lib/i18n.ts";
import { useMemo, useState } from "react";
import { ruleOffer } from "../../lib/kinbot/approvalGuard";
import {
  addApprovalRule,
  describeScope,
  notApplied,
  rulesOf,
  useApprovalRules,
  type RuleEffect,
} from "../../lib/kinbot/approvalRules";
import type { Bot } from "../../lib/types";
import { toast } from "../../store";

/**
 * What the card can remember about its request, and the one way to do it: answer this request (yes for "Always allow", no for
 * "Never allow"), then save the rule, so the person's own click is never raced by the gateway answering the same request.
 */
export function useRuleActions(
  bot: Bot | undefined,
  item: unknown,
  answer: (decision: "accept" | "decline") => Promise<boolean>,
) {
  const rules = useApprovalRules((state) => rulesOf(state, bot?.slug));
  const offer = useMemo(() => ruleOffer(item, rules), [item, rules]);
  const [busy, setBusy] = useState(false);
  const remember = async (effect: RuleEffect) => {
    if (!bot || !offer || busy) return false;
    setBusy(true);
    try {
      if (!(await answer(effect === "allow" ? "accept" : "decline"))) return false;
      try {
        await addApprovalRule(bot.slug, effect, offer.scope);
        toast(
          effect === "allow"
            ? t("approval.rule.wontAsk", { bot: bot.name, scope: describeScope(offer.scope) })
            : t("approval.rule.neverAllowed", { bot: bot.name, scope: describeScope(offer.scope) }),
        );
      } catch (error) {
        const why = error instanceof Error ? error.message : "";
        toast(
          notApplied(error)
            ? t("approval.rule.notActive", { why })
            : t("approval.rule.notSaved", { why: why || t("approval.rule.tryAgain") }),
        );
      }
      return true;
    } finally {
      setBusy(false);
    }
  };
  return { offer, busy, remember };
}
