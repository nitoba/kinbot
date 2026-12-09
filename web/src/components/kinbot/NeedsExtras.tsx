// What waits on you on the Needs you page that is no chat's: every app waiting on a sign-in (one item), a bot or routine
// the budget paused or warned about, a size or memory past its limit, and a helper bot a bot asked for. Each is a row in
// the list and its card on the right, like any request. They are derived, never stored; they count with the rest.
import { BotIcon, HeartPulseIcon, KeyRoundIcon, TriangleAlertIcon, type IconComponent } from "../../icons";
import { type ReactNode, useEffect, useMemo } from "react";
import { HELPER_BOTS_COPY } from "../../../../shared/helper-bots.mts";
import { pauseReason } from "../../../../shared/spend-cap.mts";
import { fmt, t } from "../../lib/i18n";
import { useHealthNeeds } from "../../lib/kinbot/health";
import { loadHelperRequests, useHelperRequests } from "../../lib/kinbot/helperBots";
import type { NeedExtraKind } from "../../lib/kinbot/home";
import { signInDetail } from "../../lib/kinbot/signInNeeds";
import { capStanding } from "../../lib/kinbot/spend";
import { useBudgetNeeds } from "../../lib/kinbot/spendHooks";
import { useApp } from "../../store";
import { BudgetNeedCard, budgetName } from "./BudgetNeeds";
import { HealthCard } from "./HealthNeeds";
import { HelperBotCard } from "./HelperBotNeeds";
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
  signin: KeyRoundIcon,
  limit: TriangleAlertIcon,
  health: HeartPulseIcon,
  helper: BotIcon,
};

export const EXTRA_LABEL: Record<NeedExtraKind, () => string> = {
  signin: () => t("needs.kindLabel.signin"),
  limit: () => t("needs.kindLabel.limit"),
  health: () => t("needs.kindLabel.health"),
  helper: () => t("needs.kindLabel.helper"),
};

export function useNeedsExtras(): NeedsExtra[] {
  const signIns = useSignInNeeds();
  const budget = useBudgetNeeds();
  const health = useHealthNeeds();
  const helpers = useHelperRequests((state) => state.requests);
  useEffect(() => void loadHelperRequests(), []);
  const bots = useApp((state) => state.bots);
  const tasks = useApp((state) => state.tasks);
  return useMemo(() => {
    const extras: NeedsExtra[] = [];
    if (signIns.length)
      extras.push({
        id: "extra:signin",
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
        id: `extra:limit:${need.key}`,
        kind: "limit",
        title: paused
          ? `${name} · ${pauseReason(state.cause)}`
          : t("needs.percentOfLimit", { name, percent: capStanding(need.cap).percent }),
        subtitle: capStanding(need.cap).text.split(" · ").at(-1) ?? null,
        at: need.at || null,
        card: <BudgetNeedCard need={need} name={name} />,
      });
    }
    for (const check of health)
      extras.push({
        id: `extra:health:${check.id}`,
        kind: "health",
        title: check.title,
        subtitle: check.message,
        at: null,
        card: <HealthCard check={check} />,
      });
    for (const request of helpers)
      extras.push({
        id: `extra:helper:${request.id}`,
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
  }, [signIns, budget, health, helpers, bots, tasks]);
}
