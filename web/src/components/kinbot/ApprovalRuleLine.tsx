// The scope an approval card would remember, and the two ways to remember it (issue #62): "Always allow" and "Never allow",
// each for this bot and for exactly the words the line says ("commands that start with `git status`"). The same two choices are
// in the Always menu. A rule is saved after this request was answered, so the person's click is never raced by the gateway.
import { t } from "../../lib/i18n";
import { BanIcon, ShieldCheckIcon } from "../../icons";
import { useMemo, useState } from "react";
import { ruleOffer } from "../../lib/kinbot/approvalGuard";
import {
  addApprovalRule,
  describeScope,
  notApplied,
  rulesOf,
  useApprovalRules,
  type RuleEffect,
  type RuleScope,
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

export function ApprovalRuleLine({
  botName,
  scope,
  canAllow,
  busy,
  onAllow,
  onNever,
}: {
  botName: string;
  scope: RuleScope;
  canAllow: boolean;
  busy: boolean;
  onAllow: () => void;
  onNever: () => void;
}) {
  return (
    <div
      data-kin-trusted=""
      className="kin-rule-line flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-line px-3.5 py-2 text-[12.5px] text-muted"
    >
      <span className="min-w-0 flex-1 basis-48">
        {t("approval.rule.remember", { bot: botName })}{" "}
        <span className="kin-rule-scope font-mono text-fg">{describeScope(scope)}</span>
      </span>
      {canAllow && (
        <button
          type="button"
          disabled={busy}
          onClick={onAllow}
          className="kin-state-btn inline-flex min-h-8 items-center gap-1.5 rounded-lg px-2 text-fg hover:bg-hover disabled:opacity-50 max-sm:min-h-11"
        >
          <ShieldCheckIcon size={14} aria-hidden="true" className="text-success-text" /> {t("approval.rule.always")}
        </button>
      )}
      <button
        type="button"
        disabled={busy}
        onClick={onNever}
        className="kin-state-btn inline-flex min-h-8 items-center gap-1.5 rounded-lg px-2 text-fg hover:bg-hover disabled:opacity-50 max-sm:min-h-11"
      >
        <BanIcon size={14} aria-hidden="true" className="text-danger" /> {t("approval.rule.neverButton")}
      </button>
    </div>
  );
}
