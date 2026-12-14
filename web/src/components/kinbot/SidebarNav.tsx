// The sidebar's navigation, in the guide's order: Home, Needs you, All chats, Routines, Work, Bot map. The rail shows
// the same items as icons. `before` is where a feature of Kinbot's own (Projects, when it is on) sits, after Home.
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { clsx } from "clsx";
import { useApp } from "../../store";
import { AllChatsRow } from "./AllChatsRow";
import { BotMapRow, DashboardRow } from "./BotMapRow";
import { HomeRow } from "./HomeRow";
import { NeedsYouRow } from "./NeedsYouRow";
import { RoutinesRow } from "./RoutinesRow";
import { WorkRow } from "./WorkRow";
import { t } from "../../lib/i18n";

export function SidebarNav({ compact = false, extra }: { compact?: boolean; extra?: ReactNode }) {
  const page = useApp((state) => state.page);
  const nav = useRef<HTMLElement>(null);
  // One pill under the page that is open (pages.css draws it): it slides to the next one instead of jumping.
  const [pill, setPill] = useState<CSSProperties | null>(null);
  const where = `${page}:${compact}`;
  useLayoutEffect(() => {
    if (!where) return; // what moved the open page's row: measuring again is the point
    const measure = () => {
      const row = nav.current?.querySelector<HTMLElement>('[aria-current="page"]');
      setPill((before) =>
        row
          ? ({
              "--pill-w": `${row.offsetWidth}px`,
              "--pill-h": `${row.offsetHeight}px`,
              "--pill-at": `translate(${row.offsetLeft}px, ${row.offsetTop}px)`,
            } as CSSProperties)
          : before && ({ ...before, "--pill-on": 0 } as CSSProperties),
      );
    };
    measure();
    // A row that joins later (the sidebar grows, #294) moves the ones under it: the pill follows.
    if (!nav.current || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(nav.current);
    return () => watch.disconnect();
  }, [where]);
  return (
    <nav
      ref={nav}
      style={pill ?? undefined}
      data-pill-ready={pill ? "" : undefined}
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
      <DashboardRow compact={compact} current={page === "dashboard"} />
    </nav>
  );
}
