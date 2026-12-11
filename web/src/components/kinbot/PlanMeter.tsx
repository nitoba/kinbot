// What is left of an account's plan: a bar, in words and colour. On the account's card and in what it opens.
import { useState } from "react";
import { t } from "../../lib/i18n";
import { QUOTA_WARN_PERCENT } from "../../lib/kinbot/quota";
import { Meter } from "./finish";
import { renewalText } from "./HomeUsage";

export function PlanMeter({ name, percent, resetsAt }: { name: string; percent: number; resetsAt: string | null }) {
  // When the card appeared: "renews today at…" doesn't need a ticking clock.
  const [now] = useState(() => Date.now());
  const used = Math.round(Math.min(100, Math.max(0, percent)));
  const left = 100 - used;
  return (
    <Meter
      value={left}
      tone={used >= QUOTA_WARN_PERCENT ? "warn" : undefined}
      name={t("models.planOf", { name })}
      label={t("models.left", { percent: left })}
      end={resetsAt && renewalText(resetsAt, now)}
    />
  );
}
