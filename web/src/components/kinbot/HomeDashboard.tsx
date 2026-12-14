// (#307; board "43 · Painel de cartões", "No Início") Home's dashboard strip: the cards marked "Show on Home", three at most, as
// the dashboard draws them. With none marked the strip is not there.
import { useMemo } from "react";
import { ChevronRightIcon, LayoutGridIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { homeCards, unpinCard, useDashboard } from "../../lib/kinbot/dashboard";
import { openDashboard, toast } from "../../store";
import { DashboardCardView } from "./DashboardCard";
import { Slot } from "./finish";

export function HomeDashboard() {
  // The whole list from the store, filtered here: a selector that filters returns a new array on every read, and React
  // would render again forever (#185).
  const all = useDashboard((state) => state.cards);
  const cards = useMemo(() => homeCards(all), [all]);
  const tabs = useDashboard((state) => state.tabs);
  return (
    <Slot open={cards.length > 0}>
      <section aria-label={t("dash.homeTitle")} className="home-dash">
        <div className="home-dash-head">
          <span className="home-toread-icon" aria-hidden="true">
            <LayoutGridIcon size={15} />
          </span>
          <h2 className="home-panel-title">{t("dash.homeTitle")}</h2>
          <span className="flex-1" />
          <button type="button" className="home-toread-all" onClick={() => openDashboard(cards[0]?.tabId ?? null)}>
            {t("dash.homeOpen")}
            <ChevronRightIcon size={14} aria-hidden="true" />
          </button>
        </div>
        <div className="home-dash-grid">
          {cards.map((card) => (
            <DashboardCardView
              key={card.id}
              card={card}
              tabs={tabs}
              compact
              onUnpin={(one) => void unpinCard(one.id).catch(() => toast(t("dash.failed")))}
            />
          ))}
        </div>
      </section>
    </Slot>
  );
}
