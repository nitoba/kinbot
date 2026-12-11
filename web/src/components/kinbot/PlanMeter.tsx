// What is left of an account's plan: a bar, in words and colour. On the account's card and in what it opens.
import { clsx } from "clsx";
import { useState } from "react";
import { t } from "../../lib/i18n";
import { QUOTA_WARN_PERCENT } from "../../lib/kinbot/quota";
import { renewalText } from "./HomeUsage";

export function PlanMeter({ name, percent, resetsAt }: { name: string; percent: number; resetsAt: string | null }) {
  // When the card appeared: "renews today at…" doesn't need a ticking clock.
  const [now] = useState(() => Date.now());
  const used = Math.round(Math.min(100, Math.max(0, percent)));
  const left = 100 - used;
  const warn = used >= QUOTA_WARN_PERCENT;
  return (
    <div data-warn={warn || undefined}>
      <div className="flex items-baseline justify-between gap-2 text-[12.5px]">
        <span className={clsx("font-semibold", warn && "text-warn-text")}>{t("models.left", { percent: left })}</span>
        {resetsAt && <span className="truncate text-text-subtle">{renewalText(resetsAt, now)}</span>}
      </div>
      <div
        role="meter"
        aria-label={t("models.planOf", { name })}
        aria-valuenow={left}
        aria-valuemin={0}
        aria-valuemax={100}
        className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-fill-2"
      >
        <span
          className={clsx("kin-account-fill block h-full rounded-full", warn ? "bg-warn" : "bg-bot")}
          style={{ width: `${left}%` }}
        />
      </div>
    </div>
  );
}
