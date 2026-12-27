// What the Health page has put on the Needs you page (issue #70): one card for each size or amount of memory that is
// past its limit, with the same one button its row has, and a way to the page. Derived from the report, never stored, and
// counted toward Needs you like the budget's cards (BudgetNeeds.tsx).
import { t } from "../../lib/i18n";
import { HeartPulseIcon, TriangleAlertIcon } from "../../icons";
import { useHealthNeeds } from "../../lib/kinbot/health";
import type { HealthCheck } from "../../../../shared/health.mts";
import { openHealth } from "../../store";
import { Pill } from "../ui";
import { HealthButton, Meter, Place, RowNote } from "./HealthRows";
import { IconTile, RichBody, RichCard, RichFooter, RichHeader } from "./RichCard";

export function HealthNeeds() {
  const needs = useHealthNeeds();
  if (!needs.length) return null;
  return (
    <ul aria-label={t("needs.health.label")} className="flex flex-col gap-2 px-1 pt-2 pb-1">
      {needs.map((check) => (
        <li key={check.id} className="list-none">
          <HealthCard check={check} />
        </li>
      ))}
    </ul>
  );
}

/** One size or amount of memory past its limit, with the one button its row has and a way to the page. */
export function HealthCard({ check }: { check: HealthCheck }) {
  return (
    <RichCard
      tone={check.state === "problem" ? "danger" : "warn"}
      data-need={check.id}
      data-kind="health"
      data-state={check.state}
      aria-label={check.title}
      className="max-w-none"
    >
      <RichHeader
        tile={
          <IconTile tint={check.state === "problem" ? "danger" : "tint"}>
            <TriangleAlertIcon size={20} aria-hidden="true" />
          </IconTile>
        }
        title={check.title}
        subtitle={check.message}
      />
      <RichBody>
        <Place check={check} />
        <Meter check={check} />
        <RowNote id={check.id} />
      </RichBody>
      <RichFooter>
        {check.action && (
          <HealthButton
            check={check}
            action={check.action}
            // A guide's steps are on the page, under the row.
            onGuide={openHealth}
            variant="soft"
            className="rich-go px-4 font-semibold"
          />
        )}
        <Pill variant="ghost" onClick={openHealth} className="rich-outline px-4">
          <HeartPulseIcon size={14} aria-hidden="true" />
          {t("needs.health.open")}
        </Pill>
      </RichFooter>
    </RichCard>
  );
}
