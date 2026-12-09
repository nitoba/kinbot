// What the Health page has put on the Needs you page (issue #70): one card for each size or amount of memory that is
// past its limit, with the same one button its row has, and a way to the page. Derived from the report, never stored, and
// counted toward Needs you like the budget's cards (BudgetNeeds.tsx).
import { t } from "../../lib/i18n";
import { HeartPulseIcon, TriangleAlertIcon } from "../../icons";
import { useHealthNeeds } from "../../lib/kinbot/health";
import { openHealth } from "../../store";
import { Pill } from "../ui";
import { HealthButton, Meter, RowNote } from "./HealthRows";

export function HealthNeeds() {
  const needs = useHealthNeeds();
  if (!needs.length) return null;
  return (
    <ul aria-label={t("needs.health.label")} className="flex flex-col gap-2 px-1 pt-2 pb-1">
      {needs.map((check) => (
        <li
          key={check.id}
          data-need={check.id}
          data-kind="health"
          data-state={check.state}
          className="kin-paused-card flex items-start gap-2.5 p-3"
        >
          <TriangleAlertIcon size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
          <div className="min-w-0 flex-1 text-[13px] leading-5">
            <div className="font-medium">{check.title}</div>
            <div className="opacity-90">{check.message}</div>
            <Meter check={check} />
            <RowNote id={check.id} />
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {check.action && (
                <HealthButton
                  check={check}
                  action={check.action}
                  // A guide's steps are on the page, under the row.
                  onGuide={openHealth}
                  variant="soft"
                />
              )}
              <Pill variant="ghost" onClick={openHealth}>
                <HeartPulseIcon size={14} aria-hidden="true" />
                {t("needs.health.open")}
              </Pill>
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}
