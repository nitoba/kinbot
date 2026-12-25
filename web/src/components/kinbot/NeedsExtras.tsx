// What waits on you on the Needs you page that is no chat's: every app waiting on a sign-in (one item), a bot or routine
// the budget paused or warned about, a size or memory past its limit, the bots whose apps are approved without asking (once,
// #197) or whose conversation Kinbot isn't sure of (#237), and a helper bot a bot asked for. Each is a row in
// the list and its card on the right, like any request. They are derived, never stored; they count with the rest.
import {
  BotIcon,
  GaugeIcon,
  HeartPulseIcon,
  PlugIcon,
  ShieldCheckIcon,
  SparklesIcon,
  type IconComponent,
} from "../../icons";
import { type ReactNode, useEffect, useMemo } from "react";
import { HELPER_BOTS_COPY } from "../../../../shared/helper-bots.mts";
import { fmt, t } from "../../lib/i18n";
import { useHealthNeeds } from "../../lib/kinbot/health";
import { loadApprovalNotice, useAutomaticBots } from "../../lib/kinbot/approvalNotice";
import { useLostBots } from "../../lib/kinbot/botHomes";
import { loadCallApprovals, useCallApprovals } from "../../lib/kinbot/callApprovals";
import { loadHelperRequests, useHelperRequests } from "../../lib/kinbot/helperBots";
import { extraId, type NeedExtraKind } from "../../lib/kinbot/home";
import { signInDetail } from "../../lib/kinbot/signInNeeds";
import { isOpen, loadSkillOffers, useSkillOffers } from "../../lib/kinbot/skillOffers";
import { pauseText, capStanding } from "../../lib/kinbot/spend";
import { useBudgetNeeds } from "../../lib/kinbot/spendHooks";
import { useApp } from "../../store";
import { ApprovalNoticeCard } from "./ApprovalNotice";
import { BotHomesCard } from "./BotHomes";
import { CallApprovalCard } from "./CallApprovalCard";
import { BudgetNeedCard, budgetName } from "./BudgetNeeds";
import { HealthCard } from "./HealthNeeds";
import { HelperBotCard } from "./HelperBotNeeds";
import { SkillOfferCard } from "./SkillOfferCard";
import { SignInNeeds } from "./SignInNeeds";
import { appName } from "./SignInSheet";
import { useSignInNeeds } from "./useSignInNeeds";

export type NeedsExtra = {
  /** The id the list and the keys know it by: `extra:<kind>…`. */
  id: string;
  kind: NeedExtraKind;
  title: string;
  /** The second line of its row. */
  subtitle: string | null;
  /** When it began, if the data says; otherwise it is current, and its row shows no time. */
  at: string | null;
  card: ReactNode;
};

export const EXTRA_ICON: Record<NeedExtraKind, IconComponent> = {
  signin: PlugIcon,
  limit: GaugeIcon,
  health: HeartPulseIcon,
  helper: BotIcon,
  approvals: PlugIcon,
  homes: BotIcon,
  call: ShieldCheckIcon,
  offer: SparklesIcon,
};

export const EXTRA_LABEL: Record<NeedExtraKind, () => string> = {
  signin: () => t("needs.kindLabel.signin"),
  limit: () => t("needs.kindLabel.limit"),
  health: () => t("needs.kindLabel.health"),
  helper: () => t("needs.kindLabel.helper"),
  approvals: () => t("needs.kindLabel.approvals"),
  homes: () => t("needs.kindLabel.homes"),
  call: () => t("call.kind"),
  offer: () => t("offer.kind"),
};

export function useNeedsExtras(): NeedsExtra[] {
  const signIns = useSignInNeeds();
  const budget = useBudgetNeeds();
  const health = useHealthNeeds();
  const helpers = useHelperRequests((state) => state.requests);
  const calls = useCallApprovals((state) => state.requests);
  useEffect(() => void loadCallApprovals(), []);
  const offers = useSkillOffers((state) => state.offers);
  useEffect(() => void loadSkillOffers(), []);
  const automatic = useAutomaticBots();
  const lost = useLostBots();
  useEffect(() => void loadHelperRequests(), []);
  useEffect(() => void loadApprovalNotice(), []);
  const bots = useApp((state) => state.bots);
  const tasks = useApp((state) => state.tasks);
  return useMemo(() => {
    const extras: NeedsExtra[] = [];
    // ("Acesso fino") A call held for the person comes first: it runs out of time.
    for (const request of calls) {
      if (request.state !== "pending") continue;
      const { subject } = request;
      extras.push({
        id: extraId("call", request.id),
        kind: "call",
        title: `${request.bot.name} · ${subject.kind === "tool" ? subject.toolTitle : subject.title}`,
        subtitle: subject.kind === "tool" ? subject.appName : subject.site,
        at: request.createdAt,
        card: <CallApprovalCard request={request} />,
      });
    }
    if (signIns.length)
      extras.push({
        id: extraId("signin"),
        kind: "signin",
        title: t("needs.signins.title", { count: signIns.length }),
        subtitle:
          fmt.list(signIns.map((need) => appName(need.server))) ||
          signInDetail({ bots: [], chats: 0, machine: undefined }),
        at:
          signIns
            .map((need) => need.at)
            .filter(Boolean)
            .toSorted()
            .at(-1) ?? null,
        card: <SignInNeeds />,
      });
    for (const need of budget) {
      const name = budgetName(need, bots, tasks);
      const { state } = need.cap;
      const paused = need.kind === "paused" && state.phase === "paused";
      extras.push({
        id: extraId("limit", need.key),
        kind: "limit",
        title: paused
          ? `${name} · ${pauseText(state.cause)}`
          : t("needs.percentOfLimit", { name, percent: capStanding(need.cap).percent }),
        subtitle: capStanding(need.cap).text.split(" · ").at(-1) ?? null,
        at: need.at || null,
        card: <BudgetNeedCard need={need} name={name} />,
      });
    }
    for (const check of health)
      extras.push({
        id: extraId("health", check.id),
        kind: "health",
        title: check.title,
        subtitle: check.message,
        at: null,
        card: <HealthCard check={check} />,
      });
    if (automatic.length)
      extras.push({
        id: extraId("approvals"),
        kind: "approvals",
        title: t("needs.automatic.title", { count: automatic.length }),
        subtitle: fmt.list(automatic.map((bot) => bot.name)),
        at: null,
        card: <ApprovalNoticeCard />,
      });
    if (lost.length)
      extras.push({
        id: extraId("homes"),
        kind: "homes",
        title: t("needs.homes.title", { count: lost.length }),
        subtitle: fmt.list(lost.map((bot) => bot.name)),
        at: null,
        card: <BotHomesCard />,
      });
    for (const offer of offers) {
      if (!isOpen(offer)) continue;
      extras.push({
        id: extraId("offer", offer.id),
        kind: "offer",
        title: t(offer.instructions ? "offer.push.instructions" : "offer.push.title", { bot: offer.bot.name }),
        subtitle: offer.text.title,
        at: offer.createdAt,
        card: <SkillOfferCard offer={offer} />,
      });
    }
    for (const request of helpers)
      extras.push({
        id: extraId("helper", request.id),
        kind: "helper",
        title: HELPER_BOTS_COPY.card.title(request.creator.name, request.creator.slug),
        subtitle: request.name,
        at: null,
        card: (
          <ul data-helper-requests={1}>
            <HelperBotCard request={request} />
          </ul>
        ),
      });
    return extras;
  }, [signIns, budget, health, helpers, automatic, lost, bots, tasks, calls, offers]);
}
