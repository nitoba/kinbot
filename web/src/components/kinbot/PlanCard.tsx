// A plan on Settings › Usage and limits (issue #290): a ring of how much is used, one sentence about whether it will last, and
// the week's use as seven bars. What the card says is `planModel.ts`; this draws it, and wears the colour of its state:
// the accent while it is fine, amber near the limit, red at it.
import { useEffect, useState, type CSSProperties } from "react";
import { HourglassIcon } from "../../icons";
import { t } from "../../lib/i18n";
import type { PlanItem } from "../../lib/kinbot/planModel";
import { weekdayLetters } from "../../lib/kinbot/planWords";
import { ProviderInstanceIcon } from "../ProviderInstanceIcon";
import { Card } from "./finish";

const R = 36;
const C = 2 * Math.PI * R;

/** `percent` used, drawn from empty when the card arrives. With no number (`percent` null) the track is dashed: nothing is claimed. */
function PlanRing({ percent, name, limit }: { percent: number | null; name: string; limit?: boolean }) {
  const [drawn, setDrawn] = useState(0);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setDrawn(percent ?? 0));
    return () => cancelAnimationFrame(frame);
  }, [percent]);
  return (
    <div
      className="kin-plan-ring"
      data-empty={percent === null || undefined}
      {...(percent === null
        ? { "aria-hidden": true }
        : {
            role: "meter",
            "aria-label": t("plan.ring", { name, percent }),
            "aria-valuenow": percent,
            "aria-valuemin": 0,
            "aria-valuemax": 100,
          })}
    >
      <svg width="100%" height="100%" viewBox="0 0 84 84" aria-hidden="true">
        <circle className="track" cx="42" cy="42" r={R} />
        {percent !== null && (
          <circle
            className="used"
            cx="42"
            cy="42"
            r={R}
            strokeDasharray={C}
            strokeDashoffset={C * (1 - Math.min(100, drawn) / 100)}
          />
        )}
      </svg>
      <span className="kin-plan-ring-value" data-quiet={percent === null || undefined}>
        {limit ? <HourglassIcon size={26} aria-hidden="true" /> : percent === null ? "–" : `${percent}%`}
      </span>
    </div>
  );
}

function WeekBars({ bars }: { bars: Extract<PlanItem, { kind: "plan" }>["bars"] }) {
  const letters = weekdayLetters(bars.days);
  return (
    <div className="kin-plan-bars" role="img" aria-label={t("plan.bars")}>
      {bars.days.map((day, index) => (
        <span
          key={day}
          className="kin-plan-day"
          data-today={index === bars.today || undefined}
          data-future={index > bars.today || undefined}
        >
          <i style={{ "--h": bars.heights[index] || 0.06, "--i": index } as CSSProperties} />
          <b aria-hidden="true">{letters[index]}</b>
        </span>
      ))}
    </div>
  );
}

export function PlanCard({ item, index }: { item: PlanItem; index: number }) {
  if (item.kind === "no-data")
    return (
      <Card className="kin-plan" data-provider={item.id} data-state="no-data" style={{ "--n": index } as CSSProperties}>
        <PlanRing percent={null} name={item.name} />
        <div className="kin-plan-copy">
          <span className="kin-plan-name">
            <ProviderInstanceIcon driver={item.driver} displayName={item.name} iconClassName="size-4" />
            <span>{item.name}</span>
          </span>
          <p className="kin-plan-says">{t("plan.noData")}</p>
          <p className="kin-plan-detail">
            {item.lastPercent === null
              ? t("home.usage.noDataText", { name: item.name })
              : t("home.usage.noDataSeen", { name: item.name, percent: item.lastPercent })}
          </p>
        </div>
      </Card>
    );
  const { says } = item;
  return (
    <Card
      className="kin-plan"
      data-provider={item.id}
      data-state={item.forecast.state}
      data-says={says.tone}
      tint={says.tone === "ok" ? "var(--action)" : undefined}
      tone={says.tone === "near" ? "warn" : says.tone === "limit" ? "danger" : undefined}
      style={{ "--n": index } as CSSProperties}
    >
      <PlanRing percent={item.percent} name={item.name} limit={says.tone === "limit"} />
      <div className="kin-plan-copy">
        <span className="kin-plan-name">
          <ProviderInstanceIcon driver={item.driver} displayName={item.name} iconClassName="size-4" />
          <span>{item.name}</span>
        </span>
        <p className="kin-plan-says">{says.headline}</p>
        {says.detail && <p className="kin-plan-detail">{says.detail}</p>}
      </div>
      {(says.tone === "ok" || says.tone === "near") && <WeekBars bars={item.bars} />}
    </Card>
  );
}
