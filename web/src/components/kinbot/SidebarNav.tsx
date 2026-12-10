// The sidebar's navigation, in the guide's order: Home, Needs you, All chats, Routines, Work, Bot map. The rail shows
// the same items as icons. `before` is where a feature of Kinbot's own (Projects, when it is on) sits, after Home.
import { type ReactNode } from "react";
import { clsx } from "clsx";
import { useApp } from "../../store";
import { AllChatsRow } from "./AllChatsRow";
import { BotMapRow } from "./BotMapRow";
import { HomeRow } from "./HomeRow";
import { NeedsYouRow } from "./NeedsYouRow";
import { RoutinesRow } from "./RoutinesRow";
import { WorkRow } from "./WorkRow";
import { t } from "../../lib/i18n";

export function SidebarNav({ compact = false, extra }: { compact?: boolean; extra?: ReactNode }) {
  const page = useApp((state) => state.page);
  return (
    <nav
      aria-label={t("sidebar.navigation")}
      className={clsx("kin-nav", compact ? "flex flex-col items-center gap-0.5 pt-1" : "grid")}
    >
      <HomeRow compact={compact} current={page === "home"} />
      {extra}
      <NeedsYouRow compact={compact} current={page === "needs"} />
      <AllChatsRow compact={compact} current={page === "chats"} />
      <RoutinesRow compact={compact} current={page === "routines"} />
      <WorkRow compact={compact} current={page === "work"} />
      <BotMapRow compact={compact} current={page === "map"} />
    </nav>
  );
}
